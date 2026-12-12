/**
 * Repair Tracker step 1 in the app: receive the car (mockup-reference/AppReceive.dc.html).
 * Photos, claim form, job card no., RC / licence / policy, customer group, payment type and
 * promised date, then "Move to Step 2". The database checks the gate and permissions.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { router, useLocalSearchParams } from 'expo-router'
import * as ImagePicker from 'expo-image-picker'
import DatePickerField from '../../components/common/DatePickerField'
import {
  getMinReceivePhotos,
  getStepChecklist,
  getStepTiming,
  isStepsNotInstalled,
  listIntakePhotoNames,
  loadReceiveCard,
  moveStepForward,
  savePaymentTypeAndGroup,
  saveJobCardNo,
  setPromisedDelivery,
  uploadIntakePhoto,
  uploadReceiveDocument,
  type ChecklistItem,
  type ReceiveCard,
  type StepTiming,
} from '../../lib/api/bodyshopSteps'
import {
  INTAKE_SLOTS,
  STEP_NAMES,
  formatWorkingMinutes,
  intakeSlotsDone,
  isJobCardNoOk,
  leftSummary,
  maskPhone,
  nextStep,
  type CustomerGroup,
  type PaymentType,
} from '../../lib/bodyshopSteps/appSteps'

const C = {
  ink: '#111827', text2: '#374151', text3: '#4B5563', border: '#E2E5EA', divider: '#EEF0F3', bg: '#F4F5F7',
  primary: '#1D4ED8', ok: '#1E6B3A', okBg: '#E3F2E8', warn: '#6B3A00', warnBg: '#FFF1D6', late: '#B42318', lateBg: '#FDECEA',
}

type DocKey = 'doc_claim_form' | 'doc_rc' | 'doc_dl' | 'doc_insurance'

async function takePhoto(): Promise<{ uri: string; mime: string } | null> {
  const perm = await ImagePicker.requestCameraPermissionsAsync()
  if (!perm.granted) {
    Alert.alert('Camera', 'Allow camera access to take the photos.')
    return null
  }
  const r = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.8, exif: false })
  if (r.canceled || !r.assets?.[0]?.uri) return null
  return { uri: r.assets[0].uri, mime: r.assets[0].mimeType ?? 'image/jpeg' }
}

function spacedReg(reg: string | null): string {
  const r = String(reg ?? '').toUpperCase().replace(/\s+/g, '')
  const m = /^([A-Z]{2})(\d{1,2})([A-Z]{0,3})(\d{1,4})$/.exec(r)
  return m ? [m[1] + m[2], m[3], m[4]].filter(Boolean).join(' ') : r || '—'
}

function istDateOnly(iso: string | null): string {
  if (!iso) return ''
  return new Date(new Date(iso).getTime() + 330 * 60_000).toISOString().slice(0, 10)
}

export default function ReceiveCarScreen() {
  const params = useLocalSearchParams<{ id?: string }>()
  const cardId = Number(params.id)
  const [card, setCard] = useState<ReceiveCard | null>(null)
  const [items, setItems] = useState<ChecklistItem[]>([])
  const [timing, setTiming] = useState<StepTiming | null>(null)
  const [photoNames, setPhotoNames] = useState<string[]>([])
  const [minPhotos, setMinPhotos] = useState(8)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notInstalled, setNotInstalled] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [jc, setJc] = useState('')
  const [promisedReason, setPromisedReason] = useState('')
  const [pendingDate, setPendingDate] = useState<string | null>(null)

  const load = useCallback(async () => {
    if (!Number.isFinite(cardId) || cardId <= 0) {
      setError('Open this screen from a repair card.')
      setLoading(false)
      return
    }
    try {
      const k = await loadReceiveCard(cardId)
      const [list, t, names, min] = await Promise.all([
        getStepChecklist(cardId, 1), getStepTiming(cardId), listIntakePhotoNames(k), getMinReceivePhotos(),
      ])
      setCard(k)
      setJc((prev) => prev || k.job_card_no || '')
      setItems(list)
      setTiming(t)
      setPhotoNames(names)
      setMinPhotos(min)
      setError(null)
    } catch (e) {
      if (isStepsNotInstalled(e)) setNotInstalled(true)
      else setError(e instanceof Error ? e.message : 'Could not load the car.')
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [cardId])

  useEffect(() => {
    void load()
  }, [load])

  const slotsDone = useMemo(() => intakeSlotsDone(photoNames), [photoNames])
  const photoCount = photoNames.length
  const missing = items.filter((i) => !i.done)
  const isInsurance = card?.payment_type === 'insurance' || card?.payment_type == null
  const next = card ? nextStep(1, card.payment_type) : 2
  const atStep1 = (card?.step ?? 1) === 1

  async function run(key: string, fn: () => Promise<void>) {
    setBusy(key)
    try {
      await fn()
      await load()
    } catch (e) {
      Alert.alert('Could not save', e instanceof Error ? e.message : 'Please try again.')
    } finally {
      setBusy(null)
    }
  }

  const shootSlot = (slotId: string) => {
    if (!card) return
    void (async () => {
      const photo = await takePhoto()
      if (photo) await run(`slot-${slotId}`, () => uploadIntakePhoto(card, slotId, photo))
    })()
  }

  const scanDoc = (key: DocKey) => {
    if (!card) return
    void (async () => {
      const photo = await takePhoto()
      if (photo) await run(key, () => uploadReceiveDocument(card, key, photo))
    })()
  }

  const setType = (pt: PaymentType) => card && run('pt', () => savePaymentTypeAndGroup(card.id, pt, pt === 'insurance' ? card.customer_group : card.customer_group ?? 'individual'))
  const setGroup = (g: CustomerGroup) => card && run('cg', () => savePaymentTypeAndGroup(card.id, card.payment_type, g))

  const savePromised = (date: string, reason?: string) => {
    if (!card) return
    void run('promised', async () => {
      const r = await setPromisedDelivery(card.id, `${date}T19:00:00+05:30`, reason)
      if (!r.ok) throw new Error(r.error ?? 'Could not save the date.')
      setPendingDate(null)
      setPromisedReason('')
    })
  }

  const moveOn = () => {
    if (!card) return
    setBusy('move')
    moveStepForward(card.id)
      .then((r) => {
        if (!r.ok) {
          Alert.alert('Not yet', r.error ?? leftSummary(r.missing ?? []))
          return load()
        }
        Alert.alert('Done', `Moved to step ${next}: ${STEP_NAMES[next ?? 2]}. The customer gets the “car received” WhatsApp.`)
        router.back()
      })
      .catch((e: unknown) => Alert.alert('Could not move the car', e instanceof Error ? e.message : 'Please try again.'))
      .finally(() => setBusy(null))
  }

  if (loading) {
    return <SafeAreaView style={S.center}><ActivityIndicator color={C.primary} /></SafeAreaView>
  }
  if (notInstalled || error || !card) {
    return (
      <SafeAreaView style={S.screen}>
        <TopBar title="Receive the car" />
        <View style={S.pad}>
          <Text style={S.text}>
            {notInstalled ? 'The 9-step update is not installed on the server yet. Use the Bodyshop Repair screen for now.' : error ?? 'Car not found.'}
          </Text>
        </View>
      </SafeAreaView>
    )
  }

  const tone = timing?.status === 'overdue' ? 'late' : timing?.status === 'due_soon' ? 'warn' : 'ok'
  const jcOk = isJobCardNoOk(jc)
  const jcDirty = jc.trim().toUpperCase() !== String(card.job_card_no ?? '').trim().toUpperCase()

  return (
    <SafeAreaView style={S.screen} edges={['top', 'bottom']}>
      <TopBar title="Receive the car" />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView
          contentContainerStyle={S.scroll}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load() }} />}
          keyboardShouldPersistTaps="handled"
        >
          <View style={S.headRow}>
            <Text style={S.eyebrow}>Step 1 of 9 · Receive the car</Text>
            {timing && (
              <View style={[S.pill, tone === 'late' ? S.pillLate : tone === 'warn' ? S.pillWarn : S.pillOk]}>
                <Text style={[S.pillText, { color: tone === 'late' ? C.late : tone === 'warn' ? C.warn : C.ok }]}>
                  {formatWorkingMinutes(timing.used_minutes, timing.day_minutes)} of {formatWorkingMinutes(timing.limit_minutes, timing.day_minutes)}
                </Text>
              </View>
            )}
          </View>
          <Text style={S.reg}>{spacedReg(card.reg_number)}</Text>
          <Text style={S.sub}>{[card.customer_name, maskPhone(card.customer_phone)].filter(Boolean).join(' · ')}</Text>
          {!atStep1 && (
            <View style={S.note}><Text style={S.text}>This car is at step {card.step}: {STEP_NAMES[card.step ?? 1]}. You can still fill in what is missing here.</Text></View>
          )}

          <Section title="Car photos" right={`${photoCount} of ${minPhotos}`} done={photoCount >= minPhotos}>
            {!card.job_card_no && <Text style={S.hint}>Enter the job card no. below first; photos are saved against it.</Text>}
            <View style={S.slots}>
              {INTAKE_SLOTS.map((s) => {
                const done = slotsDone.has(s.id)
                const working = busy === `slot-${s.id}`
                return (
                  <TouchableOpacity
                    key={s.id}
                    style={[S.slot, done && S.slotDone]}
                    onPress={() => shootSlot(s.id)}
                    disabled={!!busy || !card.job_card_no}
                    accessibilityRole="button"
                    accessibilityLabel={`${s.label} photo${done ? ', taken' : ''}`}
                  >
                    {working ? <ActivityIndicator color={C.primary} /> : (
                      <Text style={[S.slotText, done && { color: C.ok, fontWeight: '700' }]}>{done ? `✓ ${s.label}` : `+ ${s.label}`}</Text>
                    )}
                  </TouchableOpacity>
                )
              })}
            </View>
            {photoCount > slotsDone.size && <Text style={S.hint}>{photoCount - slotsDone.size} more photo(s) saved from the web.</Text>}
          </Section>

          {isInsurance && (
            <Row label="Claim form" hint="Signed by the customer">
              {card.doc_claim_form ? <Text style={S.okText}>✓ Scanned</Text> : (
                <SmallButton label={busy === 'doc_claim_form' ? 'Saving…' : 'Scan'} onPress={() => scanDoc('doc_claim_form')} disabled={!!busy} />
              )}
            </Row>
          )}

          <Section title="Job card no." done={isJobCardNoOk(card.job_card_no)}>
            <View style={S.inline}>
              <TextInput
                value={jc}
                onChangeText={setJc}
                autoCapitalize="characters"
                autoCorrect={false}
                placeholder="JC-MBTPLT-JP1-2627-001234"
                style={[S.input, jc && !jcOk ? { borderColor: C.late } : null]}
                accessibilityLabel="Job card number"
              />
              <SmallButton label={busy === 'jc' ? 'Saving…' : 'Save'} primary onPress={() => void run('jc', () => saveJobCardNo(card.id, jc))} disabled={!!busy || !jc.trim() || !jcDirty} />
            </View>
            {jc.trim() !== '' && !jcOk && <Text style={S.lateText}>Looks wrong. It should look like JC-MBTPLT-JP1-2627-001234.</Text>}
          </Section>

          <Section title="RC, licence, policy" right="Needed by step 4">
            <View style={S.inline}>
              {([['doc_rc', 'RC'], ['doc_dl', 'Licence'], ['doc_insurance', 'Policy']] as const).map(([k, label]) => (
                card[k] ? <Text key={k} style={[S.okText, { marginRight: 12 }]}>✓ {label}</Text> : (
                  <SmallButton key={k} label={busy === k ? 'Saving…' : `Scan ${label}`} onPress={() => scanDoc(k)} disabled={!!busy} />
                )
              ))}
            </View>
          </Section>

          <Section title="Customer group" done={!!card.customer_group}>
            <View style={S.inline}>
              {(['individual', 'firm'] as const).map((g) => (
                <Choice key={g} label={g === 'individual' ? 'Individual' : 'Firm'} selected={card.customer_group === g} onPress={() => void setGroup(g)} disabled={!!busy} />
              ))}
            </View>
          </Section>

          <Section title="Payment type" done={!!card.payment_type}>
            <View style={S.inline}>
              {(['insurance', 'cash', 'foc'] as const).map((pt) => (
                <Choice key={pt} label={pt === 'foc' ? 'FOC' : pt === 'cash' ? 'Cash' : 'Insurance'} selected={card.payment_type === pt} onPress={() => void setType(pt)} disabled={!!busy} />
              ))}
            </View>
            {card.payment_type && card.payment_type !== 'insurance' && <Text style={S.hint}>Cash and FOC jobs skip the insurance steps (3, 4, 6 and 8).</Text>}
          </Section>

          <Section title="Promised delivery" done={!!card.promised_delivery_at}>
            <DatePickerField
              value={pendingDate ?? istDateOnly(card.promised_delivery_at)}
              placeholder="Choose the date"
              onChange={(d) => {
                if (!d) return
                if (card.promised_delivery_at) setPendingDate(d)
                else savePromised(d)
              }}
            />
            {pendingDate && (
              <View style={{ gap: 8, marginTop: 8 }}>
                <TextInput value={promisedReason} onChangeText={setPromisedReason} placeholder="Why is the date changing?" style={S.input} accessibilityLabel="Reason for the new date" />
                <View style={S.inline}>
                  <SmallButton label="Cancel" onPress={() => { setPendingDate(null); setPromisedReason('') }} disabled={!!busy} />
                  <SmallButton label={busy === 'promised' ? 'Saving…' : 'Save new date'} primary onPress={() => savePromised(pendingDate, promisedReason)} disabled={!!busy || promisedReason.trim().length < 3} />
                </View>
                <Text style={S.hint}>The customer gets a WhatsApp with the new date.</Text>
              </View>
            )}
          </Section>

          <View style={S.note}>
            <Text style={S.text}>When you finish this step, the customer gets a “car received” WhatsApp with your name and number.</Text>
          </View>
        </ScrollView>

        <View style={S.footer}>
          <Text style={[S.left, missing.length ? null : { color: C.ok }]}>
            {leftSummary(missing, Math.max(0, minPhotos - photoCount))}
          </Text>
          {atStep1 && (
            <TouchableOpacity
              style={[S.moveBtn, (missing.length > 0 || !!busy) && S.moveBtnOff]}
              onPress={moveOn}
              disabled={missing.length > 0 || !!busy}
              accessibilityRole="button"
            >
              {busy === 'move' ? <ActivityIndicator color="#fff" /> : (
                <Text style={[S.moveText, (missing.length > 0 || !!busy) && { color: C.text3 }]}>Move to Step {next} · {STEP_NAMES[next ?? 2]} →</Text>
              )}
            </TouchableOpacity>
          )}
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  )
}

function TopBar({ title }: { title: string }) {
  return (
    <View style={S.top}>
      <TouchableOpacity onPress={() => router.back()} style={S.back} accessibilityRole="button" accessibilityLabel="Back">
        <Text style={{ fontSize: 22, color: C.ink }}>‹</Text>
      </TouchableOpacity>
      <Text style={S.topTitle}>{title}</Text>
    </View>
  )
}

function Section({ title, right, done, children }: { title: string; right?: string; done?: boolean; children: React.ReactNode }) {
  return (
    <View style={S.card}>
      <View style={S.cardHead}>
        <Text style={S.cardTitle}>{done ? '✓ ' : ''}{title}</Text>
        {right ? <Text style={[S.hint, done ? { color: C.ok, fontWeight: '600' } : null]}>{right}</Text> : null}
      </View>
      {children}
    </View>
  )
}

function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <View style={[S.card, S.rowCard]}>
      <View style={{ flex: 1 }}>
        <Text style={S.cardTitle}>{label}</Text>
        {hint ? <Text style={S.hint}>{hint}</Text> : null}
      </View>
      {children}
    </View>
  )
}

function SmallButton({ label, onPress, disabled, primary }: { label: string; onPress: () => void; disabled?: boolean; primary?: boolean }) {
  return (
    <TouchableOpacity
      onPress={onPress}
      disabled={disabled}
      style={[S.btn, primary && S.btnPrimary, disabled && S.btnOff]}
      accessibilityRole="button"
    >
      <Text style={[S.btnText, primary && { color: '#fff' }, disabled && { color: C.text3 }]}>{label}</Text>
    </TouchableOpacity>
  )
}

function Choice({ label, selected, onPress, disabled }: { label: string; selected: boolean; onPress: () => void; disabled?: boolean }) {
  return (
    <TouchableOpacity
      onPress={onPress}
      disabled={disabled}
      style={[S.choice, selected && S.choiceOn]}
      accessibilityRole="radio"
      accessibilityState={{ selected, disabled }}
    >
      <Text style={[S.choiceText, selected && { color: '#fff', fontWeight: '700' }]}>{label}</Text>
    </TouchableOpacity>
  )
}

const S = StyleSheet.create({
  screen: { flex: 1, backgroundColor: C.bg },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: C.bg },
  pad: { padding: 16 },
  top: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 10, backgroundColor: '#fff', borderBottomWidth: 1, borderBottomColor: C.border },
  back: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  topTitle: { fontSize: 18, fontWeight: '700', color: C.ink },
  scroll: { padding: 16, gap: 12, paddingBottom: 32 },
  headRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  eyebrow: { fontSize: 13, color: C.text3, fontWeight: '600' },
  pill: { borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
  pillOk: { backgroundColor: C.okBg },
  pillWarn: { backgroundColor: C.warnBg },
  pillLate: { backgroundColor: C.lateBg },
  pillText: { fontSize: 13, fontWeight: '700' },
  reg: { fontSize: 26, fontWeight: '800', color: C.ink, letterSpacing: 0.5 },
  sub: { fontSize: 15, color: C.text2, marginTop: -6 },
  card: { backgroundColor: '#fff', borderRadius: 12, borderWidth: 1, borderColor: C.border, padding: 14, gap: 10 },
  rowCard: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  cardHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 },
  cardTitle: { fontSize: 16, fontWeight: '700', color: C.ink },
  hint: { fontSize: 13, color: C.text3 },
  text: { fontSize: 14, color: C.text2, lineHeight: 20 },
  okText: { fontSize: 15, color: C.ok, fontWeight: '700' },
  lateText: { fontSize: 13, color: C.late, fontWeight: '600' },
  slots: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  slot: { width: '48%', minHeight: 52, borderRadius: 10, borderWidth: 1, borderStyle: 'dashed', borderColor: '#9CA3AF', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 8 },
  slotDone: { borderStyle: 'solid', borderColor: '#A7D3B5', backgroundColor: C.okBg },
  slotText: { fontSize: 15, color: C.text2 },
  inline: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
  input: { flexGrow: 1, flexBasis: 180, minHeight: 48, borderWidth: 1, borderColor: '#C9CED6', borderRadius: 10, paddingHorizontal: 12, fontSize: 16, color: C.ink, backgroundColor: '#fff' },
  btn: { minHeight: 44, paddingHorizontal: 14, borderRadius: 10, borderWidth: 1, borderColor: '#C9CED6', alignItems: 'center', justifyContent: 'center', backgroundColor: '#fff' },
  btnPrimary: { backgroundColor: C.primary, borderColor: C.primary },
  btnOff: { backgroundColor: '#E5E7EB', borderColor: '#E5E7EB' },
  btnText: { fontSize: 15, fontWeight: '600', color: C.ink },
  choice: { minHeight: 44, paddingHorizontal: 18, borderRadius: 999, borderWidth: 1, borderColor: '#C9CED6', alignItems: 'center', justifyContent: 'center', backgroundColor: '#fff' },
  choiceOn: { backgroundColor: C.primary, borderColor: C.primary },
  choiceText: { fontSize: 15, color: C.ink },
  note: { backgroundColor: '#E8EEFC', borderRadius: 10, padding: 12 },
  footer: { borderTopWidth: 1, borderTopColor: C.border, backgroundColor: '#fff', padding: 12, gap: 8 },
  left: { fontSize: 14, color: C.warn, fontWeight: '600' },
  moveBtn: { minHeight: 52, borderRadius: 12, backgroundColor: C.primary, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12 },
  moveBtnOff: { backgroundColor: '#D5D9E0' },
  moveText: { fontSize: 16, fontWeight: '700', color: '#fff' },
})
