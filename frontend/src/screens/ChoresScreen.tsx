import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { colors } from '../constants/colors';
import { DueDatePicker } from '../components/DueDatePicker';
import { USING_MOCK } from '../config';
import { useChores } from '../hooks/useChores';
import { getMembers } from '../services/messagingApi';
import { CHORE_ITEM_MAX_LENGTH, CHORE_TITLE_MAX_LENGTH, ChoreList } from '../types/chores';
import type { HouseholdMember } from '../types/messaging';
import { countOpenChores } from '../utils/badges';
import {
  DEADLINE_CHOICES,
  DEADLINE_COLORS,
  deadlineStatus,
  dueDateFor,
  type DeadlineChoiceKey,
} from '../utils/deadlines';
import {
  assigneeChoices,
  assigneeLabel,
  canManageChoreList,
  choreProgress,
  choreTimeLabel,
  defaultDueDate,
  dueAtProblem,
  whenLabel,
} from '../utils/chores';
import { confirmAction } from '../utils/confirm';
import { ProfileMenu } from '../components/ProfileMenu';
import type { AuthUser } from '../types/messaging';

type Props = {
  username: string;
  token: string;
  inviteCode: string;
  // The server says the session is no longer valid.
  onSessionExpired: () => void;
  onUsernameChanged?: (user: AuthUser) => void;
  // Told how many chores are still open on your lists and the house's, for the badge on the Chores tab.
  onOpenCountChange?: (count: number) => void;
};

// The household's chore lists, loaded from the server and refreshed every few seconds so a
// roommate's checkmark shows up here too.
export function ChoresScreen({
  username,
  token,
  inviteCode,
  onSessionExpired,
  onUsernameChanged,
  onOpenCountChange,
}: Props) {
  const { lists, loading, loadError, toggle, addItem, createList, removeItem, removeList } = useChores(
    token,
    inviteCode,
    username,
    onSessionExpired,
  );

  // Keep the tab badge in step with the lists (once they have loaded).
  const openCount = useMemo(() => countOpenChores(lists, username), [lists, username]);
  const reportOpen = useRef(onOpenCountChange);
  reportOpen.current = onOpenCountChange;
  useEffect(() => {
    if (!loading) reportOpen.current?.(openCount);
  }, [openCount, loading]);
  // What's typed in each list's "add a chore" box, by list id.
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  // The deadline picked for the next chore in each list, by list id. Missing means none.
  // 'custom' means an exact time picked with "Pick a time…", kept in customDue.
  const [dueChoices, setDueChoices] = useState<Record<string, DeadlineChoiceKey | 'custom'>>({});
  const [customDue, setCustomDue] = useState<Record<string, Date>>({});
  // Which list the "Pick a time…" picker is open for, or null when it's closed.
  const [pickingFor, setPickingFor] = useState<string | null>(null);
  // The time bars move on their own, so redraw them every minute.
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(timer);
  }, []);
  // The "new list" form.
  const [newTitle, setNewTitle] = useState('');
  // Who the new list is for: the key of one of assigneeChoices (Me, a roommate, or Whole house).
  const [choiceKey, setChoiceKey] = useState('me');
  const [members, setMembers] = useState<HouseholdMember[]>([]);
  const [creating, setCreating] = useState(false);
  // The reason the last change failed (e.g. the server was unreachable), until the next one.
  const [actionError, setActionError] = useState<string | null>(null);

  // The roommates to choose from. If this fails the form still offers Me and Whole house.
  async function loadMembers() {
    try {
      setMembers(await getMembers(token, inviteCode));
    } catch {
      // keep whatever was loaded before
    }
  }

  useEffect(() => {
    let cancelled = false;
    getMembers(token, inviteCode)
      .then((loaded) => {
        if (!cancelled) setMembers(loaded);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [token, inviteCode]);

  const choices = assigneeChoices(members, username);
  // If the chosen roommate has since left, fall back to Me.
  const selectedChoice = choices.find((choice) => choice.key === choiceKey) ?? choices[0];

  // Tapping a chore's checkbox: checks it off or un-checks it. Shows an error if the server refuses.
  async function handleToggle(itemId: string, isDone: boolean) {
    setActionError(null);
    const result = await toggle(itemId, isDone);
    if (!result.ok) setActionError(result.error);
  }

  // The ✕ next to a chore: deletes that one chore (no "are you sure?", it's a single small item).
  async function handleDeleteItem(itemId: string) {
    setActionError(null);
    const result = await removeItem(itemId);
    if (!result.ok) setActionError(result.error);
  }

  // "Delete list": asks first, saying how many chores go with it, then deletes the whole list.
  async function handleDeleteList(list: ChoreList) {
    const count = list.items.length;
    const detail = count === 0 ? 'It has no chores.' : `Its ${count === 1 ? '1 chore' : `${count} chores`} will be deleted too.`;
    if (!(await confirmAction(`Delete “${list.title}”?`, detail, 'Delete'))) return;
    setActionError(null);
    const result = await removeList(list.id);
    if (!result.ok) setActionError(result.error);
  }

  // The "Pick a time…" picker closed with a time. If it's in the past, say so; otherwise remember it
  // for that list and select the custom chip, so the next chore added there gets this due time.
  function handlePickDue(picked: Date) {
    const listId = pickingFor;
    setPickingFor(null);
    if (listId === null) return;
    const problem = dueAtProblem(picked, new Date());
    if (problem) {
      setActionError(problem);
      return;
    }
    setActionError(null);
    setCustomDue((current) => ({ ...current, [listId]: picked }));
    setDueChoices((current) => ({ ...current, [listId]: 'custom' }));
  }

  // The + button (or Return) on a list: adds the typed chore with the chosen deadline, if any.
  // On success the box and the deadline choice reset; on failure the text stays so it can be retried.
  async function handleAddItem(listId: string) {
    const text = (drafts[listId] ?? '').trim();
    if (text === '') return;
    const choice = dueChoices[listId] ?? 'none';
    let dueAt: string | null;
    if (choice === 'custom') {
      const picked = customDue[listId];
      // The picked time may have passed while the chore was being typed.
      const problem = dueAtProblem(picked, new Date());
      if (problem) {
        setActionError(problem);
        return;
      }
      dueAt = picked.toISOString();
    } else {
      dueAt = dueDateFor(choice);
    }
    setActionError(null);
    const result = await addItem(listId, text, dueAt);
    if (result.ok) {
      setDrafts((current) => ({ ...current, [listId]: '' }));
      setDueChoices((current) => ({ ...current, [listId]: 'none' }));
    } else {
      setActionError(result.error); // the text stays in the box so it can be sent again
    }
  }

  // "Create list": makes a new list for the person chosen in the chips (Me, a roommate, or Whole house).
  async function handleCreateList() {
    if (creating) return;
    setCreating(true);
    setActionError(null);
    // assignee is a username, or null for the whole house.
    const result = await createList({ title: newTitle, assignee: selectedChoice.assignee });
    if (result.ok) {
      setNewTitle('');
      setChoiceKey('me');
    } else {
      setActionError(result.error);
    }
    setCreating(false);
  }

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <ProfileMenu
          username={username}
          token={token}
          onUsernameChanged={onUsernameChanged}
          onSessionExpired={onSessionExpired}
        />
        <Text style={styles.headerTitle}>Chores</Text>
      </View>

      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={styles.flex}
      >
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          {(actionError ?? loadError) && <Text style={styles.banner}>{actionError ?? loadError}</Text>}

          {loading && (
            <View style={styles.centered}>
              <ActivityIndicator color={colors.primary} />
            </View>
          )}

          {!loading && lists.length === 0 && !loadError && (
            <View style={styles.emptyCard}>
              <Text style={styles.emptyTitle}>No chore lists yet</Text>
              <Text style={styles.emptyNote}>Create one below, for yourself or for the whole house.</Text>
            </View>
          )}

          {lists.map((list) => {
            const { done, total } = choreProgress(list);
            const draft = drafts[list.id] ?? '';
            const canManage = canManageChoreList(list, username);
            return (
              <View key={list.id} style={styles.card}>
                <View style={styles.cardHeader}>
                  <Text style={styles.cardTitle}>{list.title}</Text>
                  <View style={[styles.badge, list.assignee === null && styles.badgeHouse]}>
                    <Text style={[styles.badgeText, list.assignee === null && styles.badgeTextHouse]}>
                      {assigneeLabel(list, username)}
                    </Text>
                  </View>
                </View>

                <Text style={styles.progressText}>
                  {total === 0 ? 'No chores yet' : `${done} of ${total} done`}
                </Text>
                <View style={styles.progressTrack}>
                  <View
                    style={[styles.progressFill, { width: total === 0 ? '0%' : `${(done / total) * 100}%` }]}
                  />
                </View>

                {list.items.map((item) => (
                  <View key={item.id} style={styles.itemRow}>
                    {canManage ? (
                      <Pressable
                        // [BUTTON: Chore checkbox] Checks a chore off, or un-checks it.
                        // Goes to: handleToggle -> useChores.toggle -> setChoreItemDone -> PATCH /chores/items/:id
                        accessibilityLabel={`${item.text}, ${item.isDone ? 'done' : 'not done'}`}
                        accessibilityRole="checkbox"
                        accessibilityState={{ checked: item.isDone }}
                        onPress={() => handleToggle(item.id, !item.isDone)}
                        style={styles.itemMain}
                      >
                        <View style={[styles.checkbox, item.isDone && styles.checkboxChecked]}>
                          {item.isDone && <Text style={styles.checkmark}>✓</Text>}
                        </View>
                        <View style={styles.itemCopy}>
                          <Text style={[styles.itemText, item.isDone && styles.itemTextDone]}>{item.text}</Text>
                          <Text style={styles.itemMeta}>{choreTimeLabel(item, username, now)}</Text>
                          {!item.isDone && <DeadlineBar createdAt={item.createdAt} dueAt={item.dueAt} now={now} />}
                        </View>
                      </Pressable>
                    ) : (
                      <View style={styles.itemCopy}>
                        <Text style={[styles.itemText, item.isDone && styles.itemTextDone]}>{item.text}</Text>
                        <Text style={styles.itemMeta}>{choreTimeLabel(item, username, now)}</Text>
                        {!item.isDone && <DeadlineBar createdAt={item.createdAt} dueAt={item.dueAt} now={now} />}
                      </View>
                    )}
                    {canManage && (
                      <Pressable
                        // [BUTTON: Delete chore] The ✕ next to a chore: deletes that one chore.
                        // Goes to: handleDeleteItem -> useChores.removeItem -> deleteChoreItem -> DELETE /chores/items/:id
                        accessibilityLabel={`Delete ${item.text}`}
                        accessibilityRole="button"
                        hitSlop={8}
                        onPress={() => handleDeleteItem(item.id)}
                        style={styles.removeButton}
                      >
                        <Text style={styles.removeButtonText}>✕</Text>
                      </Pressable>
                    )}
                  </View>
                ))}

                {canManage && (
                  <>
                    <View style={styles.addRow}>
                      <TextInput
                        accessibilityLabel={`Add a chore to ${list.title}`}
                        maxLength={CHORE_ITEM_MAX_LENGTH}
                        onChangeText={(text) => setDrafts((current) => ({ ...current, [list.id]: text }))}
                        onSubmitEditing={() => handleAddItem(list.id)}
                        placeholder="Add a chore..."
                        placeholderTextColor={colors.textFaint}
                        returnKeyType="done"
                        style={styles.addInput}
                        value={draft}
                      />
                      <Pressable
                        // [BUTTON: Add chore] The + button: adds the typed chore with the chosen deadline.
                        // Goes to: handleAddItem -> useChores.addItem -> createChoreItem -> POST /chores/:listId/items
                        accessibilityLabel="Add chore"
                        accessibilityRole="button"
                        disabled={draft.trim() === ''}
                        onPress={() => handleAddItem(list.id)}
                        style={[styles.addButton, draft.trim() === '' && styles.addButtonDisabled]}
                      >
                        <Text style={styles.addButtonText}>+</Text>
                      </Pressable>
                    </View>
                    <View style={styles.dueRow}>
                      {DEADLINE_CHOICES.map((choice) => {
                        const selected = (dueChoices[list.id] ?? 'none') === choice.key;
                        return (
                          <Pressable
                            // [BUTTON: Deadline choice] No deadline / Today / Tomorrow / In 3 days / In a week, for the next chore added (11:59 PM that day).
                            // Goes to: setDueChoices (this screen only; used by handleAddItem)
                            key={choice.key}
                            accessibilityLabel={`Deadline: ${choice.label}`}
                            accessibilityRole="radio"
                            accessibilityState={{ selected }}
                            onPress={() => setDueChoices((current) => ({ ...current, [list.id]: choice.key }))}
                            style={[styles.dueChip, selected && styles.chipSelected]}
                          >
                            <Text style={[styles.dueChipText, selected && styles.chipTextSelected]}>{choice.label}</Text>
                          </Pressable>
                        );
                      })}
                      {(() => {
                        const selected = dueChoices[list.id] === 'custom' && customDue[list.id] !== undefined;
                        const label = selected ? capitalize(whenLabel(customDue[list.id].toISOString(), now)) : 'Pick a time…';
                        return (
                          <Pressable
                            // [BUTTON: Pick a time] Opens the date and time picker for an exact deadline.
                            // Goes to: setPickingFor -> DueDatePicker -> handlePickDue
                            accessibilityHint="Opens a calendar to pick an exact date and time"
                            accessibilityLabel={selected ? `Deadline: ${label}. Tap to change` : 'Deadline: pick a date and time'}
                            accessibilityRole="radio"
                            accessibilityState={{ selected }}
                            onPress={() => {
                              setActionError(null);
                              setPickingFor(list.id);
                            }}
                            style={[styles.dueChip, selected && styles.chipSelected]}
                          >
                            <Text style={[styles.dueChipText, selected && styles.chipTextSelected]}>{label}</Text>
                          </Pressable>
                        );
                      })()}
                    </View>

                    <Pressable
                      // [BUTTON: Delete list] Deletes the whole list and its chores, after asking.
                      // Goes to: handleDeleteList -> useChores.removeList -> deleteChoreList -> DELETE /chores/:listId
                      accessibilityLabel={`Delete list ${list.title}`}
                      accessibilityRole="button"
                      hitSlop={8}
                      onPress={() => handleDeleteList(list)}
                      style={styles.deleteListButton}
                    >
                      <Text style={styles.deleteListText}>Delete list</Text>
                    </Pressable>
                  </>
                )}
              </View>
            );
          })}

          <View style={styles.createCard}>
            <Text style={styles.createLabel}>NEW LIST</Text>
            <TextInput
              accessibilityLabel="New list name"
              maxLength={CHORE_TITLE_MAX_LENGTH}
              onChangeText={setNewTitle}
              // Roommates may have joined since the screen opened.
              onFocus={loadMembers}
              onSubmitEditing={handleCreateList}
              placeholder="List name (optional)"
              placeholderTextColor={colors.textFaint}
              returnKeyType="done"
              style={styles.addInput}
              value={newTitle}
            />
            <View style={styles.chipRow}>
              {choices.map((choice) => {
                const selected = choice.key === selectedChoice.key;
                return (
                  <Pressable
                    // [BUTTON: New list: who is it for] Me / a roommate / Whole house: who the new list belongs to.
                    // Goes to: setChoiceKey (this screen only; used by handleCreateList)
                    key={choice.key}
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                    onPress={() => setChoiceKey(choice.key)}
                    style={[styles.chip, selected && styles.chipSelected]}
                  >
                    <Text style={[styles.chipText, selected && styles.chipTextSelected]}>{choice.label}</Text>
                  </Pressable>
                );
              })}
            </View>
            <Pressable
              // [BUTTON: Create list] Creates the new chore list.
              // Goes to: handleCreateList -> useChores.createList -> createChoreList -> POST /conversations/:code/chores
              accessibilityRole="button"
              disabled={creating}
              onPress={handleCreateList}
              style={[styles.createButton, creating && styles.addButtonDisabled]}
            >
              <Text style={styles.createButtonText}>Create list</Text>
            </Pressable>
          </View>

          {USING_MOCK && (
            <Text style={styles.footnote}>Fake-data mode: chores are kept on this device only.</Text>
          )}
        </ScrollView>
      </KeyboardAvoidingView>

      <DueDatePicker
        initial={(pickingFor !== null && customDue[pickingFor]) || defaultDueDate(now)}
        onCancel={() => setPickingFor(null)}
        onPick={handlePickDue}
        visible={pickingFor !== null}
      />
    </View>
  );
}

// "tomorrow 6:30 PM" -> "Tomorrow 6:30 PM", for the chip.
function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// The time bar under a chore with a deadline: it fills up as the deadline gets closer and turns
// green, then yellow, then red. Nothing is drawn for a chore without a deadline.
function DeadlineBar({ createdAt, dueAt, now }: { createdAt: string; dueAt: string | null; now: Date }) {
  const status = deadlineStatus(createdAt, dueAt, now);
  if (!status) return null;
  const color = DEADLINE_COLORS[status.tone];
  return (
    <View
      accessibilityLabel={status.label}
      style={styles.deadline}
      testID="deadline-bar"
    >
      <View style={styles.deadlineTrack}>
        <View style={[styles.deadlineFill, { width: `${Math.max(4, status.used * 100)}%`, backgroundColor: color }]} />
      </View>
      <Text style={[styles.deadlineLabel, { color }]}>{status.label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  root: {
    flex: 1,
    backgroundColor: colors.background,
  },
  header: {
    height: 72,
    paddingHorizontal: 22,
    flexDirection: 'row',
    alignItems: 'center',
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  headerTitle: {
    flex: 1,
    marginLeft: 12,
    color: colors.text,
    fontSize: 19,
    fontWeight: '700',
  },
  content: {
    padding: 18,
    paddingBottom: 28,
  },
  card: {
    backgroundColor: colors.surface,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 16,
    marginBottom: 16,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  cardTitle: {
    flex: 1,
    color: colors.text,
    fontSize: 17,
    fontWeight: '700',
    marginRight: 10,
  },
  badge: {
    paddingVertical: 4,
    paddingHorizontal: 10,
    borderRadius: 12,
    backgroundColor: colors.primarySoft,
  },
  badgeHouse: {
    backgroundColor: colors.avatarBackground,
  },
  badgeText: {
    color: colors.primary,
    fontSize: 11,
    fontWeight: '700',
  },
  badgeTextHouse: {
    color: colors.avatarText,
  },
  progressText: {
    color: colors.textMuted,
    fontSize: 12,
    marginTop: 8,
  },
  progressTrack: {
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.surfaceMuted,
    marginTop: 6,
    marginBottom: 8,
    overflow: 'hidden',
  },
  progressFill: {
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.online,
  },
  itemRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  itemMain: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
  },
  removeButton: {
    paddingVertical: 10,
    paddingLeft: 12,
    paddingRight: 4,
  },
  removeButtonText: {
    color: colors.textFaint,
    fontSize: 15,
  },
  deleteListButton: {
    alignSelf: 'flex-end',
    marginTop: 14,
  },
  deleteListText: {
    color: colors.error,
    fontSize: 12,
    fontWeight: '600',
  },
  checkbox: {
    width: 24,
    height: 24,
    borderRadius: 8,
    borderWidth: 2,
    borderColor: colors.textFaint,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
  },
  checkboxChecked: {
    borderColor: colors.online,
    backgroundColor: colors.online,
  },
  checkmark: {
    color: colors.onPrimary,
    fontSize: 14,
    fontWeight: '800',
    lineHeight: 16,
  },
  itemCopy: {
    flex: 1,
  },
  itemText: {
    color: colors.text,
    fontSize: 15,
  },
  itemTextDone: {
    color: colors.textFaint,
    textDecorationLine: 'line-through',
  },
  itemMeta: {
    color: colors.textFaint,
    fontSize: 11,
    marginTop: 2,
  },
  dueRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    marginTop: 8,
  },
  dueChip: {
    paddingVertical: 4,
    paddingHorizontal: 10,
    borderRadius: 12,
    backgroundColor: colors.surfaceMuted,
    marginRight: 6,
    marginBottom: 6,
  },
  dueChipText: {
    color: colors.textMuted,
    fontSize: 12,
  },
  deadline: {
    marginTop: 5,
  },
  deadlineTrack: {
    height: 5,
    borderRadius: 3,
    backgroundColor: colors.surfaceMuted,
    overflow: 'hidden',
  },
  deadlineFill: {
    height: 5,
    borderRadius: 3,
  },
  deadlineLabel: {
    fontSize: 11,
    fontWeight: '600',
    marginTop: 3,
  },
  addRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 6,
  },
  addInput: {
    flex: 1,
    height: 42,
    paddingHorizontal: 14,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 21,
    backgroundColor: colors.surfaceMuted,
    color: colors.text,
    fontSize: 14,
  },
  addButton: {
    width: 42,
    height: 42,
    borderRadius: 21,
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: 8,
    backgroundColor: colors.primary,
  },
  addButtonDisabled: {
    backgroundColor: colors.primaryDisabled,
  },
  addButtonText: {
    color: colors.onPrimary,
    fontSize: 24,
    fontWeight: '600',
    lineHeight: 26,
  },
  footnote: {
    color: colors.textFaint,
    fontSize: 11,
    textAlign: 'center',
    marginTop: 4,
  },
  centered: {
    paddingVertical: 40,
    alignItems: 'center',
  },
  banner: {
    color: colors.error,
    fontSize: 13,
    textAlign: 'center',
    marginBottom: 12,
  },
  emptyCard: {
    alignItems: 'center',
    padding: 24,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: colors.border,
    borderStyle: 'dashed',
    marginBottom: 16,
  },
  emptyTitle: {
    color: colors.text,
    fontSize: 16,
    fontWeight: '700',
  },
  emptyNote: {
    color: colors.textMuted,
    fontSize: 13,
    textAlign: 'center',
    marginTop: 6,
  },
  createCard: {
    backgroundColor: colors.surface,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 16,
    marginBottom: 16,
  },
  createLabel: {
    color: colors.textFaint,
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 1.2,
    marginBottom: 10,
  },
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    marginTop: 10,
    marginBottom: 4,
  },
  chip: {
    paddingVertical: 7,
    paddingHorizontal: 14,
    borderRadius: 16,
    backgroundColor: colors.surfaceMuted,
    marginRight: 8,
    marginBottom: 8,
  },
  chipSelected: {
    backgroundColor: colors.primarySoft,
  },
  chipText: {
    color: colors.textMuted,
    fontSize: 13,
  },
  chipTextSelected: {
    color: colors.primary,
    fontWeight: '700',
  },
  createButton: {
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.primary,
  },
  createButtonText: {
    color: colors.onPrimary,
    fontSize: 15,
    fontWeight: '700',
  },
});

