/**
 * Roomie Chores API
 * 
 * Provides functions to manage chores, chore lists, chore items, and chore-related API routes in PostgreSQL.
 * 
 * All error messages are logged to the console.
 * Austin LaMarche
 */

import type { Express, Response } from 'express';
import type { Pool } from 'pg';
import {
  authenticated,
  getConversationAccess,
  isRecord,
  routeParam,
  UUID_PATTERN,
  type AuthUser,
} from './routes.ts';
import { notifyHousehold, notifyUsers } from './notifications.ts';

const MAX_TITLE_LENGTH = 80;
const MAX_ITEM_LENGTH = 200;
const ITEM_ID_PATTERN = /^\d{1,18}$/;
// A due time may be this far in the past, because a phone's clock can be a little off from ours.
const DUE_AT_GRACE_MS = 5 * 60 * 1000;
// And at most this far ahead.
const DUE_AT_MAX_AHEAD_MS = 366 * 24 * 60 * 60 * 1000;
// An ISO date and time with a time zone, e.g. 2026-11-21T18:00:00.000Z or 2026-11-21T10:00-08:00.
const DUE_AT_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;
const DUE_AT_FORMAT_ERROR = 'dueAt must be a date and time like 2026-11-21T18:00:00.000Z, or null.';

export interface ChoreItem {
  id: string;
  text: string;
  isDone: boolean;
  doneBy: string | null;
  doneAt: string | null;
  createdAt: string;
  // When the chore should be done by, or null if it has no due time.
  dueAt: string | null;
}

export type DueAtResult = { ok: true; dueAt: Date | null } | { ok: false; error: string };

/**
 * Checks the optional due time sent when adding a chore.
 * Leaving it out or sending null means no due time. Otherwise it must be a real ISO date and time
 * with a time zone, not in the past, and within about a year.
 * @param value The dueAt field from the request body.
 * @param now The current time.
 * @returns The due time (or null), or the error to send back.
 */
export function parseDueAt(value: unknown, now: Date): DueAtResult {
  if (value === undefined || value === null) return { ok: true, dueAt: null };
  const parts = typeof value === 'string' ? DUE_AT_PATTERN.exec(value) : null;
  if (!parts) return { ok: false, error: DUE_AT_FORMAT_ERROR };

  // JavaScript quietly turns Feb 30 into Mar 2 and accepts 24:00, so check the parts ourselves.
  const [year, month, day, hour, minute, second] = parts.slice(1, 7).map((part) => Number(part ?? 0));
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth || hour > 23 || minute > 59 || second > 59) {
    return { ok: false, error: DUE_AT_FORMAT_ERROR };
  }
  const dueAt = new Date(value as string);
  if (Number.isNaN(dueAt.getTime())) return { ok: false, error: DUE_AT_FORMAT_ERROR };

  if (dueAt.getTime() < now.getTime() - DUE_AT_GRACE_MS) {
    return { ok: false, error: 'dueAt cannot be in the past.' };
  }
  if (dueAt.getTime() > now.getTime() + DUE_AT_MAX_AHEAD_MS) {
    return { ok: false, error: 'dueAt must be within a year from now.' };
  }
  return { ok: true, dueAt };
}

export interface ChoreList {
  id: string;
  title: string;
  assignee: string | null;
  createdBy: string | null;
  createdAt: string;
  items: ChoreItem[];
}

const ITEM_COLUMNS = `
  ci.id::text AS id,
  ci.body AS text,
  ci.is_done AS "isDone",
  done_user.display_name AS "doneBy",
  ci.done_at AS "doneAt",
  ci.created_at AS "createdAt",
  ci.due_at AS "dueAt"`;

  /**
   * Converts a database row to a chore item.
   * @param row A row in the database.
   * @returns The chore item.
   */
function toItem(row: Record<string, unknown>): ChoreItem {
  return {
    id: String(row.id),
    text: String(row.text),
    isDone: Boolean(row.isDone),
    doneBy: (row.doneBy as string | null) ?? null,
    doneAt: row.doneAt ? (row.doneAt as Date).toISOString() : null,
    createdAt: (row.createdAt as Date).toISOString(),
    dueAt: row.dueAt ? (row.dueAt as Date).toISOString() : null,
  };
}

/**
 * Sends an access error response based on the access level.
 * @param response The error response object to send the error to.
 * @param access The access level to check.
 * @returns A boolean indicating whether an error was sent.
 */
function sendAccessError(
  response: Response,
  access: 'not_found' | 'not_member' | 'member'
): boolean {
  if (access === 'not_found') {
    response.status(404).json({ error: 'Conversation not found.' });
    return true;
  }
  if (access === 'not_member') {
    response.status(403).json({ error: 'User is not a member of this conversation.' });
    return true;
  }
  return false;
}

/**
 * Checks if a user has access to a specific chore list.
 * @param pool - The database pool.
 * @param listId - The ID of the chore list.
 * @param userId - The ID of the user.
 * @returns A promise resolving to the access level ('member', 'not_member', or 'not_found').
 */
async function listAccess(pool: Pool, listId: string, userId: string) {
  if (!UUID_PATTERN.test(listId)) return 'not_found' as const;
  const result = await pool.query<{ isMember: boolean; assignedTo: string | null }>(
    `SELECT cl.assigned_to::text AS "assignedTo",
            EXISTS (
       SELECT 1 FROM household_members hm
       WHERE hm.household_id = cl.household_id AND hm.user_id = $2
     ) AS "isMember"
     FROM chore_lists cl WHERE cl.id = $1`,
    [listId, userId]
  );
  if (result.rows.length === 0) return 'not_found' as const;
  return {
    access: result.rows[0].isMember ? ('member' as const) : ('not_member' as const),
    assignedTo: result.rows[0].assignedTo,
  };
}

/**
 * Used by PATCH /chores/items/:itemId route to check if a user has access to a specific chore item.
 * Checks if a user has access to a specific chore item.
 * @param pool The database pool to use for the query.
 * @param itemId The chore item ID to check access for.
 * @param userId The user ID to check access for.
 * @returns A promise resolving to the access level ('member', 'not_member', or 'not_found').
 */
async function itemAccess(pool: Pool, itemId: string, userId: string) {
  if (!ITEM_ID_PATTERN.test(itemId)) return 'not_found' as const;
  const result = await pool.query<{ isMember: boolean; assignedTo: string | null }>(
    `SELECT cl.assigned_to::text AS "assignedTo",
            EXISTS (
       SELECT 1 FROM household_members hm
       WHERE hm.household_id = cl.household_id AND hm.user_id = $2
     ) AS "isMember"
     FROM chore_items ci JOIN chore_lists cl ON cl.id = ci.list_id
     WHERE ci.id = $1`,
    [itemId, userId]
  );
  if (result.rows.length === 0) return 'not_found' as const;
  return {
    access: result.rows[0].isMember ? ('member' as const) : ('not_member' as const),
    assignedTo: result.rows[0].assignedTo,
  };
}

function notFound(response: Response, what: string): void {
  response.status(404).json({ error: `${what} not found.` });
}

function forbidden(response: Response): void {
  response.status(403).json({ error: 'User is not a member of this conversation.' });
}

function ownChoresForbidden(response: Response): void {
  response.status(403).json({ error: 'You can only manage your own chores.' });
}

/**
 * Used by POST /conversations/:inviteCode/chores route to send notifications when a new chore is added.
 * Creates a notification for a new chore added to a list. 
 * If the chore list is assigned to a specific user, only that user will be notified. 
 * If the chore list is unassigned, all members of the household will be notified.
 * @param pool The database pool to use for the query.
 * @param listId The ID of the chore list where the new chore was added.
 * @param text The text of the new chore that was added.
 * @param author The user who added the new chore.
 * @returns A promise resolving to void.
 */
async function notifyChoreAdded(pool: Pool, listId: string, text: string, author: AuthUser): Promise<void> {
  try {
    const list = await pool.query<{ title: string; householdId: string; assignedTo: string | null }>(
      `SELECT title, household_id AS "householdId", assigned_to AS "assignedTo"
       FROM chore_lists WHERE id = $1`,
      [listId]
    );
    if (list.rows.length === 0) return;
    const { title, householdId, assignedTo } = list.rows[0];
    const message = {
      title: `New chore in ${title}`,
      body: `${author.username}: ${text}`,
      data: { type: 'chore', listId },
    };
    if (assignedTo === null) {
      await notifyHousehold(pool, householdId, author.id, message);
    } else if (assignedTo !== author.id) {
      await notifyUsers(pool, [assignedTo], message);
    }
  } catch (error) {
    console.error('Chore notification failed:', error);
  }
}

/**
 * Registers the chore-related API routes with the provided Express application and database pool.
 * @param app The Express application to register routes with.
 * @param pool The express database pool to use for database queries.
 */
export function registerChoreRoutes(app: Express, pool: Pool): void {
  app.get('/conversations/:inviteCode/chores', authenticated(pool, async (request, response) => {
    const inviteCode = routeParam(request, 'inviteCode');
    if (sendAccessError(response, await getConversationAccess(pool, inviteCode, request.authUser.id))) return;

    const lists = await pool.query(
      `SELECT cl.id, cl.title, assignee.display_name AS assignee,
              creator.display_name AS "createdBy", cl.created_at AS "createdAt"
       FROM chore_lists cl
       JOIN households h ON h.id = cl.household_id
       LEFT JOIN users assignee ON assignee.id = cl.assigned_to
       LEFT JOIN users creator ON creator.id = cl.created_by
       WHERE h.invite_code = $1
       ORDER BY cl.created_at, cl.id`,
      [inviteCode]
    );
    const items = await pool.query(
      `SELECT ci.list_id AS "listId", ${ITEM_COLUMNS}
       FROM chore_items ci
       JOIN chore_lists cl ON cl.id = ci.list_id
       JOIN households h ON h.id = cl.household_id
       LEFT JOIN users done_user ON done_user.id = ci.done_by
       WHERE h.invite_code = $1
       ORDER BY ci.created_at, ci.id`,
      [inviteCode]
    );

    const byList = new Map<string, ChoreItem[]>();
    for (const row of items.rows) {
      const listItems = byList.get(row.listId) ?? [];
      listItems.push(toItem(row));
      byList.set(row.listId, listItems);
    }
    const choreLists: ChoreList[] = lists.rows.map((row) => ({
      id: row.id,
      title: row.title,
      assignee: row.assignee,
      createdBy: row.createdBy,
      createdAt: row.createdAt.toISOString(),
      items: byList.get(row.id) ?? [],
    }));
    response.json({ choreLists });
  }));

  app.post('/conversations/:inviteCode/chores', authenticated(pool, async (request, response) => {
    const inviteCode = routeParam(request, 'inviteCode');
    if (sendAccessError(response, await getConversationAccess(pool, inviteCode, request.authUser.id))) return;

    const body: unknown = request.body ?? {};
    if (!isRecord(body)) {
      response.status(400).json({ error: 'Request body must be a JSON object.' });
      return;
    }
    if (body.title !== undefined && typeof body.title !== 'string') {
      response.status(400).json({ error: 'title must be a string.' });
      return;
    }
    if (body.assignee !== undefined && body.assignee !== null && typeof body.assignee !== 'string') {
      response.status(400).json({ error: 'assignee must be a username or null.' });
      return;
    }

    let assigneeId: string | null = request.authUser.id;
    let assigneeName: string | null = request.authUser.username;
    if (body.assignee === null) {
      assigneeId = null;
      assigneeName = null;
    } else if (typeof body.assignee === 'string') {
      const member = await pool.query<{ id: string; username: string }>(
        `SELECT u.id, u.display_name AS username
         FROM households h
         JOIN household_members hm ON hm.household_id = h.id
         JOIN users u ON u.id = hm.user_id
         WHERE h.invite_code = $1 AND lower(u.display_name) = lower($2)`,
        [inviteCode, body.assignee.trim()]
      );
      if (member.rows.length === 0) {
        response.status(400).json({ error: 'assignee is not a member of this conversation.' });
        return;
      }
      assigneeId = member.rows[0].id;
      assigneeName = member.rows[0].username;
    }

    const title = typeof body.title === 'string' && body.title.trim()
      ? body.title.trim()
      : assigneeName ? `${assigneeName}'s chores` : 'House chores';
    if (title.length > MAX_TITLE_LENGTH) {
      response.status(400).json({ error: `title must be at most ${MAX_TITLE_LENGTH} characters.` });
      return;
    }

    const result = await pool.query<{ id: string; createdAt: Date }>(
      `INSERT INTO chore_lists (household_id, title, assigned_to, created_by)
       SELECT id, $2, $3, $4 FROM households WHERE invite_code = $1
       RETURNING id, created_at AS "createdAt"`,
      [inviteCode, title, assigneeId, request.authUser.id]
    );
    if (assigneeId && assigneeId !== request.authUser.id) {
      void notifyUsers(pool, [assigneeId], {
        title: 'New chore list',
        body: `${request.authUser.username} assigned you "${title}"`,
        data: { type: 'chore', listId: result.rows[0].id },
      });
    }
    const choreList: ChoreList = {
      id: result.rows[0].id,
      title,
      assignee: assigneeName,
      createdBy: request.authUser.username,
      createdAt: result.rows[0].createdAt.toISOString(),
      items: [],
    };
    response.status(201).json({ choreList });
  }));

  app.delete('/chores/:listId', authenticated(pool, async (request, response) => {
    const listId = routeParam(request, 'listId');
    const access = await listAccess(pool, listId, request.authUser.id);
    if (access === 'not_found') return notFound(response, 'Chore list');
    if (access.access === 'not_member') return forbidden(response);
    if (access.assignedTo !== null && access.assignedTo !== request.authUser.id) {
      return ownChoresForbidden(response);
    }

    await pool.query('DELETE FROM chore_lists WHERE id = $1', [listId]);
    response.status(204).end();
  }));

  app.post('/chores/:listId/items', authenticated(pool, async (request, response) => {
    const listId = routeParam(request, 'listId');
    const access = await listAccess(pool, listId, request.authUser.id);
    if (access === 'not_found') return notFound(response, 'Chore list');
    if (access.access === 'not_member') return forbidden(response);
    if (access.assignedTo !== null && access.assignedTo !== request.authUser.id) {
      return ownChoresForbidden(response);
    }

    const body: unknown = request.body;
    const text = isRecord(body) && typeof body.text === 'string' ? body.text.trim() : '';
    if (text.length < 1 || text.length > MAX_ITEM_LENGTH) {
      response.status(400).json({ error: `text must be between 1 and ${MAX_ITEM_LENGTH} characters.` });
      return;
    }
    // Optional: when the chore should be done by.
    const due = parseDueAt(isRecord(body) ? body.dueAt : undefined, new Date());
    if (!due.ok) {
      response.status(400).json({ error: due.error });
      return;
    }

    const result = await pool.query(
      `INSERT INTO chore_items (list_id, body, created_by, due_at)
       VALUES ($1, $2, $3, $4)
       RETURNING id::text AS id, body AS text, is_done AS "isDone",
                 NULL::text AS "doneBy", done_at AS "doneAt", created_at AS "createdAt",
                 due_at AS "dueAt"`,
      [listId, text, request.authUser.id, due.dueAt]
    );
    response.status(201).json({ item: toItem(result.rows[0]) });
    void notifyChoreAdded(pool, listId, text, request.authUser);
  }));

  app.patch('/chores/items/:itemId', authenticated(pool, async (request, response) => {
    const itemId = routeParam(request, 'itemId');
    const body: unknown = request.body;
    if (!isRecord(body) || typeof body.isDone !== 'boolean') {
      response.status(400).json({ error: 'isDone must be true or false.' });
      return;
    }

    const access = await itemAccess(pool, itemId, request.authUser.id);
    if (access === 'not_found') return notFound(response, 'Chore item');
    if (access.access === 'not_member') return forbidden(response);
    if (access.assignedTo !== null && access.assignedTo !== request.authUser.id) {
      return ownChoresForbidden(response);
    }

    const result = await pool.query(
      `WITH updated AS (
         UPDATE chore_items
         SET is_done = $2,
             done_by = CASE WHEN $2 THEN $3::uuid END,
             done_at = CASE WHEN $2 THEN now() END
         WHERE id = $1
         RETURNING *
       )
       SELECT ${ITEM_COLUMNS.replaceAll('ci.', 'updated.')}
       FROM updated
       LEFT JOIN users done_user ON done_user.id = updated.done_by`,
      [itemId, body.isDone, request.authUser.id]
    );
    response.json({ item: toItem(result.rows[0]) });
  }));

  app.delete('/chores/items/:itemId', authenticated(pool, async (request, response) => {
    const itemId = routeParam(request, 'itemId');
    const access = await itemAccess(pool, itemId, request.authUser.id);
    if (access === 'not_found') return notFound(response, 'Chore item');
    if (access.access === 'not_member') return forbidden(response);
    if (access.assignedTo !== null && access.assignedTo !== request.authUser.id) {
      return ownChoresForbidden(response);
    }

    await pool.query('DELETE FROM chore_items WHERE id = $1', [itemId]);
    response.status(204).end();
  }));
}
