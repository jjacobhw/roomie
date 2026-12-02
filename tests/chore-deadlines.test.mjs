// Chore deadlines: the quick deadline choices, the green -> yellow -> red time bar, and the backend
// accepting dueAt. The time logic is tested straight from frontend/src/utils/deadlines.ts; the
// routes run against a fake pg pool, so no database, server or phone is needed.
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

const { deadlineStatus, dueDateFor, dueLabel, RED_AT, YELLOW_AT } = await import('../frontend/src/utils/deadlines.ts');
const { registerChoreRoutes } = await import('../backend/chores.ts');
const express = createRequire(new URL('../backend/package.json', import.meta.url))('express');

// Local times, so the tests read the same in any time zone.
const local = (day, hour, minute = 0) => new Date(2026, 11, day, hour, minute, 0, 0);

// ---- Quick choices ---------------------------------------------------------------------------------

test('deadline choices land at 11:59 PM on the chosen day', () => {
  const now = local(1, 15, 30); // Tue Dec 1, 3:30 PM
  assert.equal(dueDateFor('none', now), null);
  assert.equal(new Date(dueDateFor('today', now)).getTime(), local(1, 23, 59).getTime());
  assert.equal(new Date(dueDateFor('tomorrow', now)).getTime(), local(2, 23, 59).getTime());
  assert.equal(new Date(dueDateFor('3days', now)).getTime(), local(4, 23, 59).getTime());
  assert.equal(new Date(dueDateFor('week', now)).getTime(), local(8, 23, 59).getTime());
});

// ---- Time bar --------------------------------------------------------------------------------------

test('the bar is green early, yellow halfway, red near the end', () => {
  const created = local(1, 0).toISOString();
  const due = local(11, 0).toISOString(); // 10 days later
  const at = (day) => deadlineStatus(created, due, local(day, 0));

  assert.equal(at(1).tone, 'green');
  assert.equal(at(1).used, 0);
  assert.equal(at(5).tone, 'green'); // 40% used
  assert.equal(at(6).tone, 'yellow'); // 50%
  assert.equal(at(8).tone, 'yellow'); // 70%
  assert.equal(at(9).tone, 'red'); // 80%
  assert.ok(Math.abs(at(9).used - 0.8) < 1e-9);
  assert.ok(YELLOW_AT < RED_AT);
});

test('little time left turns the bar yellow (under a day) or red (under 2 hours), even if just added', () => {
  const due = local(3, 12);
  assert.equal(deadlineStatus(local(3, 10, 30).toISOString(), due.toISOString(), local(3, 10, 30)).tone, 'red');
  assert.equal(deadlineStatus(local(3, 0).toISOString(), due.toISOString(), local(3, 0)).tone, 'yellow');
  assert.equal(deadlineStatus(local(1, 0).toISOString(), due.toISOString(), local(1, 0)).tone, 'green');
});

test('a chore past its deadline is red, full and says how late it is', () => {
  const created = local(1, 0).toISOString();
  const due = local(2, 12).toISOString();
  const minutesLate = deadlineStatus(created, due, local(2, 12, 30));
  assert.deepEqual(minutesLate, { used: 1, tone: 'red', overdue: true, label: 'Overdue' });
  assert.equal(deadlineStatus(created, due, local(2, 15)).label, 'Overdue by 3 hours');
  assert.equal(deadlineStatus(created, due, local(5, 12)).label, 'Overdue by 3 days');
});

test('labels count down near the deadline and show the day further out', () => {
  const created = local(1, 0).toISOString();
  const due = local(1, 23, 59).toISOString();
  assert.equal(deadlineStatus(created, due, local(1, 23, 30)).label, '29 minutes left');
  assert.equal(deadlineStatus(created, due, local(1, 20, 0)).label, '3 hours left');
  assert.equal(deadlineStatus(created, due, local(1, 9, 0)).label, 'Due today 11:59 PM');

  const now = local(1, 9); // Tuesday
  assert.equal(dueLabel(local(2, 23, 59), now), 'Due tomorrow 11:59 PM');
  assert.equal(dueLabel(local(4, 18, 5), now), 'Due Fri 6:05 PM');
  assert.equal(dueLabel(local(20, 23, 59), now), 'Due Dec 20');
});

test('no deadline, or a bad date, draws no bar', () => {
  assert.equal(deadlineStatus('2026-12-01T00:00:00.000Z', null), null);
  assert.equal(deadlineStatus('2026-12-01T00:00:00.000Z', 'not a date'), null);
  // A deadline set before the chore was created counts from now instead of breaking.
  const status = deadlineStatus(local(5, 0).toISOString(), local(9, 0).toISOString(), local(1, 0));
  assert.equal(status.tone, 'green');
  assert.equal(status.used, 0);
});

// ---- Backend: dueAt on POST /chores/:listId/items and PATCH /chores/items/:itemId -------------------

const ALICE = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', username: 'alice' };
const LIST_ID = '22222222-2222-4222-8222-222222222222';
const CREATED = new Date('2026-12-01T10:00:00.000Z');

async function withApi(run) {
  const writes = [];
  const query = async (sql, params = []) => {
    if (/FROM user_sessions/i.test(sql)) return { rows: [ALICE], rowCount: 1 };
    if (/AS "isMember"/.test(sql)) return { rows: [{ isMember: true, assignedTo: null }], rowCount: 1 };
    if (/INSERT INTO chore_items/i.test(sql)) {
      writes.push({ sql, params });
      const dueAt = params[3] ? new Date(params[3]) : null;
      return { rows: [{ id: '7', text: params[1], isDone: false, doneBy: null, doneAt: null, createdAt: CREATED, dueAt }], rowCount: 1 };
    }
    if (/UPDATE chore_items/i.test(sql)) {
      writes.push({ sql, params });
      const dueAt = params[3] ? (params[4] ? new Date(params[4]) : null) : new Date('2026-12-05T07:59:00.000Z');
      return { rows: [{ id: '7', text: 'Trash', isDone: params[1] ?? false, doneBy: null, doneAt: null, createdAt: CREATED, dueAt }], rowCount: 1 };
    }
    // The new-chore notification looks up the list afterwards; nothing to send in these tests.
    if (/FROM chore_lists WHERE id = \$1/i.test(sql)) return { rows: [], rowCount: 0 };
    throw new Error(`Unexpected query in test: ${sql}`);
  };
  const app = express();
  app.use(express.json());
  registerChoreRoutes(app, { query, async connect() { return { query, release() {} }; } });
  const server = app.listen(0);
  await once(server, 'listening');
  const { port } = server.address();
  const send = async (method, path, body) => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { Authorization: 'Bearer test-session', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  try {
    await run({ send, writes });
  } finally {
    server.close();
    await once(server, 'close');
  }
}

const soon = () => new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString();

test('adding a chore with a deadline stores and returns it', async () => {
  await withApi(async ({ send, writes }) => {
    const due = soon();
    const response = await send('POST', `/chores/${LIST_ID}/items`, { text: 'Trash', dueAt: due });
    assert.equal(response.status, 201);
    assert.equal(response.body.item.dueAt, due);
    assert.match(writes[0].sql, /due_at/);
    assert.equal(writes[0].params[3].toISOString(), due);
  });
});

test('adding a chore without a deadline stores null', async () => {
  await withApi(async ({ send, writes }) => {
    const response = await send('POST', `/chores/${LIST_ID}/items`, { text: 'Dishes' });
    assert.equal(response.status, 201);
    assert.equal(response.body.item.dueAt, null);
    assert.equal(writes[0].params[3], null);
  });
});

test('bad deadlines are refused', async () => {
  await withApi(async ({ send, writes }) => {
    const twoYears = new Date(Date.now() + 2 * 366 * 24 * 60 * 60 * 1000).toISOString();
    for (const dueAt of ['tomorrow-ish', 12345, twoYears]) {
      const response = await send('POST', `/chores/${LIST_ID}/items`, { text: 'Trash', dueAt });
      assert.equal(response.status, 400, String(dueAt));
    }
    assert.equal((await send('PATCH', '/chores/items/7', { dueAt: 'nope' })).status, 400);
    assert.equal((await send('PATCH', '/chores/items/7', {})).status, 400);
    assert.equal(writes.length, 0);
  });
});

test('a deadline can be changed or cleared without touching done', async () => {
  await withApi(async ({ send, writes }) => {
    const due = soon();
    const set = await send('PATCH', '/chores/items/7', { dueAt: due });
    assert.equal(set.status, 200);
    assert.equal(set.body.item.dueAt, due);
    assert.deepEqual(writes[0].params.slice(1, 4), [null, ALICE.id, true], 'isDone left alone, dueAt changed');

    const cleared = await send('PATCH', '/chores/items/7', { dueAt: null });
    assert.equal(cleared.body.item.dueAt, null);
    assert.equal(writes[1].params[4], null);
  });
});

test('checking a chore off keeps its deadline', async () => {
  await withApi(async ({ send, writes }) => {
    const response = await send('PATCH', '/chores/items/7', { isDone: true });
    assert.equal(response.status, 200);
    assert.deepEqual(writes[0].params.slice(1, 4), [true, ALICE.id, false], 'dueAt flag off');
    assert.equal(response.body.item.dueAt, '2026-12-05T07:59:00.000Z');
  });
});
