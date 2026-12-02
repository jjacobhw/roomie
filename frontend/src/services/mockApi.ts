// Fake backend that keeps everything in memory, so the app runs without a server.
// It mimics backend/routes.ts: accounts with passwords, tokens, members-only households,
// one household per user, and a 3-second cooldown per sender. Same functions as httpApi.ts.
import { CHORE_ITEM_MAX_LENGTH, CHORE_TITLE_MAX_LENGTH } from '../types/chores.ts';
import type {
  ChoreItem,
  ChoreList,
  NewChoreList,
} from '../types/chores.ts';
import { EXPENSE_MAX_CENTS, EXPENSE_TITLE_MAX_LENGTH, type Expense, type NewExpense } from '../types/expenses.ts';
import {
  HOUSEHOLD_NAME_MAX_LENGTH,
  MessagingError,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  USERNAME_MAX_LENGTH,
  checkAttachment,
} from '../types/messaging.ts';
import type {
  ConversationSummary,
  HouseholdMember,
  Message,
  MessageAttachment,
  PickedFile,
  Session,
  UploadedAttachment,
} from '../types/messaging.ts';
import { sortMembers } from '../utils/members.ts';

const FAKE_NETWORK_DELAY_MS = 250;
const COOLDOWN_MS = 3000; // Sprint 1: the server enforces 3s between messages per sender
const MAX_MESSAGE_LENGTH = 2000;

type Account = { id: string; username: string; password: string };
// members is in join order, which decides who becomes owner when the owner leaves.
type House = {
  inviteCode: string;
  name: string;
  owner: string;
  members: string[];
  messages: Message[];
  choreLists: ChoreList[];
  expenses: Expense[];
};

const accounts = new Map<string, Account>(); // lowercase username -> account
const sessions = new Map<string, string>(); // token -> lowercase username
const sessionObjects = new Map<string, Session>(); // token -> returned signed-in session object
const renamedLoginNames = new Set<string>(); // fake identities keep the pre-rename login name unavailable
const houses = new Map<string, House>();
const lastSentAt = new Map<string, number>(); // lowercase username -> time of last message
// "Uploaded" files waiting to be sent, by id. The picked file's own uri stands in for a download link.
const uploads = new Map<string, MessageAttachment & { owner: string }>();

// A ready-made household so "join with code" can be tried straight away. Its only member
// is not a real account, so a new account is free to join it.
houses.set('DEMO12', {
  inviteCode: 'DEMO12',
  name: 'Demo household',
  owner: 'Austin ligmarche',
  members: ['Austin ligmarche'],
  expenses: [],
  // A sample list so the Chores tab isn't empty in fake-data mode.
  choreLists: [
    {
      id: 'seed-list-1',
      title: 'House chores',
      assignee: null,
      createdBy: 'Austin ligmarche',
      createdAt: new Date().toISOString(),
      items: [
        {
          id: 'seed-item-1',
          text: 'Take out the trash',
          isDone: false,
          doneBy: null,
          doneAt: null,
          // Added two days ago, due tomorrow night, so the demo shows a yellow time bar.
          createdAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString(),
          dueAt: new Date(new Date().setHours(23, 59, 0, 0) + 24 * 60 * 60 * 1000).toISOString(),
        },
        { id: 'seed-item-2', text: 'Wipe the counters', isDone: true, doneBy: 'Austin ligmarche', doneAt: new Date().toISOString(), createdAt: new Date().toISOString(), dueAt: null },
      ],
    },
  ],
  messages: [
    {
      id: 'seed-1',
      username: 'Austin ligmarche',
      messageText: 'Welcome to the crib chat!',
      timestamp: new Date().toISOString(),
      attachments: [],
      isAlert: false,
      seenBy: [],
    },
  ],
});

// A person's account id. People who only exist as seed data (not real accounts) get a made-up one.
function memberId(username: string): string {
  return accounts.get(username.toLowerCase())?.id ?? `seed-${username.toLowerCase()}`;
}

function delay(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, FAKE_NETWORK_DELAY_MS));
}

function randomId(): string {
  return Math.random().toString(36).substring(2, 10);
}

// Always exactly 6 characters (Math.random().toString(36) can come out shorter), and
// never a code that's already taken.
function generateInviteCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I, easy to read aloud
  let code: string;
  do {
    code = Array.from({ length: 6 }, () => alphabet[Math.floor(Math.random() * alphabet.length)]).join('');
  } while (houses.has(code));
  return code;
}

// Every request except sign up/in needs a valid token, like the real server.
function accountFor(token: string): Account {
  const key = sessions.get(token);
  const account = key ? accounts.get(key) : undefined;
  if (!account) throw new MessagingError('UNAUTHENTICATED', 'Session is invalid or expired.');
  return account;
}

function houseOf(username: string): House | undefined {
  return [...houses.values()].find((h) => h.members.includes(username));
}

// Members only, for reading and sending alike.
function memberHouse(account: Account, inviteCode: string): House {
  const house = houses.get(inviteCode);
  if (!house) throw new MessagingError('CONVERSATION_NOT_FOUND', 'Conversation not found.');
  if (!house.members.includes(account.username)) {
    throw new MessagingError('NOT_A_MEMBER', 'User is not a member of this conversation.');
  }
  return house;
}

function startSession(account: Account): Session {
  const token = `${randomId()}${randomId()}${randomId()}`;
  sessions.set(token, account.username.toLowerCase());
  const session: Session = { user: { id: account.id, username: account.username }, token };
  sessionObjects.set(token, session);
  return session;
}

export async function signUp(username: string, password: string): Promise<Session> {
  await delay();
  const name = username.trim();
  if (name.length < 1 || name.length > USERNAME_MAX_LENGTH) {
    throw new MessagingError('INVALID_INPUT', `username must be between 1 and ${USERNAME_MAX_LENGTH} characters.`);
  }
  if (password.length < PASSWORD_MIN_LENGTH || password.length > PASSWORD_MAX_LENGTH) {
    throw new MessagingError(
      'INVALID_INPUT',
      `password must be between ${PASSWORD_MIN_LENGTH} and ${PASSWORD_MAX_LENGTH} characters.`,
    );
  }
  if (accounts.has(name.toLowerCase())) {
    throw new MessagingError('USERNAME_TAKEN', 'Username is already taken.');
  }
  const account: Account = { id: randomId(), username: name, password };
  accounts.set(name.toLowerCase(), account);
  return startSession(account);
}

export async function signIn(username: string, password: string): Promise<Session> {
  await delay();
  if (renamedLoginNames.has(username.trim().toLowerCase())) {
    throw new MessagingError('INVALID_CREDENTIALS', 'Invalid username or password.');
  }
  const account = accounts.get(username.trim().toLowerCase());
  if (!account || account.password !== password) {
    throw new MessagingError('INVALID_CREDENTIALS', 'Invalid username or password.');
  }
  return startSession(account);
}

export async function signInWithGoogle(_idToken: string): Promise<Session> {
  await delay();
  const name = 'Google User';
  let account = accounts.get(name.toLowerCase());
  if (!account) {
    account = { id: randomId(), username: name, password: randomId() };
    accounts.set(name.toLowerCase(), account);
  }
  return startSession(account);
}

// US-4-T-12: fake-data mode has no server to notify, so it only remembers the tokens.
// Like the real routes, they need a valid session.
const pushTokens = new Map<string, { username: string; platform: 'ios' | 'android' }>();

export async function registerPushToken(token: string, pushToken: string, platform: 'ios' | 'android'): Promise<void> {
  await delay();
  const account = accountFor(token);
  pushTokens.set(pushToken, { username: account.username, platform });
}

export async function unregisterPushToken(token: string, pushToken: string): Promise<void> {
  await delay();
  const account = accountFor(token);
  if (pushTokens.get(pushToken)?.username === account.username) pushTokens.delete(pushToken);
}

export async function signOut(token: string): Promise<void> {
  await delay();
  accountFor(token);
  sessions.delete(token);
  sessionObjects.delete(token);
}

export async function changeUsername(token: string, username: string): Promise<import('../types/messaging.ts').AuthUser> {
  await delay();
  const account = accountFor(token);
  const oldKey = account.username.toLowerCase();
  const name = username.trim();
  if (name.length < 1 || name.length > USERNAME_MAX_LENGTH) {
    throw new MessagingError('INVALID_INPUT', `username must be between 1 and ${USERNAME_MAX_LENGTH} characters.`);
  }
  const newKey = name.toLowerCase();
  const conflict = [...accounts.values()].some(
    (other) => other.id !== account.id && other.username.toLowerCase() === newKey,
  );
  if (conflict) {
    throw new MessagingError('USERNAME_TAKEN', 'Username is already taken.');
  }
  if (newKey !== oldKey) {
    renamedLoginNames.add(newKey);
    accounts.delete(oldKey);
    accounts.set(newKey, account);
  }
  account.username = name;
  for (const [sessionToken, sessionKey] of sessions) {
    if (sessionKey === oldKey) sessions.set(sessionToken, newKey);
  }
  for (const session of sessionObjects.values()) {
    if (session.user.id === account.id) session.user.username = name;
  }
  for (const house of houses.values()) {
    house.owner = house.owner.toLowerCase() === oldKey ? name : house.owner;
    house.members = house.members.map((member) => member.toLowerCase() === oldKey ? name : member);
    for (const message of house.messages) {
      if (message.username.toLowerCase() === oldKey) message.username = name;
      message.seenBy = message.seenBy.map((seen) => seen.toLowerCase() === oldKey ? name : seen);
    }
    for (const list of house.choreLists) {
      if (list.assignee?.toLowerCase() === oldKey) list.assignee = name;
      if (list.createdBy?.toLowerCase() === oldKey) list.createdBy = name;
      for (const item of list.items) {
        if (item.doneBy?.toLowerCase() === oldKey) item.doneBy = name;
      }
    }
  }
  for (const upload of uploads.values()) {
    if (upload.owner.toLowerCase() === oldKey) upload.owner = name;
  }
  return { id: account.id, username: name };
}

export const renameUsername = changeUsername;

export async function getMyConversation(token: string): Promise<ConversationSummary | null> {
  await delay();
  const account = accountFor(token);
  const house = houseOf(account.username);
  return house ? { inviteCode: house.inviteCode, name: house.name, users: [...house.members].sort() } : null;
}

export async function createConversation(token: string): Promise<string> {
  await delay();
  const account = accountFor(token);
  if (houseOf(account.username)) {
    throw new MessagingError('ALREADY_IN_CONVERSATION', 'User already belongs to a conversation.');
  }
  const inviteCode = generateInviteCode();
  houses.set(inviteCode, {
    inviteCode,
    name: `${account.username}'s household`,
    owner: account.username,
    members: [account.username],
    messages: [],
    choreLists: [],
    expenses: [],
  });
  return inviteCode;
}

export async function joinConversation(token: string, inviteCode: string): Promise<void> {
  await delay();
  const account = accountFor(token);
  const house = houses.get(inviteCode);
  if (!house) throw new MessagingError('CONVERSATION_NOT_FOUND', 'Conversation not found.');
  if (houseOf(account.username)) {
    throw new MessagingError('ALREADY_IN_CONVERSATION', 'User already belongs to a conversation.');
  }
  house.members.push(account.username);
}

export async function getMembers(token: string, inviteCode: string): Promise<HouseholdMember[]> {
  await delay();
  const house = memberHouse(accountFor(token), inviteCode);
  return sortMembers(
    house.members.map((username) => ({
      id: memberId(username),
      username,
      role: username === house.owner ? 'owner' : 'member',
    })),
  );
}

export async function renameConversation(token: string, inviteCode: string, name: string): Promise<string> {
  await delay();
  const account = accountFor(token);
  const house = memberHouse(account, inviteCode);
  if (house.owner !== account.username) {
    throw new MessagingError('NOT_A_MEMBER', 'Only the owner can rename this household.');
  }
  const trimmed = name.trim();
  if (trimmed.length < 1 || trimmed.length > HOUSEHOLD_NAME_MAX_LENGTH) {
    throw new MessagingError('INVALID_INPUT', `name must be between 1 and ${HOUSEHOLD_NAME_MAX_LENGTH} characters.`);
  }
  house.name = trimmed;
  return trimmed;
}

// Like the server: an owner who leaves hands the house to the longest-standing member,
// and the last person out deletes it.
// US-4-T-15: same rules and messages as DELETE /conversations/:inviteCode/members/:userId.
export async function removeMember(token: string, inviteCode: string, targetId: string): Promise<void> {
  await delay();
  const account = accountFor(token);
  const house = houses.get(inviteCode);
  if (!house) throw new MessagingError('CONVERSATION_NOT_FOUND', 'Conversation not found.');
  if (house.owner !== account.username || !house.members.includes(account.username)) {
    throw new MessagingError('NOT_A_MEMBER', 'Only the owner can remove members.');
  }
  if (targetId.toLowerCase() === memberId(account.username).toLowerCase()) {
    throw new MessagingError('INVALID_INPUT', 'Use Leave household to leave your own household.');
  }
  const target = house.members.find((username) => memberId(username) === targetId);
  if (target === undefined || target === house.owner) {
    throw new MessagingError('CONVERSATION_NOT_FOUND', 'Member not found.');
  }
  house.members = house.members.filter((username) => username !== target);
}

export async function leaveConversation(token: string, inviteCode: string): Promise<void> {
  await delay();
  const account = accountFor(token);
  const house = memberHouse(account, inviteCode);
  house.members = house.members.filter((m) => m !== account.username);
  if (house.members.length === 0) {
    houses.delete(inviteCode);
  } else if (house.owner === account.username) {
    house.owner = house.members[0];
  }
}

// Returns messages oldest-first, which is the order the screen displays them.
export async function getMessages(token: string, inviteCode: string): Promise<Message[]> {
  await delay();
  return [...memberHouse(accountFor(token), inviteCode).messages];
}

export async function sendMessage(
  token: string,
  inviteCode: string,
  messageText: string,
  attachmentIds: string[] = [],
  isAlert = false,
): Promise<Message> {
  await delay();
  const account = accountFor(token);
  const house = memberHouse(account, inviteCode);

  const text = messageText.trim();
  if (text.length > MAX_MESSAGE_LENGTH || (text.length < 1 && attachmentIds.length === 0)) {
    throw new MessagingError('EMPTY_MESSAGE', `messageText must be between 1 and ${MAX_MESSAGE_LENGTH} characters.`);
  }
  // Like the server: only your own uploads, and each file can be sent once.
  const attachments = attachmentIds.map((id) => {
    const upload = uploads.get(id);
    if (!upload || upload.owner !== account.username) {
      throw new MessagingError('INVALID_INPUT', 'One or more attachments are missing, unfinished, or already sent.');
    }
    return upload;
  });

  const key = account.username.toLowerCase();
  const now = Date.now();
  const waitMs = COOLDOWN_MS - (now - (lastSentAt.get(key) ?? 0));
  if (waitMs > 0) {
    throw new MessagingError('RATE_LIMITED', 'Please wait before sending another message.', waitMs);
  }

  const message: Message = {
    id: `${now}-${randomId()}`,
    username: account.username,
    messageText: text,
    timestamp: new Date(now).toISOString(),
    attachments: attachments.map(({ owner, ...attachment }) => attachment),
    isAlert,
    seenBy: isAlert ? [account.username] : [],
  };
  attachmentIds.forEach((id) => uploads.delete(id));
  house.messages.push(message);
  lastSentAt.set(key, now);
  return message;
}

// Like the server: only alerts can be acknowledged, only by members, and twice is harmless.
export async function markAlertSeen(token: string, alertId: string): Promise<string[]> {
  await delay();
  const account = accountFor(token);
  for (const house of houses.values()) {
    const alert = house.messages.find((m) => m.id === alertId && m.isAlert);
    if (!alert) continue;
    memberHouse(account, house.inviteCode);
    if (!alert.seenBy.includes(account.username)) alert.seenBy = [...alert.seenBy, account.username];
    return [...alert.seenBy];
  }
  throw new MessagingError('CONVERSATION_NOT_FOUND', 'Alert not found.');
}

// Pretends to upload: same checks as the real flow, but nothing is stored.
export async function uploadAttachment(
  token: string,
  inviteCode: string,
  file: PickedFile,
): Promise<UploadedAttachment> {
  await delay();
  const account = accountFor(token);
  memberHouse(account, inviteCode);
  checkAttachment(file);
  await delay();
  const id = randomId();
  uploads.set(id, {
    id,
    owner: account.username,
    fileName: file.name,
    contentType: file.mimeType,
    sizeBytes: file.sizeBytes,
    url: file.uri,
  });
  return { id, fileName: file.name, contentType: file.mimeType, sizeBytes: file.sizeBytes };
}

// ---- Chores -----------------------------------------------------------------------------------
// Same rules as the real server: members only, a list can belong to one roommate or the whole
// house, checking an item records who did it and when, and anyone in the household can change anything.

let nextChoreItemId = 1;

function listAndHouse(account: Account, listId: string): { house: House; list: ChoreList } {
  for (const house of houses.values()) {
    const list = house.choreLists.find((l) => l.id === listId);
    if (list) {
      if (!house.members.includes(account.username)) {
        throw new MessagingError('NOT_A_MEMBER', 'User is not a member of this conversation.');
      }
      return { house, list };
    }
  }
  throw new MessagingError('CONVERSATION_NOT_FOUND', 'Chore list not found.');
}

function findItem(account: Account, itemId: string): { list: ChoreList; item: ChoreItem } {
  for (const house of houses.values()) {
    for (const list of house.choreLists) {
      const item = list.items.find((i) => i.id === itemId);
      if (item) {
        if (!house.members.includes(account.username)) {
          throw new MessagingError('NOT_A_MEMBER', 'User is not a member of this conversation.');
        }
        return { list, item };
      }
    }
  }
  throw new MessagingError('CONVERSATION_NOT_FOUND', 'Chore item not found.');
}

function ensureCanManageChores(account: Account, list: ChoreList): void {
  if (list.assignee !== null && list.assignee.toLowerCase() !== account.username.toLowerCase()) {
    throw new MessagingError('NOT_A_MEMBER', 'You can only manage your own chores.');
  }
}

export async function getChoreLists(token: string, inviteCode: string): Promise<ChoreList[]> {
  await delay();
  const house = memberHouse(accountFor(token), inviteCode);
  // A copy, so callers can't change the fake database by accident.
  return house.choreLists.map((list) => ({ ...list, items: list.items.map((item) => ({ ...item })) }));
}

export async function createChoreList(token: string, inviteCode: string, input: NewChoreList = {}): Promise<ChoreList> {
  await delay();
  const account = accountFor(token);
  const house = memberHouse(account, inviteCode);

  // assignee left out = you, null = the whole house, otherwise it must be a roommate.
  let assignee: string | null = account.username;
  if (input.assignee === null) {
    assignee = null;
  } else if (typeof input.assignee === 'string') {
    const member = house.members.find((m) => m.toLowerCase() === input.assignee!.trim().toLowerCase());
    if (!member) {
      throw new MessagingError('INVALID_INPUT', 'assignee is not a member of this conversation.');
    }
    assignee = member;
  }

  const typed = input.title?.trim() ?? '';
  const title = typed !== '' ? typed : assignee ? `${assignee}'s chores` : 'House chores';
  if (title.length > CHORE_TITLE_MAX_LENGTH) {
    throw new MessagingError('INVALID_INPUT', `title must be at most ${CHORE_TITLE_MAX_LENGTH} characters.`);
  }

  const list: ChoreList = {
    id: `list-${randomId()}${randomId()}`,
    title,
    assignee,
    createdBy: account.username,
    createdAt: new Date().toISOString(),
    items: [],
  };
  house.choreLists.push(list);
  return { ...list, items: [] };
}

export async function deleteChoreList(token: string, listId: string): Promise<void> {
  await delay();
  const { house, list } = listAndHouse(accountFor(token), listId);
  ensureCanManageChores(accountFor(token), list);
  house.choreLists = house.choreLists.filter((l) => l !== list);
}

export async function createChoreItem(
  token: string,
  listId: string,
  text: string,
  dueAt: string | null = null,
): Promise<ChoreItem> {
  await delay();
  const account = accountFor(token);
  const { list } = listAndHouse(account, listId);
  ensureCanManageChores(account, list);
  const body = text.trim();
  if (body.length < 1 || body.length > CHORE_ITEM_MAX_LENGTH) {
    throw new MessagingError('INVALID_INPUT', `text must be between 1 and ${CHORE_ITEM_MAX_LENGTH} characters.`);
  }
  const item: ChoreItem = {
    id: String(nextChoreItemId++),
    text: body,
    isDone: false,
    doneBy: null,
    doneAt: null,
    createdAt: new Date().toISOString(),
    dueAt,
  };
  list.items.push(item);
  return { ...item };
}

export async function setChoreItemDone(token: string, itemId: string, isDone: boolean): Promise<ChoreItem> {
  await delay();
  const account = accountFor(token);
  const { list, item } = findItem(account, itemId);
  ensureCanManageChores(account, list);
  item.isDone = isDone;
  item.doneBy = isDone ? account.username : null;
  item.doneAt = isDone ? new Date().toISOString() : null;
  return { ...item };
}

export async function deleteChoreItem(token: string, itemId: string): Promise<void> {
  await delay();
  const account = accountFor(token);
  const { list, item } = findItem(account, itemId);
  ensureCanManageChores(account, list);
  list.items = list.items.filter((i) => i !== item);
}

// ---- Expenses ---------------------------------------------------------------------------------
// Same rules as the real server: members only, the signed-in user is the payer, and the payer's own
// share starts out paid while everyone else's starts unpaid.

let expenseCounter = 1;

export async function getExpenses(token: string, inviteCode: string): Promise<Expense[]> {
  await delay();
  const house = memberHouse(accountFor(token), inviteCode);
  // Copies, newest first, so callers can't change the fake database by accident.
  return [...house.expenses]
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    .map((expense) => ({ ...expense, splits: expense.splits.map((split) => ({ ...split })) }));
}

export async function createExpense(token: string, inviteCode: string, input: NewExpense): Promise<Expense> {
  await delay();
  const account = accountFor(token);
  const house = memberHouse(account, inviteCode);

  const title = input.title.trim();
  if (
    title.length < 1 || title.length > EXPENSE_TITLE_MAX_LENGTH ||
    !Number.isInteger(input.amountCents) || input.amountCents < 1 || input.amountCents > EXPENSE_MAX_CENTS
  ) {
    throw new MessagingError('INVALID_INPUT', 'Title and a positive amount are required.');
  }

  const people = new Map(house.members.map((username) => [memberId(username), username]));
  for (const split of input.splits) {
    if (!people.has(split.userId) || !Number.isInteger(split.amountCents) || split.amountCents < 0) {
      throw new MessagingError('INVALID_INPUT', 'Invalid split user IDs or amounts.');
    }
  }

  // Strictly later than any earlier expense, so "newest first" is always well defined.
  const newest = house.expenses.reduce((latest, e) => Math.max(latest, Date.parse(e.createdAt)), 0);
  const expense: Expense = {
    id: `expense-${expenseCounter++}-${randomId()}`,
    title,
    amountCents: input.amountCents,
    createdAt: new Date(Math.max(Date.now(), newest + 1)).toISOString(),
    paidByUsername: account.username,
    splits: input.splits.map((split) => ({
      userId: split.userId,
      username: people.get(split.userId) as string,
      amountCents: split.amountCents,
      isPaid: split.userId === account.id,
    })),
  };
  house.expenses.push(expense);
  return { ...expense, splits: expense.splits.map((split) => ({ ...split })) };
}

export async function deleteExpense(token: string, inviteCode: string, expenseId: string): Promise<void> {
  await delay();
  const account = accountFor(token);
  const house = memberHouse(account, inviteCode);
  const expense = house.expenses.find((e) => e.id === expenseId);
  if (!expense) throw new MessagingError('CONVERSATION_NOT_FOUND', 'Expense not found.');
  if (expense.paidByUsername.toLowerCase() !== account.username.toLowerCase()) {
    throw new MessagingError('NOT_A_MEMBER', 'Only the person who added an expense can delete it.');
  }
  house.expenses = house.expenses.filter((e) => e !== expense);
}

export async function setExpenseSharePaid(
  token: string,
  inviteCode: string,
  expenseId: string,
  userId: string,
  isPaid: boolean,
): Promise<void> {
  await delay();
  const account = accountFor(token);
  const house = memberHouse(account, inviteCode);
  const expense = house.expenses.find((e) => e.id === expenseId);
  const split = expense?.splits.find((s) => s.userId === userId);
  if (!expense || !split) throw new MessagingError('CONVERSATION_NOT_FOUND', 'Share not found.');
  const isPayer = (name: string) => name.toLowerCase() === expense.paidByUsername.toLowerCase();
  if (isPayer(split.username)) {
    throw new MessagingError('INVALID_INPUT', 'The person who paid the bill has nothing to pay back.');
  }
  if (userId !== account.id && !isPayer(account.username)) {
    throw new MessagingError('NOT_A_MEMBER', 'Only that roommate or the person who paid can change this share.');
  }
  split.isPaid = isPaid;
}
