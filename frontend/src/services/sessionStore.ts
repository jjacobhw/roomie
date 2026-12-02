// Remembers the signed-in session between launches (iOS/Android: the device's secure storage).
import * as SecureStore from 'expo-secure-store';
import type { Session } from '../types/messaging.ts';

const KEY = 'roomie.session';

export async function loadSession(): Promise<Session | null> {
  try {
    const raw = await SecureStore.getItemAsync(KEY);
    if (!raw) return null;
    const s = JSON.parse(raw);
    if (typeof s?.token === 'string' && typeof s?.user?.id === 'string' && typeof s?.user?.username === 'string') {
      return { token: s.token, user: { id: s.user.id, username: s.user.username } };
    }
  } catch {}
  return null;
}

export async function saveSession(session: Session): Promise<void> {
  try {
    await SecureStore.setItemAsync(KEY, JSON.stringify(session));
  } catch {}
}

export async function clearSession(): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(KEY);
  } catch {}
}
