// Google sign in on the web: a Firebase popup. Resolves to a Firebase ID token for the backend.
import { GoogleAuthProvider, signInWithPopup } from 'firebase/auth';
import { firebaseAuth } from './firebase.ts';

export function useGoogleSignIn(): { available: boolean; start: () => Promise<string | null> } {
  return {
    available: true,
    async start() {
      try {
        const result = await signInWithPopup(firebaseAuth(), new GoogleAuthProvider());
        return await result.user.getIdToken();
      } catch (e) {
        const code = (e as { code?: string })?.code;
        // Closing the popup is a cancel, not an error: return null so the UI shows nothing.
        if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') return null;
        throw e;
      }
    },
  };
}
