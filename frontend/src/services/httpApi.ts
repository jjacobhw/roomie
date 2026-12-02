// Talks to the real backend (backend/routes.ts) over HTTP. Same functions as mockApi.ts,
// so the screens don't know which one they're using.
// Everything except sign up and sign in needs the token from signUp/signIn.
import { API_URL } from '../config.ts';
import { CHORE_ITEM_MAX_LENGTH } from '../types/chores.ts';
import { EXPENSE_MAX_CENTS, EXPENSE_TITLE_MAX_LENGTH, type Expense, type NewExpense } from '../types/expenses.ts';
import type { ChoreItem, ChoreList, NewChoreList } from '../types/chores.ts';
import { sortMembers } from '../utils/members.ts';
import { MessagingError, checkAttachment } from '../types/messaging.ts';
import type {
  AuthUser,
  ConversationSummary,
  HouseholdMember,
  Message,
  MessageAttachment,
  MessagingErrorCode,
  PickedFile,
  Session,
  UploadedAttachment,
} from '../types/messaging.ts';

const REQUEST_TIMEOUT_MS = 8000;
const UPLOAD_TIMEOUT_MS = 60000; // the file itself can be several MB

// Which request failed decides what a status code means (401 on sign in is a wrong password,
// 401 anywhere else is an expired session).
type Context = 'signup' | 'signin' | 'send' | 'upload' | 'username' | 'deleteExpense' | 'other';

// Turn a failed HTTP response into the same errors the mock throws.
export function errorFromResponse(
  status: number,
  body: unknown,
  retryAfterHeader: string | null = null,
  context: Context = 'other',
): MessagingError {
  const data = (body ?? {}) as { error?: unknown; retryAfterMs?: unknown };
  const text = typeof data.error === 'string' && data.error ? data.error : undefined;

  let code: MessagingErrorCode;
  let fallback: string;
  switch (status) {
    case 400:
      code = context === 'send' ? 'EMPTY_MESSAGE' : 'INVALID_INPUT';
      fallback = 'That wasn’t accepted';
      break;
    case 401:
      code = context === 'signin' ? 'INVALID_CREDENTIALS' : 'UNAUTHENTICATED';
      fallback = context === 'signin' ? 'Invalid username or password' : 'Please sign in again';
      break;
    case 403:
      code = 'NOT_A_MEMBER';
      fallback = context === 'deleteExpense' ? 'Only the person who added an expense can delete it.' : 'You’re not in this household';
      break;
    case 413:
      code = 'FILE_TOO_LARGE';
      fallback = 'That file is too large';
      break;
    case 415:
      code = 'UNSUPPORTED_FILE';
      fallback = 'That file type can’t be sent';
      break;
    case 404:
      code = 'CONVERSATION_NOT_FOUND';
      // A 404 with no explanation on a delete means the server has no delete route at all yet.
      fallback = context === 'deleteExpense' ? 'This server can’t delete expenses yet.' : 'Household not found';
      break;
    case 409:
      code = context === 'signup' || context === 'username' ? 'USERNAME_TAKEN' : 'ALREADY_IN_CONVERSATION';
      fallback = context === 'signup' || context === 'username' ? 'That username is taken' : 'Already in a household';
      break;
    case 429:
      code = 'RATE_LIMITED';
      fallback = 'Please wait before sending another message';
      break;
    default:
      code = 'SERVER_ERROR';
      fallback = 'Something went wrong on the server';
  }

  // The server says how long to wait in the Retry-After header (seconds); a body value wins.
  let retryAfterMs: number | undefined;
  if (typeof data.retryAfterMs === 'number') {
    retryAfterMs = data.retryAfterMs;
  } else if (retryAfterHeader !== null && retryAfterHeader.trim() !== '') {
    const seconds = Number(retryAfterHeader);
    if (Number.isFinite(seconds) && seconds >= 0) retryAfterMs = seconds * 1000;
  }
  return new MessagingError(code, text ?? fallback, retryAfterMs);
}

// Older servers send an empty list (or nothing); skip anything that isn't a complete attachment.
function parseAttachments(raw: unknown): MessageAttachment[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    const a = (item ?? {}) as Record<string, unknown>;
    if (typeof a.id !== 'string' || typeof a.url !== 'string') return [];
    return [
      {
        id: a.id,
        url: a.url,
        fileName: typeof a.fileName === 'string' ? a.fileName : 'file',
        contentType: typeof a.contentType === 'string' ? a.contentType : 'application/octet-stream',
        sizeBytes: typeof a.sizeBytes === 'number' ? a.sizeBytes : 0,
      },
    ];
  });
}

// Accept what the server sends and return exactly the Message the UI expects.
// The server sends no id, so build one from the content. It must come out the same whether
// the message arrives in a send response or in a later poll, otherwise it shows up twice.
export function parseMessage(raw: unknown): Message {
  const m = (raw ?? {}) as Record<string, unknown>;
  const username = String(m.username ?? 'unknown');
  const messageText = String(m.messageText ?? '');
  const parsed = new Date(String(m.timestamp));
  const timestamp = isNaN(parsed.getTime()) ? new Date(0).toISOString() : parsed.toISOString();
  const attachments = parseAttachments(m.attachments);
  const attachmentIds = attachments.map((a) => a.id).join(',');
  const id =
    m.id !== undefined && m.id !== null
      ? String(m.id)
      : `${timestamp}|${username}|${messageText}|${attachmentIds}`;
  const isAlert = m.isAlert === true;
  const seenBy = isAlert && Array.isArray(m.seenBy) ? m.seenBy.map(String) : [];
  return { id, username, messageText, timestamp, attachments, isAlert, seenBy };
}

type RequestOptions = {
  token?: string;
  body?: unknown;
  context?: Context;
};

async function request(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, options: RequestOptions = {}): Promise<any> {
  const { token, body, context = 'other' } = options;
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  let response: Response;
  try {
    response = await fetch(`${API_URL}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
  } catch {
    throw new MessagingError('NETWORK_ERROR', 'Can’t reach the server. Check your connection.');
  } finally {
    clearTimeout(timer);
  }

  let data: unknown = null;
  try {
    data = await response.json();
  } catch {
    // An empty body (204) or non-JSON body is fine on success; errors fall back to a generic message.
  }
  if (!response.ok) {
    throw errorFromResponse(response.status, data, response.headers.get('Retry-After'), context);
  }
  return data;
}

const enc = encodeURIComponent;

function parseSession(data: any): Session {
  const user = data?.user as AuthUser | undefined;
  if (!user || typeof user.id !== 'string' || typeof user.username !== 'string' || typeof data?.token !== 'string') {
    throw new MessagingError('SERVER_ERROR', 'The server sent an unexpected sign-in response');
  }
  return { user: { id: user.id, username: user.username }, token: data.token };
}

export async function signUp(username: string, password: string): Promise<Session> {
  return parseSession(await request('POST', '/users', { body: { username, password }, context: 'signup' }));
}

export async function signIn(username: string, password: string): Promise<Session> {
  return parseSession(await request('POST', '/sessions', { body: { username, password }, context: 'signin' }));
}

// idToken is the Firebase ID token from Google sign in; the backend verifies it and returns a normal session.
export async function signInWithGoogle(idToken: string): Promise<Session> {
  return parseSession(await request('POST', '/sessions/google', { body: { idToken }, context: 'other' }));
}

export async function signOut(token: string): Promise<void> {
  await request('DELETE', '/sessions', { token });
}

// US-4-T-12: tell the server this phone's Expo push token, so it can send notifications here.
export async function registerPushToken(token: string, pushToken: string, platform: 'ios' | 'android'): Promise<void> {
  await request('POST', '/push-tokens', { token, body: { token: pushToken, platform } });
}

// US-4-T-12: stop notifications to this phone (on log out, while the session still works).
export async function unregisterPushToken(token: string, pushToken: string): Promise<void> {
  await request('DELETE', '/push-tokens', { token, body: { token: pushToken } });
}

export async function changeUsername(token: string, username: string): Promise<AuthUser> {
  const data = await request('PATCH', '/users/me', {
    token,
    body: { username },
    context: 'username',
  });
  const saved = data?.user;
  if (!saved || typeof saved.id !== 'string' || typeof saved.username !== 'string') {
    throw new MessagingError('SERVER_ERROR', 'The server sent an unexpected username response');
  }
  return { id: saved.id, username: saved.username };
}

export const renameUsername = changeUsername;

// The household this user is already in, or null. Used right after sign in to skip the Join screen.
export async function getMyConversation(token: string): Promise<ConversationSummary | null> {
  const data = await request('GET', '/conversations', { token });
  const first = Array.isArray(data?.conversations) ? data.conversations[0] : undefined;
  if (!first || typeof first.inviteCode !== 'string') return null;
  return {
    inviteCode: first.inviteCode,
    name: typeof first.name === 'string' ? first.name : '',
    users: Array.isArray(first.users) ? first.users.map(String) : [],
  };
}

export async function createConversation(token: string): Promise<string> {
  const data = await request('POST', '/conversations', { token });
  const inviteCode = data?.conversation?.inviteCode;
  if (typeof inviteCode !== 'string') {
    throw new MessagingError('SERVER_ERROR', 'The server didn’t return an invite code');
  }
  return inviteCode;
}

export async function joinConversation(token: string, inviteCode: string): Promise<void> {
  await request('POST', `/conversations/${enc(inviteCode)}/members`, { token });
}

// Everyone in the household, owner first, then by name.
export async function getMembers(token: string, inviteCode: string): Promise<HouseholdMember[]> {
  const data = await request('GET', `/conversations/${enc(inviteCode)}/users`, { token });
  const list: unknown[] = Array.isArray(data?.users) ? data.users : [];
  return sortMembers(
    list.flatMap((item) => {
      const u = (item ?? {}) as Record<string, unknown>;
      if (typeof u.username !== 'string') return [];
      const member: HouseholdMember = { username: u.username, role: u.role === 'owner' ? 'owner' : 'member' };
      if (typeof u.id === 'string') member.id = u.id;
      return [member];
    }),
  );
}

// Owner only. Returns the name as the server saved it (trimmed).
export async function renameConversation(token: string, inviteCode: string, name: string): Promise<string> {
  const data = await request('PATCH', `/conversations/${enc(inviteCode)}`, { token, body: { name } });
  const saved = data?.conversation?.name;
  if (typeof saved !== 'string') {
    throw new MessagingError('SERVER_ERROR', 'The server sent an unexpected rename response');
  }
  return saved;
}

// If the owner leaves, the server hands ownership to the longest-standing member
// (or deletes the household when nobody is left).
export async function leaveConversation(token: string, inviteCode: string): Promise<void> {
  await request('DELETE', `/conversations/${enc(inviteCode)}/members`, { token });
}

// US-4-T-15: the owner removes another member, by account id. Only the owner may (403 otherwise).
export async function removeMember(token: string, inviteCode: string, memberId: string): Promise<void> {
  await request('DELETE', `/conversations/${enc(inviteCode)}/members/${enc(memberId)}`, { token });
}

export async function getMessages(token: string, inviteCode: string): Promise<Message[]> {
  const data = await request('GET', `/messages/${enc(inviteCode)}`, { token });
  const list: unknown[] = Array.isArray(data?.messages) ? data.messages : [];
  return list.map(parseMessage);
}

// attachmentIds are files already uploaded with uploadAttachment; a message may be only files.
export async function sendMessage(
  token: string,
  inviteCode: string,
  messageText: string,
  attachmentIds: string[] = [],
  isAlert = false,
): Promise<Message> {
  const text = messageText.trim();
  if (!text && attachmentIds.length === 0) throw new MessagingError('EMPTY_MESSAGE', 'Message is empty');

  // Only send the optional fields that are in use, so older servers see the same body as before.
  const body: Record<string, unknown> = { messageText: text };
  if (attachmentIds.length > 0) body.attachmentIds = attachmentIds;
  if (isAlert) body.isAlert = true;
  const data = await request('POST', `/messages/${enc(inviteCode)}`, { token, body, context: 'send' });
  return parseMessage(data?.message);
}

// Mark an alert as seen by you. Returns everyone who has seen it so far.
export async function markAlertSeen(token: string, alertId: string): Promise<string[]> {
  const data = await request('POST', `/alerts/${enc(alertId)}/seen`, { token });
  return Array.isArray(data?.seenBy) ? data.seenBy.map(String) : [];
}

// Three steps, like the backend: get a presigned URL, send the bytes straight to storage,
// then tell the server the upload is done so it can mark the file complete.
export async function uploadAttachment(
  token: string,
  inviteCode: string,
  file: PickedFile,
): Promise<UploadedAttachment> {
  checkAttachment(file);

  const slot = await request('POST', `/conversations/${enc(inviteCode)}/attachments`, {
    token,
    body: { fileName: file.name, contentType: file.mimeType, sizeBytes: file.sizeBytes },
    context: 'upload',
  });
  if (typeof slot?.attachmentId !== 'string' || typeof slot?.uploadUrl !== 'string') {
    throw new MessagingError('SERVER_ERROR', 'The server sent an unexpected upload response');
  }

  // The storage service checks the signature, so send exactly the headers the server told us to.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPLOAD_TIMEOUT_MS);
  try {
    const bytes = await (await fetch(file.uri)).blob();
    const put = await fetch(slot.uploadUrl, {
      method: slot.uploadMethod ?? 'PUT',
      // No Authorization header here: the URL itself carries the permission.
      headers: slot.uploadHeaders ?? { 'Content-Type': file.mimeType },
      body: bytes,
      signal: controller.signal,
    });
    if (!put.ok) throw new MessagingError('SERVER_ERROR', 'The file could not be uploaded');
  } catch (e) {
    if (e instanceof MessagingError) throw e;
    throw new MessagingError('NETWORK_ERROR', 'Can’t reach the server. Check your connection.');
  } finally {
    clearTimeout(timer);
  }

  const done = await request('POST', `/attachments/${enc(slot.attachmentId)}/complete`, {
    token,
    context: 'upload',
  });
  const a = done?.attachment;
  if (!a || a.status !== 'complete') {
    throw new MessagingError('SERVER_ERROR', 'The server did not confirm the upload');
  }
  return { id: a.id, fileName: a.fileName, contentType: a.contentType, sizeBytes: a.sizeBytes };
}

// ---- Chores -----------------------------------------------------------------------------------

// Accept what the server sends and return exactly the ChoreItem the UI expects.
export function parseChoreItem(raw: unknown): ChoreItem {
  const i = (raw ?? {}) as Record<string, unknown>;
  const isDone = Boolean(i.isDone);
  return {
    id: String(i.id ?? ''),
    text: String(i.text ?? ''),
    isDone,
    doneBy: isDone && typeof i.doneBy === 'string' ? i.doneBy : null,
    doneAt: isDone && typeof i.doneAt === 'string' ? i.doneAt : null,
    createdAt: typeof i.createdAt === 'string' ? i.createdAt : new Date(0).toISOString(),
    dueAt: typeof i.dueAt === 'string' ? i.dueAt : null,
  };
}

export function parseChoreList(raw: unknown): ChoreList {
  const l = (raw ?? {}) as Record<string, unknown>;
  return {
    id: String(l.id ?? ''),
    title: String(l.title ?? ''),
    assignee: typeof l.assignee === 'string' ? l.assignee : null,
    createdBy: typeof l.createdBy === 'string' ? l.createdBy : null,
    createdAt: typeof l.createdAt === 'string' ? l.createdAt : new Date(0).toISOString(),
    items: Array.isArray(l.items) ? l.items.map(parseChoreItem) : [],
  };
}

export async function getChoreLists(token: string, inviteCode: string): Promise<ChoreList[]> {
  const data = await request('GET', `/conversations/${enc(inviteCode)}/chores`, { token });
  return Array.isArray(data?.choreLists) ? data.choreLists.map(parseChoreList) : [];
}

export async function createChoreList(token: string, inviteCode: string, input: NewChoreList = {}): Promise<ChoreList> {
  // Only send what was chosen, so the server fills in its own defaults for the rest.
  const body: Record<string, unknown> = {};
  if (input.title !== undefined && input.title.trim() !== '') body.title = input.title.trim();
  if (input.assignee !== undefined) body.assignee = input.assignee;
  const data = await request('POST', `/conversations/${enc(inviteCode)}/chores`, { token, body });
  return parseChoreList(data?.choreList);
}

export async function deleteChoreList(token: string, listId: string): Promise<void> {
  await request('DELETE', `/chores/${enc(listId)}`, { token });
}

// dueAt: ISO deadline, or null for none.
export async function createChoreItem(
  token: string,
  listId: string,
  text: string,
  dueAt: string | null = null,
): Promise<ChoreItem> {
  const body = text.trim();
  if (body.length < 1 || body.length > CHORE_ITEM_MAX_LENGTH) {
    throw new MessagingError('INVALID_INPUT', `text must be between 1 and ${CHORE_ITEM_MAX_LENGTH} characters.`);
  }
  const data = await request('POST', `/chores/${enc(listId)}/items`, {
    token,
    body: dueAt ? { text: body, dueAt } : { text: body },
  });
  return parseChoreItem(data?.item);
}

export async function setChoreItemDone(token: string, itemId: string, isDone: boolean): Promise<ChoreItem> {
  const data = await request('PATCH', `/chores/items/${enc(itemId)}`, { token, body: { isDone } });
  return parseChoreItem(data?.item);
}

export async function deleteChoreItem(token: string, itemId: string): Promise<void> {
  await request('DELETE', `/chores/items/${enc(itemId)}`, { token });
}

// ---- Expenses ---------------------------------------------------------------------------------

// Accept what the server sends and return exactly the Expense the UI expects.
export function parseExpense(raw: unknown): Expense {
  const e = (raw ?? {}) as Record<string, unknown>;
  const splits = Array.isArray(e.splits) ? e.splits : [];
  return {
    id: String(e.id ?? ''),
    title: String(e.title ?? ''),
    amountCents: Number(e.amountCents ?? 0),
    createdAt: typeof e.createdAt === 'string' ? e.createdAt : new Date(0).toISOString(),
    paidByUsername: String(e.paidByUsername ?? ''),
    splits: splits.map((item) => {
      const s = (item ?? {}) as Record<string, unknown>;
      return {
        userId: String(s.userId ?? ''),
        username: String(s.username ?? ''),
        amountCents: Number(s.amountCents ?? 0),
        isPaid: s.isPaid === true,
      };
    }),
  };
}

export async function getExpenses(token: string, inviteCode: string): Promise<Expense[]> {
  const data = await request('GET', `/conversations/${enc(inviteCode)}/expenses`, { token });
  return Array.isArray(data?.expenses) ? data.expenses.map(parseExpense) : [];
}

// The signed-in user is the one who paid. The server saves one share per person and marks the
// payer's own share as already paid.
export async function createExpense(token: string, inviteCode: string, input: NewExpense): Promise<Expense> {
  const title = input.title.trim();
  if (
    title.length < 1 || title.length > EXPENSE_TITLE_MAX_LENGTH ||
    !Number.isInteger(input.amountCents) || input.amountCents < 1 || input.amountCents > EXPENSE_MAX_CENTS
  ) {
    throw new MessagingError('INVALID_INPUT', 'Title and a positive amount are required.');
  }
  const data = await request('POST', `/conversations/${enc(inviteCode)}/expenses`, {
    token,
    body: {
      title,
      amountCents: input.amountCents,
      splits: input.splits.map((split) => ({ userId: split.userId, amountCents: split.amountCents })),
    },
  });
  const saved = parseExpense(data?.expense);
  // The server's reply doesn't repeat who each share belongs to, so fill that in from what we sent.
  return {
    ...saved,
    splits: input.splits.map((split) => ({
      userId: split.userId,
      username: split.username,
      amountCents: split.amountCents,
      isPaid: split.username.trim().toLowerCase() === saved.paidByUsername.trim().toLowerCase(),
    })),
  };
}

// Only the person who added (paid for) the expense may delete it. Needs a backend route:
// DELETE /conversations/:inviteCode/expenses/:expenseId
export async function deleteExpense(token: string, inviteCode: string, expenseId: string): Promise<void> {
  await request('DELETE', `/conversations/${enc(inviteCode)}/expenses/${enc(expenseId)}`, {
    token,
    context: 'deleteExpense',
  });
}

// Mark one person's share of an expense as paid back (or not). Allowed for that roommate and for
// the person who paid the bill.
export async function setExpenseSharePaid(
  token: string,
  inviteCode: string,
  expenseId: string,
  userId: string,
  isPaid: boolean,
): Promise<void> {
  await request('PATCH', `/conversations/${enc(inviteCode)}/expenses/${enc(expenseId)}/splits/${enc(userId)}`, {
    token,
    body: { isPaid },
  });
}
