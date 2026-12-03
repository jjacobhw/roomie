// Google sign in on iOS/Android: Google's own sign-in page (expo-auth-session) gives a Google ID token,
// which Firebase exchanges for a Firebase ID token the backend can verify.
import { useEffect, useRef } from 'react';
import * as Google from 'expo-auth-session/providers/google';
import * as WebBrowser from 'expo-web-browser';
import { GoogleAuthProvider, signInWithCredential } from 'firebase/auth';
import { firebaseAuth } from './firebase.ts';

WebBrowser.maybeCompleteAuthSession();

export function useGoogleSignIn(): { available: boolean; start: () => Promise<string | null> } {
  const [request, response, promptAsync] = Google.useIdTokenAuthRequest({
    clientId: process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID,
    iosClientId: process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID,
    androidClientId: process.env.EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID,
  });
  // promptAsync() only opens the browser; the result arrives later via `response`. `pending` holds
  // the promise from start() so the effect below can settle it when that response comes in.
  const pending = useRef<{ resolve: (t: string | null) => void; reject: (e: unknown) => void } | null>(null);

  useEffect(() => {
    if (!response || !pending.current) return;
    const { resolve, reject } = pending.current;
    if (response.type === 'success') {
      // Google's token isn't accepted by our backend; sign in to Firebase with it and use Firebase's token.
      const googleIdToken = response.params.id_token;
      signInWithCredential(firebaseAuth(), GoogleAuthProvider.credential(googleIdToken))
        .then((result) => result.user.getIdToken())
        .then(resolve, reject);
    } else if (response.type === 'error') {
      reject(response.error ?? new Error('Google sign-in failed'));
    } else {
      resolve(null); // dismissed or cancelled
    }
    pending.current = null;
  }, [response]);

  return {
    available: request !== null,
    start: () =>
      new Promise<string | null>((resolve, reject) => {
        pending.current = { resolve, reject };
        promptAsync().catch((e) => {
          pending.current = null;
          reject(e);
        });
      }),
  };
}
