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

  const { payload } = await jwtVerify(idToken, JWKS, {
    issuer: `https://securetoken.google.com/${projectId}`,
    audience: projectId,
    algorithms: ['RS256'],
  });
  if (typeof payload.sub !== 'string' || payload.sub === '') throw new Error('Token has no subject');

  const str = (v: unknown) => (typeof v === 'string' && v !== '' ? v : undefined);
  return { uid: payload.sub, name: str(payload.name), email: str(payload.email), picture: str(payload.picture) };
}
