import { createElement, useEffect, useRef, useState } from 'react';
import { Modal, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import DateTimePicker, { DateTimePickerAndroid } from '@react-native-community/datetimepicker';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors } from '../constants/colors';
import { CHORE_DUE_MAX_AHEAD_MS } from '../types/chores';
import { dueAtProblem, fromDateTimeLocalValue, toDateTimeLocalValue } from '../utils/chores';

type Props = {
  visible: boolean;
  // Where the picker starts.
  initial: Date;
  // The chosen date and time. The caller checks it with dueAtProblem before using it.
  onPick: (date: Date) => void;
  onCancel: () => void;
};

// Picks a chore's due date and time.
//   iOS: a bottom sheet with the calendar and time, and a "Set due time" button.
//   Android: the system date dialog, then the system time dialog.
//   Web preview: the same sheet, with the browser's own date and time box.
export function DueDatePicker(props: Props) {
  return Platform.OS === 'android' ? <AndroidDuePicker {...props} /> : <SheetDuePicker {...props} />;
}

// Android: opens the system date dialog, then the system time dialog, and joins the two into
// one date and time. Draws nothing itself (the dialogs are the system's own).
function AndroidDuePicker({ visible, initial, onPick, onCancel }: Props) {
  // The dialogs call back later; always reach the latest callbacks.
  const callbacks = useRef({ onPick, onCancel });
  callbacks.current = { onPick, onCancel };

  useEffect(() => {
    if (!visible) return;
    const now = new Date();
    DateTimePickerAndroid.open({
      value: initial,
      mode: 'date',
      minimumDate: now,
      maximumDate: new Date(now.getTime() + CHORE_DUE_MAX_AHEAD_MS),
      onValueChange: (_event, day) => {
        DateTimePickerAndroid.open({
          value: initial,
          mode: 'time',
          onValueChange: (_timeEvent, time) =>
            callbacks.current.onPick(
              new Date(day.getFullYear(), day.getMonth(), day.getDate(), time.getHours(), time.getMinutes()),
            ),
          onDismiss: () => callbacks.current.onCancel(),
        });
      },
      onDismiss: () => callbacks.current.onCancel(),
    });
    // Open once each time it becomes visible; `initial` is only where it starts.
  }, [visible]);

  return null;
}

// iOS and web: a sheet that slides up from the bottom with the picker, a message if the time has
// passed, and Cancel / "Set due time" buttons. "Set due time" stays disabled until the time is OK.
function SheetDuePicker({ visible, initial, onPick, onCancel }: Props) {
  const insets = useSafeAreaInsets();
  const [draft, setDraft] = useState(initial);
  // The earliest and latest times allowed, fixed when the sheet opens.
  const [range, setRange] = useState(() => dueRange());

  // Start from `initial` every time the sheet opens.
  useEffect(() => {
    if (!visible) return;
    setDraft(initial);
    setRange(dueRange());
  }, [visible]);

  const problem = dueAtProblem(draft, new Date());

  return (
    <Modal animationType="slide" onRequestClose={onCancel} transparent visible={visible}>
      <View style={styles.backdrop}>
        <Pressable
          // [BUTTON: Close picker (tap outside)] Tapping above the sheet closes the picker without setting a time.
          // Goes to: onCancel -> ChoresScreen closes the picker
          accessibilityLabel="Close" onPress={onCancel} style={styles.backdropTap} />
        <View style={[styles.sheet, { paddingBottom: 16 + insets.bottom }]}>
          <Text style={styles.title}>Due date and time</Text>

          {Platform.OS === 'web' ? (
            // react-native-web turns a plain DOM element into the real thing.
            createElement('input', {
              'aria-label': 'Due date and time',
              type: 'datetime-local',
              value: toDateTimeLocalValue(draft),
              min: toDateTimeLocalValue(range.min),
              max: toDateTimeLocalValue(range.max),
              onChange: (event: { target: { value: string } }) => {
                const picked = fromDateTimeLocalValue(event.target.value);
                if (picked) setDraft(picked);
              },
              style: webInputStyle,
            })
          ) : (
            <DateTimePicker
              accentColor={colors.primary}
              display="inline"
              maximumDate={range.max}
              minimumDate={range.min}
              mode="datetime"
              onValueChange={(_event, date) => setDraft(date)}
              themeVariant="light"
              value={draft}
            />
          )}

          {problem && <Text style={styles.problem}>{problem}</Text>}

          <View style={styles.buttons}>
            <Pressable
              // [BUTTON: Cancel (due time)] Closes the picker without setting a time.
              // Goes to: onCancel -> ChoresScreen closes the picker
              accessibilityRole="button" onPress={onCancel} style={[styles.button, styles.cancelButton]}>
              <Text style={styles.cancelText}>Cancel</Text>
            </Pressable>
            <Pressable
              // [BUTTON: Set due time] Uses the picked date and time as the next chore's deadline.
              // Goes to: onPick(draft) -> ChoresScreen.handlePickDue (sent to the server only when the chore is added)
              accessibilityRole="button"
              accessibilityState={{ disabled: problem !== null }}
              disabled={problem !== null}
              onPress={() => onPick(draft)}
              style={[styles.button, styles.setButton, problem !== null && styles.setButtonDisabled]}
            >
              <Text style={styles.setText}>Set due time</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

// The times the picker allows: from now until about a year from now.
function dueRange(): { min: Date; max: Date } {
  const now = new Date();
  return { min: now, max: new Date(now.getTime() + CHORE_DUE_MAX_AHEAD_MS) };
}

// Plain CSS for the web preview's date box.
const webInputStyle = {
  fontSize: 16,
  padding: '10px 12px',
  borderRadius: 12,
  border: `1px solid ${colors.border}`,
  backgroundColor: colors.surfaceMuted,
  color: colors.text,
  marginTop: 4,
  marginBottom: 4,
};

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(59, 42, 32, 0.35)',
  },
  backdropTap: {
    flex: 1,
  },
  sheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    paddingHorizontal: 18,
    paddingTop: 18,
  },
  title: {
    color: colors.text,
    fontSize: 17,
    fontWeight: '700',
    marginBottom: 8,
  },
  problem: {
    color: colors.error,
    fontSize: 13,
    marginTop: 6,
  },
  buttons: {
    flexDirection: 'row',
    marginTop: 14,
  },
  button: {
    flex: 1,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelButton: {
    backgroundColor: colors.surfaceMuted,
    marginRight: 10,
  },
  cancelText: {
    color: colors.textMuted,
    fontSize: 15,
    fontWeight: '600',
  },
  setButton: {
    backgroundColor: colors.primary,
  },
  setButtonDisabled: {
    backgroundColor: colors.primaryDisabled,
  },
  setText: {
    color: colors.onPrimary,
    fontSize: 15,
    fontWeight: '700',
  },
});
