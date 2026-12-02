// Firebase is only used for "Sign in with Google".
// These web config values are public (they ship in every browser bundle), so the project's own values
// are the defaults and the app works even when the host sets no env vars. EXPO_PUBLIC_FIREBASE_* override them.
import { getApp, getApps, initializeApp } from 'firebase/app';
import { getAuth } from 'firebase/auth';

const firebaseConfig = {
  apiKey: process.env.EXPO_PUBLIC_FIREBASE_API_KEY || 'AIzaSyDFYRsIpVcrGMgGswLlg6Hko6P8r3SyUHs',
  authDomain: process.env.EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN || 'roomie-e526e.firebaseapp.com',
  projectId: process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID || 'roomie-e526e',
  appId: process.env.EXPO_PUBLIC_FIREBASE_APP_ID || '1:665876579178:web:82368f3066da3754ce9b13',
};

export const FIREBASE_CONFIGURED = Boolean(firebaseConfig.apiKey && firebaseConfig.projectId);

export function firebaseAuth() {
  const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
  return getAuth(app);
}
