// US-4-T-12: phone notifications for chores and expenses.
// Connects the plain logic in utils/pushRegistration.ts to the real phone (expo-notifications,
// expo-device, expo-constants) and to the server's POST/DELETE /push-tokens routes.
// Nothing happens on web, in a simulator, on Android inside Expo Go, or in fake-data mode.
import { isRunningInExpoGo } from 'expo';
import Constants from 'expo-constants';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import { USING_MOCK } from '../config';
import {
  enablePushNotifications as enable,
  signOutWithPush as signOutWith,
  type PermissionStatus,
  type PushDeps,
} from '../utils/pushRegistration';
import { registerPushToken, unregisterPushToken } from './messagingApi';

// Show notifications as a banner even while the app is open (otherwise iOS hides them).
if (Platform.OS !== 'web') {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    }),
  });
}

// Expo's permission answer as one of our three words; anything unexpected counts as "not decided yet".
function asStatus(status: string): PermissionStatus {
  return status === 'granted' || status === 'denied' ? status : 'undetermined';
}

const deps: PushDeps = {
  env: {
    usingMock: USING_MOCK,
    platform: Platform.OS,
    isDevice: Device.isDevice,
    inExpoGo: isRunningInExpoGo(),
    // Set in app.json (expo.extra.eas.projectId); EAS builds also provide it as easConfig.
    projectId: Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId,
  },
  setupAndroidChannel: async () => {
    await Notifications.setNotificationChannelAsync('default', {
      name: 'Chores and expenses',
      importance: Notifications.AndroidImportance.HIGH,
    });
  },
  getPermission: async () => asStatus((await Notifications.getPermissionsAsync()).status),
  requestPermission: async () => asStatus((await Notifications.requestPermissionsAsync()).status),
  getExpoPushToken: async (projectId) => (await Notifications.getExpoPushTokenAsync({ projectId })).data,
  register: registerPushToken,
  unregister: unregisterPushToken,
  log: (message, error) => console.warn(message, error),
};

// The token this phone registered, so log out removes the same one.
let registeredToken: string | null = null;

// Call once signed in. Resolves when done; never throws.
export async function enablePushNotifications(sessionToken: string): Promise<void> {
  registeredToken = await enable(sessionToken, deps);
}

// Call on log out instead of signOut: removes this phone's token first, then signs out.
export async function signOutWithPush(sessionToken: string, signOut: (token: string) => Promise<void>): Promise<void> {
  const pushToken = registeredToken;
  registeredToken = null;
  await signOutWith(sessionToken, pushToken, deps, signOut);
}
