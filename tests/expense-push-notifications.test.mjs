// US-4-T-17: when a roommate adds an expense, everyone who owes a share gets a push notification.
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  EXPENSE_ID,
  notifyExpenseAdded,
  tokenFor,
  users,
  withExpenseApi,
} from './expense_push_test_helpers.mjs';

const evenSplit = {
  title: 'Groceries',
  amountCents: 3000,
  splits: [
    { userId: users.alice.id, amountCents: 1000 },
    { userId: users.bob.id, amountCents: 1000 },
    { userId: users.cara.id, amountCents: 1000 },
  ],
};

test('US-4-T-17 a new expense notifies each roommate who owes a share, with their own amount', async () => {
  await withExpenseApi(async (api) => {
    const response = await api.addExpense(evenSplit);
    await api.settle();

    assert.equal(response.status, 201);
    const sorted = [...api.expoMessages].sort((a, b) => a.to.localeCompare(b.to));
    assert.deepEqual(sorted, [users.bob, users.cara].map((user) => ({
      to: tokenFor(user),
      title: 'New expense: Groceries',
      body: 'alice paid $30.00. Your share is $10.00.',
      data: { type: 'expense', expenseId: EXPENSE_ID },
      sound: 'default',
      channelId: 'default',
    })));
  });
});

test('US-4-T-17 uneven shares are reported in dollars and cents', async () => {
  await withExpenseApi(async (api) => {
    await api.addExpense({
      title: 'Internet',
      amountCents: 6001,
      splits: [
        { userId: users.alice.id, amountCents: 2001 },
        { userId: users.bob.id, amountCents: 3750 },
        { userId: users.cara.id, amountCents: 250 },
      ],
    });
    await api.settle();

    const bodies = Object.fromEntries(api.expoMessages.map((m) => [m.to, m.body]));
    assert.deepEqual(bodies, {
      [tokenFor(users.bob)]: 'alice paid $60.01. Your share is $37.50.',
      [tokenFor(users.cara)]: 'alice paid $60.01. Your share is $2.50.',
    });
  });
});

test('US-4-T-17 the payer gets no notification for their own expense', async () => {
  await withExpenseApi(async (api) => {
    await api.addExpense(evenSplit);
    await api.settle();

    assert.ok(api.expoMessages.length > 0, 'the other roommates are notified');
    assert.ok(!api.recipients().includes(tokenFor(users.alice)));
  });

  // Even if the payer's own split were not marked paid, they are still skipped.
  const expense = { id: EXPENSE_ID, title: 'Groceries', amountCents: 3000 };
  const splits = [
    { expenseId: EXPENSE_ID, userId: users.alice.id, amountCents: 1000, isPaid: false },
    { expenseId: EXPENSE_ID, userId: users.bob.id, amountCents: 2000, isPaid: false },
  ];
  await withExpenseApi(async (api) => {
    await notifyExpenseAdded(api.pool, EXPENSE_ID, users.alice);
    assert.deepEqual(api.recipients(), [tokenFor(users.bob)]);
  }, { expense, splits });
});

test('US-4-T-17 a roommate with a $0 share gets no notification', async () => {
  await withExpenseApi(async (api) => {
    await api.addExpense({
      title: 'Pizza',
      amountCents: 3000,
      splits: [
        { userId: users.alice.id, amountCents: 1500 },
        { userId: users.bob.id, amountCents: 1500 },
        { userId: users.cara.id, amountCents: 0 },
      ],
    });
    await api.settle();

    assert.deepEqual(api.recipients(), [tokenFor(users.bob)]);
  });
});

test('US-4-T-17 a roommate whose share is already paid gets no notification', async () => {
  const expense = { id: EXPENSE_ID, title: 'Groceries', amountCents: 3000 };
  const splits = [
    { expenseId: EXPENSE_ID, userId: users.alice.id, amountCents: 1000, isPaid: true },
    { expenseId: EXPENSE_ID, userId: users.bob.id, amountCents: 1000, isPaid: true },
    { expenseId: EXPENSE_ID, userId: users.cara.id, amountCents: 1000, isPaid: false },
  ];
  await withExpenseApi(async (api) => {
    await notifyExpenseAdded(api.pool, EXPENSE_ID, users.alice);

    assert.deepEqual(api.recipients(), [tokenFor(users.cara)]);
  }, { expense, splits });
});

test('US-4-T-17 someone who is not in the household gets no notification', async () => {
  await withExpenseApi(async (api) => {
    await api.addExpense({
      title: 'Groceries',
      amountCents: 3000,
      splits: [
        { userId: users.alice.id, amountCents: 1000 },
        { userId: users.bob.id, amountCents: 1000 },
        { userId: users.otto.id, amountCents: 1000 },
      ],
    });
    await api.settle();

    assert.deepEqual(api.recipients(), [tokenFor(users.bob)]);
  });
});

test('US-4-T-17 a roommate with no registered phone is skipped and the others are still notified', async () => {
  await withExpenseApi(async (api) => {
    const response = await api.addExpense(evenSplit);
    await api.settle();

    assert.equal(response.status, 201);
    assert.deepEqual(api.recipients(), [tokenFor(users.cara)]);
  }, { tokens: [{ token: tokenFor(users.cara), userId: users.cara.id }] });
});

async function addExpenseResult(scenario) {
  let result;
  await withExpenseApi(async (api) => {
    result = await api.addExpense(evenSplit);
    await api.settle();
    result.lookups = api.notifyShareQueries().length;
  }, scenario);
  return result;
}

test('US-4-T-17 the add-expense route still returns 201 with the same body when sending fails', async () => {
  const normal = await addExpenseResult({});
  assert.equal(normal.status, 201);
  assert.equal(normal.lookups, 1);

  const unreachable = await addExpenseResult({ expo: async () => { throw new TypeError('fetch failed'); } });
  const serverError = await addExpenseResult({ expo: async () => new Response('oops', { status: 500 }) });
  const databaseDown = await addExpenseResult({ failShareLookup: true });

  for (const result of [unreachable, serverError, databaseDown]) {
    assert.equal(result.status, 201);
    assert.deepEqual(result.body, normal.body);
    assert.equal(result.lookups, 1);
  }
});

test('US-4-T-17 notifyExpenseAdded never throws when the lookup fails', async () => {
  await withExpenseApi(async (api) => {
    await assert.doesNotReject(notifyExpenseAdded(api.pool, EXPENSE_ID, users.alice));
    assert.equal(api.notifyShareQueries().length, 1);
    assert.deepEqual(api.expoMessages, []);
  }, { failShareLookup: true });
});

test('US-4-T-17 an add-expense request rejected with 400 or 403 sends no notification', async () => {
  await withExpenseApi(async (api) => {
    const badPayload = await api.addExpense({ title: 'Groceries' });
    const badSplit = await api.addExpense({ ...evenSplit, splits: [{ userId: 'not-a-uuid', amountCents: 1000 }] });
    await api.settle();
    assert.equal(badPayload.status, 400);
    assert.equal(badSplit.status, 400);
    assert.equal(api.notifyShareQueries().length, 0);
    assert.deepEqual(api.expoMessages, []);

    // A valid request in the same setup does notify, so the checks above mean something.
    await api.addExpense(evenSplit);
    await api.settle();
    assert.equal(api.expoMessages.length, 2);
  });

  await withExpenseApi(async (api) => {
    const notMember = await api.addExpense(evenSplit);
    await api.settle();
    assert.equal(notMember.status, 403);
    assert.equal(api.notifyShareQueries().length, 0);
    assert.deepEqual(api.expoMessages, []);
  }, { signedIn: users.otto });
});
