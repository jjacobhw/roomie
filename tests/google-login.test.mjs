// US-4-T-10: sign in with Google.
// Server tests run the real route (backend/routes.ts) and the real token check (backend/firebaseAuth.ts)
// against a fake pg pool. Tokens are signed here with a throwaway key, and Google's public key list is
// served from a stubbed fetch, so no network, Firebase project or database is needed.
// Client tests run the real frontend API layers.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createRequire, register } from 'node:module';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

// The backend and frontend imports leave off ".ts" (tsc allows that, plain Node doesn't); this adds it.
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

const PROJECT_ID = 'roomie-test';
process.env.FIREBASE_PROJECT_ID = PROJECT_ID;

const require = createRequire(new URL('../backend/package.json', import.meta.url));
const express = require('express');
const { SignJWT, exportJWK, generateKeyPair } = await import(pathToFileURL(require.resolve('jose')).href);
const { registerRoutes, tokenHash } = await import('../backend/routes.ts');
const httpApi = await import('../frontend/src/services/httpApi.ts');
const mockApi = await import('../frontend/src/services/mockApi.ts');

// ---- signing tokens like Firebase does ---------------------------------------------------------

const JWKS_URL = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
const { publicKey, privateKey } = await generateKeyPair('RS256');
const { privateKey: strangerKey } = await generateKeyPair('RS256');
const publicJwk = { ...(await exportJWK(publicKey)), kid: 'test-key', alg: 'RS256', use: 'sig' };

// Google's key list comes from the stub; everything else (the test's own requests) goes through.
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  if (String(url) === JWKS_URL) return Response.json({ keys: [publicJwk] });
  return realFetch(url, options);
};

async function firebaseToken(claims = {}, { key = privateKey, audience = PROJECT_ID, expires = '1h' } = {}) {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
    .setIssuer(`https://securetoken.google.com/${PROJECT_ID}`)
    .setAudience(audience)
    .setSubject(claims.sub ?? 'google-uid-1')
    .setIssuedAt()
    .setExpirationTime(expires)
    .sign(key);
}

// ---- a fake database ---------------------------------------------------------------------------

// existingNames: display names already taken.  everyNameTaken: every insert hits the unique name rule.
function createDatabase({ existingNames = [], everyNameTaken = false } = {}) {
  const users = existingNames.map((name, i) => ({
    id: `00000000-0000-4000-8000-00000000000${i}`, firebaseUid: null, username: name, avatarUrl: null,
  }));
  const sessions = new Map(); // token hash -> user id
  const state = { users, sessions, inserts: 0 };

  const nameTaken = (name) => users.some((u) => u.username.toLowerCase() === name.toLowerCase());
  const publicUser = (u) => ({ id: u.id, username: u.username });

  const query = async (sql, params = []) => {
    const text = sql.trim();
    if (/^DELETE FROM user_sessions/i.test(text)) {
      sessions.delete(params[0]);
      return { rows: [], rowCount: 1 };
    }
    if (/^SELECT[\s\S]*FROM user_sessions/i.test(text)) {
      const user = users.find((u) => u.id === sessions.get(params[0]));
      return user ? { rows: [publicUser(user)], rowCount: 1 } : { rows: [], rowCount: 0 };
    }
    if (/^SELECT id, display_name AS username FROM users WHERE firebase_uid/i.test(text)) {
      const user = users.find((u) => u.firebaseUid === params[0]);
      return user ? { rows: [publicUser(user)], rowCount: 1 } : { rows: [], rowCount: 0 };
    }
    if (/^INSERT INTO users \(firebase_uid, display_name, avatar_url\)/i.test(text)) {
      state.inserts += 1;
      const [firebaseUid, username, avatarUrl] = params;
      if (everyNameTaken || nameTaken(username)) throw Object.assign(new Error('duplicate'), { code: '23505' });
      const user = { id: `11111111-1111-4111-8111-${String(users.length).padStart(12, '0')}`, firebaseUid, username, avatarUrl };
      users.push(user);
      return { rows: [publicUser(user)], rowCount: 1 };
    }
    if (/^INSERT INTO user_sessions/i.test(text)) {
      sessions.set(params[1], params[0]);
      return { rows: [], rowCount: 1 };
    }
    throw new Error(`Unexpected query in test: ${sql}`);
  };
  return { state, pool: { query, async connect() { return { query, release() {} }; } } };
}

async function withServer(scenario, run) {
  const database = createDatabase(scenario);
  const app = express();
  app.use(express.json());
  registerRoutes(app, database.pool);
  const server = app.listen(0);
  await once(server, 'listening');
  const { port } = server.address();
  const send = async (path, { method = 'GET', body, token } = {}) => {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const response = await realFetch(`http://127.0.0.1:${port}${path}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };
  const google = (idToken) => send('/sessions/google', { method: 'POST', body: { idToken } });
  try {
    await run({ ...database, send, google });
  } finally {
    server.close();
    await once(server, 'close');
  }
}

// ---- server: POST /sessions/google -------------------------------------------------------------

test('US-4-T-10 a valid token for a new Google user creates one account and returns a working session', async () => {
  await withServer({}, async ({ state, google, send }) => {
    const idToken = await firebaseToken({ sub: 'google-uid-1', name: 'Alex Kim', picture: 'https://example.com/a.png' });
    const { status, body } = await google(idToken);

    assert.equal(status, 200);
    assert.equal(body.user.username, 'Alex Kim');
    assert.equal(typeof body.user.id, 'string');
    assert.equal(typeof body.token, 'string');
    assert.equal(state.users.length, 1);
    assert.equal(state.users[0].firebaseUid, 'google-uid-1');
    assert.equal(state.users[0].avatarUrl, 'https://example.com/a.png');

    // The token works on a route behind the `authenticated` middleware, and stops working after sign out.
    assert.equal((await send('/sessions', { method: 'DELETE', token: body.token })).status, 204);
    assert.equal((await send('/sessions', { method: 'DELETE', token: body.token })).status, 401);
  });
});

test('US-4-T-10 the session token is stored as a hash, like password sign in', async () => {
  await withServer({}, async ({ state, google }) => {
    const { body } = await google(await firebaseToken({ name: 'Alex Kim' }));
    assert.ok(state.sessions.has(tokenHash(body.token)));
  });
});

test('US-4-T-10 signing in again with the same Google account returns the same user and creates no second account', async () => {
  await withServer({}, async ({ state, google }) => {
    const first = await google(await firebaseToken({ sub: 'google-uid-1', name: 'Alex Kim' }));
    const second = await google(await firebaseToken({ sub: 'google-uid-1', name: 'Alex Kim' }));

    assert.equal(second.status, 200);
    assert.deepEqual(second.body.user, first.body.user);
    assert.notEqual(second.body.token, first.body.token);
    assert.equal(state.users.length, 1);
  });
});

test('US-4-T-10 a missing, empty or non-string idToken gets 400 "idToken must be a string."', async () => {
  await withServer({}, async ({ state, send }) => {
    for (const body of [{}, { idToken: '' }, { idToken: 42 }, { idToken: null }]) {
      const result = await send('/sessions/google', { method: 'POST', body });
      assert.equal(result.status, 400, JSON.stringify(body));
      assert.deepEqual(result.body, { error: 'idToken must be a string.' });
    }
    assert.equal(state.users.length, 0);
  });
});

test('US-4-T-10 a token that fails verification gets 401 "Google sign-in could not be verified." and creates no account', async () => {
  await withServer({}, async ({ state, google }) => {
    const bad = {
      'not a token': 'garbage',
      'signed with another key': await firebaseToken({ name: 'Eve' }, { key: strangerKey }),
      'wrong audience': await firebaseToken({ name: 'Eve' }, { audience: 'some-other-project' }),
      expired: await firebaseToken({ name: 'Eve' }, { expires: Math.floor(Date.now() / 1000) - 3600 }),
    };
    for (const [label, idToken] of Object.entries(bad)) {
      const result = await google(idToken);
      assert.equal(result.status, 401, label);
      assert.deepEqual(result.body, { error: 'Google sign-in could not be verified.' }, label);
    }
    assert.equal(state.users.length, 0);
    assert.equal(state.sessions.size, 0);
  });
});

test('US-4-T-10 a Google name that is already taken gets a 4-digit suffix', async () => {
  await withServer({ existingNames: ['Alex Kim'] }, async ({ state, google }) => {
    const { status, body } = await google(await firebaseToken({ sub: 'google-uid-2', name: 'alex kim' }));

    assert.equal(status, 200);
    assert.match(body.user.username, /^alex kim\d{4}$/);
    assert.equal(state.users.length, 2);
  });
});

test('US-4-T-10 with no Google name the account is named after the email, cut to 44 characters', async () => {
  await withServer({}, async ({ google }) => {
    const fromEmail = await google(await firebaseToken({ sub: 'uid-a', email: 'sam.lee@gmail.com' }));
    assert.equal(fromEmail.body.user.username, 'sam.lee');

    const long = await google(await firebaseToken({ sub: 'uid-b', name: 'x'.repeat(80) }));
    assert.equal(long.body.user.username, 'x'.repeat(44));
  });
});

test('US-4-T-10 when no free username is found in 5 tries the server answers 409 and creates no account', async () => {
  await withServer({ everyNameTaken: true }, async ({ state, google }) => {
    const { status, body } = await google(await firebaseToken({ name: 'Alex Kim' }));

    assert.equal(status, 409);
    assert.deepEqual(body, { error: 'Could not pick a username for this account.' });
    assert.equal(state.inserts, 5);
    assert.equal(state.users.length, 0);
    assert.equal(state.sessions.size, 0);
  });
});

// ---- client: real API (frontend/src/services/httpApi.ts) ---------------------------------------

test('US-4-T-10 the HTTP client posts the idToken to /sessions/google and returns the session', async () => {
  const original = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url: String(url), options });
    return Response.json({ user: { id: 'user-id', username: 'Alex Kim' }, token: 'session-token' });
  };
  try {
    const session = await httpApi.signInWithGoogle('firebase-id-token');

    assert.equal(session.token, 'session-token');
    assert.equal(session.user.username, 'Alex Kim');
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, '/sessions/google');
    assert.equal(requests[0].options.method, 'POST');
    assert.deepEqual(JSON.parse(requests[0].options.body), { idToken: 'firebase-id-token' });
  } finally {
    globalThis.fetch = original;
  }
});

test('US-4-T-10 the HTTP client turns a failed Google sign in into an error with the server message', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ error: 'Google sign-in could not be verified.' }, { status: 401 });
  try {
    await assert.rejects(
      httpApi.signInWithGoogle('bad'),
      (error) => error instanceof Error && error.message === 'Google sign-in could not be verified.',
    );
  } finally {
    globalThis.fetch = original;
  }
});

// ---- client: fake-data API (frontend/src/services/mockApi.ts) ----------------------------------

test('US-4-T-10 in fake-data mode Google sign in signs in as "Google User", the same account every time', async () => {
  const first = await mockApi.signInWithGoogle('mock');
  const second = await mockApi.signInWithGoogle('mock');

  assert.equal(first.user.username, 'Google User');
  assert.equal(typeof first.token, 'string');
  assert.equal(second.user.id, first.user.id);
});
