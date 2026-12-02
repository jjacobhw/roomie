// US-4-T-12: the app registers this phone for push notifications after sign in, and removes it on
// log out. Runs the real frontend logic (utils/pushRegistration.ts) with a fake phone, and the
// real and fake-data API layers with a faked fetch. No phone, server or database needed.
import assert from 'node:assert/strict';
import { register } from 'node:module';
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

const { enablePushNotifications, pushSupported, signOutWithPush } = await import('../frontend/src/utils/pushRegistration.ts');
const httpApi = await import('../frontend/src/services/httpApi.ts');
const mockApi = await import('../frontend/src/services/mockApi.ts');

const PUSH_TOKEN = 'ExponentPushToken[abc123]';
const PROJECT = '71d8ef9f-cfb9-489a-97ed-b5396e785eed';
const phone = (overrides = {}) => ({ usingMock: false, platform: 'ios', isDevice: true, inExpoGo: false, projectId: PROJECT, ...overrides });

// A fake phone and server that write down every call, in order.
function fakeDeps({ env = phone(), permission = 'granted', answer = 'granted', fail = null } = {}) {
  const calls = [];
  const step = (name, result) => async (...args) => {
    calls.push([name, ...args]);
    if (fail === name) throw new Error(`${name} failed`);
    return result;
  };
  const logged = [];
  return {
    calls,
    logged,
    names: () => calls.map((c) => c[0]),
    deps: {
      env,
      setupAndroidChannel: step('setupAndroidChannel'),
      getPermission: step('getPermission', permission),
      requestPermission: step('requestPermission', answer),
      getExpoPushToken: step('getExpoPushToken', PUSH_TOKEN),
      register: step('register'),
      unregister: step('unregister'),
      log: (message) => logged.push(message),
    },
  };
}

// ---- criterion 1: permission already granted ---------------------------------------------------

test('US-4-T-12 with permission already granted it registers the phone without asking', async () => {
  const fake = fakeDeps({ permission: 'granted' });
  const result = await enablePushNotifications('session-1', fake.deps);
  assert.equal(result, PUSH_TOKEN);
  assert.deepEqual(fake.names(), ['getPermission', 'getExpoPushToken', 'register']);
  assert.deepEqual(fake.calls.find((c) => c[0] === 'getExpoPushToken'), ['getExpoPushToken', PROJECT]);
  assert.deepEqual(fake.calls.find((c) => c[0] === 'register'), ['register', 'session-1', PUSH_TOKEN, 'ios']);
});

// ---- criterion 2: permission not decided yet ----------------------------------------------------

test('US-4-T-12 when permission is undecided it asks once, and registers if the person allows', async () => {
  const fake = fakeDeps({ permission: 'undetermined', answer: 'granted' });
  assert.equal(await enablePushNotifications('session-1', fake.deps), PUSH_TOKEN);
  assert.equal(fake.names().filter((n) => n === 'requestPermission').length, 1);
  assert.deepEqual(fake.names(), ['getPermission', 'requestPermission', 'getExpoPushToken', 'register']);
});

test('US-4-T-12 if the person declines, nothing is registered and it returns null', async () => {
  for (const [permission, answer] of [['undetermined', 'denied'], ['denied', 'denied'], ['undetermined', 'undetermined']]) {
    const fake = fakeDeps({ permission, answer });
    assert.equal(await enablePushNotifications('session-1', fake.deps), null);
    assert.deepEqual(fake.names(), ['getPermission', 'requestPermission'], `${permission} -> ${answer}`);
  }
});

// ---- criterion 3: places push can't work --------------------------------------------------------

test('US-4-T-12 with fake data, on web, in a simulator, on Android Expo Go, or without a project id it does nothing', async () => {
  const unsupported = {
    'fake-data mode': phone({ usingMock: true }),
    web: phone({ platform: 'web' }),
    'iOS simulator': phone({ isDevice: false }),
    'Android emulator': phone({ platform: 'android', isDevice: false }),
    'Android in Expo Go': phone({ platform: 'android', inExpoGo: true }),
    'no project id': phone({ projectId: undefined }),
    'empty project id': phone({ projectId: '' }),
  };
  for (const [name, env] of Object.entries(unsupported)) {
    assert.equal(pushSupported(env), false, name);
    const fake = fakeDeps({ env });
    assert.equal(await enablePushNotifications('session-1', fake.deps), null, name);
    assert.deepEqual(fake.calls, [], `${name}: nothing asked or sent`);
  }
});

test('US-4-T-12 real phones are supported, including iOS in Expo Go and Android outside it', () => {
  assert.equal(pushSupported(phone()), true);
  assert.equal(pushSupported(phone({ inExpoGo: true })), true); // Expo Go on iOS still gets pushes
  assert.equal(pushSupported(phone({ platform: 'android' })), true);
});

// ---- criterion 4: the Android channel ------------------------------------------------------------

test('US-4-T-12 on Android the "default" channel is created before anything else', async () => {
  const fake = fakeDeps({ env: phone({ platform: 'android' }) });
  assert.equal(await enablePushNotifications('session-1', fake.deps), PUSH_TOKEN);
  assert.deepEqual(fake.names(), ['setupAndroidChannel', 'getPermission', 'getExpoPushToken', 'register']);
  assert.deepEqual(fake.calls.at(-1), ['register', 'session-1', PUSH_TOKEN, 'android']);
});

test('US-4-T-12 on iOS no channel is created', async () => {
  const fake = fakeDeps();
  await enablePushNotifications('session-1', fake.deps);
  assert.equal(fake.names().includes('setupAndroidChannel'), false);
});

// ---- criterion 5: failures never throw -----------------------------------------------------------

test('US-4-T-12 if any step fails it returns null instead of throwing', async () => {
  for (const step of ['setupAndroidChannel', 'getPermission', 'requestPermission', 'getExpoPushToken', 'register']) {
    const fake = fakeDeps({ env: phone({ platform: 'android' }), permission: 'undetermined', fail: step });
    assert.equal(await enablePushNotifications('session-1', fake.deps), null, step);
    assert.equal(fake.names().at(-1), step, `${step}: stops at the failing step`);
    assert.equal(fake.logged.length, 1, `${step}: the problem is logged`);
  }
});

// ---- criterion 6: log out ------------------------------------------------------------------------

test('US-4-T-12 log out removes the registered token first, then signs out', async () => {
  const fake = fakeDeps();
  const order = [];
  fake.deps.unregister = async (...args) => { order.push(['unregister', ...args]); };
  await signOutWithPush('session-1', PUSH_TOKEN, fake.deps, async (token) => { order.push(['signOut', token]); });
  assert.deepEqual(order, [['unregister', 'session-1', PUSH_TOKEN], ['signOut', 'session-1']]);
});

test('US-4-T-12 with no registered token log out only signs out', async () => {
  const fake = fakeDeps();
  const signedOut = [];
  await signOutWithPush('session-1', null, fake.deps, async (token) => { signedOut.push(token); });
  assert.deepEqual(fake.calls, []);
  assert.deepEqual(signedOut, ['session-1']);
});

test('US-4-T-12 if removing the token fails, log out still signs out', async () => {
  const fake = fakeDeps({ fail: 'unregister' });
  const signedOut = [];
  await signOutWithPush('session-1', PUSH_TOKEN, fake.deps, async (token) => { signedOut.push(token); });
  assert.deepEqual(fake.names(), ['unregister']);
  assert.deepEqual(signedOut, ['session-1']);
});

// ---- criterion 7: the API calls ------------------------------------------------------------------

async function withFakeFetch(run) {
  const realFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, init) => {
    requests.push({ url: String(url), method: init.method, headers: init.headers, body: init.body === undefined ? undefined : JSON.parse(init.body) });
    return new Response(null, { status: 204 });
  };
  try {
    await run(requests);
  } finally {
    globalThis.fetch = realFetch;
  }
}

test('US-4-T-12 registerPushToken sends POST /push-tokens with the token, platform and session', async () => {
  await withFakeFetch(async (requests) => {
    await httpApi.registerPushToken('session-1', PUSH_TOKEN, 'android');
    assert.equal(requests.length, 1);
    assert.ok(requests[0].url.endsWith('/push-tokens'), requests[0].url);
    assert.equal(requests[0].method, 'POST');
    assert.equal(requests[0].headers.Authorization, 'Bearer session-1');
    assert.equal(requests[0].headers['Content-Type'], 'application/json');
    assert.deepEqual(requests[0].body, { token: PUSH_TOKEN, platform: 'android' });
  });
});

test('US-4-T-12 unregisterPushToken sends DELETE /push-tokens with the token and session', async () => {
  await withFakeFetch(async (requests) => {
    await httpApi.unregisterPushToken('session-1', PUSH_TOKEN);
    assert.equal(requests.length, 1);
    assert.ok(requests[0].url.endsWith('/push-tokens'), requests[0].url);
    assert.equal(requests[0].method, 'DELETE');
    assert.equal(requests[0].headers.Authorization, 'Bearer session-1');
    assert.deepEqual(requests[0].body, { token: PUSH_TOKEN });
  });
});

test('US-4-T-12 the fake-data versions accept the same calls and reject an invalid session', async () => {
  const session = await mockApi.signUp(`push${Date.now().toString(36)}`, 'password-123');
  await mockApi.registerPushToken(session.token, PUSH_TOKEN, 'ios');
  await mockApi.unregisterPushToken(session.token, PUSH_TOKEN);
  await assert.rejects(mockApi.registerPushToken('not-a-session', PUSH_TOKEN, 'ios'), { code: 'UNAUTHENTICATED' });
  await assert.rejects(mockApi.unregisterPushToken('not-a-session', PUSH_TOKEN), { code: 'UNAUTHENTICATED' });
});
