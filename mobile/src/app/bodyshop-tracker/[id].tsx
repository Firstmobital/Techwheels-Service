/**
 * Repair Tracker car screen in the app: where the car is, what is left in this step, photos,
 * floor team, money, history, and the actions (move on, move back with a reason, hold / end hold).
 * Every action goes through the same database functions as the web tracker, which check the
 * gate and permissions, so web and app always agree.
 */
import { useCallback, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  Image,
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
  endHold,
  isStepsNotInstalled,
  loadCarDetail,
  moveCar,
  putOnHold,
  tickItem,
  type CarDetail,
} from '../../lib/api/bodyshopTracker'
import type { StepResult } from '../../lib/api/bodyshopSteps'
import { STEP_NAMES, istDate, istTime, maskPhone, nextStep } from '../../lib/bodyshopSteps/appSteps'
import {
  HOLD_OPTIONS,
  STEP_SHORT,
  backReasonOk,
  clockText,
  formatRegNumber,
  holdText,
  itemsLeft,
  leftLine,
  moveLine,
  photoStageLabel,
  previousStep,
  shortJobCard,
  stepPosition,
  stepsFor,
  type ChipTone,
  type HoldCode,
} from '../../lib/bodyshopSteps/trackerApp'
import { Button, C, Pill, Section, TopBar, U } from '../../components/bodyshopTracker/ui'

/** Step 6 items saved on the Re-inspection screen (bodyshop-finish); a tap opens it instead of ticking. */
const FINISH_SCREEN_ITEMS = new Set(['reinspection', 'parts_entry_done', 'final_labour_amount'])

const PAYMENT_LABEL: Record<string, string> = { insurance: 'Insurance', cash: 'Cash', foc: 'FOC' }

function rupees(v: number | null | undefined): string {
  if (v == null) return '—'
  return `₹${Math.round(Number(v)).toLocaleString('en-IN')}`
}

/** Show the database's answer to a move / hold; true when it worked. */
function reportResult(res: StepResult | null | undefined, what: string): boolean {
  if (res?.ok) return true
  const missing = (res?.missing ?? []).map((m) => `• ${m.label}`).join('\n')
  Alert.alert(`Could not ${what}`, [res?.error, missing].filter(Boolean).join('\n\n') || 'Please try again.')
  return false
}

export default function RepairTrackerCar() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const cardId = Number(id)
  const [detail, setDetail] = useState<CarDetail | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [holdOpen, setHoldOpen] = useState(false)
  const [backOpen, setBackOpen] = useState(false)

  const load = useCallback(async () => {
    if (!Number.isFinite(cardId)) {
      setError('This car link is not valid.')
      return
    }
    try {
      setDetail(await loadCarDetail(cardId))
      setError(null)
    } catch (e) {
      setError(
        isStepsNotInstalled(e)
          ? 'The 9-step tracker is not switched on in the database yet.'
          : e instanceof Error ? e.message : 'Could not load this car',
      )
    } finally {
      setRefreshing(false)
    }
  }, [cardId])

  useFocusEffect(useCallback(() => { void load() }, [load]))

  const run = useCallback(async (key: string, what: string, fn: () => Promise<StepResult>) => {
    setBusy(key)
    try {
      if (reportResult(await fn(), what)) await load()
    } catch (e) {
      Alert.alert(`Could not ${what}`, e instanceof Error ? e.message : 'Please try again.')
    } finally {
      setBusy(null)
    }
  }, [load])

  if (!detail) {
    return (
      <SafeAreaView style={U.screen} edges={['top']}>
        <TopBar title="Car" />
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

  const { car, checklist, timing, photos, photoTotal, floor, money, moves } = detail
  const step = Number(timing?.step ?? car.step ?? 1)
  const pt = car.payment_type
  const pos = stepPosition(step, pt)
  const next = nextStep(step, pt)
  const prev = previousStep(step, pt)
  const left = itemsLeft(checklist)
  const onHold = !!car.hold_reason_code
  const delivered = car.overall_status && car.overall_status !== 'active'
  const jc = shortJobCard(car.job_card_no, car.reg_number)

  let clockTone: ChipTone = 'ok'
  let clockLabel = 'On time'
  if (onHold) { clockTone = 'muted'; clockLabel = 'Clock paused' }
  else if (timing?.status === 'overdue') { clockTone = 'late'; clockLabel = 'Overdue' }
  else if (timing?.status === 'due_soon') { clockTone = 'warn'; clockLabel = 'Due soon' }
  const clock = timing ? clockText(timing.used_minutes, timing.limit_minutes, timing.day_minutes || 600) : null

  return (
    <SafeAreaView style={U.screen} edges={['top']}>
      <TopBar title={formatRegNumber(car.reg_number)} />
      <ScrollView
        contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 24 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load() }} />}
      >
        {/* who and where */}
        <View style={[U.card, { gap: 6 }]}>
          <Text style={{ fontSize: 26, fontWeight: '800', color: C.ink, letterSpacing: 0.5 }}>{formatRegNumber(car.reg_number)}</Text>
          <Text style={U.body}>
            {[car.customer_name, car.customer_phone ? maskPhone(car.customer_phone) : null].filter(Boolean).join(' · ')}
          </Text>
          <Text style={U.hint}>
            {[jc ?? 'No job card no. yet', PAYMENT_LABEL[pt ?? ''] ?? 'Payment type not set', car.insurance_company, car.sa_name ? `SA ${car.sa_name}` : null]
              .filter(Boolean).join(' · ')}
          </Text>
          {car.promised_delivery_at ? (
            <Text style={U.hint}>Promised: {istDate(car.promised_delivery_at)}, {istTime(car.promised_delivery_at)}</Text>
          ) : null}
        </View>

        {/* step progress */}
        <View style={U.card}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <Text style={{ fontSize: 13, color: C.text3, fontWeight: '600' }}>Step {pos.index} of {pos.total}</Text>
            {delivered ? <Pill label={car.overall_status === 'delivered' ? 'Delivered' : 'Closed'} tone="muted" /> : <Pill label={clockLabel} tone={clockTone} />}
          </View>
          <Text style={{ fontSize: 20, fontWeight: '800', color: C.ink }}>{step}. {STEP_NAMES[step] ?? ''}</Text>
          <View style={{ flexDirection: 'row', gap: 4 }} accessibilityLabel={`Step ${pos.index} of ${pos.total}`}>
            {stepsFor(pt).map((s) => (
              <View key={s} style={{ flex: 1, height: 6, borderRadius: 3, backgroundColor: s < step ? C.ok : s === step ? C.primary : C.border }} />
            ))}
          </View>
          {clock && !delivered ? <Text style={U.hint}>Time in this step: {clock}</Text> : null}
          {onHold ? (
            <Text style={{ fontSize: 15, fontWeight: '600', color: C.warn }}>
              On hold: {holdText(car.hold_reason_code, car.hold_note)}
              {car.hold_started_at ? ` · since ${istDate(car.hold_started_at)}` : ''}
            </Text>
          ) : null}
          {next && !delivered ? <Text style={U.hint}>Next: {next}. {STEP_NAMES[next]}</Text> : null}
        </View>

        {(step === 3 || step === 4) && !delivered ? (
          <Button
            kind="primary"
            label={step === 3 ? 'Open Insurer screen (claim no.)' : 'Open Survey & approval screen'}
            onPress={() => router.push({ pathname: '/bodyshop-insurance/[id]', params: { id: String(car.id) } })}
          />
        ) : null}

        {step >= 6 && step <= 9 ? (
          <Button
            kind={delivered ? 'plain' : 'primary'}
            label={
              delivered ? 'Re-inspection, invoice, DO & delivery details'
                : step === 6 ? 'Open Re-inspection screen (parts entry, labour)'
                : step === 7 ? 'Open Invoice screen'
                : step === 8 ? 'Open DO screen (amount, copy, short payment)'
                : 'Open Payment & delivery screen'
            }
            onPress={() => router.push({ pathname: '/bodyshop-finish/[id]', params: { id: String(car.id) } })}
          />
        ) : null}

        {step === 2 && !delivered ? (
          <Button
            kind="primary"
            label="Open Estimate screen (amount, document, customer OK)"
            onPress={() => router.push({ pathname: '/bodyshop-estimate/[id]', params: { id: String(car.id) } })}
          />
        ) : null}

        {step === 1 && !delivered ? (
          <Button
            kind="primary"
            label="Open Receive screen (photos, documents)"
            onPress={() => router.push({ pathname: '/bodyshop-receive/[id]', params: { id: String(car.id) } })}
          />
        ) : null}

        {/* checklist */}
        <Section title={`To do in step ${step}`} right={checklist.length ? `${checklist.length - left.length} of ${checklist.length} done` : undefined}>
          {checklist.length === 0 ? <Text style={U.hint}>Nothing to tick in this step.</Text> : null}
          {checklist.map((item) => {
            // step 6 re-inspection items are filled on the Re-inspection screen, never tap-ticked here
            const onFinishScreen = FINISH_SCREEN_ITEMS.has(item.key) && !delivered
            const canTick = !item.auto && !delivered && !onFinishScreen
            const key = `tick:${item.key}`
            return (
              <TouchableOpacity
                key={item.key}
                disabled={(!canTick && !onFinishScreen) || busy !== null}
                onPress={() => {
                  if (onFinishScreen) { router.push({ pathname: '/bodyshop-finish/[id]', params: { id: String(car.id) } }); return }
                  void run(key, 'save this', () => tickItem(car.id, step, item.key, !item.done))
                }}
                style={{ flexDirection: 'row', gap: 12, alignItems: 'flex-start', minHeight: 44, paddingVertical: 4 }}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: item.done, disabled: !canTick }}
              >
                <View style={{
                  width: 26, height: 26, borderRadius: 6, borderWidth: 2, alignItems: 'center', justifyContent: 'center', marginTop: 1,
                  borderColor: item.done ? C.ok : C.border, backgroundColor: item.done ? C.ok : '#fff',
                }}>
                  {busy === key ? <ActivityIndicator size="small" color={item.done ? '#fff' : C.primary} /> : item.done ? <Text style={{ color: '#fff', fontWeight: '800' }}>✓</Text> : null}
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[U.body, { color: C.ink, fontWeight: '600' }]}>{item.label}</Text>
                  <Text style={U.hint}>{onFinishScreen && !item.done ? `${item.hint ? `${item.hint} · ` : ''}Tap to fill on the Re-inspection screen` : item.auto ? `${item.hint ? `${item.hint} · ` : ''}Ticks by itself` : item.hint || 'Tap to tick'}</Text>
                </View>
              </TouchableOpacity>
            )
          })}
        </Section>

        {/* photos */}
        <Section title="Photos" right={photoTotal ? `${photoTotal} in all` : undefined}>
          {photos.length === 0 ? <Text style={U.hint}>No photos yet.</Text> : (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {photos.map((p) => (
                <View key={p.id} style={{ width: '31%' }}>
                  {p.url ? (
                    <Image source={{ uri: p.url }} style={{ width: '100%', aspectRatio: 1, borderRadius: 8, backgroundColor: C.divider }} accessibilityLabel={`${photoStageLabel(p.kind, p.role)} photo`} />
                  ) : (
                    <View style={{ width: '100%', aspectRatio: 1, borderRadius: 8, backgroundColor: C.divider }} />
                  )}
                  <Text style={[U.hint, { fontSize: 12 }]} numberOfLines={1}>
                    {photoStageLabel(p.kind, p.role)}{p.takenAt ? ` · ${istDate(p.takenAt)}` : ''}
                  </Text>
                </View>
              ))}
            </View>
          )}
          {photoTotal > photos.length ? <Text style={U.hint}>Showing the newest {photos.length}.</Text> : null}
        </Section>

        {/* floor team */}
        {floor.length || step === 5 ? (
          <Section title="Floor team">
            {floor.length === 0 ? <Text style={U.hint}>Nobody assigned yet.</Text> : floor.map((f) => (
              <View key={f.role} style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
                <Text style={U.hint}>{f.role}</Text>
                <Text style={[U.body, { flexShrink: 1, textAlign: 'right' }]}>
                  {f.name}{f.status ? ` · ${f.status.replace(/_/g, ' ')}` : ''}
                </Text>
              </View>
            ))}
          </Section>
        ) : null}

        {/* money (read-only here; entered on the web); the invoice is step 7 */}
        {step >= 7 && money ? (
          <Section title="Money" right="View only">
            <MoneyRow label="Invoice" value={[money.invoice_number, rupees(money.invoice_amount)].filter(Boolean).join(' · ')} />
            {pt !== 'cash' && pt !== 'foc' ? <MoneyRow label="DO amount" value={rupees(money.do_amount)} /> : null}
            <MoneyRow label="Customer pays" value={rupees(money.customer_diff_amount)} />
            {money.customer_payment_status ? <MoneyRow label="Payment" value={money.customer_payment_status.replace(/_/g, ' ')} /> : null}
          </Section>
        ) : null}

        {/* history */}
        <Section title="History">
          {moves.length === 0 ? <Text style={U.hint}>No moves yet.</Text> : moves.slice(0, 8).map((m) => (
            <View key={m.id} style={{ gap: 2 }}>
              <Text style={U.body}>{moveLine(m)}</Text>
              <Text style={[U.hint, { fontSize: 12 }]}>{istDate(m.created_at)}, {istTime(m.created_at)}</Text>
            </View>
          ))}
        </Section>
      </ScrollView>

      {/* actions */}
      {!delivered ? (
        <View style={{ backgroundColor: '#fff', borderTopWidth: 1, borderTopColor: C.border, padding: 12, gap: 8 }}>
          <Text style={[U.hint, left.length ? null : { color: C.ok, fontWeight: '600' }]} numberOfLines={2}>{leftLine(checklist)}</Text>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <View style={{ flex: 1 }}>
              {onHold ? (
                <Button label={busy === 'hold' ? 'Ending…' : 'End hold'} disabled={busy !== null} onPress={() => void run('hold', 'end the hold', () => endHold(car.id))} />
              ) : (
                <Button label="Hold…" disabled={busy !== null} onPress={() => setHoldOpen(true)} />
              )}
            </View>
            <View style={{ flex: 1 }}>
              <Button label="Move back" disabled={busy !== null || prev == null} onPress={() => setBackOpen(true)} />
            </View>
          </View>
          {next ? (
            <Button
              kind="primary"
              label={busy === 'forward' ? 'Moving…' : `Move to step ${next}: ${STEP_SHORT[next]}`}
              disabled={busy !== null || left.length > 0 || onHold}
              onPress={() => void run('forward', 'move the car on', () => moveCar(car.id, 'forward'))}
            />
          ) : (
            <Text style={[U.hint, { textAlign: 'center' }]}>Last step. Delivery closes the card.</Text>
          )}
        </View>
      ) : null}

      <HoldSheet
        open={holdOpen}
        onClose={() => setHoldOpen(false)}
        onSave={(code, note) => {
          setHoldOpen(false)
          void run('hold', 'put the car on hold', () => putOnHold(car.id, code, note))
        }}
      />
      <BackSheet
        open={backOpen}
        toStep={prev}
        onClose={() => setBackOpen(false)}
        onSave={(reason) => {
          setBackOpen(false)
          void run('back', 'move the car back', () => moveCar(car.id, 'back', reason))
        }}
      />
    </SafeAreaView>
  )
}

function MoneyRow({ label, value }: { label: string; value: string }) {
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
      <Text style={U.hint}>{label}</Text>
      <Text style={[U.body, { fontWeight: '600', color: C.ink }]}>{value}</Text>
    </View>
  )
}

function Sheet({ open, title, onClose, children }: { open: boolean; title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <Modal visible={open} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(17,24,39,0.4)' }}>
        <SafeAreaView edges={['bottom']} style={{ backgroundColor: '#fff', borderTopLeftRadius: 16, borderTopRightRadius: 16 }}>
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

function HoldSheet({ open, onClose, onSave }: { open: boolean; onClose: () => void; onSave: (code: HoldCode, note: string) => void }) {
  const [code, setCode] = useState<HoldCode | null>(null)
  const [note, setNote] = useState('')
  const noteNeeded = code === 'other' && note.trim().length < 3
  return (
    <Sheet open={open} title="Why is the car on hold?" onClose={onClose}>
      <Text style={U.hint}>The step clock stops while the car is on hold.</Text>
      {HOLD_OPTIONS.map((o) => (
        <TouchableOpacity
          key={o.value}
          onPress={() => setCode(o.value)}
          style={{ minHeight: 48, borderRadius: 10, borderWidth: code === o.value ? 2 : 1, borderColor: code === o.value ? C.primary : C.border, paddingHorizontal: 14, justifyContent: 'center' }}
          accessibilityRole="radio"
          accessibilityState={{ selected: code === o.value }}
        >
          <Text style={[U.body, { color: C.ink, fontWeight: code === o.value ? '700' : '500' }]}>{o.label}</Text>
        </TouchableOpacity>
      ))}
      <TextInput
        value={note}
        onChangeText={setNote}
        placeholder={code === 'other' ? 'What is it? (needed)' : 'Note (optional), e.g. which part'}
        placeholderTextColor={C.text3}
        style={{ minHeight: 48, borderWidth: 1, borderColor: C.border, borderRadius: 10, paddingHorizontal: 14, fontSize: 16, color: C.ink }}
      />
      <Button
        kind="primary"
        label="Put on hold"
        disabled={!code || noteNeeded}
        onPress={() => { if (code) { onSave(code, note); setCode(null); setNote('') } }}
      />
    </Sheet>
  )
}

function BackSheet({ open, toStep, onClose, onSave }: { open: boolean; toStep: number | null; onClose: () => void; onSave: (reason: string) => void }) {
  const [reason, setReason] = useState('')
  return (
    <Sheet open={open} title={toStep ? `Move back to step ${toStep}: ${STEP_SHORT[toStep]}` : 'Move back'} onClose={onClose}>
      <Text style={U.hint}>Say why. Everyone on the card sees this in the history.</Text>
      <TextInput
        value={reason}
        onChangeText={setReason}
        placeholder="e.g. Surveyor asked for more photos"
        placeholderTextColor={C.text3}
        multiline
        style={{ minHeight: 88, borderWidth: 1, borderColor: C.border, borderRadius: 10, padding: 14, fontSize: 16, color: C.ink, textAlignVertical: 'top' }}
      />
      <Button
        kind="danger"
        label="Move back"
        disabled={!backReasonOk(reason)}
        onPress={() => { onSave(reason.trim()); setReason('') }}
      />
    </Sheet>
  )
}

