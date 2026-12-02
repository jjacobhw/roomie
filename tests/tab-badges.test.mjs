// Red badges on the Chores and Expenses tabs, and marking an expense share as paid back.
// The counting logic is tested straight from frontend/src/utils/badges.ts; the route runs against
// a fake pg pool, so no database, server or phone is needed.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createRequire, register } from 'node:module';
import test from 'node:test';

register(
  'data:text/javascript,' + encodeURIComponent(`
    export async function resolve(specifier, context, next) {
      try {
        return await next(specifier, context);
      } catch (error) {
        const fromTs = context.parentURL && context.parentURL.endsWith('.ts');
        if (fromTs && /^\\.{1,2}\\//.test(specifier) && !/\\.[a-z]+$/i.test(specifier)) {
          return next(specifier + '.ts', context);
        }
        throw error;
      }
    }
  `)
);

const { badgeText } = await import('../frontend/src/utils/unread.ts');
const { canMarkSharePaid, countOpenChores, countUnpaidExpenses, setSharePaid } = await import(
  '../frontend/src/utils/badges.ts'
);
const { registerRoutes } = await import('../backend/routes.ts');
const express = createRequire(new URL('../backend/package.json', import.meta.url))('express');

// ---- Chores badge --------------------------------------------------------------------------------

const item = (id, isDone) => ({ id, text: `chore ${id}`, isDone, doneBy: null, doneAt: null, createdAt: '2026-12-01T10:00:00.000Z' });
const list = (assignee, items) => ({ id: `list-${assignee}`, title: 'x', assignee, createdBy: 'alice', createdAt: '2026-12-01T09:00:00.000Z', items });

test('chores badge counts open chores on your lists and the house lists, not other roommates', () => {
  const lists = [
    list('alice', [item(1, false), item(2, true), item(3, false)]),
    list(null, [item(4, false), item(5, true)]),
    list('bob', [item(6, false), item(7, false)]),
  ];
  assert.equal(countOpenChores(lists, 'alice'), 3);
  assert.equal(countOpenChores(lists, 'ALICE '), 3, 'names match whatever the letter case');
  assert.equal(countOpenChores(lists, 'bob'), 3);
  assert.equal(countOpenChores(lists, 'cara'), 1, 'only the house list counts for cara');
});

test('chores badge goes away once every chore is checked off', () => {
  const lists = [list('alice', [item(1, true)]), list(null, [item(2, true)])];
  assert.equal(countOpenChores(lists, 'alice'), 0);
  assert.equal(badgeText(countOpenChores(lists, 'alice')), '');
  assert.equal(countOpenChores([], 'alice'), 0);
});

// ---- Expenses badge ------------------------------------------------------------------------------

const ids = { alice: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', bob: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', cara: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' };
const split = (username, amountCents, isPaid = false) => ({ userId: ids[username], username, amountCents, isPaid });
const expense = (id, paidByUsername, splits) => ({ id, title: id, amountCents: 3000, createdAt: '2026-12-01T10:00:00.000Z', paidByUsername, splits });

const expenses = [
  expense('groceries', 'alice', [split('alice', 1000, true), split('bob', 1000), split('cara', 1000)]),
  expense('internet', 'bob', [split('bob', 1500, true), split('alice', 1500)]),
  expense('pizza', 'cara', [split('cara', 3000, true), split('bob', 0)]),
  expense('rent', 'cara', [split('cara', 1500, true), split('bob', 1500, true)]),
];

test('expenses badge counts expenses where you still owe the payer', () => {
  assert.equal(countUnpaidExpenses(expenses, 'alice'), 1, 'alice owes bob for internet');
  assert.equal(countUnpaidExpenses(expenses, 'bob'), 1, 'bob owes alice; $0 pizza and paid rent do not count');
  assert.equal(countUnpaidExpenses(expenses, 'cara'), 1);
  assert.equal(countUnpaidExpenses(expenses, 'otto'), 0, 'not on any split');
});

test('marking your share paid clears it from the badge', () => {
  const after = setSharePaid(expenses, 'internet', ids.alice, true);
  assert.equal(countUnpaidExpenses(after, 'alice'), 0);
  assert.equal(expenses[1].splits[1].isPaid, false, 'the original list is not changed');
  assert.equal(after[0], expenses[0], 'other expenses are left as they were');
});

test('only the roommate who owes or the payer can mark a share paid', () => {
  const groceries = expenses[0];
  assert.equal(canMarkSharePaid(groceries, 'bob', 'bob'), true, 'your own share');
  assert.equal(canMarkSharePaid(groceries, 'bob', 'alice'), true, 'the payer marks someone else');
  assert.equal(canMarkSharePaid(groceries, 'bob', 'cara'), false, 'another roommate cannot');
  assert.equal(canMarkSharePaid(groceries, 'alice', 'alice'), false, "the payer's own share is not owed");
});

// ---- PATCH /conversations/:inviteCode/expenses/:expenseId/splits/:userId -------------------------

const INVITE = 'BEACH1';
const EXPENSE_ID = '55555555-5555-4555-8555-555555555555';
const members = [ids.alice, ids.bob, ids.cara];

async function withApi(signedInId, run) {
  const splits = [
    { userId: ids.alice, isPaid: true },
    { userId: ids.bob, isPaid: false },
    { userId: ids.cara, isPaid: false },
  ];
  const query = async (sql, params = []) => {
    if (/FROM user_sessions/i.test(sql)) return { rows: [{ id: signedInId, username: 'x' }], rowCount: 1 };
    if (/AS "isMember"/.test(sql)) {
      return { rows: [{ exists: params[0] === INVITE, isMember: params[0] === INVITE && members.includes(params[1]) }], rowCount: 1 };
    }
    if (/SELECT e\.paid_by AS "paidBy"\s+FROM expense_splits es/i.test(sql)) {
      const [expenseId, userId, invite] = params;
      const found = expenseId === EXPENSE_ID && invite === INVITE && splits.some((s) => s.userId === userId);
      return { rows: found ? [{ paidBy: ids.alice }] : [], rowCount: found ? 1 : 0 };
    }
    if (/UPDATE expense_splits SET is_paid/i.test(sql)) {
      const row = splits.find((s) => s.userId === params[1]);
      row.isPaid = params[2];
      return { rows: [], rowCount: 1 };
    }
    throw new Error(`Unexpected query in test: ${sql}`);
  };
  const app = express();
  app.use(express.json());
  registerRoutes(app, { query, async connect() { return { query, release() {} }; } });
  const server = app.listen(0);
  await once(server, 'listening');
  const { port } = server.address();
  const patch = async (userId, body, expenseId = EXPENSE_ID) => {
    const response = await fetch(`http://127.0.0.1:${port}/conversations/${INVITE}/expenses/${expenseId}/splits/${userId}`, {
      method: 'PATCH',
      headers: { Authorization: 'Bearer test-session', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  try {
    await run({ patch, splits });
  } finally {
    server.close();
    await once(server, 'close');
  }
}

const paid = (splits, id) => splits.find((s) => s.userId === id).isPaid;

test('a roommate can mark their own share paid', async () => {
  await withApi(ids.bob, async ({ patch, splits }) => {
    const response = await patch(ids.bob, { isPaid: true });
    assert.equal(response.status, 200);
    assert.deepEqual(response.body, { split: { expenseId: EXPENSE_ID, userId: ids.bob, isPaid: true } });
    assert.equal(paid(splits, ids.bob), true);
  });
});

test('the payer can mark anyone\'s share paid, and undo it', async () => {
  await withApi(ids.alice, async ({ patch, splits }) => {
    assert.equal((await patch(ids.cara, { isPaid: true })).status, 200);
    assert.equal(paid(splits, ids.cara), true);
    assert.equal((await patch(ids.cara, { isPaid: false })).status, 200);
    assert.equal(paid(splits, ids.cara), false);
  });
});

test('another roommate cannot change someone else\'s share', async () => {
  await withApi(ids.cara, async ({ patch, splits }) => {
    const response = await patch(ids.bob, { isPaid: true });
    assert.equal(response.status, 403);
    assert.equal(paid(splits, ids.bob), false);
  });
});

test('bad requests are refused without changing anything', async () => {
  await withApi(ids.alice, async ({ patch, splits }) => {
    assert.equal((await patch(ids.bob, { isPaid: 'yes' })).status, 400);
    assert.equal((await patch(ids.alice, { isPaid: false })).status, 400, "the payer's own share");
    assert.equal((await patch(ids.bob, { isPaid: true }, 'not-a-uuid')).status, 404);
    assert.equal((await patch('dddddddd-dddd-4ddd-8ddd-dddddddddddd', { isPaid: true })).status, 404);
    assert.deepEqual(splits.map((s) => s.isPaid), [true, false, false]);
  });
  await withApi('dddddddd-dddd-4ddd-8ddd-dddddddddddd', async ({ patch }) => {
    assert.equal((await patch(ids.bob, { isPaid: true })).status, 403, 'not in the household');
  });
});
