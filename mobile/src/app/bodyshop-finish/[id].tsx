/**
 * Repair Tracker steps 6–9 in the app (DBL-0269: re-inspection comes before the invoice).
 * 6 Re-inspection (insurance): email sent, re-inspection done and by whom, parts entry done, final labour amount.
 * 7 Invoice (every car): DMS amount, invoice no. / date / amount, paint & consumables, invoice copy.
 * 8 DO (insurance): DO amount and copy, short-payment reasons (must add up to invoice − DO).
 * 9 Delivery: customer payment and gate pass (accounts; shown only), delivery photo, "car ready" WhatsApp.
 * The database checks each step's gate when the car is moved on.
 */
import { useCallback, useRef, useState, type ReactNode } from 'react'
import {
  ActivityIndicator,
  Alert,
  Image,
  KeyboardAvoidingView,
  Linking,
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
import * as DocumentPicker from 'expo-document-picker'
import * as ImagePicker from 'expo-image-picker'
import DatePickerField from '../../components/common/DatePickerField'
import {
  fileLink,
  loadFinish,
  markDelivered,
  removeReinspectionPhoto,
  saveDo,
  saveInvoice,
  saveInvoiceExtras,
  saveReinspection,
  saveFinalLabour,
  saveShortPayment,
  tickItem,
  uploadDeliveryPhoto,
  uploadDoCopy,
  uploadInvoiceCopy,
  uploadReinspectionPhoto,
  type FinishData,
  type ReinspectionPhoto,
} from '../../lib/api/bodyshopFinish'
import { getStepChecklist, getStepTiming, isStepsNotInstalled, moveStepForward, type ChecklistItem, type StepTiming } from '../../lib/api/bodyshopSteps'
import { STEP_NAMES, istDate, istTime, nextStep } from '../../lib/bodyshopSteps/appSteps'
import { amountInput, formatRupees, parseRupees } from '../../lib/bodyshopSteps/estimateApp'
import {
  RI_DONE_BY,
  RI_FLOOR_INCHARGES,
  SHORT_REASONS,
  checkReasons,
  checkRiExtras,
  customerPaymentText,
  finishStepOf,
  finishStepsFor,
  invoiceNeedsReason,
  isInsuranceCar,
  isMe,
  lineAmount,
  matchesDms,
  normaliseRiType,
  riDoneByName,
  riDoneEnabled,
  riPhotosBy,
  riDoneMissing,
  riFloorInchargeByName,
  shortAmount,
  shortReasonLabel,
  type ReasonLine,
  type RiDoneBy,
  type RiPhotoSource,
} from '../../lib/bodyshopSteps/finishApp'
import { clockText, formatRegNumber, shortJobCard, stepPosition, type ChipTone } from '../../lib/bodyshopSteps/trackerApp'
import { Button, C, Pill, Section, TopBar, U } from '../../components/bodyshopTracker/ui'

type Item = ChecklistItem & { file_url?: string | null; value?: string | null }
type PickedFile = { uri: string; mime: string; name?: string | null }

const input = { minHeight: 48, borderWidth: 1, borderColor: C.border, borderRadius: 10, paddingHorizontal: 14, fontSize: 16, color: C.ink } as const
const money = [input, { fontSize: 18, fontWeight: '700' as const }]

/** Camera photo, or a PDF / photo from the phone. */
function pickFile(title: string, onPicked: (f: PickedFile) => void, allowPdf = true) {
  Alert.alert(title, undefined, [
    {
      text: '📷 Take photo',
      onPress: async () => {
        const perm = await ImagePicker.requestCameraPermissionsAsync()
        if (!perm.granted) { Alert.alert('Camera', 'Allow camera access to take the photo.'); return }
        const r = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.8 })
        const a = r.canceled ? null : r.assets?.[0]
        if (a?.uri) onPicked({ uri: a.uri, mime: a.mimeType ?? 'image/jpeg' })
      },
    },
    {
      text: allowPdf ? 'PDF or photo from phone' : 'Photo from phone',
      onPress: async () => {
        const r = await DocumentPicker.getDocumentAsync({ type: allowPdf ? ['application/pdf', 'image/*'] : ['image/*'], copyToCacheDirectory: true })
        const a = r.canceled ? null : r.assets?.[0]
        if (a?.uri) onPicked({ uri: a.uri, mime: a.mimeType || (a.name?.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'image/jpeg'), name: a.name })
      },
    },
    { text: 'Cancel', style: 'cancel' },
  ])
}

/** Re-inspection photos: several from the gallery, or one from the camera. */
async function pickRiPhotos(source: RiPhotoSource): Promise<PickedFile[]> {
  if (source === 'camera') {
    const perm = await ImagePicker.requestCameraPermissionsAsync()
    if (!perm.granted) { Alert.alert('Camera', 'Allow camera access to take the photo.'); return [] }
  }
  const r = source === 'camera'
    ? await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.8 })
    : await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsMultipleSelection: true, quality: 0.8 })
  if (r.canceled) return []
  return (r.assets ?? []).filter((a) => !!a.uri).map((a) => ({ uri: a.uri, mime: a.mimeType ?? 'image/jpeg', name: a.fileName ?? null }))
}

const numText = (n: number | null | undefined) => (n == null ? '' : String(Number(n)))

export default function FinishStepsScreen() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const cardId = Number(id)
  const [data, setData] = useState<FinishData | null>(null)
  const [lists, setLists] = useState<Record<number, Item[]>>({})
  const [timing, setTiming] = useState<StepTiming | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [reasonPick, setReasonPick] = useState<number | null>(null)

  const [invNo, setInvNo] = useState('')
  const [invDate, setInvDate] = useState('')
  const [invAmt, setInvAmt] = useState('')
  const [variance, setVariance] = useState('')
  const [paint, setPaint] = useState('')
  const [cons, setCons] = useState('')
  const [riType, setRiType] = useState<RiDoneBy>('surveyor')
  const [riName, setRiName] = useState('')
  const [riPick, setRiPick] = useState<string | null>(null)
  const [riParts, setRiParts] = useState(false)
  const [riLabour, setRiLabour] = useState('') // from the insurance
  const [riOwn, setRiOwn] = useState('') // from the customer
  const [doAmt, setDoAmt] = useState('')
  const [doRef, setDoRef] = useState('')
  const [doDate, setDoDate] = useState('')
  const [lines, setLines] = useState<ReasonLine[]>([])
  const dirty = useRef(new Set<string>())
  const riPicking = useRef(false)
  const touch = (k: string) => dirty.current.add(k)

  const load = useCallback(async () => {
    if (!Number.isFinite(cardId)) { setError('This car link is not valid.'); return }
    try {
      const d = await loadFinish(cardId)
      const steps = finishStepsFor(d.card.payment_type)
      const [checks, t] = await Promise.all([
        Promise.all(steps.map((s) => getStepChecklist(cardId, s) as Promise<Item[]>)),
        getStepTiming(cardId).catch(() => null),
      ])
      const byStep: Record<number, Item[]> = {}
      steps.forEach((s, i) => { byStep[s] = checks[i] })
      // signed links for files saved on hand-ticked items
      for (const it of [...(byStep[8] ?? []), ...(byStep[9] ?? [])]) {
        if (it.file_url && !/^https?:\/\//.test(it.file_url)) it.file_url = await fileLink(it.file_url)
      }
      setData(d)
      setLists(byStep)
      setTiming(t)
      const c = d.card
      const st = d.settlement
      const fill = (k: string, set: (v: string) => void, v: string) => { if (!dirty.current.has(k)) set(v) }
      fill('invNo', setInvNo, st?.invoice_number ?? '')
      fill('invDate', setInvDate, st?.invoice_date ?? '')
      fill('invAmt', setInvAmt, amountInput(st?.invoice_amount ?? null))
      fill('variance', setVariance, st?.invoice_amount_variance_reason ?? '')
      fill('paint', setPaint, numText(c.paint_material_amount))
      fill('cons', setCons, numText(c.consumables_amount))
      fill('doAmt', setDoAmt, amountInput(st?.do_amount ?? c.do_amount))
      fill('doRef', setDoRef, st?.do_reference ?? '')
      if (!dirty.current.has('riType')) setRiType(normaliseRiType(c.reinspection_type) ?? 'surveyor')
      if (!dirty.current.has('riPick')) {
        setRiPick(normaliseRiType(c.reinspection_type) === 'floor_incharge' ? riFloorInchargeByName(c.reinspection_by)?.name ?? null : null)
      }
      if (!dirty.current.has('riParts')) setRiParts(c.reinspection_parts_entry_done === true)
      fill('riLabour', setRiLabour, numText(c.final_labour_insurance_amount ?? c.reinspection_final_labour_amount))
      fill('riOwn', setRiOwn, numText(c.final_labour_customer_amount ?? (c.reinspection_final_labour_amount != null ? 0 : null)))
      if (!dirty.current.has('lines')) {
        setLines(d.reasons.length ? d.reasons.map((r) => ({ code: r.reason_code, amount: numText(r.amount), note: r.note ?? '' })) : [{ code: null, amount: '', note: '' }])
      }
      setError(null)
    } catch (e) {
      setError(isStepsNotInstalled(e) ? 'The 9-step tracker is not switched on in the database yet.' : e instanceof Error ? e.message : 'Could not load this car')
    } finally {
      setRefreshing(false)
    }
  }, [cardId])

  useFocusEffect(useCallback(() => { void load() }, [load]))

  const run = useCallback(async (key: string, fn: () => Promise<void | string>, clear: string[] = []) => {
    setBusy(key)
    try {
      const msg = await fn()
      clear.forEach((k) => dirty.current.delete(k))
      await load()
      if (typeof msg === 'string' && msg) Alert.alert('Saved', msg)
    } catch (e) {
      Alert.alert('Not saved', e instanceof Error ? e.message : 'Please try again.')
    } finally {
      setBusy(null)
    }
  }, [load])

  if (!data) {
    return (
      <SafeAreaView style={U.screen} edges={['top']}>
        <TopBar title="Re-inspection, invoice & delivery" />
        <View style={U.center}>
          {error ? (
            <>
              <Text style={[U.body, { textAlign: 'center' }]}>{error}</Text>
              <Button label="Try again" onPress={() => void load()} />
            </>
          ) : <ActivityIndicator size="large" color={C.primary} />}
        </View>
      </SafeAreaView>
    )
  }

  const c = data.card
  const st = data.settlement
  const insurance = isInsuranceCar(c.payment_type)
  const step = Number(c.step ?? 1)
  const atStep = finishStepOf(c.step, c.overall_status)
  const steps = finishStepsFor(c.payment_type)
  const shown = atStep ? steps.filter((s) => s <= atStep) : steps
  const reg = formatRegNumber(c.reg_number)
  const pos = stepPosition(atStep ?? steps[0], c.payment_type)
  const next = atStep ? nextStep(atStep, c.payment_type) : null
  const gateLeft = atStep ? (lists[atStep] ?? []).filter((i) => !i.done) : []
  const item = (s: number, key: string) => (lists[s] ?? []).find((i) => i.key === key)
  const isDone = (s: number, key: string) => !!item(s, key)?.done

  // step 6 (re-inspection)
  const riExtras = checkRiExtras(riParts, riOwn, riLabour)
  const savedParts = c.reinspection_parts_entry_done === true
  const savedLabour = c.reinspection_final_labour_amount != null ? Number(c.reinspection_final_labour_amount) : null
  const savedOwn = savedLabour != null ? Number(c.final_labour_customer_amount ?? 0) : null
  const savedIns = savedLabour != null ? Number(c.final_labour_insurance_amount ?? savedLabour) : null
  const riPhotos = data.riPhotos
  const riFloor = riType === 'floor_incharge'
  // only photos added under the picked name count toward "at least 1 photo"
  const riMine = riPhotosBy(riPhotos, riPick)
  const riCanSave = riDoneEnabled(riType, riPick, riMine.length, riName)
  const riMissing = riDoneMissing(riType, riPick, riMine.length)
  const riDone = c.reinspection_status === 'completed' && !!c.reinspection_at
  const riPeople = [...RI_FLOOR_INCHARGES].sort((a, b) => Number(isMe(b, data.myEmployeeCode)) - Number(isMe(a, data.myEmployeeCode)))
  const riExtrasChanged = riParts !== savedParts || riExtras.customer !== savedOwn || riExtras.insurance !== savedIns

  // step 7 (invoice)
  const dmsAmount = data.dms?.total_invoice_amount ?? st?.invoice_dms_amount_at_save ?? null
  const invTyped = parseRupees(invAmt)
  const needsReason = invoiceNeedsReason(invTyped, dmsAmount)
  const savedInvoice = st?.invoice_amount ?? c.billed_amount ?? null
  const savedMatches = matchesDms(savedInvoice, dmsAmount)
  const paintN = paint.trim() === '' ? null : lineAmount(paint)
  const consN = cons.trim() === '' ? null : lineAmount(cons)
  const invoiceChanged = invNo.trim() !== (st?.invoice_number ?? '') || invDate !== (st?.invoice_date ?? '') || invTyped !== (st?.invoice_amount != null ? Number(st.invoice_amount) : null)
  const extrasChanged = paintN !== (c.paint_material_amount != null ? Number(c.paint_material_amount) : null) || consN !== (c.consumables_amount != null ? Number(c.consumables_amount) : null)

  // step 8
  const savedDo = st?.do_amount ?? c.do_amount ?? null
  const short = shortAmount(savedInvoice, savedDo)
  const reasons = checkReasons(short, lines)
  const doTyped = doAmt.trim() === '0' ? 0 : parseRupees(doAmt)
  const doCopy = item(8, 'do_copy')

  // step 9
  const pay = customerPaymentText(c.customer_payment_status, c.customer_settlement_kind)
  const photo = item(9, 'delivery_photo')
  const wa = item(9, 'car_ready_wa')

  let clockTone: ChipTone = 'ok'
  let clockLabel = 'On time'
  if (timing?.status === 'overdue') { clockTone = 'late'; clockLabel = 'Overdue' }
  else if (timing?.status === 'due_soon') { clockTone = 'warn'; clockLabel = 'Due soon' }
  const clock = timing && atStep ? clockText(timing.used_minutes, timing.limit_minutes, timing.day_minutes || 600) : null

  function onSaveInvoice() {
    if (!invNo.trim() || !invDate || !invTyped) { Alert.alert('Invoice', 'Enter invoice no., date and amount.'); return }
    if (needsReason && variance.trim().length < 3) { Alert.alert('Invoice', `The invoice differs from the DMS invoice (${formatRupees(dmsAmount)}). Write the reason.`); return }
    if ((paintN != null && Number.isNaN(paintN)) || (consN != null && Number.isNaN(consN))) { Alert.alert('Invoice', 'Paint & material and consumables must be numbers.'); return }
    void run('inv', async () => {
      if (invoiceChanged) {
        await saveInvoice(c.id, { number: invNo, date: invDate, amount: invTyped, reason: needsReason ? variance.trim() : null, dms: data!.dms })
      }
      if (paintN != null && consN != null && extrasChanged) {
        const r = await saveInvoiceExtras(c.id, paintN, consN)
        if (!r.ok) return `Invoice saved. Paint & consumables not saved: ${r.error ?? 'try again'}`
      } else if (paintN == null || consN == null) {
        return 'Invoice saved. Enter paint & material and consumables too (0 if none).'
      }
    }, ['invNo', 'invDate', 'invAmt', 'variance', 'paint', 'cons'])
  }

  function onSaveRi() {
    if (riMissing) { Alert.alert('Re-inspection', riMissing); return }
    const by = riFloor ? riPick : riDoneByName(riType, riName, c.surveyor_name)
    if (!by) { Alert.alert('Re-inspection', 'Write the name of who did the re-inspection.'); return }
    const photos = riFloor ? ` with ${riMine.length} photo${riMine.length === 1 ? '' : 's'}` : ''
    Alert.alert('Re-inspection done?', `Save re-inspection done by ${by}${photos}, now (${istDate(new Date().toISOString())}).`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Save', onPress: () => void run('ri', () => saveReinspection(c.id, riType, by), ['riType', 'riName', 'riPick']) },
    ])
  }

  async function onAddRiPhotos(source: RiPhotoSource) {
    if (!riPick || riPicking.current) return
    const by = riPick
    let files: PickedFile[]
    riPicking.current = true
    setBusy('riphoto')
    try {
      files = await pickRiPhotos(source)
    } catch (e) {
      Alert.alert(source === 'camera' ? 'Camera' : 'Gallery', e instanceof Error ? e.message : 'Could not open it.')
      return
    } finally {
      riPicking.current = false
      setBusy(null)
    }
    if (!files.length) return
    void run('riphoto', async () => {
      let failed = 0
      let lastError = ''
      for (const f of files) {
        try {
          await uploadReinspectionPhoto(c, f, source, by)
        } catch (e) {
          failed += 1
          lastError = e instanceof Error ? e.message : ''
        }
      }
      if (failed) throw new Error(`${failed} of ${files.length} photo${files.length === 1 ? '' : 's'} not saved. ${lastError}`.trim())
    })
  }

  function onRemoveRiPhoto(p: ReinspectionPhoto) {
    Alert.alert('Remove this photo?', undefined, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress: () => void run('riphoto', () => removeReinspectionPhoto(p.id)) },
    ])
  }

  function onSaveRiExtras() {
    if (!riExtras.ok || riExtras.customer == null || riExtras.insurance == null) { Alert.alert('Re-inspection', riExtras.problem ?? 'Check parts entry and labour amount.'); return }
    const { customer, insurance: ins } = riExtras
    void run('riextras', () => saveFinalLabour(c.id, riParts, customer, ins), ['riParts', 'riLabour', 'riOwn'])
  }

  function onSaveReasons() {
    if (!reasons.ok) { Alert.alert('Short payment', reasons.problem ?? 'Check the reasons.'); return }
    const rows = lines
      .filter((l) => l.code && lineAmount(l.amount) > 0)
      .map((l) => ({ code: l.code!, amount: lineAmount(l.amount), ...(l.note.trim() ? { note: l.note.trim() } : {}) }))
    void run('short', async () => {
      const r = await saveShortPayment(c.id, rows)
      if (!r.ok) throw new Error(r.error ?? 'Not saved.')
    }, ['lines'])
  }

  const tick = (s: number, key: string, done: boolean, k: string) => void run(k, async () => {
    const r = await tickItem(c.id, s, key, done)
    if (!r.ok) throw new Error(r.error ?? 'Not saved.')
  })

  async function moveOn() {
    setBusy('move')
    try {
      const r = await moveStepForward(c.id)
      if (!r.ok) {
        const missing = (r.missing ?? []).map((m) => `• ${m.label}`).join('\n')
        Alert.alert('Cannot move yet', [r.error, missing].filter(Boolean).join('\n\n') || 'Please try again.')
        return
      }
      await load()
    } catch (e) {
      Alert.alert('Cannot move yet', e instanceof Error ? e.message : 'Please try again.')
    } finally {
      setBusy(null)
    }
  }

  function onDeliver() {
    Alert.alert('Mark delivered?', `${reg} handed over to ${c.customer_name || 'the customer'}. The car leaves the tracker.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delivered',
        onPress: async () => {
          setBusy('deliver')
          try {
            const r = await markDelivered(c.id)
            if (!r.ok) {
              const missing = (r.missing ?? []).map((m) => `• ${m.label}`).join('\n')
              Alert.alert('Cannot deliver yet', [r.error, missing].filter(Boolean).join('\n\n') || 'Please try again.')
              return
            }
            Alert.alert('Delivered', `${reg} is marked delivered.`, [{ text: 'OK', onPress: () => router.back() }])
          } catch (e) {
            Alert.alert('Cannot deliver yet', e instanceof Error ? e.message : 'Please try again.')
          } finally {
            setBusy(null)
          }
        },
      },
    ])
  }

  const setLine = (i: number, p: Partial<ReasonLine>) => { touch('lines'); setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...p } : l))) }

  return (
    <SafeAreaView style={U.screen} edges={['top']}>
      <TopBar title={`${atStep ? STEP_NAMES[atStep] : 'Re-inspection, invoice & delivery'} · ${reg}`} />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView
          contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 24 }}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load() }} />}
          keyboardShouldPersistTaps="handled"
        >
          <View style={[U.card, { gap: 6 }]}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <Text style={{ fontSize: 13, color: C.text3, fontWeight: '600' }}>
                {atStep ? `Step ${pos.index} of ${pos.total} · ${STEP_NAMES[atStep]}` : c.overall_status === 'active' ? `At step ${step}` : 'Not active'}
              </Text>
              {atStep ? <Pill label={clockLabel} tone={clockTone} /> : null}
            </View>
            <Text style={{ fontSize: 24, fontWeight: '800', color: C.ink, letterSpacing: 0.5 }}>{reg}</Text>
            <Text style={U.body}>{[c.customer_name, insurance ? c.insurance_company || 'Insurer not set' : c.payment_type === 'foc' ? 'FOC' : 'Cash'].filter(Boolean).join(' · ')}</Text>
            <Text style={U.hint}>{[shortJobCard(c.job_card_no, c.reg_number), c.claim_intimation_no ? `Claim ${c.claim_intimation_no}` : null, clock].filter(Boolean).join(' · ')}</Text>
            {!atStep && c.overall_status === 'active' ? <Text style={[U.hint, { color: C.warn, fontWeight: '600' }]}>This car is at step {step}. You can still correct the details here.</Text> : null}
          </View>

          {/* ── step 6: re-inspection (before the invoice) ── */}
          {shown.includes(6) ? (
            <Section title="6 · Re-inspection" right={isDone(6, 'reinspection') ? 'Done' : undefined}>
              <TickRow
                label="Re-inspection email sent to surveyor"
                it={item(6, 'reinspection_email')}
                autoText="Sent from the web car screen"
                busy={busy === 'riemail'}
                disabled={busy !== null}
                onTick={(d) => tick(6, 'reinspection_email', d, 'riemail')}
              />
              <Text style={U.hint}>The email with the estimate and photos is sent from the web car screen. Tick here if it was sent another way.</Text>
              <View style={{ height: 1, backgroundColor: C.border, marginVertical: 4 }} />
              {riDone ? (
                <View style={{ gap: 6 }}>
                  <Text style={[U.body, { color: C.ok, fontWeight: '600' }]}>✓ Re-inspection completed</Text>
                  <KeyValue label="Vehicle" value={reg} />
                  <KeyValue label="Job card" value={c.job_card_no ?? '—'} />
                  <KeyValue label="Done by" value={`${c.reinspection_by ?? '—'}${normaliseRiType(c.reinspection_type) ? ` (${RI_DONE_BY.find((o) => o.key === normaliseRiType(c.reinspection_type))?.label})` : ''}`} />
                  <KeyValue label="Date & time" value={`${istDate(c.reinspection_at!)}, ${istTime(c.reinspection_at!)}`} />
                  {riPhotos.length || normaliseRiType(c.reinspection_type) === 'floor_incharge' ? <KeyValue label="Photos" value={String(riPhotos.length)} /> : null}
                </View>
              ) : <Text style={U.hint}>The surveyor never rejects here; this only records that the re-inspection happened.</Text>}
              <Text style={[U.hint, { fontWeight: '600' }]}>Done by</Text>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                {RI_DONE_BY.map((o) => (
                  <TouchableOpacity
                    key={o.key}
                    onPress={() => { setRiType(o.key); touch('riType') }}
                    style={{ flex: 1, minHeight: 44, borderRadius: 10, borderWidth: 1, borderColor: riType === o.key ? C.primary : C.border, backgroundColor: riType === o.key ? '#EEF2FF' : '#fff', alignItems: 'center', justifyContent: 'center' }}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: riType === o.key }}
                  >
                    <Text style={{ color: riType === o.key ? C.primary : C.ink, fontWeight: '600', fontSize: 14 }}>{o.label}</Text>
                  </TouchableOpacity>
                ))}
              </View>
              {riFloor ? (
                <>
                  <Text style={[U.hint, { fontWeight: '600' }]}>Floor incharge name</Text>
                  {riPeople.map((p) => {
                    const on = riPick === p.name
                    return (
                      <TouchableOpacity
                        key={p.code}
                        onPress={() => { setRiPick(p.name); touch('riPick') }}
                        disabled={busy !== null}
                        style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52, paddingHorizontal: 12, borderRadius: 10, borderWidth: 1, borderColor: on ? C.primary : C.border, backgroundColor: on ? '#EEF2FF' : '#fff' }}
                        accessibilityRole="radio"
                        accessibilityState={{ selected: on, disabled: busy !== null }}
                        accessibilityLabel={p.name}
                      >
                        <View style={{ width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: on ? C.primary : C.border, alignItems: 'center', justifyContent: 'center' }}>
                          {on ? <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: C.primary }} /> : null}
                        </View>
                        <View style={{ flex: 1 }}>
                          <Text style={{ color: on ? C.primary : C.ink, fontWeight: '600', fontSize: 15 }}>{p.name}</Text>
                          <Text style={U.hint}>{p.hint}</Text>
                        </View>
                        {isMe(p, data.myEmployeeCode) ? <Pill label="You" tone="ok" /> : null}
                      </TouchableOpacity>
                    )
                  })}
                  {riPick ? (
                    <>
                      <View style={{ height: 1, backgroundColor: C.border, marginVertical: 4 }} />
                      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                        <Text style={[U.hint, { fontWeight: '600' }]}>Re-inspection photos</Text>
                        <Text style={U.hint}>{riPhotos.length} added</Text>
                      </View>
                      <View style={{ flexDirection: 'row', gap: 8 }}>
                        <View style={{ flex: 1 }}>
                          <Button label={busy === 'riphoto' ? 'Uploading…' : '🖼️ Gallery'} disabled={busy !== null} onPress={() => void onAddRiPhotos('gallery')} />
                        </View>
                        <View style={{ flex: 1 }}>
                          <Button label={busy === 'riphoto' ? 'Uploading…' : '📷 Camera'} disabled={busy !== null} onPress={() => void onAddRiPhotos('camera')} />
                        </View>
                      </View>
                      <RiThumbs photos={riPhotos} onRemove={busy === null && !riDone ? onRemoveRiPhoto : undefined} />
                      <Text style={U.hint}>Gallery: pick several at once. Camera: take one after another. Each photo is saved to this car's job card at once; × removes it.</Text>
                    </>
                  ) : <Text style={U.hint}>Photos open after you pick your name.</Text>}
                </>
              ) : (
                <TextInput
                  value={riName}
                  onChangeText={(t) => { setRiName(t); touch('riName') }}
                  placeholder={riType === 'other' ? 'Name (needed)' : `Name (default: ${c.surveyor_name || 'Surveyor'})`}
                  placeholderTextColor={C.text3}
                  style={input}
                />
              )}
              {!riFloor && riPhotos.length ? <RiThumbs photos={riPhotos} /> : null}
              <Button
                kind={atStep === 6 ? 'primary' : 'plain'}
                label={busy === 'ri' ? 'Saving…' : riDone ? 'Update re-inspection' : '✓ Re-inspection done'}
                disabled={busy !== null || !riCanSave}
                onPress={onSaveRi}
              />
              {riMissing ? <Text style={U.hint}>Needs your name and at least 1 photo.</Text> : null}
              <View style={{ height: 1, backgroundColor: C.border, marginVertical: 4 }} />
              <Text style={[U.hint, savedParts && savedLabour != null ? { color: C.ok, fontWeight: '600' } : null]}>
                {`Saved: parts entry ${savedParts ? 'done ✓' : 'not done'} · final labour ${savedLabour != null ? `customer ${formatRupees(savedOwn)} + insurance ${formatRupees(savedIns)}` : 'not entered'}`}
              </Text>
              <TouchableOpacity
                onPress={() => { setRiParts((v) => !v); touch('riParts') }}
                disabled={busy !== null}
                style={{ flexDirection: 'row', gap: 12, alignItems: 'center', minHeight: 48 }}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: riParts, disabled: busy !== null }}
                accessibilityLabel="Parts entry done"
              >
                <View style={{
                  width: 26, height: 26, borderRadius: 6, borderWidth: 2, alignItems: 'center', justifyContent: 'center',
                  borderColor: riParts ? C.ok : C.border, backgroundColor: riParts ? C.ok : '#fff',
                }}>
                  {riParts ? <Text style={{ color: '#fff', fontWeight: '800' }}>✓</Text> : null}
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[U.body, { color: C.ink, fontWeight: '600' }]}>Parts entry done</Text>
                  <Text style={U.hint}>All parts entered in DMS (needed)</Text>
                </View>
              </TouchableOpacity>
              <Text style={U.hint}>Final labour amount from customer ₹ (before GST; 0 if none)</Text>
              <TextInput
                value={riOwn}
                onChangeText={(t) => { setRiOwn(t); touch('riOwn') }}
                placeholder="From customer ₹"
                placeholderTextColor={C.text3}
                keyboardType="decimal-pad"
                style={money}
                accessibilityLabel="Final labour amount from customer in rupees"
              />
              <Text style={U.hint}>Final labour amount from insurance ₹ (before GST; 0 if none)</Text>
              <TextInput
                value={riLabour}
                onChangeText={(t) => { setRiLabour(t); touch('riLabour') }}
                placeholder="From insurance ₹"
                placeholderTextColor={C.text3}
                keyboardType="decimal-pad"
                style={money}
                accessibilityLabel="Final labour amount from insurance in rupees"
              />
              {riExtrasChanged && riExtras.problem ? <Text style={[U.hint, riExtras.ok ? null : { color: C.late }]}>{riExtras.problem}</Text> : null}
              <Button
                kind={atStep === 6 && (!savedParts || savedLabour == null) ? 'primary' : 'plain'}
                label={busy === 'riextras' ? 'Saving…' : 'Save parts entry & labour'}
                disabled={busy !== null || !riExtrasChanged}
                onPress={onSaveRiExtras}
              />
            </Section>
          ) : null}

          {/* ── step 7: invoice ── */}
          {shown.includes(7) ? (
            <>
              <Section title="7 · Invoice" right={isDone(7, 'invoice') ? 'Saved' : undefined}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                  <Text style={U.hint}>DMS invoice (read automatically)</Text>
                  <Text style={[U.body, { fontWeight: '700', color: C.ink }]}>{dmsAmount != null ? formatRupees(dmsAmount) : 'Not in DMS yet'}</Text>
                </View>
                {data.dms && dmsAmount != null && (!invNo.trim() || !invTyped) ? (
                  <TouchableOpacity
                    onPress={() => {
                      setInvNo(data.dms!.invoice_number ?? ''); setInvDate(data.dms!.invoice_date ?? ''); setInvAmt(amountInput(dmsAmount))
                      touch('invNo'); touch('invDate'); touch('invAmt')
                    }}
                    style={{ minHeight: 44, justifyContent: 'center' }}
                    accessibilityRole="button"
                  >
                    <Text style={{ color: C.primary, fontWeight: '600' }}>Use the DMS invoice {data.dms.invoice_number ?? ''} ›</Text>
                  </TouchableOpacity>
                ) : null}
                <TextInput value={invNo} onChangeText={(t) => { setInvNo(t); touch('invNo') }} placeholder="Invoice no." placeholderTextColor={C.text3} autoCapitalize="characters" autoCorrect={false} style={input} accessibilityLabel="Invoice number" />
                <DatePickerField value={invDate} placeholder="Invoice date" onChange={(d) => { setInvDate(d); touch('invDate') }} />
                <TextInput value={invAmt} onChangeText={(t) => { setInvAmt(t); touch('invAmt') }} placeholder="Invoice amount ₹" placeholderTextColor={C.text3} keyboardType="decimal-pad" style={money} accessibilityLabel="Invoice amount" />
                {invAmt && !invTyped ? <Text style={[U.hint, { color: C.late }]}>Numbers only, in rupees.</Text> : null}
                {needsReason ? (
                  <>
                    <Text style={[U.hint, { color: C.warn, fontWeight: '600' }]}>Differs from DMS ({formatRupees(dmsAmount)}). Why?</Text>
                    <TextInput value={variance} onChangeText={(t) => { setVariance(t); touch('variance') }} placeholder="Reason for the difference" placeholderTextColor={C.text3} style={input} />
                  </>
                ) : null}
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <View style={{ flex: 1, gap: 4 }}>
                    <Text style={U.hint}>Paint & material ₹</Text>
                    <TextInput value={paint} onChangeText={(t) => { setPaint(t); touch('paint') }} placeholder="0 if none" placeholderTextColor={C.text3} keyboardType="decimal-pad" style={input} />
                  </View>
                  <View style={{ flex: 1, gap: 4 }}>
                    <Text style={U.hint}>Consumables ₹</Text>
                    <TextInput value={cons} onChangeText={(t) => { setCons(t); touch('cons') }} placeholder="0 if none" placeholderTextColor={C.text3} keyboardType="decimal-pad" style={input} />
                  </View>
                </View>
                {savedMatches === true ? <Text style={[U.hint, { color: C.ok, fontWeight: '600' }]}>✓ Saved invoice matches DMS</Text> : null}
                {savedMatches === false ? <Text style={[U.hint, { color: C.late }]}>✗ Saved invoice differs from DMS by {formatRupees(Math.abs(Number(savedInvoice) - Number(dmsAmount)))}</Text> : null}
                <Button
                  kind={atStep === 7 ? 'primary' : 'plain'}
                  label={busy === 'inv' ? 'Saving…' : 'Save invoice'}
                  disabled={busy !== null || (!invoiceChanged && !extrasChanged)}
                  onPress={onSaveInvoice}
                />
              </Section>

              {insurance ? (
                <Section title="Invoice copy" right={data.invoiceCopy ? 'Uploaded' : undefined}>
                  <Text style={U.hint}>PDF or photo of the DMS invoice. It goes into the DO / claim file.</Text>
                  {data.invoiceCopy?.url ? <Button label={`View ${data.invoiceCopy.fileName ?? 'invoice copy'}`} onPress={() => void Linking.openURL(data.invoiceCopy!.url!)} /> : null}
                  <Button
                    label={busy === 'invcopy' ? 'Uploading…' : data.invoiceCopy ? 'Replace invoice copy' : 'Upload invoice copy'}
                    disabled={busy !== null}
                    onPress={() => pickFile('Invoice copy', (f) => void run('invcopy', () => uploadInvoiceCopy(c, f, !!data.invoiceCopy)))}
                  />
                </Section>
              ) : null}
            </>
          ) : null}

          {/* ── step 8 ── */}
          {shown.includes(8) ? (
            <>
              <Section title="8 · Delivery order (DO)" right={savedDo != null ? formatRupees(savedDo) : undefined}>
                {data.mailboxDo ? (
                  <View style={{ gap: 2 }}>
                    <Text style={[U.body, { color: C.ok, fontWeight: '600' }]}>✓ DO arrived in the insurance mailbox{data.mailboxDo.email_date ? ` on ${istDate(data.mailboxDo.email_date)}` : ''}</Text>
                    {data.mailboxDo.do_amount != null ? (
                      <TouchableOpacity onPress={() => { setDoAmt(amountInput(data.mailboxDo!.do_amount)); touch('doAmt') }} style={{ minHeight: 44, justifyContent: 'center' }} accessibilityRole="button">
                        <Text style={{ color: C.primary, fontWeight: '600' }}>Mailbox DO {formatRupees(data.mailboxDo.do_amount)} · use this</Text>
                      </TouchableOpacity>
                    ) : null}
                  </View>
                ) : null}
                <TextInput value={doAmt} onChangeText={(t) => { setDoAmt(t); touch('doAmt') }} placeholder="DO amount ₹ (from the DO copy)" placeholderTextColor={C.text3} keyboardType="decimal-pad" style={money} accessibilityLabel="DO amount" />
                <TextInput value={doRef} onChangeText={(t) => { setDoRef(t); touch('doRef') }} placeholder="DO reference (optional)" placeholderTextColor={C.text3} autoCapitalize="characters" style={input} />
                <Button
                  kind={atStep === 8 && savedDo == null ? 'primary' : 'plain'}
                  label={busy === 'do' ? 'Saving…' : 'Save DO amount'}
                  disabled={busy !== null || doTyped == null || (doTyped === (savedDo != null ? Number(savedDo) : null) && doRef.trim() === (st?.do_reference ?? ''))}
                  onPress={() => void run('do', () => saveDo(c.id, doTyped!, doRef), ['doAmt', 'doRef'])}
                />
                <View style={{ height: 1, backgroundColor: C.border, marginVertical: 4 }} />
                <TickRow label="DO copy" it={doCopy} autoText="Picked up from the accounts mailbox" busy={false} disabled hideTick />
                {doCopy?.file_url ? <Button label="View DO copy" onPress={() => void Linking.openURL(doCopy.file_url!)} /> : null}
                {!doCopy?.auto ? (
                  <>
                    <Text style={U.hint}>DO date (optional)</Text>
                    <DatePickerField value={doDate} placeholder="DO date" onChange={setDoDate} />
                    <Button
                      label={busy === 'docopy' ? 'Uploading…' : doCopy?.done ? 'Replace DO copy' : 'Upload DO copy'}
                      disabled={busy !== null}
                      onPress={() => pickFile('DO copy', (f) => void run('docopy', async () => {
                        const r = await uploadDoCopy(c.id, f, doDate || null)
                        if (!r.ok) throw new Error(r.error ?? 'DO copy not saved.')
                      }))}
                    />
                  </>
                ) : null}
              </Section>

              <Section title="Short-payment reasons" right={isDone(8, 'short_payment_reasons') ? 'Adds up' : undefined}>
                <Text style={U.hint}>
                  {short == null ? 'Save the invoice and the DO amount first.'
                    : short <= 0.5 ? `Invoice ${formatRupees(savedInvoice)} · DO ${formatRupees(savedDo)} · nothing short.`
                    : `Invoice ${formatRupees(savedInvoice)} − DO ${formatRupees(savedDo)} = ${formatRupees(short)} short. Explain it below.`}
                </Text>
                {short != null && short > 0.5 ? (
                  <>
                    {lines.map((l, i) => (
                      <View key={i} style={{ gap: 6, borderWidth: 1, borderColor: C.border, borderRadius: 10, padding: 10 }}>
                        <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
                          <TouchableOpacity onPress={() => setReasonPick(i)} style={[input, { flex: 1, justifyContent: 'center' }]} accessibilityRole="button">
                            <Text style={{ color: l.code ? C.ink : C.text3, fontSize: 15 }} numberOfLines={1}>{shortReasonLabel(l.code)} ▾</Text>
                          </TouchableOpacity>
                          <TouchableOpacity
                            onPress={() => { touch('lines'); setLines((ls) => (ls.length > 1 ? ls.filter((_, j) => j !== i) : [{ code: null, amount: '', note: '' }])) }}
                            style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}
                            accessibilityRole="button"
                            accessibilityLabel="Remove this reason"
                          >
                            <Text style={{ color: C.late, fontSize: 18 }}>✕</Text>
                          </TouchableOpacity>
                        </View>
                        <TextInput value={l.amount} onChangeText={(t) => setLine(i, { amount: t })} placeholder="Amount ₹" placeholderTextColor={C.text3} keyboardType="decimal-pad" style={input} />
                        <TextInput value={l.note} onChangeText={(t) => setLine(i, { note: t })} placeholder={l.code === 'other' ? 'Note (needed)' : 'Note (optional)'} placeholderTextColor={C.text3} style={input} />
                      </View>
                    ))}
                    <TouchableOpacity onPress={() => { touch('lines'); setLines((ls) => [...ls, { code: null, amount: '', note: '' }]) }} style={{ minHeight: 44, justifyContent: 'center' }} accessibilityRole="button">
                      <Text style={{ color: C.primary, fontWeight: '600' }}>+ Add a reason</Text>
                    </TouchableOpacity>
                    <Text style={[U.hint, reasons.ok ? { color: C.ok, fontWeight: '600' } : { color: C.late }]}>
                      Reasons {formatRupees(reasons.total)} of {formatRupees(short)}. {reasons.ok ? 'Adds up ✓' : reasons.problem ?? ''}
                    </Text>
                    <Button kind={atStep === 8 ? 'primary' : 'plain'} label={busy === 'short' ? 'Saving…' : 'Save reasons'} disabled={busy !== null || !reasons.ok} onPress={onSaveReasons} />
                  </>
                ) : null}
              </Section>
            </>
          ) : null}

          {/* ── step 9 ── */}
          {shown.includes(9) ? (
            <Section title="9 · Payment & delivery">
              {insurance || c.payment_type === 'cash' ? (
                <StatusRow label="Customer payment" done={pay.done} text={`${pay.text}${c.customer_told_share_amount != null ? ` · told ${formatRupees(c.customer_told_share_amount)}` : ''}`} />
              ) : null}
              <StatusRow label="Gate pass" done={isDone(9, 'gate_pass')} text={isDone(9, 'gate_pass') ? 'Issued by accounts' : 'Accounts issue it after payment'} />
              <Text style={U.hint}>Customer payment and gate pass are done by accounts; they show here when done.</Text>
              <View style={{ height: 1, backgroundColor: C.border, marginVertical: 4 }} />
              <TickRow label="Delivery photo" it={photo} autoText="" busy={false} disabled hideTick />
              {photo?.file_url ? <Button label="View delivery photo" onPress={() => void Linking.openURL(photo.file_url!)} /> : null}
              <Button
                kind={atStep === 9 && !photo?.done ? 'primary' : 'plain'}
                label={busy === 'photo' ? 'Uploading…' : photo?.done ? 'Replace delivery photo' : '📷 Delivery photo (customer with car)'}
                disabled={busy !== null}
                onPress={() => pickFile('Delivery photo', (f) => void run('photo', async () => {
                  const r = await uploadDeliveryPhoto(c.id, f)
                  if (!r.ok) throw new Error(r.error ?? 'Photo not saved.')
                }), false)}
              />
              <View style={{ height: 1, backgroundColor: C.border, marginVertical: 4 }} />
              <TickRow
                label={'"Car ready" WhatsApp sent'}
                it={wa}
                autoText="Sent automatically"
                busy={busy === 'wa'}
                disabled={busy !== null}
                onTick={(d) => tick(9, 'car_ready_wa', d, 'wa')}
              />
            </Section>
          ) : null}
        </ScrollView>

        {atStep ? (
          <View style={{ backgroundColor: '#fff', borderTopWidth: 1, borderTopColor: C.border, padding: 12, gap: 8 }}>
            <Text style={[U.hint, gateLeft.length ? null : { color: C.ok, fontWeight: '600' }]} numberOfLines={3}>
              {gateLeft.length
                ? `Left: ${gateLeft.map((i) => i.label.charAt(0).toLowerCase() + i.label.slice(1)).join(', ')}`
                : next ? 'Everything is done. You can move the car on.' : 'Everything is done. Mark the car delivered when it leaves.'}
            </Text>
            {next ? (
              <Button
                kind="primary"
                label={busy === 'move' ? 'Moving…' : `Move to step ${next}: ${STEP_NAMES[next]}`}
                disabled={busy !== null || gateLeft.length > 0}
                onPress={() => void moveOn()}
              />
            ) : (
              <Button
                kind="primary"
                label={busy === 'deliver' ? 'Saving…' : '✓ Mark delivered'}
                disabled={busy !== null || gateLeft.length > 0}
                onPress={onDeliver}
              />
            )}
          </View>
        ) : null}
      </KeyboardAvoidingView>

      <Modal visible={reasonPick !== null} transparent animationType="slide" onRequestClose={() => setReasonPick(null)}>
        <View style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(17,24,39,0.4)' }}>
          <SafeAreaView edges={['bottom']} style={{ backgroundColor: '#fff', borderTopLeftRadius: 16, borderTopRightRadius: 16, maxHeight: '80%' }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: 16, paddingBottom: 4 }}>
              <Text style={U.cardTitle}>Why was it short?</Text>
              <TouchableOpacity onPress={() => setReasonPick(null)} style={{ minWidth: 44, minHeight: 44, alignItems: 'flex-end', justifyContent: 'center' }} accessibilityRole="button">
                <Text style={{ color: C.primary, fontWeight: '600', fontSize: 15 }}>Cancel</Text>
              </TouchableOpacity>
            </View>
            <ScrollView contentContainerStyle={{ padding: 16, gap: 8 }}>
              {SHORT_REASONS.map((r) => (
                <TouchableOpacity
                  key={r.code}
                  onPress={() => { if (reasonPick !== null) setLine(reasonPick, { code: r.code }); setReasonPick(null) }}
                  style={{ minHeight: 52, borderWidth: 1, borderColor: C.border, borderRadius: 10, paddingHorizontal: 14, justifyContent: 'center' }}
                  accessibilityRole="button"
                >
                  <Text style={[U.body, { color: C.ink, fontWeight: '600' }]}>{r.label}</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
          </SafeAreaView>
        </View>
      </Modal>
    </SafeAreaView>
  )
}

function KeyValue({ label, value }: { label: string; value: string }): ReactNode {
  return (
    <View style={{ flexDirection: 'row', gap: 12 }}>
      <Text style={[U.hint, { width: 90 }]}>{label}</Text>
      <Text style={[U.body, { flex: 1, color: C.ink, fontWeight: '600' }]}>{value}</Text>
    </View>
  )
}

/** Re-inspection photo thumbnails; tap opens the full photo, × removes it (when onRemove is given). */
function RiThumbs({ photos, onRemove }: { photos: ReinspectionPhoto[]; onRemove?: (p: ReinspectionPhoto) => void }): ReactNode {
  if (!photos.length) return null
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      {photos.map((p, i) => (
        <View key={p.id} style={{ width: 76, height: 76 }}>
          <TouchableOpacity
            onPress={() => { if (p.url) void Linking.openURL(p.url) }}
            style={{ flex: 1, borderRadius: 8, overflow: 'hidden', backgroundColor: C.border }}
            accessibilityRole="imagebutton"
            accessibilityLabel={`Re-inspection photo ${i + 1}, ${p.source === 'camera' ? 'camera' : 'gallery'}`}
          >
            {p.url ? <Image source={{ uri: p.url }} style={{ width: '100%', height: '100%' }} resizeMode="cover" /> : null}
            <Text style={{ position: 'absolute', left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(17,24,39,0.55)', color: '#fff', fontSize: 10, textAlign: 'center', paddingVertical: 1 }}>
              {p.source === 'camera' ? 'Camera' : 'Gallery'}
            </Text>
          </TouchableOpacity>
          {onRemove ? (
            <TouchableOpacity
              onPress={() => onRemove(p)}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              style={{ position: 'absolute', top: -6, right: -6, width: 24, height: 24, borderRadius: 12, backgroundColor: '#fff', borderWidth: 1, borderColor: C.border, alignItems: 'center', justifyContent: 'center' }}
              accessibilityRole="button"
              accessibilityLabel={`Remove photo ${i + 1}`}
            >
              <Text style={{ color: C.late, fontWeight: '800', fontSize: 14 }}>×</Text>
            </TouchableOpacity>
          ) : null}
        </View>
      ))}
    </View>
  )
}

function StatusRow({ label, done, text }: { label: string; done: boolean; text: string }): ReactNode {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44 }}>
      <Text style={{ fontSize: 18, color: done ? C.ok : C.text3, width: 22 }}>{done ? '✓' : '○'}</Text>
      <View style={{ flex: 1 }}>
        <Text style={[U.body, { color: C.ink, fontWeight: '600' }]}>{label}</Text>
        <Text style={U.hint}>{text}</Text>
      </View>
    </View>
  )
}

/** A checklist line: auto items show how they were done; hand items get a tick / undo button. */
function TickRow({ label, it, autoText, busy, disabled, onTick, hideTick }: {
  label: string; it?: Item; autoText: string; busy: boolean; disabled: boolean; onTick?: (done: boolean) => void; hideTick?: boolean
}): ReactNode {
  const done = !!it?.done
  const sub = it?.auto ? (done ? autoText : 'Not yet') : done ? 'Ticked' : 'Not done yet'
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48 }}>
      <Text style={{ fontSize: 18, color: done ? C.ok : C.text3, width: 22 }}>{done ? '✓' : '○'}</Text>
      <View style={{ flex: 1 }}>
        <Text style={[U.body, { color: C.ink, fontWeight: '600' }]}>{label}</Text>
        {sub ? <Text style={U.hint}>{sub}</Text> : null}
      </View>
      {!hideTick && it && !it.auto && onTick ? (
        <View style={{ width: 110 }}>
          <Button label={busy ? '…' : done ? 'Undo' : 'Mark done'} disabled={disabled} onPress={() => onTick(!done)} />
        </View>
      ) : null}
    </View>
  )
}
