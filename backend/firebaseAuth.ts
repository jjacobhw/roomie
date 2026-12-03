// Verifies Firebase ID tokens (what the app gets after "Sign in with Google").
// Uses Google's public signing keys, so no service account is needed, only the project id.
import { createRemoteJWKSet, jwtVerify } from 'jose';

const JWKS = createRemoteJWKSet(
  new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com')
);

export type FirebaseIdentity = {
  uid: string;
  name?: string;
  email?: string;
  picture?: string;
};

export async function verifyFirebaseIdToken(idToken: string): Promise<FirebaseIdentity> {
  const projectId = process.env.FIREBASE_PROJECT_ID;
  if (!projectId) throw new Error('FIREBASE_PROJECT_ID is not set');

  // jwtVerify checks the RS256 signature against Google's published keys (fetched and cached by
  // JWKS), the expiry, and that the token was minted by and for this Firebase project. It throws otherwise.
  const { payload } = await jwtVerify(idToken, JWKS, {
    issuer: `https://securetoken.google.com/${projectId}`,
    audience: projectId,
    algorithms: ['RS256'],
  });
  if (typeof payload.sub !== 'string' || payload.sub === '') throw new Error('Token has no subject');

  // `sub` is the Firebase uid, stored in users.firebase_uid. Name/email/picture are optional
  // profile claims, so keep only non-empty strings.
  const str = (v: unknown) => (typeof v === 'string' && v !== '' ? v : undefined);
  return { uid: payload.sub, name: str(payload.name), email: str(payload.email), picture: str(payload.picture) };
}
