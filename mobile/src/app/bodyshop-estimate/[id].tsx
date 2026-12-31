/**
 * Repair Tracker step 2 in the app: make the estimate.
 * Two ways: an AI employee drafts it from photos and a video and a person approves it (DBL-0328, shown only when
 * switched on in the database), or staff enter their own:
 * Estimate amount, estimate document (DMS print as PDF, or a photo of the paper), and for cash
 * cars the customer's OK; then "Move to step 3" (cash: step 5). The database checks the gate.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Linking,
  Platform,
  RefreshControl,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router'
import * as DocumentPicker from 'expo-document-picker'
import * as ImagePicker from 'expo-image-picker'
import {
  loadEstimateCard,
  saveEstimateAmount,
  setCustomerOk,
  uploadEstimateDoc,
  type EstimateCard,
  type EstimateDoc,
} from '../../lib/api/bodyshopEstimate'
import { getStepChecklist, getStepTiming, isStepsNotInstalled, moveStepForward, type ChecklistItem, type StepTiming } from '../../lib/api/bodyshopSteps'
import { STEP_NAMES, istDate, istTime, nextStep } from '../../lib/bodyshopSteps/appSteps'
import { BIG_ESTIMATE, amountInput, estimateLeft, formatRupees, needsCustomerOk, parseRupees } from '../../lib/bodyshopSteps/estimateApp'
import { clockText, formatRegNumber, shortJobCard, stepPosition, type ChipTone } from '../../lib/bodyshopSteps/trackerApp'
import { approveBlock, approveText, estimateView, mediaLeft, type AiEstimate, type EstimateLine } from '../../lib/bodyshopSteps/aiEstimate'
import { approveEstimate, chooseEstimateWay, loadAiEstimate, makeEstimateAgain, printEstimate, reopenEstimate, saveEstimateLines } from '../../lib/api/bodyshopAiEstimate'
import { ChooseWay, CollectMedia, LinesPanel, StaffPanel, WorkingPanel } from '../../components/bodyshopTracker/estimate/AiEstimatePanels'
import { OtherPapers } from '../../components/bodyshopTracker/receive/OtherPapers'
import { CarPhotosSection } from '../../components/bodyshopTracker/CarPhotosSection'
import { Button, C, Pill, Section, TopBar, U } from '../../components/bodyshopTracker/ui'

const PAYMENT_LABEL: Record<string, string> = { insurance: 'Insurance', cash: 'Cash', foc: 'FOC' }

export default function EstimateScreen() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const cardId = Number(id)
  const [card, setCard] = useState<EstimateCard | null>(null)
  const [doc, setDoc] = useState<EstimateDoc | null>(null)
  const [checklist, setChecklist] = useState<ChecklistItem[]>([])
  const [timing, setTiming] = useState<StepTiming | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [busy, setBusy] = useState<'amount' | 'doc' | 'ok' | 'move' | 'ai' | 'lines' | 'approve' | 'print' | null>(null)
  const [ai, setAi] = useState<AiEstimate | null>(null)
  const [picked, setPicked] = useState<'ai' | 'own' | null>(null)
  const [amountText, setAmountText] = useState('')
  const [amountDirty, setAmountDirtyState] = useState(false)
  const amountDirtyRef = useRef(false)
  const setAmountDirty = (v: boolean) => { amountDirtyRef.current = v; setAmountDirtyState(v) }

  const load = useCallback(async () => {
    if (!Number.isFinite(cardId)) {
      setError('This car link is not valid.')
      return
    }
    try {
      const [{ card: c, doc: d }, items, t, a] = await Promise.all([
        loadEstimateCard(cardId),
        getStepChecklist(cardId, 2),
        getStepTiming(cardId).catch(() => null),
        loadAiEstimate(cardId),
      ])
      setAi(a)
      setCard(c)
      setDoc(d)
      setChecklist(items)
      setTiming(t)
      // Keep what the advisor is typing; otherwise show the saved amount.
      if (!amountDirtyRef.current) setAmountText(amountInput(c.estimated_amount))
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

  // While the AI works (or the video's sound is being written down) the screen follows by itself.
  const voice = ai?.video?.transcript_status
  const waiting = ai?.enabled && (ai.status === 'queued' || ai.status === 'working' || (ai.status === 'collecting' && !mediaLeft(ai).length)
    || voice === 'queued' || voice === 'processing')
  useEffect(() => {
    if (!waiting) return
    const t = setInterval(() => void load(), 15_000)
    return () => clearInterval(t)
  }, [waiting, load])

  if (!card) {
    return (
      <SafeAreaView style={U.screen} edges={['top']}>
        <TopBar title="Estimate" />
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

  const c = card
  const pt = c.payment_type
  const atStep2 = Number(c.step ?? 1) === 2 && c.overall_status === 'active'
  const savedAmount = c.estimated_amount != null && Number(c.estimated_amount) > 0 ? Number(c.estimated_amount) : null
  const typed = parseRupees(amountText)
  const needOk = needsCustomerOk(pt)
  const customerOk = !!c.customer_approved
  const left = estimateLeft({ amount: savedAmount, hasDoc: !!doc, pt, customerOk })
  const gateLeft = checklist.filter((i) => !i.done)
  const photosItem = checklist.find((i) => i.key === 'receive_photos')
  if (photosItem && !photosItem.done) left.unshift('take the car photos')
  const next = nextStep(2, pt)
  const pos = stepPosition(2, pt)
  const reg = formatRegNumber(c.reg_number)
  const view = estimateView({ ai, atStep2, hasAmount: !!savedAmount, picked })
  const block = ai ? approveBlock(ai) : null
  const nextLabel = next ? `step ${next}: ${STEP_NAMES[next]}` : null

  let clockTone: ChipTone = 'ok'
  let clockLabel = 'On time'
  if (timing?.status === 'overdue') { clockTone = 'late'; clockLabel = 'Overdue' }
  else if (timing?.status === 'due_soon') { clockTone = 'warn'; clockLabel = 'Due soon' }
  const clock = timing && atStep2 ? clockText(timing.used_minutes, timing.limit_minutes, timing.day_minutes || 600) : null

  async function doSaveAmount() {
    if (!typed) return
    const save = async () => {
      setBusy('amount')
      try {
        await saveEstimateAmount(c.id, typed)
        setAmountDirty(false)
        await load()
        if (needOk && !savedAmount) Alert.alert('Saved', 'The customer gets the estimate amount on WhatsApp.')
      } catch (e) {
        Alert.alert('Not saved', e instanceof Error ? e.message : 'Please try again.')
      } finally {
        setBusy(null)
      }
    }
    if (typed >= BIG_ESTIMATE) {
      Alert.alert('Check the amount', `${formatRupees(typed)} is a very big estimate. Save it?`, [
        { text: 'Change', style: 'cancel' },
        { text: 'Save', onPress: () => void save() },
      ])
    } else {
      await save()
    }
  }

  async function upload(file: { uri: string; mime: string; name?: string | null }) {
    setBusy('doc')
    try {
      await uploadEstimateDoc(c, file, !!doc)
      await load()
    } catch (e) {
      Alert.alert('Upload failed', e instanceof Error ? e.message : 'Please try again.')
    } finally {
      setBusy(null)
    }
  }

  async function pickPdf() {
    const res = await DocumentPicker.getDocumentAsync({ type: ['application/pdf', 'image/*'], copyToCacheDirectory: true })
    const a = res.canceled ? null : res.assets?.[0]
    if (!a?.uri) return
    await upload({ uri: a.uri, mime: a.mimeType || (a.name?.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'image/jpeg'), name: a.name })
  }

  async function scanPaper() {
    const perm = await ImagePicker.requestCameraPermissionsAsync()
    if (!perm.granted) {
      Alert.alert('Camera', 'Allow camera access to photograph the estimate.')
      return
    }
    const res = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.85 })
    const a = res.canceled ? null : res.assets?.[0]
    if (a?.uri) await upload({ uri: a.uri, mime: a.mimeType ?? 'image/jpeg' })
  }

  /** Runs one AI-estimate action, shows its error, and always loads the newest state. */
  async function run(what: 'ai' | 'lines' | 'approve' | 'print', title: string, work: () => Promise<void>): Promise<boolean> {
    setBusy(what)
    try {
      await work()
      return true
    } catch (e) {
      Alert.alert(title, e instanceof Error ? e.message : 'Please try again.')
      return false
    } finally {
      await load()
      setBusy(null)
    }
  }

  const sendToAi = (note?: string) => run('ai', 'Not sent', () => chooseEstimateWay(c.id, 'ai', note))
  const saveLines = (lines: EstimateLine[]) => run('lines', 'Not saved', () => saveEstimateLines(c.id, ai?.rev ?? 0, lines))

  function startAi() {
    if (ai?.status === 'own') void sendToAi().then((ok) => { if (ok) setPicked('ai') })
    else setPicked('ai')
  }

  function makeOwn() {
    if (!ai?.status) { setPicked('own'); return }
    Alert.alert('Make it yourself?', 'The AI stops. You enter the amount and upload the estimate.', [
      { text: 'Go back', style: 'cancel' },
      { text: 'Make it myself', onPress: () => void run('ai', 'Not saved', () => chooseEstimateWay(c.id, 'own')).then((ok) => { if (ok) setPicked('own') }) },
    ])
  }

  function askApprove() {
    if (!ai) return
    const total = Number(ai.totals.total ?? 0)
    const go = () => void run('approve', 'Not approved', async () => {
      const r = await approveEstimate(c, ai.rev, total)
      Alert.alert('Estimate approved', r.moved && r.step ? `The PDF is attached and the car is now at step ${r.step}: ${STEP_NAMES[r.step]}.`
        : needOk && !customerOk ? "The PDF is attached. The car moves on by itself after the customer's OK." : 'The PDF is attached and the amount is filled in.')
    })
    Alert.alert('Approve this estimate?', approveText(pt, formatRupees(total), nextLabel, atStep2), [
      { text: 'Go back', style: 'cancel' },
      { text: 'Approve', onPress: go },
    ])
  }

  function askReopen() {
    Alert.alert('Change this estimate?', `It becomes a draft again and needs a new approval.${needOk ? ' The customer already got the old amount: tell them the new one.' : ''}`, [
      { text: 'Go back', style: 'cancel' },
      { text: 'Change it', onPress: () => void run('ai', 'Not changed', () => reopenEstimate(c.id)) },
    ])
  }

  function askAgain() {
    Alert.alert('New photos and video?', `The AI makes this estimate again.${savedAmount ? ` ${formatRupees(savedAmount)} is taken off the car` : ' This draft is dropped'}${atStep2 ? '.' : ' and the car goes back to step 2.'}`, [
      { text: 'Go back', style: 'cancel' },
      { text: 'Make it again', style: 'destructive', onPress: () => void run('ai', 'Not changed', () => makeEstimateAgain(c.id)) },
    ])
  }

  async function markOk(ok: boolean) {
    setBusy('ok')
    try {
      await setCustomerOk(c.id, ok)
      await load()
      if (ok && view === 'done' && atStep2) Alert.alert("Customer's OK saved", nextLabel ? `The car moves to ${nextLabel} by itself.` : 'Saved.')
    } catch (e) {
      Alert.alert('Not saved', e instanceof Error ? e.message : 'Please try again.')
    } finally {
      setBusy(null)
    }
  }

  function confirmOk() {
    Alert.alert("Customer's OK", `Did ${c.customer_name || 'the customer'} approve ${formatRupees(savedAmount)}?`, [
      { text: 'Not yet', style: 'cancel' },
      { text: 'Yes, approved', onPress: () => void markOk(true) },
    ])
  }

  async function moveOn() {
    setBusy('move')
    try {
      const r = await moveStepForward(c.id)
      if (!r.ok) {
        const missing = (r.missing ?? []).map((m) => `• ${m.label}`).join('\n')
        Alert.alert('Cannot move yet', [r.error, missing].filter(Boolean).join('\n\n') || 'Please try again.')
        return
      }
      router.back()
    } catch (e) {
      Alert.alert('Cannot move yet', e instanceof Error ? e.message : 'Please try again.')
    } finally {
      setBusy(null)
    }
  }

  const amountSection = (
    <Section title="Estimate amount" right={savedAmount ? `Saved ${formatRupees(savedAmount)}` : undefined}>
      <TextInput
        value={amountText}
        onChangeText={(t) => { setAmountText(t); setAmountDirty(true) }}
        placeholder="e.g. 38400"
        placeholderTextColor={C.text3}
        keyboardType="decimal-pad"
        style={{ minHeight: 52, borderWidth: 1, borderColor: C.border, borderRadius: 10, paddingHorizontal: 14, fontSize: 20, fontWeight: '700', color: C.ink }}
        accessibilityLabel="Estimate amount in rupees"
      />
      {amountText && !typed ? <Text style={[U.hint, { color: C.late }]}>Type the amount in rupees, numbers only.</Text> : null}
      {typed ? <Text style={U.hint}>{formatRupees(typed)}</Text> : null}
      {c.estimation_at ? (
        <Text style={U.hint}>Last saved {istDate(c.estimation_at)}, {istTime(c.estimation_at)}{c.estimation_by ? ` by ${c.estimation_by}` : ''}</Text>
      ) : null}
      <Button
        kind="primary"
        label={busy === 'amount' ? 'Saving…' : savedAmount ? 'Update amount' : 'Save amount'}
        disabled={busy !== null || !typed || (typed === savedAmount && !amountDirty)}
        onPress={() => void doSaveAmount()}
      />
      {needOk && !savedAmount ? <Text style={U.hint}>Cash car: saving the amount sends it to the customer on WhatsApp.</Text> : null}
    </Section>
  )
  const docSection = (
    <Section title="Estimate document" right={doc ? 'Uploaded' : undefined}>
      {doc ? (
        <View style={{ gap: 6 }}>
          <Text style={U.body} numberOfLines={2}>{doc.isPdf ? '📄 ' : '🖼 '}{doc.fileName || 'Estimate'}</Text>
          {doc.uploadedAt ? <Text style={U.hint}>Uploaded {istDate(doc.uploadedAt)}, {istTime(doc.uploadedAt)}</Text> : null}
          {doc.url ? <Button label="View estimate" onPress={() => void Linking.openURL(doc.url!)} /> : null}
        </View>
      ) : (
        <Text style={U.hint}>Upload the DMS estimate PDF, or photograph the paper estimate. The customer sees it in the customer app.</Text>
      )}
      {/* An approved AI estimate is changed with "Change the estimate", so file and amount always match. */}
      {view === 'done' ? null : (
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <View style={{ flex: 1 }}>
            <Button label={busy === 'doc' ? 'Uploading…' : doc ? 'Replace (PDF)' : 'Upload PDF'} disabled={busy !== null} onPress={() => void pickPdf()} />
          </View>
          <View style={{ flex: 1 }}>
            <Button label="📷 Scan paper" disabled={busy !== null} onPress={() => void scanPaper()} />
          </View>
        </View>
      )}
    </Section>
  )
  const approvalSection = needOk ? (
    <Section title="Customer's OK" right={customerOk ? 'Approved' : 'Waiting'}>
      {customerOk ? (
        <>
          <Text style={[U.body, { color: C.ok, fontWeight: '600' }]}>✓ The customer approved the estimate.</Text>
          <Button label="Undo (customer has not approved)" disabled={busy !== null} onPress={() => void markOk(false)} />
        </>
      ) : (
        <>
          <Text style={U.hint}>Cash car: work starts only after the customer says OK to the amount. Record it here once they approve on WhatsApp, a call or in person.</Text>
          <Button kind="primary" label={busy === 'ok' ? 'Saving…' : 'Customer approved'} disabled={busy !== null || !savedAmount} onPress={confirmOk} />
          {!savedAmount ? <Text style={U.hint}>Save the amount first.</Text> : null}
        </>
      )}
    </Section>
  ) : (
    <Section title="Approval">
      <Text style={U.hint}>
        {pt === 'foc' ? 'FOC car: no customer approval needed.' : 'Insurance car: the insurer approves in step 4 (survey & approval). The customer is told their share there.'}
      </Text>
    </Section>
  )

  return (
    <SafeAreaView style={U.screen} edges={['top']}>
      <TopBar title={`Estimate · ${reg}`} />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView
          contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 24 }}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load() }} />}
          keyboardShouldPersistTaps="handled"
        >
          <View style={[U.card, { gap: 6 }]}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <Text style={{ fontSize: 13, color: C.text3, fontWeight: '600' }}>Step {pos.index} of {pos.total} · {STEP_NAMES[2]}</Text>
              {atStep2 ? <Pill label={clockLabel} tone={clockTone} /> : null}
            </View>
            <Text style={{ fontSize: 24, fontWeight: '800', color: C.ink, letterSpacing: 0.5 }}>{reg}</Text>
            <Text style={U.body}>
              {[c.customer_name, PAYMENT_LABEL[pt ?? ''] ?? 'Payment type not set', c.insurance_company].filter(Boolean).join(' · ')}
            </Text>
            <Text style={U.hint}>{[shortJobCard(c.job_card_no, c.reg_number), c.sa_name ? `SA ${c.sa_name}` : null, clock].filter(Boolean).join(' · ')}</Text>
            {!atStep2 ? (
              <Text style={[U.hint, { color: C.warn, fontWeight: '600' }]}>
                This car is at step {c.step ?? 1}, not step 2. You can still correct the estimate here.
              </Text>
            ) : null}
          </View>

          {view === 'choose' ? <ChooseWay onAi={startAi} onOwn={makeOwn} /> : null}
          {ai && view === 'staff' ? <StaffPanel ai={ai} busy={busy === 'ai'} onSend={(note) => void sendToAi(note)} /> : null}
          {ai && (view === 'collect' || view === 'staff') ? <CollectMedia cardId={c.id} reg={reg} ai={ai} canChange={ai.can_edit} onChanged={load} /> : null}
          {ai && view === 'working' ? <WorkingPanel ai={ai} /> : null}
          {view === 'done' ? (
            <>
              <Section title={needOk && !customerOk ? "Approved. Waiting for the customer's OK" : 'Estimate approved'} right={formatRupees(savedAmount)}>
                <Text style={U.body}>
                  {needOk && !customerOk ? 'The customer got the amount on WhatsApp. Record their OK below; the car then moves on by itself.' : 'The PDF is attached and the amount is filled in.'}
                </Text>
              </Section>
              {needOk ? approvalSection : null}
              {docSection}
            </>
          ) : null}
          {ai && (view === 'draft' || view === 'approved' || view === 'done') ? (
            <LinesPanel ai={ai} editable={view === 'draft' && ai.can_edit} busy={busy !== null} onSave={saveLines} />
          ) : null}
          {ai && (view === 'approved' || view === 'done') && ai.can_approve && Number(c.step ?? 1) <= 4 ? (
            <Button label="Change the estimate" disabled={busy !== null} onPress={askReopen} />
          ) : null}
          {ai && (view === 'draft' || view === 'approved' || view === 'done') && ai.can_approve && c.overall_status === 'active' && Number(c.step ?? 1) >= 2 && Number(c.step ?? 1) <= 4 ? (
            <Button label="📷 New photos: AI makes it again" disabled={busy !== null} onPress={askAgain} />
          ) : null}
          {view === 'form' ? (
            <>
              {ai?.enabled && ai.can_edit && atStep2 && !savedAmount ? <Button label="Let the AI make it from photos and video" disabled={busy !== null} onPress={startAi} /> : null}
              {photosItem ? <CarPhotosSection cardId={c.id} done={photosItem.done} onChanged={load} /> : null}
              {amountSection}
              {docSection}
              {approvalSection}
            </>
          ) : null}
          {Number(c.step ?? 1) >= 2 ? <OtherPapers cardId={c.id} /> : null}
        </ScrollView>

        {ai && (view === 'draft' || view === 'approved') ? (
          <View style={{ backgroundColor: '#fff', borderTopWidth: 1, borderTopColor: C.border, padding: 12, gap: 8 }}>
            <Text style={[U.hint, block ? { color: C.warn, fontWeight: '600' } : null]}>
              {view === 'approved' ? 'Approved, but the PDF is not attached yet.' : block ?? 'Print it, check every line, then approve.'}
            </Text>
            <Button label={busy === 'print' ? 'Making the print…' : view === 'draft' ? '🖨 Print to check' : '🖨 Print'} disabled={busy !== null || !ai.can_edit}
              onPress={() => void run('print', 'Not printed', () => printEstimate(c.id, ai.rev))} />
            <Button kind="primary" label={busy === 'approve' ? 'Making the PDF…' : view === 'approved' ? 'Finish the approval' : `Approve ${formatRupees(ai.totals.total)}`}
              disabled={busy !== null || !!block} onPress={askApprove} />
            {view === 'draft' && ai.can_edit && atStep2 && !savedAmount ? <Button label="Make it myself instead" disabled={busy !== null} onPress={makeOwn} /> : null}
          </View>
        ) : null}
        {ai && (view === 'collect' || view === 'working' || view === 'staff') ? (
          <View style={{ backgroundColor: '#fff', borderTopWidth: 1, borderTopColor: C.border, padding: 12, gap: 8 }}>
            {view === 'collect' ? <Text style={U.hint}>{mediaLeft(ai).length ? `Left: ${mediaLeft(ai).join(' and ')}. The AI then starts by itself.` : 'All sent. The AI starts by itself.'}</Text> : null}
            <Button label="Make it myself instead" disabled={busy !== null || !ai.can_edit} onPress={makeOwn} />
          </View>
        ) : null}
        {atStep2 && (view === 'form' || view === 'done') ? (
          <View style={{ backgroundColor: '#fff', borderTopWidth: 1, borderTopColor: C.border, padding: 12, gap: 8 }}>
            <Text style={[U.hint, gateLeft.length || left.length ? null : { color: C.ok, fontWeight: '600' }]} numberOfLines={3}>
              {left.length ? `Left: ${left.join(', ')}` : 'Everything is done. You can move the car on.'}
            </Text>
            {next ? (
              <Button
                kind="primary"
                label={busy === 'move' ? 'Moving…' : `Move to step ${next}: ${STEP_NAMES[next]}`}
                disabled={busy !== null || gateLeft.length > 0}
                onPress={() => void moveOn()}
              />
            ) : null}
          </View>
        ) : null}
      </KeyboardAvoidingView>
    </SafeAreaView>
  )
}
