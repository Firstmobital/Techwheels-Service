/**
 * settings.tsx
 * App Settings screen.
 */
import { useEffect, useState } from 'react'
import {
  View, Text, ScrollView, TouchableOpacity, Switch, Alert,
  KeyboardAvoidingView, Platform,
} from 'react-native'
import { StaffScreenShell } from '../../components/staff/StaffScreenShell'
import { useAuth } from '../../context/AuthContext'
import { useRouter } from 'expo-router'
import { LegalLinks } from '../../components/LegalLinks'
import * as Application from 'expo-application'
import * as Updates from 'expo-updates'
import {
  deactivateStaffPush,
  readStaffPushEnabled,
  registerStaffPush,
  staffPushPermissionGranted,
  writeStaffPushEnabled,
} from '../../lib/notifications/pushRegistration'

// ─── Colours ─────────────────────────────────────────────────────────────────
const C = {
  bg:          '#f4f6fb',
  card:        '#ffffff',
  border:      '#e2e8f0',
  primary:     '#1d4ed8',
  primarySoft: '#eff6ff',
  danger:      '#dc2626',
  dangerSoft:  '#fef2f2',
  text:        '#111827',
  sub:         '#6b7280',
  green:       '#16a34a',
  greenSoft:   '#f0fdf4',
  amber:       '#d97706',
  amberSoft:   '#fffbeb',
  label:       '#374151',
  divider:     '#f1f5f9',
}

// ─── Section header ───────────────────────────────────────────────────────────
function SectionHeader({ title, icon }: { title: string; icon: string }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 8, marginTop: 20, paddingHorizontal: 16 }}>
      <Text style={{ fontSize: 13, fontWeight: '700', color: C.sub, letterSpacing: 0.8, textTransform: 'uppercase' }}>
        {icon}  {title}
      </Text>
    </View>
  )
}

// ─── Row ─────────────────────────────────────────────────────────────────────
function SettingRow({
  label, sublabel, value, last = false,
  right,
}: {
  label: string; sublabel?: string; value?: string; last?: boolean; right?: React.ReactNode
}) {
  return (
    <View style={{
      paddingHorizontal: 16, paddingVertical: 13,
      borderBottomWidth: last ? 0 : 1, borderBottomColor: C.divider,
      flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    }}>
      <View style={{ flex: 1, marginRight: 8 }}>
        <Text style={{ fontSize: 14, fontWeight: '600', color: C.text }}>{label}</Text>
        {sublabel ? <Text style={{ fontSize: 12, color: C.sub, marginTop: 2 }}>{sublabel}</Text> : null}
        {value ? <Text style={{ fontSize: 13, color: C.primary, marginTop: 3, fontWeight: '500' }}>{value}</Text> : null}
      </View>
      {right}
    </View>
  )
}

// ─── Main ─────────────────────────────────────────────────────────────────────
export default function SettingsScreen() {
  const { user, signOut } = useAuth()
  const router = useRouter()

  // Toggles
  const [notifications, setNotifications] = useState(false)
  const [autoSync, setAutoSync] = useState(true)

  useEffect(() => {
    let mounted = true
    void (async () => {
      const enabled = await readStaffPushEnabled()
      const granted = await staffPushPermissionGranted()
      if (mounted) setNotifications(enabled && granted)
    })()
    return () => {
      mounted = false
    }
  }, [])

  async function onPushChange(next: boolean) {
    setNotifications(next)
    await writeStaffPushEnabled(next)
    if (!next) {
      await deactivateStaffPush()
      return
    }
    const result = await registerStaffPush()
    if (!result.ok) setNotifications(false)
  }

  // ── Logout ─────────────────────────────────────────────────────────────────
  const handleLogout = () => {
    Alert.alert('Logout', 'Are you sure you want to logout?', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Logout', style: 'destructive',
        onPress: async () => {
          await signOut()
          router.replace('/(auth)/login')
        },
      },
    ])
  }

  // ─── Render ───────────────────────────────────────────────────────────────
  return (
    <StaffScreenShell title="Settings" subtitle="Manage account and preferences">
      <KeyboardAvoidingView
        style={{ flex: 1, backgroundColor: C.bg }}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        keyboardVerticalOffset={80}
      >
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={{ paddingBottom: 40 }}
          keyboardShouldPersistTaps="handled"
        >

          {/* ── 1. Profile ── */}
          <SectionHeader title="Profile" icon="👤" />
          <View style={{ backgroundColor: C.card, marginHorizontal: 16, borderRadius: 12, borderWidth: 1, borderColor: C.border, overflow: 'hidden' }}>
            <SettingRow
              label="Email"
              sublabel="Logged-in account"
              value={user?.email || 'Not available'}
            />
            <SettingRow
              label="Role"
              value={(user as any)?.user_metadata?.role ?? (user as any)?.app_metadata?.role ?? 'User'}
              last
            />
          </View>

          {/* ── 2. Dealer Info ── */}
          <SectionHeader title="Dealer Information" icon="🏢" />
          <View style={{ backgroundColor: C.card, marginHorizontal: 16, borderRadius: 12, borderWidth: 1, borderColor: C.border, overflow: 'hidden' }}>
            <SettingRow label="Dealer Name" value="FIRST MOBITEL PVT. LTD." />
            <SettingRow label="Dealer Code" value="3000840" />
            <SettingRow label="App Version" value={`${Application.nativeApplicationVersion ?? '1.0.0'} (${Application.nativeBuildVersion ?? '1'})`} last />
            <SettingRow label="Update Channel" value={Updates.channel ?? 'production'} />
          </View>

          {/* ── 3. App Preferences ── */}
          <SectionHeader title="App Preferences" icon="⚙️" />
          <View style={{ backgroundColor: C.card, marginHorizontal: 16, borderRadius: 12, borderWidth: 1, borderColor: C.border, overflow: 'hidden' }}>
            <SettingRow
              label="Push Notifications"
              sublabel="Chat alerts on this phone"
              right={
                <Switch
                  value={notifications}
                  onValueChange={(next) => { void onPushChange(next) }}
                  trackColor={{ false: '#d1d5db', true: '#93c5fd' }}
                  thumbColor={notifications ? C.primary : '#f3f4f6'}
                />
              }
            />
            <SettingRow
              label="Auto Sync"
              sublabel="Sync data when online"
              last
              right={
                <Switch
                  value={autoSync}
                  onValueChange={setAutoSync}
                  trackColor={{ false: '#d1d5db', true: '#93c5fd' }}
                  thumbColor={autoSync ? C.primary : '#f3f4f6'}
                />
              }
            />
          </View>

          {/* ── Legal ── */}
          <SectionHeader title="Legal" icon="📄" />
          <View style={{ backgroundColor: C.card, marginHorizontal: 16, borderRadius: 12, borderWidth: 1, borderColor: C.border, paddingVertical: 14, paddingHorizontal: 16 }}>
            <LegalLinks />
            <Text style={{ fontSize: 12, color: C.sub, marginTop: 8, textAlign: 'center' }}>
              Privacy and deletion requests use www.techwheels.in
            </Text>
          </View>

          {/* ── 4. Logout ── */}
          <View style={{ marginHorizontal: 16, marginTop: 28 }}>
            <TouchableOpacity
              onPress={handleLogout}
              style={{
                backgroundColor: C.dangerSoft, borderWidth: 1.5, borderColor: '#fca5a5',
                borderRadius: 12, paddingHorizontal: 16, paddingVertical: 14,
                flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
              }}
              activeOpacity={0.75}
            >
              <View>
                <Text style={{ fontSize: 15, fontWeight: '700', color: C.danger }}>Logout</Text>
                <Text style={{ fontSize: 12, color: '#ef4444', marginTop: 2 }}>End your current session</Text>
              </View>
              <Text style={{ fontSize: 20, color: C.danger }}>→</Text>
            </TouchableOpacity>
          </View>

        </ScrollView>
      </KeyboardAvoidingView>
    </StaffScreenShell>
  )
}
