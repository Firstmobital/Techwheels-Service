/** Shared look for the Repair Tracker screens (same colours as the step 1 Receive screen). */
import type { ReactNode } from 'react'
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import { router } from 'expo-router'
import type { ChipTone } from '../../lib/bodyshopSteps/trackerApp'

export const C = {
  ink: '#111827', text2: '#374151', text3: '#4B5563', border: '#E2E5EA', divider: '#EEF0F3', bg: '#F4F5F7',
  primary: '#1D4ED8', primaryBg: '#E8EEFC', ok: '#1E6B3A', okBg: '#E3F2E8', warn: '#6B3A00', warnBg: '#FFF1D6',
  late: '#B42318', lateBg: '#FDECEA', muted: '#4B5563', mutedBg: '#ECEEF1',
}

export const TONE: Record<ChipTone, { fg: string; bg: string }> = {
  late: { fg: C.late, bg: C.lateBg },
  warn: { fg: C.warn, bg: C.warnBg },
  ok: { fg: C.ok, bg: C.okBg },
  info: { fg: C.primary, bg: C.primaryBg },
  muted: { fg: C.muted, bg: C.mutedBg },
}

export function TopBar({ title, right }: { title: string; right?: ReactNode }) {
  return (
    <View style={U.top}>
      <TouchableOpacity onPress={() => router.back()} style={U.back} accessibilityRole="button" accessibilityLabel="Back">
        <Text style={{ fontSize: 22, color: C.ink }}>‹</Text>
      </TouchableOpacity>
      <Text style={[U.topTitle, { flex: 1 }]} numberOfLines={1}>{title}</Text>
      {right}
    </View>
  )
}

export function Pill({ label, tone }: { label: string; tone: ChipTone }) {
  const t = TONE[tone]
  return (
    <View style={[U.pill, { backgroundColor: t.bg }]}>
      <Text style={[U.pillText, { color: t.fg }]}>{label}</Text>
    </View>
  )
}

export function Chip({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  return (
    <TouchableOpacity
      onPress={onPress}
      style={[U.chip, selected && U.chipOn]}
      accessibilityRole="button"
      accessibilityState={{ selected }}
    >
      <Text style={[U.chipText, selected && { color: '#fff' }]}>{label}</Text>
    </TouchableOpacity>
  )
}

export function Section({ title, right, children }: { title: string; right?: string; children: ReactNode }) {
  return (
    <View style={U.card}>
      <View style={U.cardHead}>
        <Text style={U.cardTitle}>{title}</Text>
        {right ? <Text style={U.hint}>{right}</Text> : null}
      </View>
      {children}
    </View>
  )
}

export function Button({ label, onPress, disabled, kind = 'plain' }: {
  label: string; onPress: () => void; disabled?: boolean; kind?: 'plain' | 'primary' | 'danger'
}) {
  return (
    <TouchableOpacity
      onPress={onPress}
      disabled={disabled}
      style={[U.btn, kind === 'primary' && U.btnPrimary, kind === 'danger' && U.btnDanger, disabled && U.btnOff]}
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled }}
    >
      <Text style={[U.btnText, kind === 'primary' && { color: '#fff' }, kind === 'danger' && { color: C.late }, disabled && { color: C.text3 }]}>
        {label}
      </Text>
    </TouchableOpacity>
  )
}

export const U = StyleSheet.create({
  screen: { flex: 1, backgroundColor: C.bg },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: C.bg, padding: 24, gap: 12 },
  top: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 10, backgroundColor: '#fff', borderBottomWidth: 1, borderBottomColor: C.border },
  back: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  topTitle: { fontSize: 18, fontWeight: '700', color: C.ink },
  pill: { borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4, alignSelf: 'flex-start' },
  pillText: { fontSize: 13, fontWeight: '700' },
  chip: { minHeight: 40, paddingHorizontal: 14, borderRadius: 999, borderWidth: 1, borderColor: C.border, backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center' },
  chipOn: { backgroundColor: C.ink, borderColor: C.ink },
  chipText: { fontSize: 14, fontWeight: '600', color: C.ink },
  card: { backgroundColor: '#fff', borderRadius: 12, borderWidth: 1, borderColor: C.border, padding: 14, gap: 10 },
  cardHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  cardTitle: { fontSize: 16, fontWeight: '700', color: C.ink },
  hint: { fontSize: 13, color: C.text3 },
  body: { fontSize: 15, color: C.text2 },
  btn: { minHeight: 48, paddingHorizontal: 16, borderRadius: 10, borderWidth: 1, borderColor: C.border, backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center' },
  btnPrimary: { backgroundColor: C.primary, borderColor: C.primary },
  btnDanger: { borderColor: '#F3B8B2' },
  btnOff: { backgroundColor: '#E5E7EB', borderColor: '#E5E7EB' },
  btnText: { fontSize: 15, fontWeight: '700', color: C.ink },
})
