import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { colors } from '../constants/colors';

const ICON_SIZE = 22;
// Space around the icons and labels, before adding the phone's bottom edge. The bar splits all of
// it (this plus the bottom inset) evenly above and below, so the icons sit centered between the
// divider line and the bottom of the screen.
const BASE_VERTICAL_PADDING = 14;

export type Tab<K extends string> = {
  key: K;
  label: string;
  // Draws the tab's icon in the color the bar picks (active or inactive).
  icon: (props: { size: number; color: string }) => ReactNode;
  // Small red count drawn over the icon, like "3" or "9+". Empty or missing: no badge.
  badge?: string;
};

type Props<K extends string> = {
  tabs: Tab<K>[];
  active: K;
  onChange: (key: K) => void;
  // Height of the phone's bottom edge (home indicator). The bar's white background extends
  // through it, so there's no strip of the page color under the bar.
  bottomInset?: number;
};

// The bar at the bottom of the screen for switching between the app's main sections.
export function TabBar<K extends string>({ tabs, active, onChange, bottomInset = 0 }: Props<K>) {
  // Half the space above the icons, half below, so they sit in the middle of the white bar.
  const verticalPadding = (BASE_VERTICAL_PADDING + bottomInset) / 2;
  return (
    <View style={[styles.bar, { paddingTop: verticalPadding, paddingBottom: verticalPadding }]}>
      {tabs.map((tab) => {
        const selected = tab.key === active;
        return (
          <Pressable
            // [BUTTON: Tab (Chores / Chat / Expenses)] Switches to that tab at the bottom of the screen.
            // Goes to: onChange -> MainTabs setTab (no server call)
            key={tab.key}
            accessibilityLabel={tab.badge ? `${tab.label}, ${tab.badge} ${tab.key === 'chat' ? 'unread' : 'to do'}` : tab.label}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            onPress={() => onChange(tab.key)}
            style={styles.tab}
          >
            <View>
              {tab.icon({ size: ICON_SIZE, color: selected ? colors.primary : colors.textFaint })}
              {tab.badge ? (
                <View style={styles.badge}>
                  <Text style={styles.badgeText}>{tab.badge}</Text>
                </View>
              ) : null}
            </View>
            <Text style={[styles.label, selected && styles.labelActive]}>{tab.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    backgroundColor: colors.surface,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  tab: {
    flex: 1,
    alignItems: 'center',
  },
  badge: {
    position: 'absolute',
    top: -5,
    right: -11,
    minWidth: 16,
    height: 16,
    paddingHorizontal: 4,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.error,
  },
  badgeText: {
    color: colors.onPrimary,
    fontSize: 10,
    fontWeight: '700',
  },
  label: {
    color: colors.textFaint,
    fontSize: 11,
    fontWeight: '600',
    marginTop: 3,
  },
  labelActive: {
    color: colors.primary,
    fontWeight: '700',
  },
});
