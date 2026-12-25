/**
 * One car on the floor for the incharge: every job with who and how long, the quality check
 * (pass, or fail with the defect and the job it goes back to), hold / end hold / extra damage,
 * "Mark done" for the job in progress, and the floor history. Same database functions as the
 * web floor car page; rights and job order are checked there.
 */
import { useCallback, useEffect, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  RefreshControl,
  ScrollView,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router'
import {
  fetchFloorCar,
  fetchMyEmployeeCode,
  floorClearHold,
  floorEnterEdpName,
  floorMarkJobDone,
  floorQc,
  floorReportExtraDamage,
  floorSetHold,
  type FloorActionResult,
  type FloorCarData,
} from '../../lib/api/bodyshopFloorBoard'
import {
  DAMAGE_SIZE_LABEL,
  FLOOR_HOLD_OPTIONS,
  HISTORY_SOURCE_LABEL,
  JOB_WORD,
  QC_DEFECTS,
  backToOptions,
  canMarkJobDone,
  defaultBackTo,
  edpNamed,
  holdText,
  jobOf,
  jobRow,
  personName,
  qcClosedText,
  qcFailReady,
  qcOpen,
  QC_NEEDS_EDP_TEXT,
  type FloorJob,
  type FloorWorkKey,
} from '../../lib/bodyshopFloor/floorBoardApp'
import { getStepChecklist, moveStepForward, type ChecklistItem } from '../../lib/api/bodyshopSteps'
import { STEP_NAMES, istDate, istTime, nextStep, type PaymentType } from '../../lib/bodyshopSteps/appSteps'
import { formatRegNumber, shortJobCard, type ChipTone } from '../../lib/bodyshopSteps/trackerApp'
import { Button, C, Chip, Pill, Section, TopBar, U } from '../../components/bodyshopTracker/ui'

const DEFECT_LABEL = Object.fromEntries(QC_DEFECTS.map((d) => [d.value, d.label.replace(/ \(write what\)$/, '')]))

export default function FloorCarScreen() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const cardId = Number(id)
  const [data, setData] = useState<FloorCarData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [holdOpen, setHoldOpen] = useState(false)
  const [failOpen, setFailOpen] = useState(false)
  const [stepLeft, setStepLeft] = useState<ChecklistItem[] | null>(null)
  // DBL-0304: the signed-in person's code, for "Enter my name in EDP"
  const [myCode, setMyCode] = useState<string | null>(null)
  useEffect(() => { fetchMyEmployeeCode().then(setMyCode).catch(() => setMyCode(null)) }, [])

  const load = useCallback(async () => {
    if (!Number.isFinite(cardId)) {
      setError('This car link is not valid.')
      return
    }
    try {
      const d = await fetchFloorCar(cardId)
      setData(d)
      // step 5 list, so the incharge can move the car on (re-inspection for insurance, invoice for cash / FOC)
      setStepLeft(d.card.overall_status === 'active' && Number(d.card.step) === 5
        ? (await getStepChecklist(cardId, 5).catch(() => [] as ChecklistItem[])).filter((i) => !i.done)
        : null)
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load this car.')
    } finally {
      setRefreshing(false)
    }
  }, [cardId])

  useFocusEffect(useCallback(() => { void load() }, [load]))

  const run = useCallback(async (key: string, done: string, fn: () => Promise<FloorActionResult>) => {
    setBusy(key)
    try {
      const r = await fn()
      if (!r.ok) Alert.alert('Not saved', r.error)
      else Alert.alert('Saved', done)
      await load()
    } catch (e) {
      Alert.alert('Not saved', e instanceof Error ? e.message : 'Please try again.')
    } finally {
      setBusy(null)
    }
  }, [load])

  if (!data) {
    return (
      <SafeAreaView style={U.screen} edges={['top']}>
        <TopBar title="Car on the floor" />
        <View style={U.center}>
          {error ? (
            <>
              <Text style={[U.body, { textAlign: 'center' }]}>{error}</Text>
              <Button label="Try again" onPress={() => void load()} />
            </>
          ) : (
            <ActivityIndicator size="large" color={C.primary} />
          )}
        </View>
      </SafeAreaView>
    )
  }

  const { card, status: st, history } = data
  const reg = formatRegNumber(card.reg_number)
  // after the floor: step 6 re-inspection (insurance), or step 7 invoice (cash / FOC skip 6)
  const afterFloor = nextStep(5, card.payment_type as PaymentType | null) ?? 6
  const afterFloorName = (STEP_NAMES[afterFloor] ?? '').toLowerCase()
  const hold = holdText(st)
  const qc = jobOf(st, 'qc')
  const last = qc?.last_check ?? null
  const open = qcOpen(st)
  const needEdp = !edpNamed(st)
  const work = st.jobs.filter((j) => j.key !== 'qc')

  function confirmMarkDone(j: FloorJob) {
    Alert.alert(`Mark ${j.label.toLowerCase()} done?`, `${reg}. Use this when the worker could not finish it in the app.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Mark done',
        onPress: () => void run(`done:${j.key}`, `${j.label} marked done.`, () => floorMarkJobDone(st.assignment_id!, j)),
      },
    ])
  }

  /** Move the car on from step 5 (the database checks the step 5 list and the owner). */
  async function moveOnFromFloor(): Promise<string> {
    const r = await moveStepForward(card.id)
    if (r.ok) return `The car moved to step ${afterFloor}, ${afterFloorName}.`
    const missing = (r.missing ?? []).map((m) => `• ${m.label}`).join('\n')
    return [`It stays at step 5: ${r.error ?? 'could not move it on.'}`, missing].filter(Boolean).join('\n')
  }

  function confirmPass() {
    Alert.alert('QC pass?', `${reg}. Floor work is finished; the car moves to step ${afterFloor} (${afterFloorName}) when the step 5 list is complete.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Pass',
        onPress: async () => {
          setBusy('qc')
          try {
            const r = await floorQc(card.id, true, null, null, null)
            if (!r.ok) { Alert.alert('Not saved', r.error); return }
            const moved = Number(card.step) === 5 && card.overall_status === 'active' ? await moveOnFromFloor() : ''
            Alert.alert('QC passed', moved || 'Saved.')
            await load()
          } catch (e) {
            Alert.alert('Not saved', e instanceof Error ? e.message : 'Please try again.')
          } finally {
            setBusy(null)
          }
        },
      },
    ])
  }

  async function onMoveOn() {
    setBusy('move')
    try {
      Alert.alert('Step 5', await moveOnFromFloor())
      await load()
    } catch (e) {
      Alert.alert('Cannot move yet', e instanceof Error ? e.message : 'Please try again.')
    } finally {
      setBusy(null)
    }
  }

  return (
    <SafeAreaView style={U.screen} edges={['top']}>
      <TopBar title={reg} />
      <ScrollView
        contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 32 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load() }} />}
      >
        <View style={[U.card, { gap: 6 }]}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <Text style={{ fontSize: 24, fontWeight: '800', color: C.ink, letterSpacing: 0.5 }}>{reg}</Text>
            {hold ? <Pill label={hold} tone="warn" /> : st.floor_done ? <Pill label="Floor done" tone="ok" /> : null}
          </View>
          <Text style={U.body}>{[card.customer_name, shortJobCard(card.job_card_no, card.reg_number)].filter(Boolean).join(' · ')}</Text>
          <Text style={U.hint}>
            {[card.bodyshop_floor || 'No floor', st.damage_size ? `${DAMAGE_SIZE_LABEL[st.damage_size]} damage` : 'Damage size not set',
              st.incharge ? `Incharge ${personName(st.incharge.name) || st.incharge.code}` : 'No incharge yet'].join(' · ')}
          </Text>
          {st.on_hold && st.hold_note ? <Text style={{ fontSize: 15, fontWeight: '600', color: C.warn }}>Waiting: {st.hold_note}</Text> : null}
          {st.reopened_count ? <Text style={U.hint}>Sent back after QC {st.reopened_count} time{st.reopened_count === 1 ? '' : 's'}</Text> : null}
        </View>

        <Section title="Jobs" right={`${st.crew.workers} worker${st.crew.workers === 1 ? '' : 's'}${st.crew.to_assign ? ` · ${st.crew.to_assign} to assign` : ''}`}>
          {work.map((j) => {
            const row = jobRow(st, j)
            return (
              <View key={j.key} style={{ gap: 6, paddingVertical: 6, borderTopWidth: j.n === 0 ? 0 : 1, borderTopColor: C.divider }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <Text style={[U.body, { color: C.ink, fontWeight: '700', flexShrink: 1 }]}>{j.n ? `${j.n}. ` : ''}{j.label}</Text>
                  <Pill label={row.status} tone={row.tone as ChipTone} />
                </View>
                {row.sub ? <Text style={U.hint}>{row.sub}</Text> : null}
                {canMarkJobDone(st, j) ? (
                  <Button label={busy === `done:${j.key}` ? 'Saving…' : `Mark ${JOB_WORD[j.key]} done`} disabled={busy !== null} onPress={() => confirmMarkDone(j)} />
                ) : null}
              </View>
            )
          })}
          {!st.floor_done ? (
            <Button
              label={st.column === 'waiting_team' ? 'Assign team' : 'Change team'}
              kind={st.column === 'waiting_team' ? 'primary' : 'plain'}
              onPress={() => router.push({ pathname: '/(tabs)/bodyshop-floor-team', params: { card: String(card.id) } })}
            />
          ) : null}
        </Section>

        <Section title="Quality check" right={qc ? jobRow(st, qc).status : undefined}>
          {last ? (
            <Text style={[U.body, { color: last.result === 'pass' ? C.ok : C.late }]}>
              Last check: {last.result === 'pass' ? 'Passed' : `Failed (${(DEFECT_LABEL[last.defect ?? ''] ?? 'defect').toLowerCase()}), back to ${JOB_WORD[(last.back_to ?? 'painting') as FloorWorkKey] ?? last.back_to}`}
              {` · ${istDate(last.at)} ${istTime(last.at)}`}
              {last.note ? `\n"${last.note}"` : ''}
            </Text>
          ) : null}
          {open ? (
            <>
              <Text style={[U.body, { color: needEdp ? C.late : C.ink }]}>
                5. EDP (estimate update): {needEdp ? (st.edp?.status === 'not_needed' ? 'marked not needed, a name is required' : 'no name yet') : personName(st.edp?.name) || st.edp?.code}
              </Text>
              {needEdp ? (
                <>
                  <Text style={U.hint}>{QC_NEEDS_EDP_TEXT}</Text>
                  {myCode ? (
                    <Button
                      kind="primary"
                      label={busy === 'edp' ? 'Saving…' : 'Enter my name in EDP'}
                      disabled={busy !== null}
                      onPress={() => void run('edp', 'Your name is in EDP. QC pass is now open.', () => floorEnterEdpName(card.id, myCode))}
                    />
                  ) : null}
                </>
              ) : null}
              <Text style={U.hint}>Check every panel and the fitting. Fail sends the car back to the job that needs redoing.</Text>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <View style={{ flex: 1 }}>
                  <Button kind="danger" label="Fail…" disabled={busy !== null} onPress={() => setFailOpen(true)} />
                </View>
                <View style={{ flex: 1 }}>
                  <Button kind="primary" label={busy === 'qc' ? 'Saving…' : 'Pass ✓'} disabled={busy !== null || needEdp} onPress={confirmPass} />
                </View>
              </View>
            </>
          ) : (
            <Text style={U.hint}>{qcClosedText(st)}</Text>
          )}
        </Section>

        {Number(card.step) === 6 && card.overall_status === 'active' ? (
          <Section title="6 · Re-inspection">
            <Text style={U.hint}>QC is passed. Record the re-inspection, then move the car to step 7 (invoice).</Text>
            <Button
              kind="primary"
              label="Open re-inspection"
              onPress={() => router.push({ pathname: '/bodyshop-finish/[id]', params: { id: String(card.id) } })}
            />
          </Section>
        ) : null}

        {!st.floor_done ? (
          <Section title="Hold">
            {st.on_hold ? (
              <Button label={busy === 'hold' ? 'Ending…' : 'End hold'} disabled={busy !== null} onPress={() => void run('hold', 'Hold ended. The clock runs again.', () => floorClearHold(card.id))} />
            ) : (
              <Button label="Put on hold…" disabled={busy !== null} onPress={() => setHoldOpen(true)} />
            )}
            <Text style={U.hint}>The job clock stops while the car is on hold. The whole team is told.</Text>
          </Section>
        ) : null}

        {stepLeft ? (
          <Section title="Step 5 · Repair on the floor" right={stepLeft.length ? `${stepLeft.length} left` : 'All done'}>
            <Text style={[U.hint, stepLeft.length ? null : { color: C.ok, fontWeight: '600' }]}>
              {stepLeft.length
                ? `Left: ${stepLeft.map((i) => i.label.charAt(0).toLowerCase() + i.label.slice(1)).join(', ')}. Tick photos on the Repair Tracker car screen.`
                : `Everything is done. Move the car on to ${afterFloorName}.`}
            </Text>
            <Button
              kind={stepLeft.length ? 'plain' : 'primary'}
              label={busy === 'move' ? 'Moving…' : `Move to step ${afterFloor}: ${STEP_NAMES[afterFloor]}`}
              disabled={busy !== null || stepLeft.length > 0}
              onPress={() => void onMoveOn()}
            />
            <Button label="Open in Repair Tracker" onPress={() => router.push({ pathname: '/bodyshop-tracker/[id]', params: { id: String(card.id) } })} />
          </Section>
        ) : null}

        <Section title="History">
          {history.length === 0 ? <Text style={U.hint}>Nothing yet.</Text> : history.slice(0, 12).map((h, i) => (
            <View key={`${h.at}-${i}`} style={{ gap: 2 }}>
              <Text style={U.body}>{h.what}</Text>
              <Text style={[U.hint, { fontSize: 12 }]}>
                {[`${istDate(h.at)} ${istTime(h.at)}`, h.actor_name ? personName(h.actor_name) : null, HISTORY_SOURCE_LABEL[h.source] ?? h.source].filter(Boolean).join(' · ')}
              </Text>
            </View>
          ))}
        </Section>
      </ScrollView>

      <HoldSheet
        open={holdOpen}
        onClose={() => setHoldOpen(false)}
        onSave={(reason, note) => {
          setHoldOpen(false)
          if (reason === 'extra_damage') void run('hold', 'Extra damage reported. The car is on hold until it is approved.', () => floorReportExtraDamage(card.id, note))
          else void run('hold', 'The car is on hold.', () => floorSetHold(card.id, reason, note.trim() || null))
        }}
      />
      <FailSheet
        open={failOpen}
        options={backToOptions(st)}
        jobs={st.jobs}
        onClose={() => setFailOpen(false)}
        onSave={(defect, backTo, note) => {
          setFailOpen(false)
          void run('qc', `QC failed. The car goes back to ${JOB_WORD[backTo]}.`, () => floorQc(card.id, false, defect, backTo, note.trim() || null))
        }}
      />
    </SafeAreaView>
  )
}

function Sheet({ open, title, onClose, children }: { open: boolean; title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <Modal visible={open} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(17,24,39,0.4)' }}>
        <SafeAreaView edges={['bottom']} style={{ backgroundColor: '#fff', borderTopLeftRadius: 16, borderTopRightRadius: 16, maxHeight: '90%' }}>
          <ScrollView contentContainerStyle={{ padding: 16, gap: 10 }} keyboardShouldPersistTaps="handled">
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Text style={U.cardTitle}>{title}</Text>
              <TouchableOpacity onPress={onClose} style={{ minWidth: 44, minHeight: 44, alignItems: 'flex-end', justifyContent: 'center' }} accessibilityRole="button">
                <Text style={{ color: C.primary, fontWeight: '600', fontSize: 15 }}>Cancel</Text>
              </TouchableOpacity>
            </View>
            {children}
          </ScrollView>
        </SafeAreaView>
      </KeyboardAvoidingView>
    </Modal>
  )
}

function Option({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  return (
    <TouchableOpacity
      onPress={onPress}
      style={{ minHeight: 48, borderRadius: 10, borderWidth: selected ? 2 : 1, borderColor: selected ? C.primary : C.border, paddingHorizontal: 14, justifyContent: 'center' }}
      accessibilityRole="radio"
      accessibilityState={{ selected }}
    >
      <Text style={[U.body, { color: C.ink, fontWeight: selected ? '700' : '500' }]}>{label}</Text>
    </TouchableOpacity>
  )
}

const inputStyle = { minHeight: 48, borderWidth: 1, borderColor: C.border, borderRadius: 10, paddingHorizontal: 14, fontSize: 16, color: C.ink } as const

function HoldSheet({ open, onClose, onSave }: { open: boolean; onClose: () => void; onSave: (reason: string, note: string) => void }) {
  const [reason, setReason] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const needsNote = (reason === 'other' || reason === 'extra_damage') && note.trim().length < 3
  return (
    <Sheet open={open} title="Why is the car on hold?" onClose={onClose}>
      {FLOOR_HOLD_OPTIONS.map((o) => <Option key={o.value} label={o.label} selected={reason === o.value} onPress={() => setReason(o.value)} />)}
      <Option label="Found extra damage (needs approval)" selected={reason === 'extra_damage'} onPress={() => setReason('extra_damage')} />
      <TextInput
        value={note}
        onChangeText={setNote}
        placeholder={reason === 'extra_damage' ? 'Which panel, what damage (needed)' : reason === 'other' ? 'What is it? (needed)' : 'Note (optional)'}
        placeholderTextColor={C.text3}
        style={inputStyle}
      />
      <Button kind="primary" label="Put on hold" disabled={!reason || needsNote} onPress={() => { if (reason) { onSave(reason, note); setReason(null); setNote('') } }} />
    </Sheet>
  )
}

function FailSheet({ open, options, jobs, onClose, onSave }: {
  open: boolean; options: FloorWorkKey[]; jobs: FloorJob[]; onClose: () => void; onSave: (defect: string, backTo: FloorWorkKey, note: string) => void
}) {
  const [defect, setDefect] = useState('')
  const [backTo, setBackTo] = useState<FloorWorkKey | null>(null)
  const [note, setNote] = useState('')
  const labelOf = (k: FloorWorkKey) => {
    const j = jobs.find((x) => x.key === k)
    const who = j?.worker?.name ? ` · ${personName(j.worker.name)}` : ''
    return `${j?.label ?? k}${who}`
  }
  return (
    <Sheet open={open} title="QC failed: what is wrong?" onClose={onClose}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {QC_DEFECTS.map((d) => (
          <Chip key={d.value} label={d.label.replace(/ \(write what\)$/, '')} selected={defect === d.value} onPress={() => { setDefect(d.value); setBackTo(defaultBackTo(d.value, options)) }} />
        ))}
      </View>
      <Text style={[U.cardTitle, { fontSize: 15, marginTop: 4 }]}>Send back to</Text>
      {options.length === 0 ? <Text style={U.hint}>No finished job to send back to.</Text> : options.map((k) => (
        <Option key={k} label={labelOf(k)} selected={backTo === k} onPress={() => setBackTo(k)} />
      ))}
      <TextInput
        value={note}
        onChangeText={setNote}
        placeholder={defect === 'other' ? 'What is wrong? (needed)' : 'Which panel (optional)'}
        placeholderTextColor={C.text3}
        style={inputStyle}
      />
      <Button
        kind="danger"
        label={backTo ? `Save · send back to ${JOB_WORD[backTo]}` : 'Save'}
        disabled={!qcFailReady(defect, backTo, note)}
        onPress={() => { if (backTo) { onSave(defect, backTo, note); setDefect(''); setBackTo(null); setNote('') } }}
      />
    </Sheet>
  )
}
