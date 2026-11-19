// Shapes of chore lists, matching what the backend sends (backend/chores.ts).

export type ChoreItem = {
  id: string;
  text: string;
  isDone: boolean;
  doneBy: string | null; // username of whoever checked it off
  doneAt: string | null; // ISO string
  createdAt: string; // ISO string: when the chore was added
  dueAt: string | null; // ISO string: when it should be done by, or null for no due time
};

export type ChoreList = {
  id: string;
  title: string;
  assignee: string | null; // username, or null for the whole household
  createdBy: string | null;
  createdAt: string; // ISO string
  items: ChoreItem[];
};

export const CHORE_ITEM_MAX_LENGTH = 200; // matches the backend and database limit

export const CHORE_TITLE_MAX_LENGTH = 80; // matches the backend and database limit

// Same due-time rules as the backend (backend/chores.ts): not in the past (with a few minutes'
// allowance for clocks that are a little off) and at most about a year ahead.
export const CHORE_DUE_GRACE_MS = 5 * 60 * 1000;
export const CHORE_DUE_MAX_AHEAD_MS = 366 * 24 * 60 * 60 * 1000;

// What you can set when creating a list. Leave a field out for the server's default:
// the title becomes "<name>'s chores" and the list is assigned to you. assignee: null means the whole house.
export type NewChoreList = {
  title?: string;
  assignee?: string | null;
};
