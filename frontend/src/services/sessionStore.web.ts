// Remembers the signed-in session between visits (web: localStorage).
import type { Session } from '../types/messaging.ts';

const KEY = 'roomie.session';

export async function loadSession(): Promise<Session | null> {
  try {
    const raw = globalThis.localStorage?.getItem(KEY);
    return raw ? parseStored(raw) : null;
  } catch {
    return null;
  }
}

export async function saveSession(session: Session): Promise<void> {
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify(session));
  } catch {
    // Storage blocked (private mode); the session just won't survive a refresh.
  }
}

export async function clearSession(): Promise<void> {
  try {
    globalThis.localStorage?.removeItem(KEY);
  } catch {}
}

function parseStored(raw: string): Session | null {
  try {
    const s = JSON.parse(raw);
    if (typeof s?.token === 'string' && typeof s?.user?.id === 'string' && typeof s?.user?.username === 'string') {
      return { token: s.token, user: { id: s.user.id, username: s.user.username } };
    }
  } catch {}
  return null;
}
