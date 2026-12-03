/**
 * Roomie Routes API
 * 
 * Provides functions to manage user authentication, conversations, messages, and related API routes in PostgreSQL.
 * 
 * All error messages are logged to the console.
 * Austin LaMarche
 */

import {
  randomBytes,
  scrypt,
  timingSafeEqual,
  createHash,
} from 'node:crypto';
import type {
  Express,
  NextFunction,
  Request,
  RequestHandler,
  Response,
} from 'express';
import type { Pool } from 'pg';
import { getConversations, getMessages } from './texting.ts';
import { publicAttachments, type StoredAttachment } from './storage.ts';
import { registerChoreRoutes } from './chores.ts';
import { registerUploadRoutes } from './uploads.ts';
import { notifyExpenseAdded, registerNotificationRoutes } from './notifications.ts';
import { registerExpenseRoutes } from './expenses.ts';
import { verifyFirebaseIdToken } from './firebaseAuth.ts';

const SESSION_LIFETIME_DAYS = 30;
const MESSAGE_COOLDOWN_MS = 3000;
const PASSWORD_KEY_LENGTH = 64;
const MAX_ATTACHMENTS_PER_MESSAGE = 5;
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface AuthUser {
  id: string;
  username: string;
}

export interface AuthenticatedRequest extends Request {
  authUser: AuthUser;
  sessionTokenHash: string;
}

declare global {
  namespace Express {
    interface Request {
      authUser?: AuthUser;
      sessionTokenHash?: string;
    }
  }
}

/**
 * Checks whether an unknown value is a non-array object record.
 * @param value The value to inspect
 * @returns True when the value is a non-array object
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Reads a named route parameter from an Express request.
 * @param request The Express request containing route parameters
 * @param name The name of the route parameter to read
 * @returns The parameter value, or an empty string when it is absent
 */
export function routeParam(request: Request, name: string): string {
  const value = request.params[name];
  return Array.isArray(value) ? value[0] ?? '' : value ?? '';
}

/**
 * Determines whether a database error represents a unique constraint violation.
 * @param error The error returned by the database
 * @returns True when the error is a PostgreSQL unique violation
 */
function isUniqueViolation(error: unknown): boolean {
  return isRecord(error) && error.code === '23505';
}

/**
 * Creates a salted password hash using the Scrypt algorithm.
 * @param password The plain-text password to hash
 * @returns A promise that resolves to the encoded Scrypt password hash
 */
function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return new Promise((resolve, reject) => {
    scrypt(password, salt, PASSWORD_KEY_LENGTH, (error, derivedKey) => {
      if (error) {
        reject(error);
        return;
      }
      resolve(`scrypt$${salt.toString('hex')}$${derivedKey.toString('hex')}`);
    });
  });
}

/**
 * Verifies a plain-text password against an encoded Scrypt password hash.
 * @param password The plain-text password to verify
 * @param storedHash The stored encoded password hash
 * @returns A promise that resolves to true when the password matches
 */
function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const [algorithm, saltHex, keyHex] = storedHash.split('$');
  if (algorithm !== 'scrypt' || !saltHex || !keyHex) {
    return Promise.resolve(false);
  }

  const salt = Buffer.from(saltHex, 'hex');
  const expectedKey = Buffer.from(keyHex, 'hex');
  if (salt.length !== 16 || expectedKey.length !== PASSWORD_KEY_LENGTH) {
    return Promise.resolve(false);
  }

  return new Promise((resolve, reject) => {
    scrypt(password, salt, PASSWORD_KEY_LENGTH, (error, derivedKey) => {
      if (error) {
        reject(error);
        return;
      }
      resolve(timingSafeEqual(derivedKey, expectedKey));
    });
  });
}

/**
 * Hashes a session token for secure database lookup.
 * @param token The session token to hash
 * @returns The SHA-256 hexadecimal hash of the token
 */
export function tokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * Converts an asynchronous route handler into an Express request handler.
 * @param handler The asynchronous route handler to wrap
 * @returns An Express request handler that forwards rejected promises to Express
 */
function asyncRoute(
  handler: (request: Request, response: Response, next: NextFunction) => Promise<void>
): RequestHandler {
  return (request, response, next) => {
    void handler(request, response, next).catch(next);
  };
}

/**
 * Wraps a route handler with bearer-token authentication.
 * @param pool The PostgreSQL connection pool used to validate the session
 * @param handler The authenticated route handler to execute
 * @returns An Express request handler that authenticates before invoking the handler
 */
export function authenticated(
  pool: Pool,
  handler: (request: AuthenticatedRequest, response: Response) => Promise<void>
): RequestHandler {
  return asyncRoute(async (request, response) => {
    const bearer = request.get('authorization')?.match(/^Bearer ([A-Za-z0-9_-]+)$/);
    if (!bearer) {
      response.status(401).json({ error: 'A bearer token is required.' });
      return;
    }

    // Hash the presented token and look it up; unexpired session rows resolve to their user.
    const hashedToken = tokenHash(bearer[1]);
    const result = await pool.query<AuthUser>(
      `SELECT u.id, u.display_name AS username
       FROM user_sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1 AND s.expires_at > now()`,
      [hashedToken]
    );
    if (result.rows.length === 0) {
      response.status(401).json({ error: 'Session is invalid or expired.' });
      return;
    }

    request.authUser = result.rows[0];
    request.sessionTokenHash = hashedToken;
    await handler(request as AuthenticatedRequest, response);
  });
}

/**
 * Creates a new authenticated session for a user.
 * @param pool The PostgreSQL connection pool
 * @param userId The ID of the user receiving the session
 * @returns A promise that resolves to the newly created session token
 */
async function createSession(pool: Pool, userId: string): Promise<string> {
  // The raw token is returned to the client once; only its SHA-256 hash is stored, so a database
  // leak does not expose usable tokens.
  const token = randomBytes(32).toString('base64url');
  await pool.query(
    `INSERT INTO user_sessions (user_id, token_hash, expires_at)
     VALUES ($1, $2, now() + ($3 * interval '1 day'))`,
    [userId, tokenHash(token), SESSION_LIFETIME_DAYS]
  );
  return token;
}

/**
 * Lists the users who belong to a household identified by its invite code.
 * @param pool The PostgreSQL connection pool
 * @param inviteCode The household invite code
 * @returns A promise that resolves to household existence and member data
 */
async function listUsersInConversation(
  pool: Pool,
  inviteCode: string
): Promise<{ exists: boolean; users: Array<{ id: string; username: string; role: string }> }> {
  const result = await pool.query<{ id: string | null; username: string | null; role: string | null }>(
    `SELECT u.id, u.display_name AS username, hm.role
     FROM households h
     LEFT JOIN household_members hm ON hm.household_id = h.id
     LEFT JOIN users u ON u.id = hm.user_id
     WHERE h.invite_code = $1
     ORDER BY u.display_name`,
    [inviteCode]
  );

  return {
    exists: result.rows.length > 0,
    users: result.rows.filter(
      (row): row is { id: string; username: string; role: string } =>
        row.id !== null && row.username !== null && row.role !== null
    ),
  };
}

/**
 * Gets a user's access level for a household identified by invite code.
 * @param pool The PostgreSQL connection pool
 * @param inviteCode The household invite code
 * @param userId The ID of the user whose access is being checked
 * @returns A promise that resolves to member, not-member, or not-found access
 */
export async function getConversationAccess(
  pool: Pool,
  inviteCode: string,
  userId: string
): Promise<'member' | 'not_member' | 'not_found'> {
  const result = await pool.query<{ exists: boolean; isMember: boolean }>(
    `SELECT EXISTS (
         SELECT 1
         FROM households h
         WHERE h.invite_code = $1
     ) AS "exists",
     EXISTS (
         SELECT 1
         FROM households h
         JOIN household_members hm ON hm.household_id = h.id
         WHERE h.invite_code = $1 AND hm.user_id = $2
     ) AS "isMember"`,
    [inviteCode, userId]
  );
  const access = result.rows[0];
  if (!access?.exists) {
    return 'not_found';
  }
  return access.isMember ? 'member' : 'not_member';
}

/**
 * Removes a user from a household, transferring ownership if necessary.
 * @param pool The PostgreSQL connection pool
 * @param inviteCode The household invite code
 * @param user The authenticated user leaving the household
 * @returns A promise that resolves to the result of the leave operation
 */
async function leaveConversation(
  pool: Pool,
  inviteCode: string,
  user: AuthUser
): Promise<'left' | 'not_found' | 'not_member'> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const householdResult = await client.query<{ id: string; role: string }>(
      `SELECT h.id, hm.role
       FROM households h
       LEFT JOIN household_members hm
         ON hm.household_id = h.id AND hm.user_id = $2
       WHERE h.invite_code = $1
       FOR UPDATE OF h`,
      [inviteCode, user.id]
    );

    if (householdResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return 'not_found';
    }

    const household = householdResult.rows[0];
    if (!household.role) {
      await client.query('ROLLBACK');
      return 'not_member';
    }

    if (household.role === 'owner') {
      const successor = await client.query<{ id: string }>(
        `SELECT user_id AS id
         FROM household_members
         WHERE household_id = $1 AND user_id <> $2
         ORDER BY joined_at, user_id
         LIMIT 1`,
        [household.id, user.id]
      );
      if (successor.rows.length === 0) {
        await client.query('DELETE FROM households WHERE id = $1', [household.id]);
        await client.query('COMMIT');
        return 'left';
      }

      await client.query(
        'UPDATE households SET created_by = $1 WHERE id = $2',
        [successor.rows[0].id, household.id]
      );
      await client.query(
        `UPDATE household_members
         SET role = CASE WHEN user_id = $1 THEN 'owner' ELSE 'member' END
         WHERE household_id = $2`,
        [successor.rows[0].id, household.id]
      );
    }

    await client.query(
      'DELETE FROM household_members WHERE household_id = $1 AND user_id = $2',
      [household.id, user.id]
    );
    await client.query('COMMIT');
    return 'left';
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Deletes a user account and assigns or removes owned household data as needed.
 * @param pool The PostgreSQL connection pool
 * @param user The authenticated user account to delete
 * @returns A promise that resolves after the account and related data are processed
 */
async function deleteUserAccount(pool: Pool, user: AuthUser): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const ownedHouseholds = await client.query<{ id: string }>(
      'SELECT id FROM households WHERE created_by = $1 FOR UPDATE',
      [user.id]
    );

    for (const household of ownedHouseholds.rows) {
      const successor = await client.query<{ id: string }>(
        `SELECT user_id AS id
         FROM household_members
         WHERE household_id = $1 AND user_id <> $2
         ORDER BY joined_at, user_id
         LIMIT 1`,
        [household.id, user.id]
      );
      if (successor.rows.length === 0) {
        await client.query('DELETE FROM households WHERE id = $1', [household.id]);
      } else {
        await client.query(
          'UPDATE households SET created_by = $1 WHERE id = $2',
          [successor.rows[0].id, household.id]
        );
        await client.query(
          `UPDATE household_members
           SET role = CASE WHEN user_id = $1 THEN 'owner' ELSE 'member' END
           WHERE household_id = $2`,
          [successor.rows[0].id, household.id]
        );
      }
    }

    await client.query('DELETE FROM users WHERE id = $1', [user.id]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Registers the application's authentication, household, message, and expense routes.
 * @param app The Express application on which to register routes
 * @param pool The PostgreSQL connection pool used by route handlers
 * @returns Nothing
 */
export function registerRoutes(app: Express, pool: Pool): void {
  app.get('/health', (_request, response) => {
    response.json({ status: 'ok' });
  });

  registerUploadRoutes(app, pool);
  registerNotificationRoutes(app, pool);

  app.post('/users', asyncRoute(async (request, response) => {
    const body: unknown = request.body;
    if (!isRecord(body) || typeof body.username !== 'string' || typeof body.password !== 'string') {
      response.status(400).json({ error: 'username and password must be strings.' });
      return;
    }

    const username = body.username.trim();
    const password = body.password;
    if (username.length < 1 || username.length > 50) {
      response.status(400).json({ error: 'username must be between 1 and 50 characters.' });
      return;
    }
    if (password.length < 8 || password.length > 256) {
      response.status(400).json({ error: 'password must be between 8 and 256 characters.' });
      return;
    }

    try {
      const passwordHash = await hashPassword(password);
      const result = await pool.query<{ id: string; username: string }>(
        `INSERT INTO users (firebase_uid, display_name, password_hash)
         VALUES (NULL, $1, $2)
         RETURNING id, display_name AS username`,
        [username, passwordHash]
      );
      const user = result.rows[0];
      const token = await createSession(pool, user.id);
      response.status(201).json({ user, token });
    } catch (error) {
      if (isUniqueViolation(error)) {
        response.status(409).json({ error: 'Username is already taken.' });
        return;
      }
      throw error;
    }
  }));

  app.post('/sessions', asyncRoute(async (request, response) => {
    const body: unknown = request.body;
    if (!isRecord(body) || typeof body.username !== 'string' || typeof body.password !== 'string') {
      response.status(400).json({ error: 'username and password must be strings.' });
      return;
    }

    const result = await pool.query<{ id: string; username: string; passwordHash: string | null }>(
      `SELECT id, display_name AS username, password_hash AS "passwordHash"
       FROM users
       WHERE lower(display_name) = lower($1)`,
      [body.username.trim()]
    );
    const account = result.rows[0];
    if (!account?.passwordHash || !(await verifyPassword(body.password, account.passwordHash))) {
      response.status(401).json({ error: 'Invalid username or password.' });
      return;
    }

    response.json({
      user: { id: account.id, username: account.username },
      token: await createSession(pool, account.id),
    });
  }));

  // Google sign in: the app signs in with Firebase, then sends us the Firebase ID token.
  // We verify it, find or create the matching user, and hand back our normal session token.
  app.post('/sessions/google', asyncRoute(async (request, response) => {
    const body: unknown = request.body;
    if (!isRecord(body) || typeof body.idToken !== 'string' || body.idToken === '') {
      response.status(400).json({ error: 'idToken must be a string.' });
      return;
    }

    // Never trust the client's claim of who they are: the Firebase token's signature, issuer and
    // audience are checked server-side. Any failure (bad, expired, wrong project) is a plain 401.
    let identity;
    try {
      identity = await verifyFirebaseIdToken(body.idToken);
    } catch {
      response.status(401).json({ error: 'Google sign-in could not be verified.' });
      return;
    }

    // Returning users are matched by Firebase uid (stable), not email or name (both can change).
    const existing = await pool.query<{ id: string; username: string }>(
      `SELECT id, display_name AS username FROM users WHERE firebase_uid = $1`,
      [identity.uid]
    );
    let user = existing.rows[0];

    // First Google login: create the account. There is no password_hash, so this user can only
    // sign in through Google. Username/password accounts store firebase_uid as NULL.
    if (!user) {
      // display_name must be unique (case-insensitive) and at most 50 characters.
      const base = (identity.name ?? identity.email?.split('@')[0] ?? 'user').trim().slice(0, 44) || 'user';
      for (let attempt = 0; !user && attempt < 5; attempt++) {
        const candidate = attempt === 0 ? base : `${base}${Math.floor(1000 + Math.random() * 9000)}`;
        try {
          const created = await pool.query<{ id: string; username: string }>(
            `INSERT INTO users (firebase_uid, display_name, avatar_url)
             VALUES ($1, $2, $3)
             RETURNING id, display_name AS username`,
            [identity.uid, candidate, identity.picture ?? null]
          );
          user = created.rows[0];
        } catch (error) {
          if (!isUniqueViolation(error)) throw error;
          // Either the name is taken (retry with a suffix) or a parallel request created this user.
          const raced = await pool.query<{ id: string; username: string }>(
            `SELECT id, display_name AS username FROM users WHERE firebase_uid = $1`,
            [identity.uid]
          );
          user = raced.rows[0];
        }
      }
      if (!user) {
        response.status(409).json({ error: 'Could not pick a username for this account.' });
        return;
      }
    }

    // From here on the client uses this app session token (same as password login), not the Firebase one.
    response.json({ user, token: await createSession(pool, user.id) });
  }));

  // Logout: deleting the session row invalidates the token immediately.
  app.delete('/sessions', authenticated(pool, async (request, response) => {
    await pool.query('DELETE FROM user_sessions WHERE token_hash = $1', [request.sessionTokenHash]);
    response.status(204).end();
  }));

  /**
   * PATCH /users/me route handler that validates and updates the signed-in user's username.
   * @param request The authenticated request containing the new username
   * @param response The Express response used to return the updated user or an error
   * @returns A promise that resolves after the handler sends its response
   */
  const changeUsername: RequestHandler = authenticated(pool, async (request, response) => {
    const body: unknown = request.body;
    if (!isRecord(body) || typeof body.username !== 'string') {
      response.status(400).json({ error: 'username must be a string.' });
      return;
    }

    const username = body.username.trim();
    if (username.length < 1 || username.length > 50) {
      response.status(400).json({ error: 'username must be between 1 and 50 characters.' });
      return;
    }

    try {
      const result = await pool.query<{ id: string; username: string }>(
        `UPDATE users
         SET display_name = $2
         WHERE id = $1
         RETURNING id, display_name AS username`,
        [request.authUser.id, username]
      );
      if (result.rows.length === 0) {
        response.status(401).json({ error: 'Session is invalid or expired.' });
        return;
      }
      response.json({ user: result.rows[0] });
    } catch (error) {
      if (isUniqueViolation(error)) {
        response.status(409).json({ error: 'Username is already taken.' });
        return;
      }
      throw error;
    }
  });
  app.patch('/users/me', changeUsername);

  /**
   * GET /conversations route handler that lists households for the signed-in user.
   * @param _request The authenticated request
   * @param response The Express response used to return the user's conversations
   * @returns A promise that resolves after the handler sends its response
   */
  const listConversations: RequestHandler = authenticated(pool, async (_request, response) => {
    response.json({
      conversations: await getConversations(pool, _request.authUser.id),
    });
  });
  app.get('/conversations', listConversations);

  app.get('/messages/:inviteCode', authenticated(pool, async (request, response) => {
    const inviteCode = routeParam(request, 'inviteCode');
    const access = await getConversationAccess(pool, inviteCode, request.authUser.id);
    if (access !== 'member') {
      response.status(access === 'not_found' ? 404 : 403).json({
        error: access === 'not_found' ? 'Conversation not found.' : 'User is not a member of this conversation.',
      });
      return;
    }

    const messages = await getMessages(pool, inviteCode);
    if (messages === null) {
      response.status(404).json({ error: 'Conversation not found.' });
      return;
    }
    response.json({ messages });
  }));

  app.get('/users', authenticated(pool, async (_request, response) => {
    const result = await pool.query(
      `SELECT id, display_name AS username, avatar_url AS "avatarUrl"
       FROM users ORDER BY display_name`
    );
    response.json({ users: result.rows });
  }));

  /**
   * GET /conversations/:inviteCode/users route handler that lists household members.
   * @param request The authenticated request containing the household invite code
   * @param response The Express response used to return the member list or an error
   * @returns A promise that resolves after the handler sends its response
   */
  const getConversationUsers: RequestHandler = authenticated(pool, async (request, response) => {
    const inviteCode = routeParam(request, 'inviteCode');
    const access = await getConversationAccess(pool, inviteCode, request.authUser.id);
    if (access !== 'member') {
      response.status(access === 'not_found' ? 404 : 403).json({
        error: access === 'not_found' ? 'Conversation not found.' : 'User is not a member of this conversation.',
      });
      return;
    }
    const result = await listUsersInConversation(pool, inviteCode);
    response.json({ users: result.users });
  });
  app.get('/conversations/:inviteCode/users', getConversationUsers);

  app.post('/messages/:inviteCode', authenticated(pool, async (request, response) => {
    const body: unknown = request.body;
    if (!isRecord(body) || typeof body.messageText !== 'string') {
      response.status(400).json({ error: 'messageText must be a string.' });
      return;
    }

    const messageText = body.messageText.trim();

    // Files are uploaded first (see uploads.ts); sending the message claims them by id.
    let attachmentIds: string[] = [];
    if (body.attachmentIds !== undefined) {
      if (
        !Array.isArray(body.attachmentIds)
        || !body.attachmentIds.every((id) => typeof id === 'string' && UUID_PATTERN.test(id))
      ) {
        response.status(400).json({ error: 'attachmentIds must be an array of attachment ids.' });
        return;
      }
      attachmentIds = [...new Set(body.attachmentIds.map((id: string) => id.toLowerCase()))];
      if (attachmentIds.length > MAX_ATTACHMENTS_PER_MESSAGE) {
        response.status(400).json({
          error: `A message can have at most ${MAX_ATTACHMENTS_PER_MESSAGE} attachments.`,
        });
        return;
      }
    }

    if (body.isAlert !== undefined && typeof body.isAlert !== 'boolean') {
      response.status(400).json({ error: 'isAlert must be a boolean.' });
      return;
    }
    const isAlert = body.isAlert === true;

    // A message needs text, attachments, or both.
    if (messageText.length > 2000 || (messageText.length < 1 && attachmentIds.length === 0)) {
      response.status(400).json({
        error: attachmentIds.length > 0
          ? 'messageText must be at most 2000 characters.'
          : 'messageText must be between 1 and 2000 characters.',
      });
      return;
    }

    const client = await pool.connect();
    let discardConnection = false;
    try {
      await client.query('BEGIN');
      await client.query(
        'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
        [request.authUser.id]
      );
      const cooldown = await client.query<{ retryAfterMs: number }>(
        `SELECT GREATEST(
                  0,
                  ceil(extract(epoch FROM (created_at + interval '3 seconds' - now())) * 1000)
                ) AS "retryAfterMs"
         FROM posts
         WHERE author_id = $1
         ORDER BY created_at DESC
         LIMIT 1`,
        [request.authUser.id]
      );
      const retryAfterMs = Number(cooldown.rows[0]?.retryAfterMs ?? 0);
      if (retryAfterMs > 0) {
        await client.query('ROLLBACK');
        response.set('Retry-After', String(Math.ceil(retryAfterMs / 1000)));
        response.status(429).json({ error: 'Please wait before sending another message.' });
        return;
      }

      const result = await client.query<{ id: string; messageText: string; timestamp: Date }>(
        `INSERT INTO posts (household_id, author_id, body, is_alert)
         SELECT h.id, u.id, $3, $4
         FROM households h
         JOIN household_members hm ON hm.household_id = h.id
         JOIN users u ON u.id = hm.user_id
         WHERE h.invite_code = $1 AND u.id = $2
         RETURNING id, body AS "messageText", created_at AS timestamp`,
        [routeParam(request, 'inviteCode'), request.authUser.id, messageText, isAlert]
      );

      if (result.rows.length === 0) {
        const household = await client.query(
          'SELECT id FROM households WHERE invite_code = $1',
          [routeParam(request, 'inviteCode')]
        );
        await client.query('ROLLBACK');
        response.status(household.rows.length === 0 ? 404 : 403).json({
          error: household.rows.length === 0
            ? 'Conversation not found.'
            : 'User is not a member of this conversation.',
        });
        return;
      }

      const { id: postId, ...message } = result.rows[0];
      let attachments: StoredAttachment[] = [];
      if (attachmentIds.length > 0) {
        // Only your own finished uploads in this household that no other message has used.
        const claimed = await client.query<StoredAttachment>(
          `UPDATE attachments a
           SET post_id = p.id
           FROM posts p
           WHERE p.id = $1
             AND a.id = ANY($2::uuid[])
             AND a.uploader_id = $3
             AND a.household_id = p.household_id
             AND a.status = 'complete'
             AND a.post_id IS NULL
           RETURNING a.id,
                     a.file_name AS "fileName",
                     a.content_type AS "contentType",
                     a.size_bytes AS "sizeBytes",
                     a.object_key AS "objectKey"`,
          [postId, attachmentIds, request.authUser.id]
        );
        if (claimed.rows.length !== attachmentIds.length) {
          await client.query('ROLLBACK');
          response.status(400).json({
            error: 'One or more attachments are missing, unfinished, or already sent.',
          });
          return;
        }
        attachments = attachmentIds.map(
          (id) => claimed.rows.find((row) => row.id === id) as StoredAttachment
        );
      }

      // The sender has obviously seen their own alert.
      if (isAlert) {
        await client.query(
          'INSERT INTO alert_seen (post_id, user_id) VALUES ($1, $2)',
          [postId, request.authUser.id]
        );
      }

      await client.query('COMMIT');
      response.status(201).json({
        message: {
          ...message,
          id: String(postId),
          username: request.authUser.username,
          isAlert,
          seenBy: isAlert ? [request.authUser.username] : [],
          attachments: await publicAttachments(attachments),
        },
      });
    } catch (error) {
      // If the connection itself died (Neon drops idle ones) ROLLBACK fails too; don't let that
      // hide the original error, and discard the broken connection instead of reusing it.
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        console.error('ROLLBACK failed:', rollbackError);
        discardConnection = true;
      }
      throw error;
    } finally {
      // A client can only be released once (pg-pool throws on a second release), so the discard
      // flag is applied here rather than releasing in the catch block.
      client.release(discardConnection || undefined);
    }
  }));

  // Acknowledge an alert. Returns everyone who has now seen it. Safe to call twice.
  app.post('/alerts/:alertId/seen', authenticated(pool, async (request, response) => {
    const alertId = routeParam(request, 'alertId');
    if (!/^\d{1,18}$/.test(alertId)) {
      response.status(404).json({ error: 'Alert not found.' });
      return;
    }

    // Only members of the alert's household may see it, and only alerts can be acknowledged.
    const alert = await pool.query<{ isMember: boolean }>(
      `SELECT EXISTS (
                SELECT 1 FROM household_members hm
                WHERE hm.household_id = p.household_id AND hm.user_id = $2
              ) AS "isMember"
       FROM posts p
       WHERE p.id = $1 AND p.is_alert`,
      [alertId, request.authUser.id]
    );
    if (alert.rows.length === 0) {
      response.status(404).json({ error: 'Alert not found.' });
      return;
    }
    if (!alert.rows[0].isMember) {
      response.status(403).json({ error: 'User is not a member of this conversation.' });
      return;
    }

    await pool.query(
      `INSERT INTO alert_seen (post_id, user_id) VALUES ($1, $2)
       ON CONFLICT DO NOTHING`,
      [alertId, request.authUser.id]
    );
    const seen = await pool.query<{ username: string }>(
      `SELECT u.display_name AS username
       FROM alert_seen s
       JOIN users u ON u.id = s.user_id
       WHERE s.post_id = $1
       ORDER BY s.seen_at, u.display_name`,
      [alertId]
    );
    response.json({ seenBy: seen.rows.map((row) => row.username) });
  }));

  app.post('/conversations', authenticated(pool, async (request, response) => {
    const body: unknown = request.body;
    if (body !== undefined && !isRecord(body)) {
      response.status(400).json({ error: 'Request body must be a JSON object.' });
      return;
    }
    if (isRecord(body) && body.name !== undefined && typeof body.name !== 'string') {
      response.status(400).json({ error: 'name must be a string.' });
      return;
    }

    const name = isRecord(body) && typeof body.name === 'string'
      ? body.name.trim()
      : `${request.authUser.username}'s household`;
    if (name.length < 1 || name.length > 80) {
      response.status(400).json({ error: 'name must be between 1 and 80 characters.' });
      return;
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const existingMembership = await client.query(
        'SELECT 1 FROM household_members WHERE user_id = $1',
        [request.authUser.id]
      );
      if (existingMembership.rows.length > 0) {
        await client.query('ROLLBACK');
        response.status(409).json({ error: 'User already belongs to a conversation.' });
        return;
      }

      let conversation: { inviteCode: string; name: string };
      for (;;) {
        const inviteCode = randomBytes(3).toString('hex').toUpperCase();
        try {
          const result = await client.query<{ inviteCode: string; name: string }>(
            `INSERT INTO households (name, invite_code, created_by)
             VALUES ($1, $2, $3)
             RETURNING invite_code AS "inviteCode", name`,
            [name, inviteCode, request.authUser.id]
          );
          conversation = result.rows[0];
          break;
        } catch (error) {
          if (!isUniqueViolation(error)) {
            throw error;
          }
          await client.query('ROLLBACK');
          await client.query('BEGIN');
        }
      }
      await client.query(
        `INSERT INTO household_members (household_id, user_id, role)
         SELECT id, $2, 'owner' FROM households WHERE invite_code = $1`,
        [conversation.inviteCode, request.authUser.id]
      );
      await client.query('COMMIT');
      response.status(201).json({ conversation });
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }));

  /**
   * POST /conversations/:inviteCode/members route handler that joins the signed-in user to a household.
   * @param request The authenticated request containing the household invite code
   * @param response The Express response used to confirm membership or report an error
   * @returns A promise that resolves after the handler sends its response
   */
  const joinConversation: RequestHandler = authenticated(pool, async (request, response) => {
    const body: unknown = request.body;
    const routeUsername = routeParam(request, 'username');
    if (routeUsername && routeUsername.toLowerCase() !== request.authUser.username.toLowerCase()) {
      response.status(403).json({ error: 'You can only add your signed-in account.' });
      return;
    }
    if (isRecord(body) && typeof body.username === 'string'
        && body.username.trim().toLowerCase() !== request.authUser.username.toLowerCase()) {
      response.status(403).json({ error: 'You can only add your signed-in account.' });
      return;
    }

    const household = await pool.query<{ id: string }>(
      'SELECT id FROM households WHERE invite_code = $1',
      [routeParam(request, 'inviteCode')]
    );
    if (household.rows.length === 0) {
      response.status(404).json({ error: 'Conversation not found.' });
      return;
    }

    try {
      await pool.query(
        `INSERT INTO household_members (household_id, user_id, role)
         VALUES ($1, $2, 'member')`,
        [household.rows[0].id, request.authUser.id]
      );
    } catch (error) {
      if (isUniqueViolation(error)) {
        response.status(409).json({ error: 'User already belongs to a conversation.' });
        return;
      }
      throw error;
    }
    response.status(201).json({ joined: true, inviteCode: routeParam(request, 'inviteCode') });
  });
  app.post('/conversations/:inviteCode/members', joinConversation);

  /**
   * DELETE /conversations/:inviteCode route handler that lets only the owner delete a household.
   * @param request The authenticated request containing the household invite code
   * @param response The Express response used to confirm deletion or report an error
   * @returns A promise that resolves after the handler sends its response
   */
  const deleteConversation: RequestHandler = authenticated(pool, async (request, response) => {
    const result = await pool.query(
      `DELETE FROM households
       WHERE invite_code = $1 AND created_by = $2
       RETURNING id`,
      [routeParam(request, 'inviteCode'), request.authUser.id]
    );
    if (result.rows.length > 0) {
      response.status(204).end();
      return;
    }

    const exists = await pool.query(
      'SELECT id FROM households WHERE invite_code = $1',
      [routeParam(request, 'inviteCode')]
    );
    response.status(exists.rows.length === 0 ? 404 : 403).json({
      error: exists.rows.length === 0 ? 'Conversation not found.' : 'Only the owner can delete this conversation.',
    });
  });
  app.delete('/conversations/:inviteCode', deleteConversation);

  // Rename a household. Only its current owner may do this (ownership moves when an owner leaves).
  app.patch('/conversations/:inviteCode', authenticated(pool, async (request, response) => {
    const body: unknown = request.body;
    if (!isRecord(body) || typeof body.name !== 'string') {
      response.status(400).json({ error: 'name must be a string.' });
      return;
    }
    const name = body.name.trim();
    if (name.length < 1 || name.length > 80) {
      response.status(400).json({ error: 'name must be between 1 and 80 characters.' });
      return;
    }

    const inviteCode = routeParam(request, 'inviteCode');
    const result = await pool.query<{ inviteCode: string; name: string }>(
      `UPDATE households h
       SET name = $3
       FROM household_members hm
       WHERE h.invite_code = $1
         AND hm.household_id = h.id
         AND hm.user_id = $2
         AND hm.role = 'owner'
       RETURNING h.invite_code AS "inviteCode", h.name`,
      [inviteCode, request.authUser.id, name]
    );
    if (result.rows.length > 0) {
      response.json({ conversation: result.rows[0] });
      return;
    }

    const access = await getConversationAccess(pool, inviteCode, request.authUser.id);
    response.status(access === 'not_found' ? 404 : 403).json({
      error: access === 'not_found' ? 'Conversation not found.' : 'Only the owner can rename this household.',
    });
  }));

  /**
   * DELETE /conversations/:inviteCode/members route handler that removes the signed-in user from a household.
   * @param request The authenticated request containing the household invite code
   * @param response The Express response used to confirm removal or report an error
   * @returns A promise that resolves after the handler sends its response
   */
  const removeConversationMember: RequestHandler = authenticated(pool, async (request, response) => {
    const result = await leaveConversation(pool, routeParam(request, 'inviteCode'), request.authUser);
    if (result === 'not_found') {
      response.status(404).json({ error: 'Conversation not found.' });
      return;
    }
    if (result === 'not_member') {
      response.status(409).json({ error: 'User is not a member of this conversation.' });
      return;
    }
    response.status(204).end();
  });
  app.delete('/conversations/:inviteCode/members', removeConversationMember);

  // US-4-T-15: the owner removes another member (someone who moved out, or joined by mistake).
  // Only the owner may. The owner can't remove themselves this way: "Leave household" (above)
  // handles that and hands ownership on. Their messages, chores and expenses stay, as when leaving.
  app.delete('/conversations/:inviteCode/members/:userId', authenticated(pool, async (request, response) => {
    const inviteCode = routeParam(request, 'inviteCode');
    const userId = routeParam(request, 'userId');

    // The household, and the caller's role in it (null when they aren't in it).
    const household = await pool.query<{ id: string; role: string | null }>(
      `SELECT h.id, hm.role
       FROM households h
       LEFT JOIN household_members hm
         ON hm.household_id = h.id AND hm.user_id = $2
       WHERE h.invite_code = $1`,
      [inviteCode, request.authUser.id]
    );
    if (household.rows.length === 0) {
      response.status(404).json({ error: 'Conversation not found.' });
      return;
    }
    if (household.rows[0].role !== 'owner') {
      response.status(403).json({ error: 'Only the owner can remove members.' });
      return;
    }
    if (userId.toLowerCase() === request.authUser.id.toLowerCase()) {
      response.status(400).json({ error: 'Use Leave household to leave your own household.' });
      return;
    }
    if (!UUID_PATTERN.test(userId)) {
      response.status(404).json({ error: 'Member not found.' });
      return;
    }

    // Limited to this household, so it can never remove someone from another one.
    const removed = await pool.query(
      `DELETE FROM household_members
       WHERE household_id = $1 AND user_id = $2 AND role <> 'owner'
       RETURNING user_id`,
      [household.rows[0].id, userId]
    );
    if (removed.rows.length === 0) {
      response.status(404).json({ error: 'Member not found.' });
      return;
    }
    response.status(204).end();
  }));

  app.delete('/users/:username', authenticated(pool, async (request, response) => {
    if (routeParam(request, 'username').toLowerCase() !== request.authUser.username.toLowerCase()) {
      response.status(403).json({ error: 'You can only delete your signed-in account.' });
      return;
    }
    await deleteUserAccount(pool, request.authUser);
    response.status(204).end();
  }));

  // get all household expenses
  app.get('/conversations/:inviteCode/expenses', authenticated(pool, async (request, response) => {
    const inviteCode = routeParam(request, 'inviteCode');
    const access = await getConversationAccess(pool, inviteCode, request.authUser.id);
    if (access !== 'member') {
      response.status(access === 'not_found' ? 404 : 403).json({
        error: access === 'not_found' ? 'Conversation not found.' : 'User is not a member of this conversation.',
      });
      return;
    }

    const result = await pool.query(
      `SELECT e.id,
              e.title,
              e.amount_cents AS "amountCents",
              e.created_at AS "createdAt",
              u.display_name AS "paidByUsername",
              COALESCE(
                json_agg(
                  json_build_object(
                    'userId', es.user_id,
                    'username', su.display_name,
                    'amountCents', es.amount_cents,
                    'isPaid', es.is_paid
                  )
                ) FILTER (WHERE es.id IS NOT NULL),
                '[]'
              ) AS splits
       FROM expenses e
       JOIN households h ON h.id = e.household_id
       JOIN users u ON u.id = e.paid_by
       LEFT JOIN expense_splits es ON es.expense_id = e.id
       LEFT JOIN users su ON su.id = es.user_id
       WHERE h.invite_code = $1
       GROUP BY e.id, u.display_name
       ORDER BY e.created_at DESC`,
      [inviteCode]
    );

    response.json({ expenses: result.rows });
  }));

  // post a new expense and its splits
  app.post('/conversations/:inviteCode/expenses', authenticated(pool, async (request, response) => {
    const inviteCode = routeParam(request, 'inviteCode');
    const body: unknown = request.body;

    if (
      !isRecord(body) ||
      typeof body.title !== 'string' ||
      typeof body.amountCents !== 'number' ||
      !Array.isArray(body.splits)
    ) {
      response.status(400).json({ error: 'Invalid expense payload.' });
      return;
    }

    const title = body.title.trim();
    if (title.length < 1 || title.length > 100 || body.amountCents <= 0) {
      response.status(400).json({ error: 'Title and a positive amount are required.' });
      return;
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const householdRes = await client.query<{ id: string }>(
        `SELECT h.id
         FROM households h
         JOIN household_members hm ON hm.household_id = h.id
         WHERE h.invite_code = $1 AND hm.user_id = $2`,
        [inviteCode, request.authUser.id]
      );

      if (householdRes.rows.length === 0) {
        await client.query('ROLLBACK');
        response.status(403).json({ error: 'User is not a member of this conversation.' });
        return;
      }

      const householdId = householdRes.rows[0].id;

      const expenseRes = await client.query<{ id: string; createdAt: Date }>(
        `INSERT INTO expenses (household_id, paid_by, title, amount_cents)
         VALUES ($1, $2, $3, $4)
         RETURNING id, created_at AS "createdAt"`,
        [householdId, request.authUser.id, title, Math.round(body.amountCents)]
      );
      const expenseId = expenseRes.rows[0].id;

      for (const split of body.splits) {
        if (
          !isRecord(split) ||
          typeof split.userId !== 'string' ||
          !UUID_PATTERN.test(split.userId) ||
          typeof split.amountCents !== 'number'
        ) {
          throw new Error('INVALID_SPLIT_DATA');
        }
        await client.query(
          `INSERT INTO expense_splits (expense_id, user_id, amount_cents, is_paid)
           VALUES ($1, $2, $3, $4)`,
          [expenseId, split.userId, Math.round(split.amountCents), split.userId === request.authUser.id]
        );
      }

      await client.query('COMMIT');
      response.status(201).json({
        expense: {
          id: expenseId,
          title,
          amountCents: Math.round(body.amountCents),
          paidByUsername: request.authUser.username,
          createdAt: expenseRes.rows[0].createdAt,
          splits: body.splits,
        },
      });
      void notifyExpenseAdded(pool, expenseId, request.authUser);
    } catch (error) {
      await client.query('ROLLBACK');
      if (error instanceof Error && error.message === 'INVALID_SPLIT_DATA') {
        response.status(400).json({ error: 'Invalid split user IDs or amounts.' });
        return;
      }
      throw error;
    } finally {
      client.release();
    }
  }));

  // delete an expense (and its splits); only the member who paid for it may delete it
  app.delete('/conversations/:inviteCode/expenses/:expenseId', authenticated(pool, async (request, response) => {
    const inviteCode = routeParam(request, 'inviteCode');
    const expenseId = routeParam(request, 'expenseId');
    const access = await getConversationAccess(pool, inviteCode, request.authUser.id);
    if (access !== 'member') {
      response.status(access === 'not_found' ? 404 : 403).json({
        error: access === 'not_found' ? 'Conversation not found.' : 'User is not a member of this conversation.',
      });
      return;
    }
    if (!UUID_PATTERN.test(expenseId)) {
      response.status(404).json({ error: 'Expense not found.' });
      return;
    }

    const found = await pool.query<{ paidBy: string }>(
      `SELECT e.paid_by AS "paidBy"
       FROM expenses e
       JOIN households h ON h.id = e.household_id
       WHERE e.id = $1 AND h.invite_code = $2`,
      [expenseId, inviteCode]
    );
    if (found.rows.length === 0) {
      response.status(404).json({ error: 'Expense not found.' });
      return;
    }
    if (found.rows[0].paidBy !== request.authUser.id) {
      response.status(403).json({ error: 'Only the person who added an expense can delete it.' });
      return;
    }

    // expense_splits rows go with it (ON DELETE CASCADE)
    await pool.query('DELETE FROM expenses WHERE id = $1', [expenseId]);
    response.status(204).end();
  }));

  // Mark one person's share of an expense as paid back (or not). The person who owes it can mark
  // their own share, and the person who paid the bill can mark anyone's. Body: { isPaid: boolean }.
  app.patch('/conversations/:inviteCode/expenses/:expenseId/splits/:userId', authenticated(pool, async (request, response) => {
    const inviteCode = routeParam(request, 'inviteCode');
    const expenseId = routeParam(request, 'expenseId');
    const userId = routeParam(request, 'userId');
    const body: unknown = request.body;
    if (!isRecord(body) || typeof body.isPaid !== 'boolean') {
      response.status(400).json({ error: 'isPaid must be true or false.' });
      return;
    }
    const access = await getConversationAccess(pool, inviteCode, request.authUser.id);
    if (access !== 'member') {
      response.status(access === 'not_found' ? 404 : 403).json({
        error: access === 'not_found' ? 'Conversation not found.' : 'User is not a member of this conversation.',
      });
      return;
    }
    if (!UUID_PATTERN.test(expenseId) || !UUID_PATTERN.test(userId)) {
      response.status(404).json({ error: 'Share not found.' });
      return;
    }

    const found = await pool.query<{ paidBy: string }>(
      `SELECT e.paid_by AS "paidBy"
       FROM expense_splits es
       JOIN expenses e ON e.id = es.expense_id
       JOIN households h ON h.id = e.household_id
       WHERE es.expense_id = $1 AND es.user_id = $2 AND h.invite_code = $3`,
      [expenseId, userId, inviteCode]
    );
    if (found.rows.length === 0) {
      response.status(404).json({ error: 'Share not found.' });
      return;
    }
    const { paidBy } = found.rows[0];
    if (userId === paidBy) {
      response.status(400).json({ error: 'The person who paid the bill has nothing to pay back.' });
      return;
    }
    if (request.authUser.id !== userId && request.authUser.id !== paidBy) {
      response.status(403).json({ error: 'Only that roommate or the person who paid can change this share.' });
      return;
    }

    await pool.query(
      'UPDATE expense_splits SET is_paid = $3 WHERE expense_id = $1 AND user_id = $2',
      [expenseId, userId, body.isPaid]
    );
    response.json({ split: { expenseId, userId, isPaid: body.isPaid } });
  }));

  registerChoreRoutes(app, pool);
  registerExpenseRoutes(app, pool);
}
