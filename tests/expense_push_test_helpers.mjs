// Test helpers for the expense push notification tests (US-4-T-17).
// Runs the real backend routes against a fake pg pool and a fake Expo push service,
// so no database or network is needed.
import { once } from 'node:events';
import { createRequire, register } from 'node:module';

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

const { registerRoutes } = await import('../backend/routes.ts');
export const { notifyExpenseAdded } = await import('../backend/notifications.ts');

const require = createRequire(new URL('../backend/package.json', import.meta.url));
const express = require('express');

export const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';
export const INVITE_CODE = 'BEACH1';
export const HOUSEHOLD_ID = '00000000-0000-4000-8000-000000000001';
export const EXPENSE_ID = '55555555-5555-4555-8555-555555555555';
export const FIXED_DATE = new Date('2026-11-30T12:00:00.000Z');

export const users = {
  alice: { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', username: 'alice' },
  bob: { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', username: 'bob' },
  cara: { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', username: 'cara' },
  // Not in the household (for example, left after being added to a split).
  otto: { id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', username: 'otto' },
};
const householdMembers = [users.alice.id, users.bob.id, users.cara.id];

export const tokenFor = (user) => `ExponentPushToken[${user.username}1]`;

// The fake database answers the notification query by applying only the filters the real
// SQL actually contains, so removing a filter from the query makes the matching test fail.
function answerShareQuery(sql, [expenseId, payerId], expense, splits) {
  if (!expense || expense.id !== expenseId) return [];
  let rows = splits.filter((s) => s.expenseId === expenseId);
  if (/es\.user_id\s*<>\s*\$2/.test(sql)) rows = rows.filter((s) => s.userId !== payerId);
  if (/es\.amount_cents\s*>\s*0/.test(sql)) rows = rows.filter((s) => s.amountCents > 0);
  if (/NOT\s+es\.is_paid/i.test(sql)) rows = rows.filter((s) => !s.isPaid);
  if (/JOIN household_members hm ON hm\.household_id = e\.household_id AND hm\.user_id = es\.user_id/i.test(sql)) {
    rows = rows.filter((s) => householdMembers.includes(s.userId));
  }
  return rows.map((s) => ({
    userId: s.userId, shareCents: s.amountCents, title: expense.title, totalCents: expense.amountCents,
  }));
}

// scenario:
//   signedIn:        user making the request (default alice)
//   tokens:          stored push tokens [{ token, userId }] (default: one phone per user)
//   expense, splits: an expense already in the database, for calling notifyExpenseAdded directly
//   expo:            async (messages) => Response, the fake Expo push service
//   failShareLookup: make the notification's database lookup throw
export async function withExpenseApi(run, scenario = {}) {
  const {
    signedIn = users.alice,
    tokens = Object.values(users).map((u) => ({ token: tokenFor(u), userId: u.id })),
    expo = async (messages) => Response.json({ data: messages.map(() => ({ status: 'ok' })) }),
    failShareLookup = false,
  } = scenario;
  let expense = scenario.expense ?? null;
  const splits = (scenario.splits ?? []).map((s) => ({ ...s }));
  const queries = [];
  const expoMessages = [];

  const query = async (sql, params = []) => {
    queries.push([sql, params]);
    if (/FROM user_sessions/i.test(sql)) return { rows: [signedIn], rowCount: 1 };
    if (/^\s*(BEGIN|COMMIT|ROLLBACK)\s*$/i.test(sql)) return { rows: [], rowCount: 0 };
    if (/SELECT h\.id\s+FROM households h/i.test(sql)) {
      const ok = params[0] === INVITE_CODE && householdMembers.includes(params[1]);
      return { rows: ok ? [{ id: HOUSEHOLD_ID }] : [], rowCount: ok ? 1 : 0 };
    }
    if (/INSERT INTO expenses/i.test(sql)) {
      expense = { id: EXPENSE_ID, householdId: params[0], paidBy: params[1], title: params[2], amountCents: params[3] };
      return { rows: [{ id: EXPENSE_ID, createdAt: FIXED_DATE }], rowCount: 1 };
    }
    if (/INSERT INTO expense_splits/i.test(sql)) {
      const [expenseId, userId, amountCents, isPaid] = params;
      splits.push({ expenseId, userId, amountCents, isPaid });
      return { rows: [], rowCount: 1 };
    }
    if (/FROM expense_splits es/i.test(sql)) {
      if (failShareLookup) throw new Error('database is down');
      const rows = answerShareQuery(sql, params, expense, splits);
      return { rows, rowCount: rows.length };
    }
    if (/SELECT token FROM push_tokens/i.test(sql)) {
      const rows = tokens.filter((r) => params[0].includes(r.userId)).map(({ token }) => ({ token }));
      return { rows, rowCount: rows.length };
    }
    throw new Error(`Unexpected query in test: ${sql}`);
  };
  const pool = { query, async connect() { return { query, release() {} }; } };

  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url) === EXPO_PUSH_URL) {
      const messages = JSON.parse(init.body);
      expoMessages.push(...messages);
      return expo(messages);
    }
    return realFetch(url, init);
  };
  const realError = console.error;
  console.error = () => {};

  const app = express();
  app.use(express.json());
  registerRoutes(app, pool);
  const server = app.listen(0);
  await once(server, 'listening');
  const { port } = server.address();

  const api = {
    pool,
    queries,
    expoMessages,
    // Recipients' tokens, sorted.
    recipients: () => expoMessages.map((m) => m.to).sort(),
    async addExpense(body, inviteCode = INVITE_CODE) {
      const response = await realFetch(`http://127.0.0.1:${port}/conversations/${inviteCode}/expenses`, {
        method: 'POST',
        headers: { Authorization: 'Bearer test-session', 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      return { status: response.status, body: await response.json() };
    },
    // Notifications go out after the response, so wait until activity stops.
    async settle() {
      let seen = -1;
      while (seen !== queries.length + expoMessages.length) {
        seen = queries.length + expoMessages.length;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    },
    notifyShareQueries: () => queries.filter(([sql]) => /FROM expense_splits es/i.test(sql)),
  };

  try {
    await run(api);
  } finally {
    globalThis.fetch = realFetch;
    console.error = realError;
    server.close();
    await once(server, 'close');
  }
}
