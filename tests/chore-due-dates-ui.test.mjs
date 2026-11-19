// Chore due dates in the app: the time labels under each chore, the due-time checks, and the
// real and fake API layers sending and reading dueAt. Runs the real frontend code; no server needed.
import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';

// Labels like "today" depend on the time zone; pin one so the tests mean the same everywhere.
process.env.TZ = 'America/Los_Angeles';

// The frontend's imports leave off ".ts" (tsc allows that, plain Node doesn't); this adds it.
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

const {
  choreTimes,
  defaultDueDate,
  dueAtProblem,
  fromDateTimeLocalValue,
  isOverdue,
  toDateTimeLocalValue,
  whenLabel,
} = await import('../frontend/src/utils/chores.ts');
const mock = await import('../frontend/src/services/mockApi.ts');
const http = await import('../frontend/src/services/httpApi.ts');

const EN = 'en-US';
// Thursday Nov 19, 2026, 3:04 PM in California.
const NOW = new Date('2026-11-19T15:04:00-08:00');
const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
// Times in California, written plainly.
const local = (text) => new Date(`${text}-08:00`).toISOString();

const item = (overrides = {}) => ({
  id: '1',
  text: 'Take out the trash',
  isDone: false,
  doneBy: null,
  doneAt: null,
  createdAt: local('2026-11-19T15:04:00'),
  dueAt: null,
  ...overrides,
});

// ---- whenLabel --------------------------------------------------------------------------------

test('whenLabel says today, tomorrow and yesterday by calendar day, not by 24 hours', () => {
  assert.equal(whenLabel(local('2026-11-19T18:00:00'), NOW, EN), 'today 6:00 PM');
  assert.equal(whenLabel(local('2026-11-19T00:05:00'), NOW, EN), 'today 12:05 AM');
  assert.equal(whenLabel(local('2026-11-19T23:59:00'), NOW, EN), 'today 11:59 PM');
  // Only 9 hours away, but it's after midnight: tomorrow.
  assert.equal(whenLabel(local('2026-11-20T00:30:00'), NOW, EN), 'tomorrow 12:30 AM');
  assert.equal(whenLabel(local('2026-11-20T09:00:00'), NOW, EN), 'tomorrow 9:00 AM');
  assert.equal(whenLabel(local('2026-11-18T18:00:00'), NOW, EN), 'yesterday 6:00 PM');
});

test('whenLabel uses the weekday for the rest of the coming week, then the date', () => {
  assert.equal(whenLabel(local('2026-11-21T18:00:00'), NOW, EN), 'Sat 6:00 PM');
  assert.equal(whenLabel(local('2026-11-25T18:00:00'), NOW, EN), 'Wed 6:00 PM');
  // A week out would be "Thu" again, which is confusing: use the date.
  assert.equal(whenLabel(local('2026-11-26T18:00:00'), NOW, EN), 'Nov 26, 6:00 PM');
  // Further in the past than yesterday: always the date.
  assert.equal(whenLabel(local('2026-11-16T18:00:00'), NOW, EN), 'Nov 16, 6:00 PM');
});

test('whenLabel adds the year only when it is not this year', () => {
  assert.equal(whenLabel(local('2026-12-31T18:00:00'), NOW, EN), 'Dec 31, 6:00 PM');
  assert.equal(whenLabel(local('2027-01-05T10:00:00'), NOW, EN), 'Jan 5, 2027, 10:00 AM');
});

test('whenLabel counts calendar days correctly across a daylight saving change', () => {
  // Clocks go back at 2 AM on Nov 1, 2026, so Nov 1 is 25 hours long.
  const fallDay = new Date('2026-11-01T00:30:00-07:00');
  assert.equal(whenLabel(new Date('2026-11-02T00:30:00-08:00').toISOString(), fallDay, EN), 'tomorrow 12:30 AM');
  assert.equal(whenLabel(new Date('2026-11-01T23:30:00-08:00').toISOString(), fallDay, EN), 'today 11:30 PM');
  // Clocks go forward at 2 AM on Mar 14, 2027, so Mar 14 is only 23 hours long.
  const springDay = new Date('2027-03-14T00:30:00-08:00');
  assert.equal(whenLabel(new Date('2027-03-15T00:30:00-07:00').toISOString(), springDay, EN), 'tomorrow 12:30 AM');
  assert.equal(whenLabel(new Date('2027-03-14T23:30:00-07:00').toISOString(), springDay, EN), 'today 11:30 PM');
});

// ---- choreTimes and isOverdue -----------------------------------------------------------------

test('a chore with no due time only shows when it was added', () => {
  assert.deepEqual(choreTimes(item(), 'sam', NOW, EN), { due: null, other: 'Added today 3:04 PM' });
});

test('a chore with a due time shows it, plus when it was added', () => {
  const times = choreTimes(item({ dueAt: local('2026-11-20T09:00:00') }), 'sam', NOW, EN);
  assert.deepEqual(times, {
    due: { text: 'Due tomorrow 9:00 AM', overdue: false },
    other: 'Added today 3:04 PM',
  });
});

test('once the due time passes, an open chore is overdue', () => {
  const late = item({ createdAt: local('2026-11-17T10:00:00'), dueAt: local('2026-11-18T18:00:00') });
  assert.equal(isOverdue(late, NOW), true);
  assert.deepEqual(choreTimes(late, 'sam', NOW, EN), {
    due: { text: 'Overdue: was due yesterday 6:00 PM', overdue: true },
    other: 'Added Nov 17, 10:00 AM',
  });
  // One minute before it's due: not yet.
  const dueSoon = item({ dueAt: new Date(NOW.getTime() + MINUTE).toISOString() });
  assert.equal(isOverdue(dueSoon, NOW), false);
});

test('a done chore is never overdue and shows who did it and when, not the due time', () => {
  const done = item({
    isDone: true,
    doneBy: 'Sam',
    doneAt: local('2026-11-19T14:10:00'),
    dueAt: local('2026-11-18T18:00:00'), // was late, but it's done now
  });
  assert.equal(isOverdue(done, NOW), false);
  assert.deepEqual(choreTimes(done, 'sam', NOW, EN), { due: null, other: 'Done by you today 2:10 PM' });
  assert.deepEqual(choreTimes(done, 'alex', NOW, EN), { due: null, other: 'Done by Sam today 2:10 PM' });
});

// ---- dueAtProblem and defaultDueDate ----------------------------------------------------------

test('dueAtProblem matches the server: a few minutes of grace, at most a year ahead', () => {
  const at = (offset) => new Date(NOW.getTime() + offset);
  assert.equal(dueAtProblem(at(DAY), NOW), null);
  assert.equal(dueAtProblem(at(-5 * MINUTE), NOW), null);
  assert.equal(dueAtProblem(at(-6 * MINUTE), NOW), 'That time has already passed. Pick a later one.');
  assert.equal(dueAtProblem(at(366 * DAY), NOW), null);
  assert.equal(dueAtProblem(at(366 * DAY + MINUTE), NOW), 'Pick a time within the next year.');
  assert.equal(dueAtProblem(new Date('nonsense'), NOW), 'Pick a due date and time.');
});

test('the picker starts at the next whole hour', () => {
  assert.equal(defaultDueDate(NOW).toISOString(), local('2026-11-19T16:00:00'));
  // Late at night it rolls over to tomorrow.
  assert.equal(defaultDueDate(new Date(local('2026-11-19T23:30:00'))).toISOString(), local('2026-11-20T00:00:00'));
  // Exactly on the hour still moves ahead, so the start is never "now".
  assert.equal(defaultDueDate(new Date(local('2026-11-19T15:00:00'))).toISOString(), local('2026-11-19T16:00:00'));
});

// ---- the web preview's date box ---------------------------------------------------------------

test('the web date box text converts to and from local times', () => {
  const date = new Date(local('2026-11-21T18:05:00'));
  assert.equal(toDateTimeLocalValue(date), '2026-11-21T18:05');
  assert.equal(fromDateTimeLocalValue('2026-11-21T18:05').toISOString(), date.toISOString());
  assert.equal(toDateTimeLocalValue(new Date(local('2027-01-02T03:04:00'))), '2027-01-02T03:04');
});

test('the web date box ignores empty, half-typed and impossible dates', () => {
  assert.equal(fromDateTimeLocalValue(''), null);
  assert.equal(fromDateTimeLocalValue('2026-11-21'), null);
  assert.equal(fromDateTimeLocalValue('2027-02-30T10:00'), null);
});

// ---- the API layers ---------------------------------------------------------------------------

test('fake-data mode: a chore can be added with or without a due time', async () => {
  const run = Date.now().toString(36);
  const { token } = await mock.signUp(`due-${run}`, 'password123');
  const code = await mock.createConversation(token);
  const list = await mock.createChoreList(token, code, {});

  const due = new Date(Date.now() + DAY);
  const withDue = await mock.createChoreItem(token, list.id, 'Trash', due);
  const without = await mock.createChoreItem(token, list.id, 'Sweep');
  assert.equal(withDue.dueAt, due.toISOString());
  assert.equal(without.dueAt, null);
  assert.ok(!Number.isNaN(Date.parse(withDue.createdAt)));

  const [saved] = await mock.getChoreLists(token, code);
  assert.deepEqual(saved.items.map((i) => i.dueAt), [due.toISOString(), null]);
});

test('fake-data mode: a due time in the past is refused like the server does', async () => {
  const run = Date.now().toString(36);
  const { token } = await mock.signUp(`past-${run}`, 'password123');
  const code = await mock.createConversation(token);
  const list = await mock.createChoreList(token, code, {});

  await assert.rejects(
    mock.createChoreItem(token, list.id, 'Trash', new Date(Date.now() - DAY)),
    { code: 'INVALID_INPUT', message: 'That time has already passed. Pick a later one.' },
  );
  const [saved] = await mock.getChoreLists(token, code);
  assert.equal(saved.items.length, 0);
});

test('real server: dueAt is sent only when there is one', async () => {
  const realFetch = globalThis.fetch;
  const sent = [];
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    sent.push(body);
    return Response.json({
      item: { id: '7', text: body.text, isDone: false, createdAt: '2026-11-19T23:04:00.000Z', dueAt: body.dueAt ?? null },
    }, { status: 201 });
  };
  try {
    const due = new Date(Date.now() + DAY);
    const withDue = await http.createChoreItem('token', 'list-1', '  Trash  ', due);
    const without = await http.createChoreItem('token', 'list-1', 'Sweep');
    assert.deepEqual(sent, [{ text: 'Trash', dueAt: due.toISOString() }, { text: 'Sweep' }]);
    assert.equal(withDue.dueAt, due.toISOString());
    assert.equal(without.dueAt, null);

    // A past time never reaches the server.
    await assert.rejects(http.createChoreItem('token', 'list-1', 'Late', new Date(Date.now() - DAY)), { code: 'INVALID_INPUT' });
    assert.equal(sent.length, 2);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('real server: chores from a server without due times read as having none', () => {
  const old = http.parseChoreItem({ id: '1', text: 'Sweep', isDone: false, createdAt: '2026-11-19T23:04:00.000Z' });
  assert.equal(old.dueAt, null);
  assert.equal(http.parseChoreItem({ id: '2', text: 'x', dueAt: 'garbage' }).dueAt, null);
  assert.equal(http.parseChoreItem({ id: '3', text: 'x', dueAt: '2026-11-21T02:00:00.000Z' }).dueAt, '2026-11-21T02:00:00.000Z');
});
