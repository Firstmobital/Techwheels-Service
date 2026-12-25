/**
 * Floor incharge: "Waiting for a team" with quick assign (Bodyshop Floor v2, Step 5).
 * Lists the cars on the floor that still need a team, longest waiting first, with the same wording
 * as the web floor board. "Assign team" opens one sheet: incharge, damage size and a person (or
 * "Not needed" with a reason) for each job, in job order. Everything is saved through the database
 * functions (bodyshop_floor_assign / bodyshop_floor_set_damage_size), which check rights and reasons.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native'
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router'
import { StaffScreenShell } from '../../components/staff/StaffScreenShell'
import { StaffRefreshButton } from '../../components/staff/StaffRefreshButton'
import {
  fetchFloorBoardForTeam,
  fetchFloorTeamEmployees,
  saveFloorTeam,
  type WaitingTeamCar,
} from '../../lib/api/bodyshopFloorTeam'
import {
  canEditBodyshopFloorAssignments,
  loadBodyshopFloorInchargeScope,
  normalizeBodyshopPhysicalFloor,
  shouldRestrictBodyshopFloorList,
  type BodyshopFloorInchargeScope,
} from '../../lib/bodyshopFloorInchargeScope'
import {
  DAMAGE_SIZES,
  draftFromStatus,
  floorOptions,
  onFloor,
  personName,
  slotPeople,
  slotText,
  spacedReg,
  teamChanges,
  teamSlotsFor,
  waitingCounts,
  waitingCrew,
  waitingForTeam,
  waitingNext,
  waitingTime,
  waitingWho,
  type FloorTiming,
  type SlotPick,
  type TeamDraft,
  type TeamEmployee,
  type TeamSlot,
} from '../../lib/bodyshopFloor/waitingTeam'

const C = {
  ink: '#111827', text2: '#374151', text3: '#4B5563', border: '#E2E5EA', bg: '#F4F5F7', primary: '#1D4ED8',
  ok: '#1E6B3A', okBg: '#E3F2E8', warn: '#6B3A00', warnBg: '#FFE2A8', late: '#B42318', lateBg: '#FDECEA', info: '#1E3A8A', infoBg: '#E8EEFC',
}
const TIMING: Record<FloorTiming, { label: string; fg: string; bg: string }> = {
  overdue: { label: 'Overdue', fg: '#FFFFFF', bg: C.late },
  due_soon: { label: 'Due soon', fg: C.warn, bg: C.warnBg },
  on_time: { label: 'On time', fg: C.ok, bg: C.okBg },
}

type SlotDef = ReturnType<typeof teamSlotsFor>[number]

export default function FloorTeamScreen() {
  const [cars, setCars] = useState<WaitingTeamCar[] | null>([])
  const [employees, setEmployees] = useState<TeamEmployee[]>([])
  const [scope, setScope] = useState<BodyshopFloorInchargeScope | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [car, setCar] = useState<WaitingTeamCar | null>(null)
  const [before, setBefore] = useState<TeamDraft | null>(null)
  const [draft, setDraft] = useState<TeamDraft | null>(null)
  const [picking, setPicking] = useState<SlotDef | null>(null)
  const [saving, setSaving] = useState(false)
  const [floor, setFloor] = useState('all')

  const load = useCallback(async () => {
    try {
      const [board, staff, sc] = await Promise.all([fetchFloorBoardForTeam(), fetchFloorTeamEmployees(), loadBodyshopFloorInchargeScope()])
      setCars(board)
      setEmployees(staff)
      setScope(sc)
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load the floor.')
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [])

  useFocusEffect(
    useCallback(() => {
      void load()
    }, [load]),
  )

  const waiting = useMemo(() => {
    let rows = waitingForTeam(cars ?? [])
    if (scope && shouldRestrictBodyshopFloorList(scope) && scope.lockedBodyshopFloor) {
      rows = rows.filter((r) => {
        const f = normalizeBodyshopPhysicalFloor(r.bodyshop_floor)
        return !f || f === scope.lockedBodyshopFloor
      })
    }
    return rows as WaitingTeamCar[]
  }, [cars, scope])
  const floorLocked = !!(scope && shouldRestrictBodyshopFloorList(scope) && scope.lockedBodyshopFloor)
  const floorChips = useMemo(() => floorOptions(waiting), [waiting])
  const pickedFloor = floorLocked || !floorChips.some((o) => o.id === floor) ? 'all' : floor
  const shown = useMemo(() => onFloor(waiting, pickedFloor), [waiting, pickedFloor])
  const counts = useMemo(() => waitingCounts(shown), [shown])
  const assignLimit = useMemo(() => {
    const m = (cars ?? []).map((r) => r.status.jobs.find((j) => j.key === 'assign')?.limit_minutes).find((v) => v != null)
    const h = Number(((m ?? 240) / 60).toFixed(1))
    return `${h} working hour${h === 1 ? '' : 's'}`
  }, [cars])
  const canEdit = scope ? canEditBodyshopFloorAssignments(scope) : false
  const me = useMemo(() => {
    const code = String(scope?.employeeCode ?? '').trim().toUpperCase()
    const e = employees.find((x) => x.employee_code === code && x.roles.includes('FLOOR_INCHARGE'))
    return e ? { code: e.employee_code, name: e.employee_name } : null
  }, [scope, employees])

  function open(c: WaitingTeamCar) {
    const d = draftFromStatus(c.status, me)
    setCar(c)
    setBefore(draftFromStatus(c.status, null))
    setDraft(d)
  }

  // Opened from the floor board or a floor car ("Assign team" / "Change team"): open that car's sheet once.
  const { card: cardParam } = useLocalSearchParams<{ card?: string }>()
  const openedParamRef = useRef<string | null>(null)
  useEffect(() => {
    if (!cardParam || loading || openedParamRef.current === cardParam) return
    const found = (cars ?? []).find((c) => String(c.repair_card_id) === String(cardParam))
    openedParamRef.current = cardParam
    if (found) open(found)
    else Alert.alert('Car not on the floor', 'This car is not on the floor list any more.')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cardParam, loading, cars])

  function setSlot(slot: TeamSlot, pick: SlotPick) {
    setDraft((d) => (d ? { ...d, slots: { ...d.slots, [slot]: pick } } : d))
  }

  async function save() {
    if (!car || !before || !draft) return
    const { changes, problems } = teamChanges(before, draft)
    if (problems.length) {
      Alert.alert('Not saved yet', problems.join('\n'))
      return
    }
    if (!changes.length) {
      setCar(null)
      return
    }
    setSaving(true)
    try {
      const r = await saveFloorTeam(car, changes)
      if (!r.ok) {
        Alert.alert('Not saved', r.saved ? `${r.error}\n\nThe ${r.saved} change(s) before it were saved.` : r.error)
      } else {
        setCar(null)
      }
      await load()
    } catch (e) {
      Alert.alert('Not saved', e instanceof Error ? e.message : 'Please try again.')
    } finally {
      setSaving(false)
    }
  }

  const subtitle = loading || cars === null ? undefined
    : `${counts.total} car${counts.total === 1 ? '' : 's'}` + (counts.overdue ? ` · ${counts.overdue} overdue` : '')
      + (counts.dueSoon ? ` · ${counts.dueSoon} due soon` : '') + (counts.noIncharge ? ` · ${counts.noIncharge} with no incharge` : '')

  return (
    <StaffScreenShell title="Waiting for a team" subtitle={subtitle} rightAction={<StaffRefreshButton onPress={() => { setRefreshing(true); void load() }} />}>
      {loading ? (
        <View style={S.center}><ActivityIndicator color={C.primary} /></View>
      ) : cars === null ? (
        <View style={S.list}>
          <View style={S.note}>
            <Text style={S.text}>This list works once the new floor update is installed on the server.</Text>
          </View>
        </View>
      ) : (
        <FlatList
          data={shown}
          keyExtractor={(c) => String(c.repair_card_id)}
          contentContainerStyle={S.list}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load() }} />}
          ListHeaderComponent={
            <View style={{ gap: 8 }}>
              {error ? <View style={S.err}><Text style={S.errText}>{error}</Text></View> : null}
              <Text style={S.hint}>Assign within {assignLimit} of the car reaching the floor. Overdue cars alert the whole team.</Text>
              {!floorLocked ? (
                <>
                  <Text style={S.label}>Floor</Text>
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={S.chipRow} accessibilityRole="radiogroup">
                    {floorChips.map((o) => {
                      const on = pickedFloor === o.id
                      return (
                        <TouchableOpacity
                          key={o.id}
                          style={[S.floorChip, on && S.optionOn]}
                          onPress={() => setFloor(on && o.id !== 'all' ? 'all' : o.id)}
                          accessibilityRole="radio"
                          accessibilityState={{ selected: on }}
                          accessibilityLabel={`${o.id === 'all' ? 'All floors' : o.label}, ${o.count} car${o.count === 1 ? '' : 's'}`}
                        >
                          <Text style={[S.optionText, on && S.optionTextOn]}>{o.label} · {o.count}</Text>
                        </TouchableOpacity>
                      )
                    })}
                  </ScrollView>
                </>
              ) : null}
            </View>
          }
          ListEmptyComponent={!error ? (
            <View style={S.empty}><Text style={S.text}>{pickedFloor === 'all'
              ? 'Every car on the floor has a team. New cars show here when they reach the floor.'
              : `No car on ${pickedFloor} is waiting for a team.`}</Text></View>
          ) : null}
          renderItem={({ item: c }) => {
            const t = waitingTime(c.status)
            const chip = t.timing ? TIMING[t.timing] : null
            return (
              <View style={S.card}>
                <View style={S.cardHead}>
                  <View style={{ flexShrink: 1 }}>
                    <Text style={S.reg}>{spacedReg(c.reg_number)}</Text>
                    <Text style={S.hint}>{[c.model, c.bodyshop_floor, c.status.damage_size ? DAMAGE_SIZES.find((d) => d.value === (c.status.damage_size === 'total_loss' ? 'major' : c.status.damage_size))?.label : 'Size not set'].filter(Boolean).join(' · ')}</Text>
                  </View>
                  {chip ? (
                    <View style={[S.chip, { backgroundColor: chip.bg }]}><Text style={[S.chipText, { color: chip.fg }]}>{chip.label}</Text></View>
                  ) : null}
                </View>
                <Text style={S.title}>{waitingWho(c.status)}</Text>
                <Text style={S.text}>{waitingNext(c.status)}</Text>
                <Text style={S.text}>{waitingCrew(c.status)}{t.text ? ` · ${t.text}` : ''}</Text>
                {c.status.on_hold ? <Text style={S.hold}>On hold{c.status.hold_note ? `: ${c.status.hold_note}` : ''}</Text> : null}
                {canEdit ? (
                  <View style={S.actions}>
                    <TouchableOpacity style={[S.btn, S.btnPrimary]} onPress={() => open(c)} accessibilityRole="button" accessibilityLabel={`Assign team for ${spacedReg(c.reg_number)}`}>
                      <Text style={[S.btnText, { color: '#fff' }]}>Assign team</Text>
                    </TouchableOpacity>
                  </View>
                ) : null}
              </View>
            )
          }}
        />
      )}

      {/* quick assign */}
      <Modal visible={!!car && !!draft} transparent animationType="slide" onRequestClose={() => setCar(null)}>
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={S.sheetWrap}>
          <View style={[S.sheet, { maxHeight: '92%' }]}>
            <Text style={S.sheetTitle}>Assign team · {spacedReg(car?.reg_number)}</Text>
            <Text style={S.hint}>Jobs run in this order: denting → painting → fitting & electrical → rubbing & polish. A job that isn’t needed needs a short reason.</Text>
            {draft ? (
              <ScrollView contentContainerStyle={{ gap: 10, paddingBottom: 8 }} keyboardShouldPersistTaps="handled">
                <Text style={S.label}>Damage size</Text>
                <View style={S.row}>
                  {DAMAGE_SIZES.map((d) => (
                    <TouchableOpacity
                      key={d.value}
                      style={[S.option, S.optionGrow, draft.size === d.value && S.optionOn]}
                      onPress={() => setDraft({ ...draft, size: d.value })}
                      accessibilityRole="radio"
                      accessibilityState={{ selected: draft.size === d.value }}
                    >
                      <Text style={[S.optionText, draft.size === d.value && S.optionTextOn]}>{d.label}</Text>
                      <Text style={S.hint}>{d.hint}</Text>
                    </TouchableOpacity>
                  ))}
                </View>

                {(car ? teamSlotsFor(car.status) : []).map((def) => {
                  const pick = draft.slots[def.slot]
                  return (
                    <View key={def.slot} style={{ gap: 6 }}>
                      <Text style={S.label}>{def.label}{def.part === 'helper' ? ' (optional)' : ''}</Text>
                      <TouchableOpacity
                        style={[S.option, pick.kind === 'person' && S.optionOn]}
                        onPress={() => setPicking(def)}
                        accessibilityRole="button"
                        accessibilityLabel={`${def.label}: ${slotText(pick, def.part)}`}
                      >
                        <Text style={[S.optionText, pick.kind === 'person' && S.optionTextOn, pick.kind === 'none' && { color: C.text3 }]}>
                          {slotText(pick, def.part)}
                        </Text>
                      </TouchableOpacity>
                      {pick.kind === 'not_needed' ? (
                        <TextInput
                          value={pick.reason}
                          onChangeText={(v) => setSlot(def.slot, { kind: 'not_needed', reason: v })}
                          placeholder="Why it is not needed (e.g. no paint work on this car)"
                          style={S.input}
                          maxLength={200}
                          accessibilityLabel={`Why ${def.label.toLowerCase()} is not needed`}
                        />
                      ) : null}
                    </View>
                  )
                })}
              </ScrollView>
            ) : null}
            <View style={S.actions}>
              <TouchableOpacity style={S.btn} onPress={() => setCar(null)} disabled={saving} accessibilityRole="button"><Text style={S.btnText}>Cancel</Text></TouchableOpacity>
              <TouchableOpacity style={[S.btn, S.btnPrimary]} onPress={() => void save()} disabled={saving} accessibilityRole="button">
                {saving ? <ActivityIndicator color="#fff" /> : <Text style={[S.btnText, { color: '#fff' }]}>Save team</Text>}
              </TouchableOpacity>
            </View>
          </View>

          {/* person picker, inside the sheet's modal so both show on iOS */}
          {picking && draft ? (
            <PersonPicker
              def={picking}
              employees={employees}
              onClose={() => setPicking(null)}
              onPick={(p) => {
                const prev = draft.slots[picking.slot]
                setSlot(picking.slot, p.kind === 'not_needed' && prev.kind === 'not_needed' ? prev : p)
                setPicking(null)
              }}
            />
          ) : null}
        </KeyboardAvoidingView>
      </Modal>
    </StaffScreenShell>
  )
}

function PersonPicker({ def, employees, onPick, onClose }: {
  def: SlotDef
  employees: TeamEmployee[]
  onPick: (p: SlotPick) => void
  onClose: () => void
}) {
  const [q, setQ] = useState('')
  const { usual, other } = useMemo(() => slotPeople(employees, def.role, q), [employees, def.role, q])
  const person = (e: TeamEmployee) => (
    <TouchableOpacity
      key={e.employee_code}
      style={S.option}
      onPress={() => onPick({ kind: 'person', code: e.employee_code, name: personName(e.employee_name) || e.employee_code })}
      accessibilityRole="button"
    >
      <Text style={S.optionText}>{personName(e.employee_name)}</Text>
      <Text style={S.hint}>{e.employee_code}</Text>
    </TouchableOpacity>
  )
  return (
    <View style={[StyleSheet.absoluteFill, S.sheetWrap]}>
      <View style={[S.sheet, { maxHeight: '85%' }]}>
        <Text style={S.sheetTitle}>{def.label}</Text>
        <TextInput value={q} onChangeText={setQ} placeholder="Search name or code" style={S.input} accessibilityLabel="Search staff" autoCorrect={false} />
        <ScrollView contentContainerStyle={{ gap: 8 }} keyboardShouldPersistTaps="handled">
          {def.slot !== 'incharge' ? (
            <TouchableOpacity
              style={S.option}
              onPress={() => onPick(def.part === 'helper' ? { kind: 'none' } : { kind: 'not_needed', reason: '' })}
              accessibilityRole="button"
            >
              <Text style={S.optionText}>{def.part === 'helper' ? 'No helper' : 'Not needed (give a reason)'}</Text>
            </TouchableOpacity>
          ) : null}
          {usual.length ? <Text style={S.label}>{def.slot === 'incharge' ? 'Floor incharges' : 'Usual for this job'}</Text> : null}
          {usual.map(person)}
          {other.length ? <Text style={S.label}>Other bodyshop staff</Text> : null}
          {other.map(person)}
          {!usual.length && !other.length ? <Text style={S.text}>No one matches.</Text> : null}
        </ScrollView>
        <TouchableOpacity style={S.btn} onPress={onClose} accessibilityRole="button"><Text style={S.btnText}>Back</Text></TouchableOpacity>
      </View>
    </View>
  )
}

const S = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  list: { padding: 16, gap: 12, paddingBottom: 120 },
  card: { backgroundColor: '#fff', borderRadius: 12, borderWidth: 1, borderColor: C.border, padding: 14, gap: 6 },
  cardHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 },
  reg: { fontSize: 20, fontWeight: '800', color: C.ink },
  chip: { borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
  chipText: { fontSize: 13, fontWeight: '700' },
  title: { fontSize: 16, fontWeight: '600', color: C.ink },
  text: { fontSize: 14, color: C.text2, lineHeight: 20 },
  hint: { fontSize: 13, color: C.text3 },
  label: { fontSize: 14, fontWeight: '700', color: C.ink, marginTop: 4 },
  hold: { fontSize: 14, color: C.warn, fontWeight: '600' },
  note: { backgroundColor: C.infoBg, borderRadius: 10, padding: 12 },
  actions: { flexDirection: 'row', gap: 10, marginTop: 6, flexWrap: 'wrap' },
  row: { flexDirection: 'row', gap: 8 },
  btn: { flexGrow: 1, minHeight: 48, borderRadius: 10, borderWidth: 1, borderColor: '#C9CED6', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 14, backgroundColor: '#fff' },
  btnPrimary: { backgroundColor: C.primary, borderColor: C.primary },
  btnText: { fontSize: 15, fontWeight: '700', color: C.ink },
  err: { backgroundColor: C.lateBg, borderRadius: 10, padding: 12 },
  errText: { color: C.late, fontSize: 14 },
  empty: { padding: 24, alignItems: 'center' },
  sheetWrap: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(17,24,39,0.45)' },
  sheet: { backgroundColor: '#fff', borderTopLeftRadius: 16, borderTopRightRadius: 16, padding: 16, paddingBottom: 32, gap: 10 },
  sheetTitle: { fontSize: 18, fontWeight: '700', color: C.ink },
  option: { minHeight: 48, borderRadius: 10, borderWidth: 1, borderColor: C.border, justifyContent: 'center', paddingHorizontal: 14, paddingVertical: 6 },
  chipRow: { flexDirection: 'row', gap: 8, paddingVertical: 2 },
  floorChip: { minHeight: 44, borderRadius: 22, borderWidth: 1, borderColor: C.border, backgroundColor: '#fff', justifyContent: 'center', paddingHorizontal: 16 },
  optionGrow: { flex: 1, alignItems: 'center' },
  optionOn: { borderColor: C.primary, backgroundColor: C.infoBg },
  optionText: { fontSize: 16, color: C.ink },
  optionTextOn: { color: C.primary, fontWeight: '700' },
  input: { minHeight: 48, borderWidth: 1, borderColor: '#C9CED6', borderRadius: 10, paddingHorizontal: 12, fontSize: 16, color: C.ink },
})
