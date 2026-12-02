import type { HouseholdMember } from '../types/messaging';

// Owner first, then everyone else by name (case-insensitive).
export function sortMembers(members: HouseholdMember[]): HouseholdMember[] {
  return [...members].sort((a, b) => {
    if (a.role !== b.role) return a.role === 'owner' ? -1 : 1;
    return a.username.localeCompare(b.username, undefined, { sensitivity: 'base' });
  });
}

// The letter shown in a member's avatar circle.
export function initial(username: string): string {
  return (username.trim()[0] ?? '?').toUpperCase();
}

// True when two usernames are the same person, ignoring extra spaces and capital letters.
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

// US-4-T-15: whether the signed-in user may remove `member` from the household, which decides
// where the Members screen shows a Remove button. Only the owner may, never on their own row,
// and only for someone whose account id the server sent (the id is what the request names).
export function canRemoveMember(members: HouseholdMember[], username: string, member: HouseholdMember): boolean {
  const iAmOwner = members.some((m) => m.role === 'owner' && sameName(m.username, username));
  return iAmOwner && !sameName(member.username, username) && typeof member.id === 'string' && member.id !== '';
}
