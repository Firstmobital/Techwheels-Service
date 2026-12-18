/**
 * Floor staff: "My jobs today" (mockup-reference/AppFloor.dc.html).
 * Start ▶ / Done ✓ / Problem… for each car assigned to me. Data and rules come from the database
 * (bodyshop_my_floor_jobs, bodyshop_floor_start_role, bodyshop_floor_report_problem).
 * Jobs where I am an extra worker (DBL-0230) come from the floor board; they open for photos only.
 * Tapping a car (or "Done") opens the Floor job screen: work photos, note for QC, Done, Problem.
 */
import { useCallback, useMemo, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Modal,
  RefreshControl,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native'
import { router, useFocusEffect } from 'expo-router'
import { StaffScreenShell } from '../../components/staff/StaffScreenShell'
import { StaffRefreshButton } from '../../components/staff/StaffRefreshButton'
import { fetchMyFloorJobs, isStepsNotInstalled, reportFloorProblem, startFloorJob } from '../../lib/api/bodyshopSteps'
import { fetchMyExtraFloorJobs } from '../../lib/api/bodyshopFloorJob'
import {
  FLOOR_PROBLEMS,
  floorJobChip,
  floorJobCounts,
  floorJobLine,
  floorJobTitle,
  type ChipTone,
  type MyFloorJob,
  waitingForJob,
} from '../../lib/bodyshopSteps/appSteps'

const C = {
  ink: '#111827', text2: '#374151', text3: '#4B5563', border: '#E2E5EA', bg: '#F4F5F7', primary: '#1D4ED8',
  ok: '#1E6B3A', okBg: '#E3F2E8', warn: '#6B3A00', warnBg: '#FFE2A8', late: '#B42318', lateBg: '#FDECEA', info: '#1E3A8A', infoBg: '#E8EEFC',
}
const TONE: Record<ChipTone, { fg: string; bg: string }> = {
  late: { fg: '#FFFFFF', bg: C.late },
  warn: { fg: C.warn, bg: C.warnBg },
  ok: { fg: C.ok, bg: C.okBg },
  info: { fg: C.info, bg: C.infoBg },
  muted: { fg: C.text2, bg: '#E9ECF0' },
}

function spacedReg(reg: string | null): string {
  const r = String(reg ?? '').toUpperCase().replace(/\s+/g, '')
  const m = /^([A-Z]{2})(\d{1,2})([A-Z]{0,3})(\d{1,4})$/.exec(r)
  return m ? [m[1] + m[2], m[3], m[4]].filter(Boolean).join(' ') : r || '—'
}

export default function MyFloorJobsScreen() {
  const [jobs, setJobs] = useState<MyFloorJob[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [problemFor, setProblemFor] = useState<MyFloorJob | null>(null)
  const [reason, setReason] = useState<string | null>(null)
  const [note, setNote] = useState('')

  const load = useCallback(async () => {
    try {
      const [mine, extra] = await Promise.all([
        fetchMyFloorJobs(),
        // a failure here must not hide the main list
        fetchMyExtraFloorJobs().catch(() => [] as MyFloorJob[]),
      ])
      const open = (j: MyFloorJob) => (j.state === 'done' ? 1 : 0)
      setJobs([...mine, ...extra.filter((e) => !mine.some((m) => m.job_card_number === e.job_card_number && m.floor_role === e.floor_role))]
        .sort((a, b) => open(a) - open(b)))
      setError(null)
    } catch (e) {
      setError(isStepsNotInstalled(e)
        ? 'The new floor screen is not installed on the server yet. Use Bodyshop Floor Work for now.'
        : e instanceof Error ? e.message : 'Could not load your jobs.')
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

  const counts = useMemo(() => floorJobCounts(jobs), [jobs])
  const roles = useMemo(() => [...new Set(jobs.map((j) => j.role_label))].join(', '), [jobs])
  const floors = useMemo(() => [...new Set(jobs.map((j) => j.bodyshop_floor).filter(Boolean))].join(', '), [jobs])
  const keyOf = (j: MyFloorJob) => `${j.assignment_id}-${j.floor_role}${j.is_extra ? '-extra' : ''}`

  async function start(j: MyFloorJob) {
    setBusyId(keyOf(j))
    try {
      const r = await startFloorJob(j)
      if (!r.ok) Alert.alert('Cannot start yet', r.error ?? 'Please try again.')
      await load()
    } catch (e) {
      Alert.alert('Could not start', e instanceof Error ? e.message : 'Please try again.')
    } finally {
      setBusyId(null)
    }
  }

  function openJob(j: MyFloorJob) {
    router.push({ pathname: '/bodyshop-floor-job', params: { jc: j.job_card_number, role: j.floor_role, ...(j.is_extra ? { extra: '1' } : {}) } })
  }

  async function sendProblem() {
    if (!problemFor || !reason) return
    setBusyId(keyOf(problemFor))
    try {
      const r = await reportFloorProblem(problemFor, reason, note)
      if (!r.ok) {
        Alert.alert('Not sent', r.error ?? 'Please try again.')
        return
      }
      setProblemFor(null)
      setReason(null)
      setNote('')
      Alert.alert('Sent', 'The car is on hold and the whole team has been told.')
      await load()
    } catch (e) {
      Alert.alert('Not sent', e instanceof Error ? e.message : 'Please try again.')
    } finally {
      setBusyId(null)
    }
  }

  const subtitle = loading ? undefined
    : `${roles || 'Floor staff'}${floors ? ` · ${floors}` : ''} · ${counts.open} car${counts.open === 1 ? '' : 's'}`
      + (counts.overdue ? ` · ${counts.overdue} overdue` : '') + (counts.dueSoon ? ` · ${counts.dueSoon} due soon` : '')

  return (
    <StaffScreenShell title="My jobs today" subtitle={subtitle} rightAction={<StaffRefreshButton onPress={() => { setRefreshing(true); void load() }} />}>
      {loading ? (
        <View style={S.center}><ActivityIndicator color={C.primary} /></View>
      ) : (
        <FlatList
          data={jobs}
          keyExtractor={keyOf}
          contentContainerStyle={S.list}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load() }} />}
          ListHeaderComponent={error ? <View style={S.err}><Text style={S.errText}>{error}</Text></View> : null}
          ListEmptyComponent={!error ? (
            <View style={S.empty}><Text style={S.text}>No jobs for you right now. New cars show here when the floor incharge assigns you.</Text></View>
          ) : null}
          ListFooterComponent={jobs.length ? (
            <Text style={S.foot}>“Done” asks for an after photo of the work. “Problem…” puts the car on hold and tells the whole team.</Text>
          ) : null}
          renderItem={({ item: j }) => {
            const chip = floorJobChip(j)
            const busy = busyId === keyOf(j)
            return (
              <View style={[S.card, j.state === 'done' && { opacity: 0.7 }]}>
                <TouchableOpacity onPress={() => openJob(j)} accessibilityRole="button" accessibilityLabel={`Open ${spacedReg(j.reg_number)} ${floorJobTitle(j)}`} style={{ gap: 6 }}>
                <View style={S.cardHead}>
                  <Text style={S.reg}>{spacedReg(j.reg_number)}</Text>
                  <View style={[S.chip, { backgroundColor: TONE[chip.tone].bg }]}>
                    <Text style={[S.chipText, { color: TONE[chip.tone].fg }]}>{chip.label}</Text>
                  </View>
                </View>
                <Text style={S.title}>{floorJobTitle(j)}</Text>
                <Text style={S.text}>{floorJobLine(j)}</Text>
                {j.hold_reason_code && j.hold_note ? <Text style={S.hold}>On hold: {j.hold_note}</Text> : null}
                <Text style={[S.hint, { color: C.primary, fontWeight: '600' }]}>Photos & details ›</Text>
                </TouchableOpacity>
                {j.state !== 'done' && (
                  <View style={S.actions}>
                    {j.is_extra ? (
                      <TouchableOpacity
                        style={[S.btn, j.state === 'in_progress' ? S.btnPrimary : S.btnOff]}
                        onPress={() => openJob(j)}
                        disabled={busy || j.state !== 'in_progress'}
                        accessibilityRole="button"
                      >
                        <Text style={[S.btnText, { color: j.state === 'in_progress' ? '#fff' : C.text3 }]}>
                          {j.state === 'in_progress' ? 'Add photos' : 'Waiting for main worker'}
                        </Text>
                      </TouchableOpacity>
                    ) : j.state === 'in_progress' ? (
                      <TouchableOpacity style={[S.btn, S.btnPrimary]} onPress={() => openJob(j)} disabled={busy} accessibilityRole="button">
                        <Text style={[S.btnText, { color: '#fff' }]}>Done ✓</Text>
                      </TouchableOpacity>
                    ) : (
                      <TouchableOpacity
                        style={[S.btn, j.state === 'waiting' ? S.btnOff : S.btnPrimary]}
                        onPress={() => void start(j)}
                        disabled={busy || j.state === 'waiting'}
                        accessibilityRole="button"
                      >
                        {busy ? <ActivityIndicator color="#fff" /> : (
                          <Text style={[S.btnText, { color: j.state === 'waiting' ? C.text3 : '#fff' }]}>
                            {j.state === 'waiting' ? `Start (after ${waitingForJob(j.waiting_for)})` : 'Start ▶'}
                          </Text>
                        )}
                      </TouchableOpacity>
                    )}
                    <TouchableOpacity style={S.btn} onPress={() => { setProblemFor(j); setReason(null); setNote('') }} disabled={busy} accessibilityRole="button">
                      <Text style={S.btnText}>Problem…</Text>
                    </TouchableOpacity>
                  </View>
                )}
              </View>
            )
          }}
        />
      )}

      <Modal visible={!!problemFor} transparent animationType="slide" onRequestClose={() => setProblemFor(null)}>
        <View style={S.sheetWrap}>
          <View style={S.sheet}>
            <Text style={S.sheetTitle}>What is the problem?</Text>
            <Text style={S.text}>{spacedReg(problemFor?.reg_number ?? null)} · {problemFor ? floorJobTitle(problemFor) : ''}</Text>
            {FLOOR_PROBLEMS.map((p) => (
              <TouchableOpacity
                key={p.value}
                style={[S.option, reason === p.value && S.optionOn]}
                onPress={() => setReason(p.value)}
                accessibilityRole="radio"
                accessibilityState={{ selected: reason === p.value }}
              >
                <Text style={[S.optionText, reason === p.value && { color: C.primary, fontWeight: '700' }]}>{p.label}</Text>
              </TouchableOpacity>
            ))}
            <TextInput
              value={note}
              onChangeText={setNote}
              placeholder={reason === 'other' ? 'Write what the problem is' : 'Note (optional), e.g. which part'}
              style={S.input}
              accessibilityLabel="Problem note"
            />
            <Text style={S.hint}>The car goes on hold with this reason and the whole team gets an alert.</Text>
            <View style={S.actions}>
              <TouchableOpacity style={S.btn} onPress={() => setProblemFor(null)} accessibilityRole="button"><Text style={S.btnText}>Cancel</Text></TouchableOpacity>
              <TouchableOpacity
                style={[S.btn, !reason || (reason === 'other' && note.trim().length < 3) ? S.btnOff : S.btnDanger]}
                disabled={!reason || (reason === 'other' && note.trim().length < 3) || !!busyId}
                onPress={() => void sendProblem()}
                accessibilityRole="button"
              >
                {busyId ? <ActivityIndicator color="#fff" /> : <Text style={[S.btnText, { color: reason ? '#fff' : C.text3 }]}>Put on hold</Text>}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </StaffScreenShell>
  )
}

const S = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  list: { padding: 16, gap: 12, paddingBottom: 120 },
  card: { backgroundColor: '#fff', borderRadius: 12, borderWidth: 1, borderColor: C.border, padding: 14, gap: 6 },
  cardHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  reg: { fontSize: 20, fontWeight: '800', color: C.ink },
  chip: { borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
  chipText: { fontSize: 13, fontWeight: '700' },
  title: { fontSize: 16, fontWeight: '600', color: C.ink },
  text: { fontSize: 14, color: C.text2, lineHeight: 20 },
  hint: { fontSize: 13, color: C.text3 },
  hold: { fontSize: 14, color: C.warn, fontWeight: '600' },
  actions: { flexDirection: 'row', gap: 10, marginTop: 6, flexWrap: 'wrap' },
  btn: { flexGrow: 1, minHeight: 48, borderRadius: 10, borderWidth: 1, borderColor: '#C9CED6', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 14, backgroundColor: '#fff' },
  btnPrimary: { backgroundColor: C.primary, borderColor: C.primary },
  btnDanger: { backgroundColor: C.late, borderColor: C.late },
  btnOff: { backgroundColor: '#E5E7EB', borderColor: '#E5E7EB' },
  btnText: { fontSize: 15, fontWeight: '700', color: C.ink },
  err: { backgroundColor: C.lateBg, borderRadius: 10, padding: 12, marginBottom: 4 },
  errText: { color: C.late, fontSize: 14 },
  empty: { padding: 24, alignItems: 'center' },
  foot: { fontSize: 13, color: C.text3, textAlign: 'center', marginTop: 8 },
  sheetWrap: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(17,24,39,0.45)' },
  sheet: { backgroundColor: '#fff', borderTopLeftRadius: 16, borderTopRightRadius: 16, padding: 16, paddingBottom: 32, gap: 10 },
  sheetTitle: { fontSize: 18, fontWeight: '700', color: C.ink },
  option: { minHeight: 48, borderRadius: 10, borderWidth: 1, borderColor: C.border, justifyContent: 'center', paddingHorizontal: 14 },
  optionOn: { borderColor: C.primary, backgroundColor: C.infoBg },
  optionText: { fontSize: 16, color: C.ink },
  input: { minHeight: 48, borderWidth: 1, borderColor: '#C9CED6', borderRadius: 10, paddingHorizontal: 12, fontSize: 16, color: C.ink },
})
