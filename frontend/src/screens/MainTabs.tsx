import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import type { AuthUser } from '../types/messaging';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CashCoinIcon, ChatIcon, CheckSquareIcon } from '../components/icons';
import { TabBar, type Tab } from '../components/TabBar';
import { colors } from '../constants/colors';
import { useKeyboardVisible } from '../hooks/useKeyboardVisible';
import { useUnreadMessages } from '../hooks/useUnreadMessages';
import { badgeText } from '../utils/unread';
import { ChatScreen } from './ChatScreen';
import { ChoresScreen } from './ChoresScreen';
import { ExpensesScreen } from './ExpensesScreen';

type TabKey = 'chat' | 'chores' | 'expenses';

// Left to right in the bar. Chat sits in the middle, where it's easiest to reach.
const TABS: Tab<TabKey>[] = [
  { key: 'chores', label: 'Chores', icon: (props) => <CheckSquareIcon {...props} /> },
  { key: 'chat', label: 'Chat', icon: (props) => <ChatIcon {...props} /> },
  { key: 'expenses', label: 'Expenses', icon: (props) => <CashCoinIcon {...props} /> },
];

type Props = {
  username: string;
  token: string;
  inviteCode: string;
  // Null until App has heard it from the server.
  householdName: string | null;
  // Opens the household screen (members, rename, leave, log out).
  onOpenInfo: () => void;
  onSessionExpired: () => void;
  onUsernameChanged?: (user: AuthUser) => void;
};

// The signed-in app: the Chat and Chores screens with a tab bar at the bottom.
export function MainTabs({
  username,
  token,
  inviteCode,
  householdName,
  onOpenInfo,
  onSessionExpired,
  onUsernameChanged,
}: Props) {
  const [tab, setTab] = useState<TabKey>('chat');
  const keyboardVisible = useKeyboardVisible();
  // The phone's status bar (top) and home indicator (bottom). The top padding keeps the screens
  // clear of the status bar; the bottom one is handed to the tab bar so its white fills to the edge.
  const insets = useSafeAreaInsets();
  // Messages from roommates that arrived while the Chat tab was not open, shown as a badge on it.
  const unread = useUnreadMessages(token, inviteCode, username, tab === 'chat', onSessionExpired);
  // Things waiting on you: open chores on your lists and the house's, and expenses you still owe on.
  // These stay until the chore is checked off or the share is marked paid, even after you look.
  const [openChores, setOpenChores] = useState(0);
  const [unpaidExpenses, setUnpaidExpenses] = useState(0);
  const counts: Record<TabKey, number> = { chat: unread, chores: openChores, expenses: unpaidExpenses };
  const tabs = TABS.map((t) => ({ ...t, badge: badgeText(counts[t.key]) }));

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      {/* Both screens stay mounted and the inactive one is hidden, so the chat keeps its
          messages, draft and polling while you look at the chores. */}
      <View style={[styles.screen, tab !== 'chat' && styles.hidden]}>
        <ChatScreen
          username={username}
          token={token}
          inviteCode={inviteCode}
          householdName={householdName}
          onOpenInfo={onOpenInfo}
          onSessionExpired={onSessionExpired}
          onUsernameChanged={onUsernameChanged}
        />
      </View>
      <View style={[styles.screen, tab !== 'chores' && styles.hidden]}>
        <ChoresScreen
          username={username}
          token={token}
          inviteCode={inviteCode}
          onSessionExpired={onSessionExpired}
          onUsernameChanged={onUsernameChanged}
          onOpenCountChange={setOpenChores}
        />
      </View>
      <View style={[styles.screen, tab !== 'expenses' && styles.hidden]}>
        <ExpensesScreen
          username={username}
          token={token}
          inviteCode={inviteCode}
          onSessionExpired={onSessionExpired}
          onUnpaidCountChange={setUnpaidExpenses}
        />
      </View>
      {/* Hidden while typing, so it doesn't sit between the keyboard and the text box. */}
      {!keyboardVisible && (
        <TabBar tabs={tabs} active={tab} onChange={setTab} bottomInset={insets.bottom} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.background,
  },
  screen: {
    flex: 1,
  },
  hidden: {
    display: 'none',
  },
});
