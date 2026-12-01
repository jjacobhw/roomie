import { CHORE_DUE_GRACE_MS, CHORE_DUE_MAX_AHEAD_MS, type ChoreItem, type ChoreList } from '../types/chores.ts';
import type { HouseholdMember } from '../types/messaging.ts';

// Check or uncheck one chore. Checking records who did it and when; unchecking clears both,
// like the backend does. Returns new lists and never changes the ones passed in.
export function toggleChoreItem(
  lists: ChoreList[],
  itemId: string,
  isDone: boolean,
  username: string,
  nowIso: string,
): ChoreList[] {
  return lists.map((list) =>
    // Lists that don't contain the item come back untouched.
    list.items.some((item) => item.id === itemId)
      ? {
          ...list,
          items: list.items.map((item) =>
            item.id === itemId
              ? { ...item, isDone, doneBy: isDone ? username : null, doneAt: isDone ? nowIso : null }
              : item,
          ),
        }
      : list,
  );
}

// Put a chore the server just saved at the end of its list. If the list isn't there or already
// has that chore (a refresh got there first), the same lists come back.
export function appendChoreItem(lists: ChoreList[], listId: string, item: ChoreItem): ChoreList[] {
  const target = lists.find((list) => list.id === listId);
  if (!target || target.items.some((existing) => existing.id === item.id)) return lists;
  return lists.map((list) => (list === target ? { ...list, items: [...list.items, item] } : list));
}

// Put a list the server just saved at the end. Does nothing if it's already there.
export function appendChoreList(lists: ChoreList[], list: ChoreList): ChoreList[] {
  return lists.some((existing) => existing.id === list.id) ? lists : [...lists, list];
}

// Take one chore out of whichever list holds it. Lists that don't hold it come back untouched.
export function removeChoreItem(lists: ChoreList[], itemId: string): ChoreList[] {
  return lists.map((list) =>
    list.items.some((item) => item.id === itemId)
      ? { ...list, items: list.items.filter((item) => item.id !== itemId) }
      : list,
  );
}

// Take a whole list out. If it isn't there, the same lists come back.
export function removeChoreList(lists: ChoreList[], listId: string): ChoreList[] {
  return lists.some((list) => list.id === listId) ? lists.filter((list) => list.id !== listId) : lists;
}

export function choreProgress(list: ChoreList): { done: number; total: number } {
  return { done: list.items.filter((item) => item.isDone).length, total: list.items.length };
}

// One option in the New list form's "who is this list for?" row.
// assignee is the username to send to the server, or null for the whole household.
export type AssigneeChoice = { key: string; label: string; assignee: string | null };

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

// The choices for a new list: Me first, then every other roommate by name (ignoring case),
// then the whole house. The signed-in user is never listed twice, and `members` is left alone.
export function assigneeChoices(members: HouseholdMember[], username: string): AssigneeChoice[] {
  const others: string[] = [];
  for (const member of members) {
    if (sameName(member.username, username)) continue;
    if (others.some((name) => sameName(name, member.username))) continue;
    others.push(member.username);
  }
  others.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
  return [
    { key: 'me', label: 'Me', assignee: username },
    ...others.map((name) => ({ key: `user:${name}`, label: name, assignee: name })),
    { key: 'house', label: 'Whole house', assignee: null },
  ];
}

// Who a list belongs to, as shown on its badge.
export function assigneeLabel(list: ChoreList, username: string): string {
  if (list.assignee === null) return 'Whole house';
  return sameName(list.assignee, username) ? 'You' : list.assignee;
}

// Whether the signed-in user may mutate this list, without exposing mutation controls
// for chore lists assigned to another roommate.
export function canManageChoreList(list: ChoreList, username: string): boolean {
  return list.assignee === null || sameName(list.assignee, username);
}

// ---- Times: when a chore was added, is due, and was done ---------------------------------------

// What's wrong with a due time, or null if it's fine. Same rules as the server, so the
// person finds out before sending.
export function dueAtProblem(dueAt: Date, now: Date): string | null {
  if (Number.isNaN(dueAt.getTime())) return 'Pick a due date and time.';
  if (dueAt.getTime() < now.getTime() - CHORE_DUE_GRACE_MS) return 'That time has already passed. Pick a later one.';
  if (dueAt.getTime() > now.getTime() + CHORE_DUE_MAX_AHEAD_MS) return 'Pick a time within the next year.';
  return null;
}

// Where the due-time picker starts: the next whole hour, e.g. 4:00 PM when it's 3:04 PM.
export function defaultDueDate(now: Date): Date {
  const next = new Date(now.getTime());
  next.setMinutes(0, 0, 0);
  next.setHours(next.getHours() + 1);
  return next;
}

const DAY_MS = 24 * 60 * 60 * 1000;

// How many calendar days `date` is after `now` in the phone's time zone (0 = same day,
// 1 = tomorrow, -1 = yesterday). Rounding absorbs the 23- and 25-hour daylight saving days.
function calendarDaysFrom(now: Date, date: Date): number {
  const startOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  return Math.round((startOf(date) - startOf(now)) / DAY_MS);
}

// A short, friendly time: "today 6:00 PM", "tomorrow 9:00 AM", "yesterday 6:00 PM",
// "Fri 6:00 PM" for later this week, "Nov 28, 6:00 PM" further out, and the year when it's
// not this year. `locale` is only for tests; the app uses the phone's language.
export function whenLabel(iso: string, now: Date, locale?: string): string {
  const date = new Date(iso);
  const time = date.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' });
  const days = calendarDaysFrom(now, date);
  if (days === 0) return `today ${time}`;
  if (days === 1) return `tomorrow ${time}`;
  if (days === -1) return `yesterday ${time}`;
  // Only for the days ahead: "Mon" in the past would be unclear (last Monday or next?).
  if (days > 1 && days < 7) return `${date.toLocaleDateString(locale, { weekday: 'short' })} ${time}`;
  const sameYear = date.getFullYear() === now.getFullYear();
  const day = date.toLocaleDateString(locale, sameYear
    ? { month: 'short', day: 'numeric' }
    : { month: 'short', day: 'numeric', year: 'numeric' });
  return `${day}, ${time}`;
}

// An open chore whose due time has passed.
export function isOverdue(item: ChoreItem, now: Date): boolean {
  return !item.isDone && item.dueAt !== null && new Date(item.dueAt).getTime() < now.getTime();
}

// The small lines of text under a chore.
//   due:   "Due tomorrow 9:00 AM" (overdue: true once it's late), or null if there's no due time
//          or the chore is done
//   other: "Done by you today 3:10 PM" for a done chore, otherwise "Added today 3:04 PM"
export function choreTimes(
  item: ChoreItem,
  username: string,
  now: Date,
  locale?: string,
): { due: { text: string; overdue: boolean } | null; other: string } {
  if (item.isDone && item.doneAt) {
    const who = item.doneBy === null ? 'someone' : sameName(item.doneBy, username) ? 'you' : item.doneBy;
    return { due: null, other: `Done by ${who} ${whenLabel(item.doneAt, now, locale)}` };
  }
  const added = `Added ${whenLabel(item.createdAt, now, locale)}`;
  if (item.isDone || item.dueAt === null) return { due: null, other: added };
  const overdue = isOverdue(item, now);
  const dueLabel = whenLabel(item.dueAt, now, locale);
  return { due: { text: overdue ? `Overdue: was due ${dueLabel}` : `Due ${dueLabel}`, overdue }, other: added };
}

const pad2 = (n: number) => String(n).padStart(2, '0');

// The web preview's date box (<input type="datetime-local">) reads and writes local times as
// "2026-11-21T18:00". These convert between that text and a Date.
export function toDateTimeLocalValue(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

// Null when the box is empty or only half filled in.
export function fromDateTimeLocalValue(value: string): Date | null {
  const parts = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value);
  if (!parts) return null;
  const [year, month, day, hour, minute] = parts.slice(1).map(Number);
  const date = new Date(year, month - 1, day, hour, minute);
  // Reject dates that don't exist (e.g. Feb 30) instead of letting them roll over.
  return date.getMonth() === month - 1 && date.getDate() === day ? date : null;
}
