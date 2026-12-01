// Chore due dates: the server checks the optional dueAt sent when adding a chore,
// saves it, and sends it back. Runs the real chore routes against a fake pg pool.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createRequire, register } from 'node:module';
import test from 'node:test';

// The backend's own imports leave off ".ts"; this lets plain Node load them.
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

const { parseDueAt, registerChoreRoutes } = await import('../backend/chores.ts');
const require = createRequire(new URL('../backend/package.json', import.meta.url));
const express = require('express');

const NOW = new Date('2026-11-19T12:00:00.000Z');
const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const LIST_ID = '22222222-2222-4222-8222-222222222222';
const ME = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', username: 'alice' };

// ---- parseDueAt -------------------------------------------------------------------------------

test('no due time: leaving dueAt out or sending null both mean none', () => {
  assert.deepEqual(parseDueAt(undefined, NOW), { ok: true, dueAt: null });
  assert.deepEqual(parseDueAt(null, NOW), { ok: true, dueAt: null });
});

test('a due time in the future is accepted as that exact moment', () => {
  const result = parseDueAt('2026-11-21T18:00:00.000Z', NOW);
  assert.equal(result.ok, true);
  assert.equal(result.dueAt.toISOString(), '2026-11-21T18:00:00.000Z');
});

test('a due time written with a time zone offset means the same moment', () => {
  // 10:00 in California (UTC-8) is 18:00 UTC.
  assert.equal(parseDueAt('2026-11-21T10:00-08:00', NOW).dueAt.toISOString(), '2026-11-21T18:00:00.000Z');
});

test('anything that is not an ISO date and time with a time zone is rejected', () => {
  for (const bad of [
    '',
    'tomorrow',
    '2026-11-21', // no time
    '2026-11-21T18:00:00', // no time zone: which 6pm?
    '11/21/2026 6:00 PM',
    1795370400000, // a number, not a string
    true,
    { at: '2026-11-21T18:00:00Z' },
  ]) {
    const result = parseDueAt(bad, NOW);
    assert.equal(result.ok, false, `${JSON.stringify(bad)} should be rejected`);
    assert.match(result.error, /dueAt must be a date and time/);
  }
});

test('dates that do not exist are rejected instead of rolling over', () => {
  for (const bad of [
    '2027-02-30T10:00:00Z', // JavaScript alone would turn this into Mar 2
    '2026-11-31T10:00:00Z',
    '2026-13-01T10:00:00Z',
    '2026-11-21T24:00:00Z', // JavaScript alone would accept this as midnight
    '2026-11-21T18:60:00Z',
    '2026-11-21T18:00:61Z',
    '2026-11-00T10:00:00Z',
  ]) {
    assert.equal(parseDueAt(bad, NOW).ok, false, `${bad} should be rejected`);
  }
  // Leap day exists in 2028.
  assert.equal(parseDueAt('2028-02-29T10:00:00Z', new Date('2028-01-01T00:00:00Z')).ok, true);
});

test('a due time in the past is rejected, allowing a few minutes for clock differences', () => {
  const at = (offsetMs) => new Date(NOW.getTime() + offsetMs).toISOString();
  assert.equal(parseDueAt(at(-4 * MINUTE), NOW).ok, true);
  assert.equal(parseDueAt(at(-5 * MINUTE), NOW).ok, true);
  const tooOld = parseDueAt(at(-6 * MINUTE), NOW);
  assert.equal(tooOld.ok, false);
  assert.equal(tooOld.error, 'dueAt cannot be in the past.');
});

test('a due time more than a year ahead is rejected', () => {
  const at = (offsetMs) => new Date(NOW.getTime() + offsetMs).toISOString();
  assert.equal(parseDueAt(at(365 * DAY), NOW).ok, true);
  assert.equal(parseDueAt(at(366 * DAY), NOW).ok, true);
  const tooFar = parseDueAt(at(366 * DAY + MINUTE), NOW);
  assert.equal(tooFar.ok, false);
  assert.equal(tooFar.error, 'dueAt must be within a year from now.');
});

// ---- POST /chores/:listId/items ---------------------------------------------------------------

// Runs the chore routes with a fake database that remembers the chores inserted.
async function withApi(run) {
  const inserted = [];
  const query = async (sql, params = []) => {
    if (/FROM user_sessions/i.test(sql)) return { rows: [ME], rowCount: 1 };
    // Access check: the list exists, I'm in the household, and it's assigned to me
    // (only the assigned roommate may add chores to a list).
    if (/AS "isMember"\s+FROM chore_lists/i.test(sql)) {
      const found = params[0] === LIST_ID;
      return { rows: found ? [{ isMember: true, assignedTo: ME.id }] : [], rowCount: found ? 1 : 0 };
    }
    if (/INSERT INTO chore_items/i.test(sql)) {
      const [listId, text, createdBy, dueAt] = params;
      inserted.push({ listId, text, createdBy, dueAt });
      const row = {
        id: String(inserted.length),
        text,
        isDone: false,
        doneBy: null,
        doneAt: null,
        createdAt: new Date('2026-11-19T12:00:00.000Z'),
        dueAt,
      };
      return { rows: [row], rowCount: 1 };
    }
    // The "new chore" notification looks the list up; an empty answer means nobody is notified.
    if (/FROM chore_lists WHERE id = \$1/i.test(sql)) return { rows: [], rowCount: 0 };
    throw new Error(`Unexpected query in test: ${sql}`);
  };
  const pool = { query, async connect() { return { query, release() {} }; } };

  const app = express();
  app.use(express.json());
  registerChoreRoutes(app, pool);
  const server = app.listen(0);
  await once(server, 'listening');
  const { port } = server.address();
  const addChore = async (body) => {
    const response = await fetch(`http://127.0.0.1:${port}/chores/${LIST_ID}/items`, {
      method: 'POST',
      headers: { Authorization: 'Bearer test-session', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };

  try {
    await run({ addChore, inserted });
  } finally {
    server.close();
    await once(server, 'close');
  }
}

const inOneHour = () => new Date(Date.now() + 60 * MINUTE);

test('adding a chore with a due time saves it and sends it back', async () => {
  await withApi(async ({ addChore, inserted }) => {
    const due = inOneHour();
    const response = await addChore({ text: 'Take out the trash', dueAt: due.toISOString() });

    assert.equal(response.status, 201);
    assert.equal(response.body.item.text, 'Take out the trash');
    assert.equal(response.body.item.dueAt, due.toISOString());
    assert.equal(response.body.item.createdAt, '2026-11-19T12:00:00.000Z');
    assert.equal(inserted.length, 1);
    assert.ok(inserted[0].dueAt instanceof Date);
    assert.equal(inserted[0].dueAt.toISOString(), due.toISOString());
  });
});

test('adding a chore without a due time still works, and dueAt comes back null', async () => {
  await withApi(async ({ addChore, inserted }) => {
    const withoutField = await addChore({ text: 'Sweep' });
    const withNull = await addChore({ text: 'Mop', dueAt: null });

    assert.equal(withoutField.status, 201);
    assert.equal(withoutField.body.item.dueAt, null);
    assert.equal(withNull.status, 201);
    assert.equal(withNull.body.item.dueAt, null);
    assert.deepEqual(inserted.map((row) => row.dueAt), [null, null]);
  });
});

test('a bad due time is refused with 400 and nothing is saved', async () => {
  await withApi(async ({ addChore, inserted }) => {
    const notADate = await addChore({ text: 'Dishes', dueAt: 'tomorrow' });
    const past = await addChore({ text: 'Dishes', dueAt: new Date(Date.now() - DAY).toISOString() });

    assert.equal(notADate.status, 400);
    assert.match(notADate.body.error, /dueAt must be a date and time/);
    assert.equal(past.status, 400);
    assert.equal(past.body.error, 'dueAt cannot be in the past.');
    assert.equal(inserted.length, 0);
  });
});

test('the chore text is still checked first', async () => {
  await withApi(async ({ addChore, inserted }) => {
    const response = await addChore({ text: '   ', dueAt: inOneHour().toISOString() });
    assert.equal(response.status, 400);
    assert.match(response.body.error, /text must be between 1 and 200 characters/);
    assert.equal(inserted.length, 0);
  });
});
