import type { ChoreList } from '../types/chores';
import type { Expense } from '../types/expenses';

// Counts for the red badges on the Chores and Expenses tabs: how many things are waiting on you.
// Pure functions only (no React), so they are easy to test.

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

// Chores not checked off yet on lists that are yours or the whole house's.
// Lists assigned to another roommate don't count.
export function countOpenChores(lists: ChoreList[], me: string): number {
  let count = 0;
  for (const list of lists) {
    if (list.assignee !== null && !sameName(list.assignee, me)) continue;
    for (const item of list.items) if (!item.isDone) count++;
  }
  return count;
}

// Expenses where you still owe the person who paid: your share is more than $0 and not paid back.
export function countUnpaidExpenses(expenses: Expense[], me: string): number {
  let count = 0;
  for (const expense of expenses) {
    if (sameName(expense.paidByUsername, me)) continue;
    const mine = expense.splits.find((split) => sameName(split.username, me));
    if (mine && mine.amountCents > 0 && !mine.isPaid) count++;
  }
  return count;
}

// Who may mark this share as paid back: the roommate who owes it, or the person who paid the bill.
// The payer's own share is never "owed", so it can't be marked.
export function canMarkSharePaid(expense: Expense, splitUsername: string, me: string): boolean {
  if (sameName(splitUsername, expense.paidByUsername)) return false;
  return sameName(splitUsername, me) || sameName(expense.paidByUsername, me);
}

// The list with one share marked paid (or unpaid). Returns new objects; the input is unchanged.
export function setSharePaid(expenses: Expense[], expenseId: string, userId: string, isPaid: boolean): Expense[] {
  return expenses.map((expense) =>
    expense.id !== expenseId
      ? expense
      : { ...expense, splits: expense.splits.map((split) => (split.userId === userId ? { ...split, isPaid } : split)) },
  );
}
