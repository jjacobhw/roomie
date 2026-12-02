// US-4-T-13: each chore item can store an optional due date and time (dueAt).
// The chore routes run against a fake pg pool, so no database or server is needed.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createRequire, register } from 'node:module';
import test from 'node:test';

// Lets `node --experimental-strip-types --test` load backend files whose imports leave off ".ts".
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

const { registerChoreRoutes } = await import('../backend/chores.ts');
const express = createRequire(new URL('../backend/package.json', import.meta.url))('express');

const ALICE = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', username: 'alice' };
const INVITE_CODE = 'BEACH1';
const LIST_ID = '22222222-2222-4222-8222-222222222222';
const CREATED = new Date('2026-12-01T10:00:00.000Z');
const STORED_DUE = new Date('2026-12-05T07:59:00.000Z');
const DUE_AT_ERROR = 'dueAt must be a date and time (ISO string) within 366 days, or null.';

// The fake database only returns due_at when the query actually selects it.
const selectsDueAt = (sql) => /due_at AS "dueAt"/.test(sql);

async function withApi(run) {
  const writes = [];
  const query = async (sql, params = []) => {
    if (/FROM user_sessions/i.test(sql)) return { rows: [ALICE], rowCount: 1 };
    if (/AS "exists"/.test(sql)) return { rows: [{ exists: true, isMember: true }], rowCount: 1 };
    if (/AS "isMember"/.test(sql)) return { rows: [{ isMember: true, assignedTo: null }], rowCount: 1 };
    if (/INSERT INTO chore_items/i.test(sql)) {
      writes.push({ sql, params });
      const row = { id: '7', text: params[1], isDone: false, doneBy: null, doneAt: null, createdAt: CREATED };
      if (selectsDueAt(sql)) row.dueAt = params[3] ? new Date(params[3]) : null;
      return { rows: [row], rowCount: 1 };
    }
    if (/UPDATE chore_items/i.test(sql)) {
      writes.push({ sql, params });
      // params: [itemId, isDone or null, userId, change dueAt?, new dueAt]
      const row = { id: '7', text: 'Trash', isDone: params[1] ?? false, doneBy: null, doneAt: null, createdAt: CREATED };
      if (selectsDueAt(sql)) row.dueAt = params[3] ? (params[4] ? new Date(params[4]) : null) : STORED_DUE;
      return { rows: [row], rowCount: 1 };
    }
    if (/FROM chore_lists cl/i.test(sql) && /ORDER BY cl\.created_at/i.test(sql)) {
      return { rows: [{ id: LIST_ID, title: 'Kitchen', assignee: null, createdBy: 'alice', createdAt: CREATED }], rowCount: 1 };
    }
    if (/FROM chore_items ci/i.test(sql) && /ORDER BY ci\.created_at/i.test(sql)) {
      const due = { listId: LIST_ID, id: '7', text: 'Trash', isDone: false, doneBy: null, doneAt: null, createdAt: CREATED };
      const none = { listId: LIST_ID, id: '8', text: 'Dishes', isDone: false, doneBy: null, doneAt: null, createdAt: CREATED };
      if (selectsDueAt(sql)) { due.dueAt = STORED_DUE; none.dueAt = null; }
      return { rows: [due, none], rowCount: 2 };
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
      body: body === undefined ? undefined : JSON.stringify(body),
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

const DAY = 24 * 60 * 60 * 1000;
// A deadline two days from now, as a UTC ISO string (whole minutes).
const soon = () => new Date(Math.floor((Date.now() + 2 * DAY) / 60000) * 60000).toISOString();
// The same moment written with a Pacific offset, the way a phone might send it.
const asPacific = (iso) => new Date(new Date(iso).getTime() - 8 * 60 * 60 * 1000).toISOString().replace('Z', '-08:00');

test('US-4-T-13 adding a chore with a deadline stores it and returns it in UTC', async () => {
  await withApi(async ({ send, writes }) => {
    const due = soon();
    const response = await send('POST', `/chores/${LIST_ID}/items`, { text: 'Trash', dueAt: asPacific(due) });

    assert.equal(response.status, 201);
    assert.equal(response.body.item.dueAt, due);
    assert.match(writes[0].sql, /due_at/);
    assert.equal(writes[0].params[3].toISOString(), due);
  });
});

test('US-4-T-13 a deadline in the past is accepted', async () => {
  await withApi(async ({ send }) => {
    const past = new Date(Date.now() - 3 * DAY).toISOString();
    const response = await send('POST', `/chores/${LIST_ID}/items`, { text: 'Late chore', dueAt: past });
    assert.equal(response.status, 201);
    assert.equal(response.body.item.dueAt, past);
  });
});

test('US-4-T-13 adding a chore without a deadline, or with null, stores and returns null', async () => {
  await withApi(async ({ send, writes }) => {
    const omitted = await send('POST', `/chores/${LIST_ID}/items`, { text: 'Dishes' });
    const explicit = await send('POST', `/chores/${LIST_ID}/items`, { text: 'Laundry', dueAt: null });

    for (const response of [omitted, explicit]) {
      assert.equal(response.status, 201);
      assert.equal(response.body.item.dueAt, null);
    }
    assert.equal(writes.length, 2);
    assert.equal(writes[0].params[3], null);
    assert.equal(writes[1].params[3], null);
  });
});

test('US-4-T-13 bad deadlines are refused with 400 and nothing is stored', async () => {
  await withApi(async ({ send, writes }) => {
    const twoYears = new Date(Date.now() + 2 * 366 * DAY).toISOString();
    for (const dueAt of ['tomorrow-ish', 12345, true, twoYears]) {
      const response = await send('POST', `/chores/${LIST_ID}/items`, { text: 'Trash', dueAt });
      assert.equal(response.status, 400, String(dueAt));
      assert.deepEqual(response.body, { error: DUE_AT_ERROR });
    }
    const patched = await send('PATCH', '/chores/items/7', { dueAt: 'nope' });
    assert.equal(patched.status, 400);
    assert.deepEqual(patched.body, { error: DUE_AT_ERROR });
    assert.equal(writes.length, 0);
  });
});

test('US-4-T-13 a deadline can be changed or cleared without touching done', async () => {
  await withApi(async ({ send, writes }) => {
    const due = soon();
    const set = await send('PATCH', '/chores/items/7', { dueAt: due });
    assert.equal(set.status, 200);
    assert.equal(set.body.item.dueAt, due);
    assert.deepEqual(writes[0].params.slice(1, 4), [null, ALICE.id, true], 'isDone left alone, dueAt changed');
    assert.match(writes[0].sql, /due_at = CASE WHEN \$4::boolean THEN \$5::timestamptz ELSE due_at END/);

    const cleared = await send('PATCH', '/chores/items/7', { dueAt: null });
    assert.equal(cleared.status, 200);
    assert.equal(cleared.body.item.dueAt, null);
    assert.deepEqual(writes[1].params.slice(1, 5), [null, ALICE.id, true, null]);
  });
});

test('US-4-T-13 checking a chore off keeps its deadline', async () => {
  await withApi(async ({ send, writes }) => {
    const response = await send('PATCH', '/chores/items/7', { isDone: true });
    assert.equal(response.status, 200);
    assert.equal(response.body.item.isDone, true);
    assert.deepEqual(writes[0].params.slice(1, 4), [true, ALICE.id, false], 'dueAt left alone');
    assert.equal(response.body.item.dueAt, STORED_DUE.toISOString());
  });
});

test('US-4-T-13 a PATCH with neither isDone nor dueAt is refused', async () => {
  await withApi(async ({ send, writes }) => {
    const response = await send('PATCH', '/chores/items/7', {});
    assert.equal(response.status, 400);
    assert.deepEqual(response.body, { error: 'isDone must be true or false.' });
    assert.equal(writes.length, 0);

    // Either field on its own is enough.
    assert.equal((await send('PATCH', '/chores/items/7', { dueAt: null })).status, 200);
    assert.equal((await send('PATCH', '/chores/items/7', { isDone: false })).status, 200);
  });
});

test('US-4-T-13 chore items from GET include dueAt', async () => {
  await withApi(async ({ send }) => {
    const response = await send('GET', `/conversations/${INVITE_CODE}/chores`);
    assert.equal(response.status, 200);
    const items = response.body.choreLists[0].items;
    assert.deepEqual(items.map((item) => [item.text, item.dueAt]), [
      ['Trash', STORED_DUE.toISOString()],
      ['Dishes', null],
    ]);
  });
});
