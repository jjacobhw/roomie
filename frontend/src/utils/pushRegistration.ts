// US-4-T-12: registering this phone for push notifications, as plain logic.
// Everything that needs the phone (permissions, the Expo push token, the Android channel, the
// network) comes in through `deps`, so this file runs in tests without any native modules.
// services/pushNotifications.ts connects `deps` to expo-notifications and the API.

export type PushPlatform = 'ios' | 'android';

// What the app knows about where it is running.
export type PushEnvironment = {
  usingMock: boolean; // fake-data mode: there is no server to register with
  platform: string; // Platform.OS: 'ios', 'android', 'web', ...
  isDevice: boolean; // false in a simulator or emulator, which can't get push tokens
  inExpoGo: boolean; // Expo Go on Android has no push support since SDK 53
  projectId: string | undefined; // the EAS project id push tokens are issued for
};

export type PermissionStatus = 'granted' | 'denied' | 'undetermined';

export type PushDeps = {
  env: PushEnvironment;
  setupAndroidChannel: () => Promise<void>;
  getPermission: () => Promise<PermissionStatus>;
  requestPermission: () => Promise<PermissionStatus>;
  getExpoPushToken: (projectId: string) => Promise<string>;
  register: (sessionToken: string, pushToken: string, platform: PushPlatform) => Promise<void>;
  unregister: (sessionToken: string, pushToken: string) => Promise<void>;
  // Where problems go; they never reach the person using the app.
  log?: (message: string, error?: unknown) => void;
};

// Whether this phone can be registered at all. Nothing is asked or sent when it can't.
export function pushSupported(env: PushEnvironment): boolean {
  if (env.usingMock) return false;
  if (env.platform !== 'ios' && env.platform !== 'android') return false;
  if (!env.isDevice) return false;
  if (env.platform === 'android' && env.inExpoGo) return false;
  return typeof env.projectId === 'string' && env.projectId !== '';
}

// Ask for permission (once) and register this phone's Expo push token with the server.
// Resolves to the registered token, or null when unsupported, declined, or anything failed.
// Never throws: notifications must never get in the way of signing in.
export async function enablePushNotifications(sessionToken: string, deps: PushDeps): Promise<string | null> {
  const { env } = deps;
  if (!pushSupported(env)) return null;
  const platform = env.platform as PushPlatform;
  try {
    // Android 8+ shows nothing without a channel; the server sends to channel "default".
    if (platform === 'android') await deps.setupAndroidChannel();

    let status = await deps.getPermission();
    if (status !== 'granted') status = await deps.requestPermission();
    if (status !== 'granted') return null;

    const pushToken = await deps.getExpoPushToken(env.projectId as string);
    await deps.register(sessionToken, pushToken, platform);
    return pushToken;
  } catch (error) {
    deps.log?.('Could not turn on push notifications', error);
    return null;
  }
}

// Log out: first remove this phone's token while the session still works, then sign out.
// Signing out always happens, even when there is no token or removing it fails.
export async function signOutWithPush(
  sessionToken: string,
  pushToken: string | null,
  deps: Pick<PushDeps, 'unregister' | 'log'>,
  signOut: (sessionToken: string) => Promise<void>,
): Promise<void> {
  if (pushToken !== null) {
    try {
      await deps.unregister(sessionToken, pushToken);
    } catch (error) {
      // The server also forgets tokens Expo reports as dead, so this is only tidying up.
      deps.log?.('Could not remove the push token', error);
    }
  }
  await signOut(sessionToken);
}
