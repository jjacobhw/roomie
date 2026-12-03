import { useRef } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  type ScrollViewInstance,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { AlertBanner } from '../components/AlertBanner';
import { Composer } from '../components/Composer';
import { MessageBubble } from '../components/MessageBubble';
import { useConversation } from '../hooks/useConversation';
import { colors } from '../constants/colors';
import { latestAlert } from '../utils/messages';
import { USING_MOCK } from '../config';
import { ProfileMenu } from '../components/ProfileMenu';
import type { AuthUser } from '../types/messaging';

type Props = {
  username: string;
  token: string;
  inviteCode: string;
  // Null until App has heard it from the server.
  householdName: string | null;
  // Opens the household screen (members, rename, leave, log out).
  onOpenInfo: () => void;
  // The server says the session is no longer valid.
  onSessionExpired: () => void;
  onUsernameChanged?: (user: AuthUser) => void;
};

export function ChatScreen({
  username,
  token,
  inviteCode,
  householdName,
  onOpenInfo,
  onSessionExpired,
  onUsernameChanged,
}: Props) {
  const { messages, loading, loadError, sending, send, uploading, upload, acknowledge } = useConversation(
    token,
    inviteCode,
    onSessionExpired,
  );
  const scrollRef = useRef<ScrollViewInstance>(null);
  const pinnedAlert = latestAlert(messages);

  return (
    <View style={styles.safeArea}>
      <StatusBar style="dark" />
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={styles.keyboardView}
      >
        <View style={styles.header}>
          <ProfileMenu
            username={username}
            token={token}
            onUsernameChanged={onUsernameChanged}
            onSessionExpired={onSessionExpired}
          />
          <View style={styles.headerTitleGroup}>
            <Text style={styles.headerTitle} numberOfLines={1}>
              {householdName || 'House chat'}
            </Text>
            {/* selectable: press and hold to copy the code and send it to a roommate. */}
            <Text selectable style={styles.headerCode}>
              Invite code: <Text style={styles.headerCodeValue}>{inviteCode}</Text>
            </Text>
          </View>
          <Pressable
            // [BUTTON: Members] Opens the household screen (members, invite code, rename, leave, log out).
            // Goes to: onOpenInfo -> App shows HouseholdInfoScreen
            accessibilityRole="button"
            accessibilityLabel="Household info and members"
            onPress={onOpenInfo}
            style={styles.infoButton}
          >
            <Text style={styles.infoButtonText}>Members</Text>
          </Pressable>
        </View>

        {pinnedAlert && <AlertBanner alert={pinnedAlert} username={username} onAcknowledge={acknowledge} />}

        {loading ? (
          <View style={styles.centered}>
            <ActivityIndicator color={colors.primary} />
          </View>
        ) : (
          <ScrollView
            ref={scrollRef}
            contentContainerStyle={styles.messages}
            keyboardShouldPersistTaps="handled"
            // Jump to the newest message whenever the list grows.
            onContentSizeChange={() => scrollRef.current?.scrollToEnd({ animated: true })}
          >
            {loadError && <Text style={styles.loadError}>{loadError}</Text>}
            {!loadError && messages.length === 0 && (
              <Text style={styles.empty}>No messages yet. Say hi!</Text>
            )}
            {messages.map((message) => (
              <MessageBubble
                key={message.id}
                message={message}
                isMine={message.username === username}
              />
            ))}
          </ScrollView>
        )}

        <View style={styles.composerArea}>
          <Text style={styles.sendingAsLabel}>SENDING AS {username.toUpperCase()}</Text>
          <Composer onSend={send} sending={sending} onAttach={upload} uploading={uploading} />
          {USING_MOCK && (
            <Text style={styles.demoFootnote}>
              Local preview only — set EXPO_PUBLIC_API_URL to connect to the database.
            </Text>
          )}
        </View>
      </KeyboardAvoidingView>
    </View>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: colors.background,
  },
  keyboardView: {
    flex: 1,
  },
  header: {
    height: 72,
    paddingHorizontal: 22,
    flexDirection: 'row',
    alignItems: 'center',
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  headerTitleGroup: {
    flex: 1,
    marginLeft: 12,
  },
  headerTitle: {
    color: colors.text,
    fontSize: 19,
    fontWeight: '700',
  },
  headerCode: {
    color: colors.textFaint,
    fontSize: 12,
    marginTop: 2,
  },
  headerCodeValue: {
    color: colors.primary,
    fontWeight: '700',
    letterSpacing: 1.5,
  },
  infoButton: {
    minHeight: 44,
    justifyContent: 'center',
    paddingVertical: 7,
    paddingHorizontal: 12,
    borderRadius: 14,
    backgroundColor: colors.primarySoft,
  },
  infoButtonText: {
    color: colors.primary,
    fontSize: 12,
    fontWeight: '700',
  },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  messages: {
    flexGrow: 1,
    paddingHorizontal: 18,
    paddingTop: 18,
    paddingBottom: 24,
  },
  loadError: {
    color: colors.error,
    fontSize: 13,
    textAlign: 'center',
    marginBottom: 12,
  },
  empty: {
    color: colors.textFaint,
    fontSize: 13,
    textAlign: 'center',
    marginTop: 24,
  },
  composerArea: {
    paddingHorizontal: 18,
    paddingTop: 13,
    paddingBottom: 10,
    backgroundColor: colors.surface,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  sendingAsLabel: {
    color: colors.textFaint,
    fontSize: 9,
    fontWeight: '700',
    letterSpacing: 1,
    marginBottom: 7,
  },
  demoFootnote: {
    color: colors.textFaint,
    fontSize: 10,
    textAlign: 'center',
    paddingTop: 8,
    paddingBottom: 3,
  },
});
