// Chore deadlines: the quick choices for setting one, and the time bar that fills up and turns
// green -> yellow -> red as the deadline gets closer. Pure functions only (no React), so they are
// easy to test. Times are shown in the phone's own time zone.

export type DeadlineChoiceKey = 'none' | 'today' | 'tomorrow' | '3days' | 'week';

export const DEADLINE_CHOICES: { key: DeadlineChoiceKey; label: string }[] = [
  { key: 'none', label: 'No deadline' },
  { key: 'today', label: 'Today' },
  { key: 'tomorrow', label: 'Tomorrow' },
  { key: '3days', label: 'In 3 days' },
  { key: 'week', label: 'In a week' },
];

// A deadline is the end of the chosen day (11:59 PM), so "Today" still gives the whole evening.
const DAYS_AHEAD: Record<Exclude<DeadlineChoiceKey, 'none'>, number> = { today: 0, tomorrow: 1, '3days': 3, week: 7 };

// The ISO time a choice stands for, or null for "No deadline".
export function dueDateFor(key: DeadlineChoiceKey, now: Date = new Date()): string | null {
  if (key === 'none') return null;
  const due = new Date(now.getFullYear(), now.getMonth(), now.getDate() + DAYS_AHEAD[key], 23, 59, 0, 0);
  return due.toISOString();
}

export type DeadlineTone = 'green' | 'yellow' | 'red';

// The bar's colors, picked to stay readable on the white chore cards.
export const DEADLINE_COLORS: Record<DeadlineTone, string> = {
  green: '#4F9A5A',
  yellow: '#D9A21B',
  red: '#B3402E',
};

// Share of the time used before the bar turns yellow, then red.
export const YELLOW_AT = 0.5;
export const RED_AT = 0.8;
// ...or when this little time is left, whichever comes first.
export const YELLOW_WITHIN_MS = 24 * 60 * 60 * 1000;
export const RED_WITHIN_MS = 2 * 60 * 60 * 1000;

export type DeadlineStatus = {
  // How much of the time between adding the chore and its deadline has passed, 0 to 1.
  used: number;
  tone: DeadlineTone;
  overdue: boolean;
  label: string; // e.g. "Due tomorrow 11:59 PM", "3 hours left", "Overdue by 2 days"
};

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function clockTime(date: Date): string {
  const hours = date.getHours();
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${hours % 12 === 0 ? 12 : hours % 12}:${minutes} ${hours < 12 ? 'AM' : 'PM'}`;
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

// "Due today 11:59 PM", "Due tomorrow 11:59 PM", "Due Fri 11:59 PM", "Due Dec 12".
export function dueLabel(due: Date, now: Date): string {
  const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((startOfDay(due) - startOfDay(now)) / DAY);
  if (days === 0) return `Due today ${clockTime(due)}`;
  if (days === 1) return `Due tomorrow ${clockTime(due)}`;
  if (days > 1 && days < 7) return `Due ${WEEKDAYS[due.getDay()]} ${clockTime(due)}`;
  return `Due ${MONTHS[due.getMonth()]} ${due.getDate()}`;
}

// Where a chore stands against its deadline, or null when it has none (or the dates are bad).
export function deadlineStatus(createdAt: string, dueAt: string | null, now: Date = new Date()): DeadlineStatus | null {
  if (!dueAt) return null;
  const due = new Date(dueAt);
  const dueTime = due.getTime();
  if (Number.isNaN(dueTime)) return null;
  const nowTime = now.getTime();
  const left = dueTime - nowTime;

  if (left <= 0) {
    const late = -left;
    const label = late < HOUR ? 'Overdue' : late < DAY ? `Overdue by ${plural(Math.floor(late / HOUR), 'hour')}` : `Overdue by ${plural(Math.floor(late / DAY), 'day')}`;
    return { used: 1, tone: 'red', overdue: true, label };
  }

  // A chore whose deadline was set before it was created (bad data) counts from now.
  const created = new Date(createdAt).getTime();
  const start = Number.isNaN(created) || created >= dueTime ? nowTime : created;
  const total = dueTime - start;
  const used = total <= 0 ? 0 : Math.min(1, Math.max(0, (nowTime - start) / total));
  // Time left matters too: a chore added just before its deadline shouldn't look relaxed.
  const tone: DeadlineTone =
    used >= RED_AT || left < RED_WITHIN_MS ? 'red' : used >= YELLOW_AT || left < YELLOW_WITHIN_MS ? 'yellow' : 'green';

  // Close to the deadline, a countdown says more than the date.
  const label = left < HOUR
    ? `${plural(Math.max(1, Math.ceil(left / 60000)), 'minute')} left`
    : left < 12 * HOUR
      ? `${plural(Math.floor(left / HOUR), 'hour')} left`
      : dueLabel(due, now);
  return { used, tone, overdue: false, label };
}
