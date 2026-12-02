// US-4-T-12, web version: browsers get no push notifications (out of scope), so nothing is
// registered and the notifications package is never loaded. Expo picks this file on web instead
// of pushNotifications.ts; both export the same two functions.

export async function enablePushNotifications(_sessionToken: string): Promise<void> {}

export async function signOutWithPush(sessionToken: string, signOut: (token: string) => Promise<void>): Promise<void> {
  await signOut(sessionToken);
}
