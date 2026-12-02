import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { colors } from './src/constants/colors';
import { AuthScreen } from './src/screens/AuthScreen';
import { HouseholdInfoScreen } from './src/screens/HouseholdInfoScreen';
import { JoinScreen } from './src/screens/JoinScreen';
import { MainTabs } from './src/screens/MainTabs';
import { getMyConversation, signOut } from './src/services/messagingApi';
import { USING_MOCK } from './src/config';
import { enablePushNotifications, signOutWithPush } from './src/services/pushNotifications';
import { clearSession, loadSession, saveSession } from './src/services/sessionStore';
import { MessagingError, Session } from './src/types/messaging';

// Which screen shows depends on two things (so no navigation library is needed yet):
//   session      null -> sign in / sign up
//   inviteCode   null -> create or join a household, otherwise -> the household's chat
//   showInfo     true -> the household screen (members, rename, leave, log out) over the chat
function AppContent() {
  const [session, setSession] = useState<Session | null>(null);
  const [inviteCode, setInviteCode] = useState<string | null>(null);
  const [householdName, setHouseholdName] = useState<string | null>(null);
  const [showInfo, setShowInfo] = useState(false);
  // True while we ask the server whether the user already belongs to a household.
  const [checking, setChecking] = useState(false);
  // True at launch while we look for a saved session to resume (not in fake-data mode: its tokens don't survive a reload).
  const [restoring, setRestoring] = useState(!USING_MOCK);
  // Lets a slow answer be ignored if the user has already signed out (or in as someone else).
  const attempt = useRef(0);

  // Signed in or signed up: remember the session (on a real server), then ask the server whether
  // this person is already in a household, to open either their chat or the create / join screen.
  const handleAuthenticated = useCallback((newSession: Session) => {
    const thisAttempt = ++attempt.current;
    if (!USING_MOCK) void saveSession(newSession);
    setSession(newSession);
    setInviteCode(null);
    setHouseholdName(null);
    setShowInfo(false);
    setChecking(true);
    getMyConversation(newSession.token)
      .then((household) => {
        if (attempt.current === thisAttempt) {
          setInviteCode(household?.inviteCode ?? null);
          setHouseholdName(household?.name || null);
        }
      })
      .catch(() => {
        // Couldn't tell; fall back to the create/join screen, which reports any real problem.
      })
      .finally(() => {
        if (attempt.current === thisAttempt) setChecking(false);
      });
  }, []);

  // Back to a clean signed-out app: forgets the saved session and every screen's state.
  const reset = useCallback(() => {
    attempt.current++;
    void clearSession();
    setSession(null);
    setInviteCode(null);
    setHouseholdName(null);
    setShowInfo(false);
    setChecking(false);
  }, []);

  // Resume a saved session at launch. If the server says it has expired, forget it; if we just
  // couldn't reach the server, show sign in but keep it for next time.
  useEffect(() => {
    if (USING_MOCK) return;
    let cancelled = false;
    (async () => {
      const saved = await loadSession();
      if (saved) {
        try {
          const household = await getMyConversation(saved.token);
          if (cancelled) return;
          setSession(saved);
          setInviteCode(household?.inviteCode ?? null);
          setHouseholdName(household?.name || null);
        } catch (e) {
          if (e instanceof MessagingError && e.code === 'UNAUTHENTICATED') await clearSession();
        }
      }
      if (!cancelled) setRestoring(false);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // After create / join, show the chat at once and fill in the household's name when it arrives.
  const handleEnter = useCallback(
    (code: string) => {
      const thisAttempt = attempt.current;
      setInviteCode(code);
      setHouseholdName(null);
      if (!session) return;
      getMyConversation(session.token)
        .then((household) => {
          if (attempt.current === thisAttempt && household?.inviteCode === code) {
            setHouseholdName(household.name || null);
          }
        })
        .catch(() => {});
    },
    [session],
  );

  // Left the household (or was removed): stay signed in, go back to create / join.
  const handleLeft = useCallback(() => {
    setInviteCode(null);
    setHouseholdName(null);
    setShowInfo(false);
  }, []);

  // US-4-T-12: once signed in, ask to send this phone notifications (chores, expenses) and register
  // it with the server. Runs again only for a new session; does nothing on web or with fake data.
  const sessionToken = session?.token;
  useEffect(() => {
    if (sessionToken) void enablePushNotifications(sessionToken);
  }, [sessionToken]);

  // Log out: stop this phone's notifications, then tell the server to forget the session
  // (both best effort, in that order), and go back to sign in straight away.
  const handleLogout = useCallback(() => {
    if (session) signOutWithPush(session.token, signOut).catch(() => {});
    reset();
  }, [session, reset]);

  // The username was changed in the profile menu: keep the same session, just with the new name.
  const handleUsernameChanged = useCallback((user: Session['user']) => {
    setSession((current) => {
      if (!current) return current;
      const updated = { ...current, user: { ...current.user, ...user } };
      if (!USING_MOCK) void saveSession(updated);
      return updated;
    });
  }, []);

  if (restoring) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.background }}>
        <ActivityIndicator color={colors.primary} />
      </View>
    );
  }

  if (!session) {
    return <AuthScreen onAuthenticated={handleAuthenticated} />;
  }

  if (checking) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.background }}>
        <ActivityIndicator color={colors.primary} />
      </View>
    );
  }

  if (!inviteCode) {
    return (
      <JoinScreen
        username={session.user.username}
        token={session.token}
        onEnter={handleEnter}
        onLogout={handleLogout}
        onSessionExpired={reset}
      />
    );
  }

  if (showInfo) {
    return (
      <HouseholdInfoScreen
        username={session.user.username}
        token={session.token}
        inviteCode={inviteCode}
        householdName={householdName}
        onBack={() => setShowInfo(false)}
        onRenamed={setHouseholdName}
        onLeft={handleLeft}
        onLogout={handleLogout}
        onSessionExpired={reset}
      />
    );
  }

  return (
    <MainTabs
      username={session.user.username}
      token={session.token}
      inviteCode={inviteCode}
      householdName={householdName}
      onOpenInfo={() => setShowInfo(true)}
      onSessionExpired={reset}
      onUsernameChanged={handleUsernameChanged}
    />
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <AppContent />
    </SafeAreaProvider>
  );
}
