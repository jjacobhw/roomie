import { useEffect, useState } from 'react';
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
import { USING_MOCK } from '../config';
import { DueDatePicker } from '../components/DueDatePicker';
import { CalendarIcon } from '../components/icons';
import { useChores } from '../hooks/useChores';
import { getMembers } from '../services/messagingApi';
import { CHORE_ITEM_MAX_LENGTH, CHORE_TITLE_MAX_LENGTH, ChoreList } from '../types/chores';
import type { HouseholdMember } from '../types/messaging';
import {
  assigneeChoices,
  assigneeLabel,
  canManageChoreList,
  choreProgress,
  choreTimes,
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
};

// The household's chore lists, loaded from the server and refreshed every few seconds so a
// roommate's checkmark shows up here too.
export function ChoresScreen({
  username,
  token,
  inviteCode,
  onSessionExpired,
  onUsernameChanged,
}: Props) {
  const { lists, loading, loadError, toggle, addItem, createList, removeItem, removeList } = useChores(
    token,
    inviteCode,
    username,
    onSessionExpired,
  );
  // What's typed in each list's "add a chore" box, by list id.
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  // The due time picked for each list's next chore, by list id. Missing means no due time.
  const [dueDrafts, setDueDrafts] = useState<Record<string, Date>>({});
  // Which list the due-time picker is open for, or null when it's closed.
  const [pickingFor, setPickingFor] = useState<string | null>(null);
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

  async function handleToggle(itemId: string, isDone: boolean) {
    setActionError(null);
    const result = await toggle(itemId, isDone);
    if (!result.ok) setActionError(result.error);
  }

  async function handleDeleteItem(itemId: string) {
    setActionError(null);
    const result = await removeItem(itemId);
    if (!result.ok) setActionError(result.error);
  }

  async function handleDeleteList(list: ChoreList) {
    const count = list.items.length;
    const detail = count === 0 ? 'It has no chores.' : `Its ${count === 1 ? '1 chore' : `${count} chores`} will be deleted too.`;
    if (!(await confirmAction(`Delete “${list.title}”?`, detail, 'Delete'))) return;
    setActionError(null);
    const result = await removeList(list.id);
    if (!result.ok) setActionError(result.error);
  }

  function setDueDraft(listId: string, dueAt: Date | null) {
    setDueDrafts((current) => {
      const next = { ...current };
      if (dueAt === null) delete next[listId];
      else next[listId] = dueAt;
      return next;
    });
  }

  function handlePickDue(dueAt: Date) {
    const listId = pickingFor;
    setPickingFor(null);
    if (listId === null) return;
    const problem = dueAtProblem(dueAt, new Date());
    if (problem) {
      setActionError(problem);
      return;
    }
    setActionError(null);
    setDueDraft(listId, dueAt);
  }

  async function handleAddItem(listId: string) {
    const text = (drafts[listId] ?? '').trim();
    if (text === '') return;
    const dueAt = dueDrafts[listId] ?? null;
    // The time may have passed while the chore was being typed.
    const problem = dueAt === null ? null : dueAtProblem(dueAt, new Date());
    if (problem) {
      setActionError(problem);
      return;
    }
    setActionError(null);
    const result = await addItem(listId, text, dueAt);
    if (result.ok) {
      setDrafts((current) => ({ ...current, [listId]: '' }));
      setDueDraft(listId, null);
    } else {
      setActionError(result.error); // the text stays in the box so it can be sent again
    }
  }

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

  // "today", "tomorrow" and overdue are worked out from this. The list refreshes every few
  // seconds, so it stays current.
  const now = new Date();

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
            const dueDraft = dueDrafts[list.id] ?? null;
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

                {list.items.map((item) => {
                  const times = choreTimes(item, username, now);
                  const details = (
                    <View style={styles.itemCopy}>
                      <Text style={[styles.itemText, item.isDone && styles.itemTextDone]}>{item.text}</Text>
                      {times.due && (
                        <Text style={[styles.itemDue, times.due.overdue && styles.itemOverdue]}>
                          {times.due.text}
                        </Text>
                      )}
                      <Text style={styles.itemMeta}>{times.other}</Text>
                    </View>
                  );
                  return (
                    <View key={item.id} style={styles.itemRow}>
                      {canManage ? (
                        <Pressable
                          accessibilityLabel={[item.text, item.isDone ? 'done' : 'not done', times.due?.text]
                            .filter(Boolean)
                            .join(', ')}
                          accessibilityRole="checkbox"
                          accessibilityState={{ checked: item.isDone }}
                          onPress={() => handleToggle(item.id, !item.isDone)}
                          style={styles.itemMain}
                        >
                          <View style={[styles.checkbox, item.isDone && styles.checkboxChecked]}>
                            {item.isDone && <Text style={styles.checkmark}>✓</Text>}
                          </View>
                          {details}
                        </Pressable>
                      ) : (
                        details
                      )}
                      {canManage && (
                        <Pressable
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
                  );
                })}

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
                        accessibilityHint="Opens a calendar to pick when this chore is due"
                        accessibilityLabel={dueDraft ? 'Change due time' : 'Set a due time'}
                        accessibilityRole="button"
                        onPress={() => {
                          setActionError(null);
                          setPickingFor(list.id);
                        }}
                        style={[styles.dueButton, dueDraft && styles.dueButtonSet]}
                      >
                        <CalendarIcon color={dueDraft ? colors.primary : colors.textMuted} size={18} />
                      </Pressable>
                      <Pressable
                        accessibilityLabel="Add chore"
                        accessibilityRole="button"
                        disabled={draft.trim() === ''}
                        onPress={() => handleAddItem(list.id)}
                        style={[styles.addButton, draft.trim() === '' && styles.addButtonDisabled]}
                      >
                        <Text style={styles.addButtonText}>+</Text>
                      </Pressable>
                    </View>

                    {dueDraft && (
                      <View style={styles.dueChip}>
                        <Text style={styles.dueChipText}>Due {whenLabel(dueDraft.toISOString(), now)}</Text>
                        <Pressable
                          accessibilityLabel="Remove due time"
                          accessibilityRole="button"
                          hitSlop={10}
                          onPress={() => setDueDraft(list.id, null)}
                        >
                          <Text style={styles.dueChipRemove}>✕</Text>
                        </Pressable>
                      </View>
                    )}

                    <Pressable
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
        initial={(pickingFor !== null && dueDrafts[pickingFor]) || defaultDueDate(now)}
        onCancel={() => setPickingFor(null)}
        onPick={handlePickDue}
        visible={pickingFor !== null}
      />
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
  itemDue: {
    color: colors.primary,
    fontSize: 12,
    fontWeight: '600',
    marginTop: 2,
  },
  itemOverdue: {
    color: colors.error,
  },
  dueButton: {
    width: 42,
    height: 42,
    borderRadius: 21,
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: 8,
    backgroundColor: colors.surfaceMuted,
  },
  dueButtonSet: {
    backgroundColor: colors.primarySoft,
  },
  dueChip: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    marginTop: 8,
    paddingVertical: 6,
    paddingLeft: 12,
    paddingRight: 10,
    borderRadius: 14,
    backgroundColor: colors.primarySoft,
  },
  dueChipText: {
    color: colors.primary,
    fontSize: 12,
    fontWeight: '700',
    marginRight: 8,
  },
  dueChipRemove: {
    color: colors.primary,
    fontSize: 13,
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

