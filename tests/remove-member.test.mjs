// US-4-T-15: the household owner removes another member.
// Server tests run the real routes (backend/routes.ts) against a fake pg pool that keeps two
// households in memory; client tests run the real frontend API layers and helper. No database needed.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createRequire, register } from 'node:module';
import test from 'node:test';

// Some frontend imports leave off ".ts" (tsc allows that, plain Node doesn't); this adds it.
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

const require = createRequire(new URL('../backend/package.json', import.meta.url));
const express = require('express');
const { registerRoutes, tokenHash } = await import('../backend/routes.ts');
const httpApi = await import('../frontend/src/services/httpApi.ts');
const mockApi = await import('../frontend/src/services/mockApi.ts');
const { canRemoveMember } = await import('../frontend/src/utils/members.ts');

// ---- a fake database with two households --------------------------------------------------------

const BEACH = { id: '10000000-0000-4000-8000-000000000001', inviteCode: 'BEACH1' };
const HILL = { id: '20000000-0000-4000-8000-000000000002', inviteCode: 'HILL22' };
const people = {
  olivia: { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', username: 'olivia', token: 'olivia-session' }, // owns BEACH
  max: { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', username: 'max', token: 'max-session' }, // in BEACH
  sam: { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', username: 'sam', token: 'sam-session' }, // in BEACH
  hana: { id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', username: 'hana', token: 'hana-session' }, // owns HILL
  kai: { id: 'ffffffff-ffff-4fff-8fff-ffffffffffff', username: 'kai', token: 'kai-session' }, // in HILL
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function createDatabase() {
  const households = [BEACH, HILL];
  // household id -> [{ userId, role }]
  const members = new Map([
    [BEACH.id, [
      { userId: people.olivia.id, role: 'owner' },
      { userId: people.max.id, role: 'member' },
      { userId: people.sam.id, role: 'member' },
    ]],
    [HILL.id, [{ userId: people.hana.id, role: 'owner' }, { userId: people.kai.id, role: 'member' }]],
  ]);
  const byId = new Map(Object.values(people).map((p) => [p.id, p]));
  const sessions = new Map(Object.values(people).map((p) => [tokenHash(p.token), p]));
  const deletes = [];

  const query = async (sql, params = []) => {
    const text = sql.trim();
    if (/^(BEGIN|COMMIT|ROLLBACK)$/i.test(text)) return { rows: [], rowCount: 0 };
    if (/FROM user_sessions/i.test(text)) {
      const person = sessions.get(params[0]);
      return person ? { rows: [{ id: person.id, username: person.username }], rowCount: 1 } : { rows: [], rowCount: 0 };
    }
    // The household and the caller's role in it.
    if (/^SELECT h\.id, hm\.role\s+FROM households h\s+LEFT JOIN household_members hm/i.test(text)) {
      const house = households.find((h) => h.inviteCode === params[0]);
      if (!house) return { rows: [], rowCount: 0 };
      const mine = members.get(house.id).find((m) => m.userId === params[1]);
      return { rows: [{ id: house.id, role: mine ? mine.role : null }], rowCount: 1 };
    }
    if (/^DELETE FROM household_members/i.test(text)) {
      deletes.push(params);
      const [householdId, userId] = params;
      // Like Postgres: user_id is a uuid column, so anything else is an error, not "no rows".
      if (!UUID.test(String(userId))) {
        const error = new Error(`invalid input syntax for type uuid: "${userId}"`);
        error.code = '22P02';
        throw error;
      }
      // Follow the SQL: only rows in household $1 if it says so, and never the owner if it says so.
      const scoped = /household_id = \$1/.test(text);
      const keepOwner = /role <> 'owner'/.test(text);
      for (const [houseId, list] of members) {
        if (scoped && houseId !== householdId) continue;
        const index = list.findIndex((m) => m.userId === userId && (!keepOwner || m.role !== 'owner'));
        if (index !== -1) {
          list.splice(index, 1);
          return { rows: [{ user_id: userId }], rowCount: 1 };
        }
      }
      return { rows: [], rowCount: 0 };
    }
    // GET /conversations/:inviteCode/users and the membership check in front of it.
    if (/AS "exists"/.test(text)) {
      const house = households.find((h) => h.inviteCode === params[0]);
      return { rows: [{ exists: !!house, isMember: !!house && members.get(house.id).some((m) => m.userId === params[1]) }], rowCount: 1 };
    }
    if (/^SELECT u\.id, u\.display_name AS username, hm\.role/i.test(text)) {
      const house = households.find((h) => h.inviteCode === params[0]);
      if (!house) return { rows: [], rowCount: 0 };
      const rows = members.get(house.id).map((m) => ({ id: m.userId, username: byId.get(m.userId).username, role: m.role }));
      return { rows, rowCount: rows.length };
    }
    throw new Error(`Unexpected query in remove-member test: ${text}`);
  };
  const memberIds = (house) => members.get(house.id).map((m) => m.userId);
  const roleOf = (house, userId) => members.get(house.id).find((m) => m.userId === userId)?.role ?? null;
  return { pool: { query, async connect() { return { query, release() {} }; } }, memberIds, roleOf, deletes };
}

async function withApi(run) {
  const db = createDatabase();
  const app = express();
  app.use(express.json());
  registerRoutes(app, db.pool);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, token) => {
    const response = await fetch(base + path, { method, headers: token ? { Authorization: `Bearer ${token}` } : {} });
    const text = await response.text();
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = text; }
    return { status: response.status, body };
  };
  const remove = (inviteCode, userId, as) => call('DELETE', `/conversations/${inviteCode}/members/${userId}`, as?.token);
  try {
    await run({ ...db, call, remove });
  } finally {
    server.close();
    await once(server, 'close');
  }
}

const BEACH_AT_START = [people.olivia.id, people.max.id, people.sam.id];

// ---- server: criteria 1-5 ----------------------------------------------------------------------

test('US-4-T-15 the owner removes another member: 204 and they leave the member list', async () => {
  await withApi(async ({ remove, call, memberIds }) => {
    const response = await remove(BEACH.inviteCode, people.max.id, people.olivia);
    assert.equal(response.status, 204);
    assert.equal(response.body, null);
    assert.deepEqual(memberIds(BEACH), [people.olivia.id, people.sam.id]);

    const list = await call('GET', `/conversations/${BEACH.inviteCode}/users`, people.olivia.token);
    assert.equal(list.status, 200);
    assert.deepEqual(list.body.users.map((u) => u.username).sort(), ['olivia', 'sam']);
  });
});

test('US-4-T-15 a member who is not the owner gets 403 and nobody is removed', async () => {
  await withApi(async ({ remove, memberIds, deletes }) => {
    const response = await remove(BEACH.inviteCode, people.sam.id, people.max);
    assert.equal(response.status, 403);
    assert.deepEqual(response.body, { error: 'Only the owner can remove members.' });
    // Not even the owner can be removed by a member.
    const owner = await remove(BEACH.inviteCode, people.olivia.id, people.max);
    assert.equal(owner.status, 403);
    assert.deepEqual(memberIds(BEACH), BEACH_AT_START);
    assert.equal(deletes.length, 0);
  });
});

test('US-4-T-15 a person outside the household, even another owner, gets 403 and nobody is removed', async () => {
  await withApi(async ({ remove, memberIds, deletes }) => {
    const response = await remove(BEACH.inviteCode, people.max.id, people.hana);
    assert.equal(response.status, 403);
    assert.deepEqual(response.body, { error: 'Only the owner can remove members.' });
    assert.deepEqual(memberIds(BEACH), BEACH_AT_START);
    assert.equal(deletes.length, 0);
  });
});

test('US-4-T-15 the owner cannot remove themselves: 400 and they stay owner', async () => {
  await withApi(async ({ remove, memberIds, roleOf }) => {
    const response = await remove(BEACH.inviteCode, people.olivia.id, people.olivia);
    assert.equal(response.status, 400);
    assert.deepEqual(response.body, { error: 'Use Leave household to leave your own household.' });
    // The same id in capitals is still the owner's own id.
    const upper = await remove(BEACH.inviteCode, people.olivia.id.toUpperCase(), people.olivia);
    assert.equal(upper.status, 400);
    assert.deepEqual(memberIds(BEACH), BEACH_AT_START);
    assert.equal(roleOf(BEACH, people.olivia.id), 'owner');
  });
});

test('US-4-T-15 an unknown household gets 404 "Conversation not found."', async () => {
  await withApi(async ({ remove, memberIds }) => {
    const response = await remove('NOPE99', people.max.id, people.olivia);
    assert.equal(response.status, 404);
    assert.deepEqual(response.body, { error: 'Conversation not found.' });
    assert.deepEqual(memberIds(BEACH), BEACH_AT_START);
  });
});

test('US-4-T-15 someone not in this household, or a bad id, gets 404 "Member not found." and nobody is removed', async () => {
  await withApi(async ({ remove, memberIds }) => {
    // Kai and Hana belong to a different household; Olivia's request must not reach them.
    const otherHouse = await remove(BEACH.inviteCode, people.kai.id, people.olivia);
    assert.equal(otherHouse.status, 404);
    assert.deepEqual(otherHouse.body, { error: 'Member not found.' });
    const otherOwner = await remove(BEACH.inviteCode, people.hana.id, people.olivia);
    assert.equal(otherOwner.status, 404);
    assert.deepEqual(memberIds(HILL), [people.hana.id, people.kai.id]);

    const unknown = await remove(BEACH.inviteCode, 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', people.olivia);
    assert.equal(unknown.status, 404);
    assert.deepEqual(unknown.body, { error: 'Member not found.' });

    const notAnId = await remove(BEACH.inviteCode, 'max', people.olivia);
    assert.equal(notAnId.status, 404);
    assert.deepEqual(notAnId.body, { error: 'Member not found.' });

    assert.deepEqual(memberIds(BEACH), BEACH_AT_START);
  });
});

test('US-4-T-15 removing someone twice: the second time is 404, the first still counted', async () => {
  await withApi(async ({ remove, memberIds }) => {
    assert.equal((await remove(BEACH.inviteCode, people.sam.id, people.olivia)).status, 204);
    const again = await remove(BEACH.inviteCode, people.sam.id, people.olivia);
    assert.equal(again.status, 404);
    assert.deepEqual(again.body, { error: 'Member not found.' });
    assert.deepEqual(memberIds(BEACH), [people.olivia.id, people.max.id]);
  });
});

test('US-4-T-15 without a valid session the request gets 401 and nobody is removed', async () => {
  await withApi(async ({ remove, memberIds }) => {
    assert.equal((await remove(BEACH.inviteCode, people.max.id, null)).status, 401);
    assert.equal((await remove(BEACH.inviteCode, people.max.id, { token: 'not-a-session' })).status, 401);
    assert.deepEqual(memberIds(BEACH), BEACH_AT_START);
  });
});

test('US-4-T-15 leaving the household (the same path without an id) still works as before', async () => {
  await withApi(async ({ call, memberIds }) => {
    const response = await call('DELETE', `/conversations/${BEACH.inviteCode}/members`, people.max.token);
    assert.equal(response.status, 204);
    assert.deepEqual(memberIds(BEACH), [people.olivia.id, people.sam.id]);
  });
});

// ---- real API client: criterion 6 --------------------------------------------------------------

async function withFakeFetch(answer, run) {
  const realFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, init) => {
    requests.push({ url: String(url), init });
    return answer();
  };
  try {
    await run(requests);
  } finally {
    globalThis.fetch = realFetch;
  }
}

test('US-4-T-15 removeMember sends DELETE /conversations/<code>/members/<id> with the session token', async () => {
  await withFakeFetch(() => new Response(null, { status: 204 }), async (requests) => {
    await httpApi.removeMember('session-token', 'BEACH1', people.max.id);
    assert.equal(requests.length, 1);
    assert.ok(requests[0].url.endsWith(`/conversations/BEACH1/members/${people.max.id}`), requests[0].url);
    assert.equal(requests[0].init.method, 'DELETE');
    assert.equal(requests[0].init.headers.Authorization, 'Bearer session-token');
  });
});

test('US-4-T-15 removeMember turns 403, 404 and 400 into app errors with the server message', async () => {
  const cases = [
    [403, 'Only the owner can remove members.', 'NOT_A_MEMBER'],
    [404, 'Member not found.', 'CONVERSATION_NOT_FOUND'],
    [404, 'Conversation not found.', 'CONVERSATION_NOT_FOUND'],
    [400, 'Use Leave household to leave your own household.', 'INVALID_INPUT'],
  ];
  for (const [status, error, code] of cases) {
    await withFakeFetch(() => Response.json({ error }, { status }), async () => {
      await assert.rejects(httpApi.removeMember('t', 'BEACH1', people.max.id), { code, message: error });
    });
  }
});

// ---- fake-data API: criterion 7 ----------------------------------------------------------------

let run = 0;
async function mockHousehold() {
  const tag = `${Date.now().toString(36)}${run++}`;
  const owner = await mockApi.signUp(`olivia${tag}`, 'password-123');
  const roommate = await mockApi.signUp(`max${tag}`, 'password-123');
  const another = await mockApi.signUp(`sam${tag}`, 'password-123');
  const elsewhere = await mockApi.signUp(`hana${tag}`, 'password-123');
  const code = await mockApi.createConversation(owner.token);
  await mockApi.joinConversation(roommate.token, code);
  await mockApi.joinConversation(another.token, code);
  const otherCode = await mockApi.createConversation(elsewhere.token);
  return { owner, roommate, another, elsewhere, code, otherCode };
}
const names = async (session, code) => (await mockApi.getMembers(session.token, code)).map((m) => m.username).sort();

test('US-4-T-15 fake data: the owner removes another member', async () => {
  const h = await mockHousehold();
  await mockApi.removeMember(h.owner.token, h.code, h.roommate.user.id);
  assert.deepEqual(await names(h.owner, h.code), [h.another.user.username, h.owner.user.username].sort());
});

test('US-4-T-15 fake data: non-owners and outsiders get the 403 error and nobody is removed', async () => {
  const h = await mockHousehold();
  const before = await names(h.owner, h.code);
  await assert.rejects(mockApi.removeMember(h.roommate.token, h.code, h.another.user.id),
    { code: 'NOT_A_MEMBER', message: 'Only the owner can remove members.' });
  await assert.rejects(mockApi.removeMember(h.elsewhere.token, h.code, h.roommate.user.id),
    { code: 'NOT_A_MEMBER', message: 'Only the owner can remove members.' });
  assert.deepEqual(await names(h.owner, h.code), before);
});

test('US-4-T-15 fake data: the owner cannot remove themselves', async () => {
  const h = await mockHousehold();
  await assert.rejects(mockApi.removeMember(h.owner.token, h.code, h.owner.user.id),
    { code: 'INVALID_INPUT', message: 'Use Leave household to leave your own household.' });
  const members = await mockApi.getMembers(h.owner.token, h.code);
  assert.equal(members.find((m) => m.role === 'owner').username, h.owner.user.username);
  assert.equal(members.length, 3);
});

test('US-4-T-15 fake data: unknown household and non-members get the 404 errors', async () => {
  const h = await mockHousehold();
  const before = await names(h.owner, h.code);
  await assert.rejects(mockApi.removeMember(h.owner.token, 'NOPE99', h.roommate.user.id),
    { code: 'CONVERSATION_NOT_FOUND', message: 'Conversation not found.' });
  await assert.rejects(mockApi.removeMember(h.owner.token, h.code, h.elsewhere.user.id),
    { code: 'CONVERSATION_NOT_FOUND', message: 'Member not found.' });
  await assert.rejects(mockApi.removeMember(h.owner.token, h.code, 'nobody'),
    { code: 'CONVERSATION_NOT_FOUND', message: 'Member not found.' });
  assert.deepEqual(await names(h.owner, h.code), before);
  assert.deepEqual(await names(h.elsewhere, h.otherCode), [h.elsewhere.user.username]);
});

// ---- who sees a Remove button: criterion 8 -------------------------------------------------------

const list = [
  { id: 'id-olivia', username: 'Olivia', role: 'owner' },
  { id: 'id-max', username: 'max', role: 'member' },
  { username: 'old-server-sam', role: 'member' }, // a server that doesn't send ids
];

test('US-4-T-15 the owner gets a Remove button on every other member who has an id', () => {
  assert.equal(canRemoveMember(list, 'olivia', list[1]), true); // name compared ignoring case
  assert.equal(canRemoveMember(list, 'Olivia', list[1]), true);
});

test('US-4-T-15 never a Remove button on the owner\'s own row or on a member without an id', () => {
  assert.equal(canRemoveMember(list, 'olivia', list[0]), false);
  assert.equal(canRemoveMember(list, 'olivia', list[2]), false);
  assert.equal(canRemoveMember(list, 'olivia', { ...list[1], id: '' }), false);
});

test('US-4-T-15 a non-owner sees no Remove buttons at all', () => {
  for (const member of list) {
    assert.equal(canRemoveMember(list, 'max', member), false);
    assert.equal(canRemoveMember(list, 'stranger', member), false);
  }
});
