/**
 * Repair Tracker step 1 in the app: receive the car with the claim details (DBL-0392, DBL-0395). Five parts: Car, Accident, Driver,
 * Odometer, Finish (cash and FOC cars: without Accident, Driver and the claim form). Answers save by themselves; the
 * database says what is left, and "Move to Step 2" opens only when nothing is. The web has the same form on one page.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, Alert, KeyboardAvoidingView, Platform, RefreshControl, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router'
import * as FileSystem from 'expo-file-system/legacy'
import DatePickerField from '../../components/common/DatePickerField'
import { VoiceNoteRecorder } from '../../components/driver/VoiceNotes'
import { Choices, FieldInput, Label, PaperRow, PickOne, S as I, type PaperState } from '../../components/bodyshopTracker/receive/ReceiveInputs'
import { Button, C, Pill, U } from '../../components/bodyshopTracker/ui'
import { getClaimIntimation } from '../../lib/api/bodyshopClaimIntimation'
import { listInsurers } from '../../lib/api/bodyshopInsurance'
import { fetchCarDetails, getReceive, printReceiveForm, readPaper, saveReceive, voiceToText } from '../../lib/api/bodyshopReceive'
import {
  approvePaper, getStepTiming, listPaperFiles, loadReceiveCard, moveStepForward, saveJobCardNo, savePaymentTypeAndGroup, setPromisedDelivery, uploadReceiveDocument,
  type ReceiveCard, type StepTiming,
} from '../../lib/api/bodyshopSteps'
import { STEP_NAMES, formatWorkingMinutes, isJobCardNoOk, maskPhone, nextStep, type CustomerGroup, type PaymentType } from '../../lib/bodyshopSteps/appSteps'
import {
  ACCIDENT_FIELDS, answerPatch, CAR_DOCS, cleanAnswer, CUSTOMER_FIELDS, DRIVER_FIELDS, FORM_FIELDS, isReadPaper, leftBeforePrint, leftOf, listShort, makeSaver,
  ODOMETER_FIELDS, OTHER_DOCS, paperAnswers, RC_FIELDS, RECEIVE_PARTS, showDate, shownDocs, shownFields,
  type ReceiveDetails, type ReceiveDoc, type ReceiveField, type ReceiveInfo, type ReceivePart, type SaverState,
} from '../../lib/bodyshopSteps/receiveCar'
import { paperStatus, type PaperFile } from '../../lib/bodyshopSteps/receivePapers'
import { formatRegNumber } from '../../lib/bodyshopSteps/trackerApp'
import { openOrSharePdf } from '../../lib/openOrSharePdf'
import { chooseFile, takePhoto, type Paper } from '../../lib/pickPaper'

const text = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : String(v))
const istDateOnly = (iso: string | null) => (iso ? new Date(new Date(iso).getTime() + 330 * 60_000).toISOString().slice(0, 10) : '')
const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Please try again.')

export default function ReceiveCarScreen() {
  const cardId = Number(useLocalSearchParams<{ id?: string }>().id)
  const [card, setCard] = useState<ReceiveCard | null>(null)
  const [files, setFiles] = useState<PaperFile[]>([])
  const [info, setInfo] = useState<ReceiveInfo | null>(null)
  const [answers, setAnswers] = useState<ReceiveDetails>({})
  const [timing, setTiming] = useState<StepTiming | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [saver, setSaver] = useState<SaverState>({ saving: false, error: null })
  const [part, setPart] = useState<ReceivePart>('car')
  const [recording, setRecording] = useState(false)
  const [read, setRead] = useState<Record<string, PaperState>>({})
  const latest = useRef({ answers, info })
  useEffect(() => { latest.current = { answers, info } }, [answers, info])
  const scroll = useRef<ScrollView>(null)

  const save = useMemo(() => makeSaver({
    send: (details) => saveReceive(cardId, { details }),
    onSaved: (r, waiting) => { setInfo(r); setAnswers({ ...r.details, ...waiting }) },
    onState: setSaver,
  }), [cardId])
  useEffect(() => () => { void save.flush() }, [save])

  const load = useCallback(async () => {
    if (!Number.isFinite(cardId) || cardId <= 0) { setError('Open this screen from a repair card.'); return }
    try {
      const [k, f, r, t] = await Promise.all([loadReceiveCard(cardId), listPaperFiles(cardId), getReceive(cardId), getStepTiming(cardId).catch(() => null)])
      setCard(k)
      setFiles(f)
      setInfo(r)
      setAnswers({ ...r.details, ...save.waiting() })
      setTiming(t)
      setError(null)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setRefreshing(false)
    }
  }, [cardId, save])
  useFocusEffect(useCallback(() => { void load() }, [load]))

  if (!card || !info) {
    return (
      <SafeAreaView style={U.screen}>
        <Top onBack={() => router.back()} />
        <View style={U.center}>
          {error ? <><Text style={[U.body, { textAlign: 'center' }]}>{error}</Text><Button label="Try again" onPress={() => void load()} /></> : <ActivityIndicator size="large" color={C.primary} />}
        </View>
      </SafeAreaView>
    )
  }

  const insurance = card.payment_type !== 'cash' && card.payment_type !== 'foc'
  const parts = RECEIVE_PARTS.filter((x) => insurance || !x.insuranceOnly)
  const at = Math.max(0, parts.findIndex((x) => x.id === part))
  const here = parts[at].id
  const left = info.left
  const isLeft = new Set(left.map((l) => l.key))
  const beforePrint = leftBeforePrint(left)
  const active = card.overall_status === 'active'
  const atStep1 = (card.step ?? 1) === 1
  const next = nextStep(1, card.payment_type)
  const off = !!busy || !active

  /** One action: what is typed is saved first, then the car is read again. */
  const run = async (key: string, fn: () => Promise<unknown>, title = 'Not saved') => {
    setBusy(key)
    try {
      if (!(await save.flush())) throw new Error('The last change is not saved yet. Check the internet and try again.')
      await fn()
      await load()
      return true
    } catch (e) {
      Alert.alert(title, errorText(e))
      return false
    } finally {
      setBusy(null)
    }
  }
  const fill = (patch: ReceiveDetails) => {
    if (!Object.keys(patch).length) return
    setAnswers((a) => ({ ...a, ...patch }))
    save.edit(patch)
  }
  /** The details on a licence or PAN card photo go into the form; the advisor may go on meanwhile. */
  const readPhoto = async (key: string) => {
    setRead((x) => ({ ...x, [key]: 'reading' }))
    let result: PaperState
    try {
      const found = await readPaper(card.id, key)
      result = paperAnswers(key, found, latest.current.answers, text(latest.current.info?.rc.owner_name))
      fill(result.fill)
    } catch (e) {
      result = { error: errorText(e) }
    }
    setRead((x) => ({ ...x, [key]: result }))
  }
  const change = (f: ReceiveField, raw: string | string[]) => {
    fill(answerPatch(f, typeof raw === 'string' ? cleanAnswer(f, raw) : raw, answers))
  }
  const go = (id: ReceivePart) => {
    void save.flush()
    setPart(id)
    scroll.current?.scrollTo({ y: 0, animated: false })
  }
  const leave = () => {
    void save.flush().then((ok) => {
      if (ok) return router.back()
      Alert.alert('Not saved', 'The last change could not be saved. Check the internet.', [
        { text: 'Stay', style: 'cancel' },
        { text: 'Leave without it', style: 'destructive', onPress: () => router.back() },
      ])
    })
  }
  const canRead = (key: string) => isReadPaper(key, insurance, card.customer_group === 'firm')
  const paper = (key: string, pick: () => Promise<Paper | null>) => {
    void pick().then(async (p) => {
      if (p && await run(key, () => uploadReceiveDocument(card, key, p), 'Not uploaded') && canRead(key)) await readPhoto(key)
    }).catch((e: unknown) => Alert.alert('Not uploaded', errorText(e)))
  }
  const heard = async (uri: string) => {
    setBusy('voice')
    try {
      const base64 = await FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64 })
      change(ACCIDENT_FIELDS[0], await voiceToText(base64, uri.toLowerCase().endsWith('.mp4'), answers))
    } catch (e) {
      Alert.alert('Not written', `${errorText(e)} You can also type.`)
    } finally {
      setBusy(null)
    }
  }
  const moveOn = async () => {
    setBusy('move')
    try {
      if (!(await save.flush())) throw new Error('The last change is not saved yet.')
      const r = await moveStepForward(card.id)
      if (!r.ok) {
        Alert.alert('Not yet', [r.error, ...(r.missing ?? []).map((m) => `• ${m.label}`)].filter(Boolean).join('\n') || 'Please try again.')
        await load()
        return
      }
      Alert.alert('Done', `Moved to step ${next}: ${STEP_NAMES[next ?? 2]}. The customer gets the “car received” WhatsApp.`)
      router.back()
    } catch (e) {
      Alert.alert('Could not move the car', errorText(e))
    } finally {
      setBusy(null)
    }
  }

  const fields = (list: ReceiveField[]) => shownFields(list, answers).map((f) => (
    <FieldInput key={f.key} field={f} value={answers[f.key]} left={isLeft.has(f.key)} seen={answers[f.key] === info.details[f.key]} onChange={(v) => change(f, v)} onLeave={() => void save.flush()}
      below={f.key !== 'cause_of_loss' ? undefined : busy === 'voice'
        ? <Text style={U.hint}>Writing it in English…</Text>
        : <View><Text style={U.hint}>Speak in Hindi or English. It is written here in English.</Text><VoiceNoteRecorder disabled={off} onRecordingChange={setRecording} onRecorded={heard} /></View>} />
  ))
  const papers = (list: ReceiveDoc[]) => shownDocs(list, insurance, card.customer_group === 'firm', answers).map((d) => (
    <PaperRow key={d.key} doc={d} status={paperStatus(card, files, d.key)} busy={busy === d.key} disabled={off}
      onPhoto={() => paper(d.key, takePhoto)} onFile={() => paper(d.key, chooseFile)} onApprove={() => void run(d.key, () => approvePaper(card.id, d.key), 'Not approved')}
      read={read[d.key]} onRead={canRead(d.key) ? () => void readPhoto(d.key) : undefined}
      onUse={(patch) => { fill(patch); setRead((x) => { const s = x[d.key]; return s && s !== 'reading' && 'differ' in s ? { ...x, [d.key]: { ...s, differ: {}, text: 'Changed to what the photo says.' } } : x }) }} />
  ))
  const otherThere = shownDocs(OTHER_DOCS, insurance, card.customer_group === 'firm', answers).filter((d) => !CAR_DOCS.includes(d) && ['checked', 'waiting'].includes(paperStatus(card, files, d.key).kind))
  const tone = timing?.status === 'overdue' ? 'late' : timing?.status === 'due_soon' ? 'warn' : 'ok'

  return (
    <SafeAreaView style={U.screen} edges={['top', 'bottom']}>
      <Top onBack={leave} right={saver.saving ? 'Saving…' : saver.error ? 'Not saved' : 'Saved'} bad={!!saver.error} />
      <View style={S.tabs} accessibilityRole="tablist">
        {parts.map((x, i) => {
          const n = leftOf(left, x.id).length
          const on = x.id === here
          return (
            <TouchableOpacity key={x.id} style={[S.tab, on && S.tabOn]} onPress={() => go(x.id)} disabled={recording} accessibilityRole="tab" accessibilityState={{ selected: on }}
              accessibilityLabel={`${i + 1} ${x.name}, ${n ? `${n} left` : 'done'}`}>
              <Text style={[S.tabName, on && { color: C.primary }]} numberOfLines={1}>{x.name}</Text>
              <Text style={[S.tabLeft, { color: n ? C.warn : C.ok }]}>{n ? `${n} left` : '✓'}</Text>
            </TouchableOpacity>
          )
        })}
      </View>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView ref={scroll} contentContainerStyle={S.scroll} keyboardShouldPersistTaps="handled"
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void save.flush().then(load) }} />}>
          {saver.error ? (
            <View style={[S.note, { backgroundColor: C.lateBg }]}>
              <Text style={[U.body, { color: C.late }]}>Not saved: {saver.error}</Text>
              <Button label="Save again" onPress={() => void save.flush()} />
            </View>
          ) : null}
          {!atStep1 ? <View style={S.note}><Text style={U.body}>This car is at step {card.step}: {STEP_NAMES[card.step ?? 1]}. You can still correct the details here.</Text></View> : null}

          {here === 'car' ? (
            <>
              <View style={U.card}>
                <View style={U.cardHead}>
                  <Text style={S.reg}>{formatRegNumber(card.reg_number)}</Text>
                  {timing && atStep1 ? <Pill tone={tone} label={`${formatWorkingMinutes(timing.used_minutes, timing.day_minutes)} of ${formatWorkingMinutes(timing.limit_minutes, timing.day_minutes)}`} /> : null}
                </View>
                <Text style={U.hint}>{[card.customer_name, maskPhone(card.customer_phone), card.branch, card.sa_name ? `Advisor ${card.sa_name}` : null].filter(Boolean).join(' · ')}</Text>
                <Button kind={info.rc_fetched_at ? 'plain' : 'primary'} disabled={off || !card.reg_number} label={busy === 'fetch' ? 'Fetching…' : info.rc_fetched_at ? 'Fetch again' : 'Fetch details'}
                  onPress={() => void run('fetch', () => fetchCarDetails(card.id, card.reg_number ?? '', info.policy, !!info.rc_fetched_at), 'Could not fetch')} />
                <CarDetails key={JSON.stringify([info.rc, info.policy])} info={info} insurance={insurance} disabled={off} saving={busy === 'correct'}
                  onSave={(rc, policy) => void run('correct', () => saveReceive(card.id, { rc: { data: rc }, policy }))} />
              </View>
              <View style={U.card}>
                <JobCard value={card.job_card_no ?? ''} disabled={off} saving={busy === 'jc'} onSave={(v) => void run('jc', () => saveJobCardNo(card.id, v))} />
                <Choices label="Who pays?" value={card.payment_type ?? ''} disabled={off} options={[{ value: 'insurance', label: 'Insurance' }, { value: 'cash', label: 'Cash' }, { value: 'foc', label: 'FOC' }]}
                  onPick={(v) => void run('pay', () => savePaymentTypeAndGroup(card.id, v as PaymentType, card.customer_group))} />
                <Choices label="Customer" value={card.customer_group ?? ''} disabled={off} options={[{ value: 'individual', label: 'Individual' }, { value: 'firm', label: 'Firm' }]}
                  onPick={(v) => void run('group', () => savePaymentTypeAndGroup(card.id, card.payment_type, v as CustomerGroup))} />
              </View>
              <View style={U.card}>
                <Text style={U.cardTitle}>Papers</Text>
                {papers(CAR_DOCS)}
                <Text style={U.hint}>Papers without * can also be added in Step 2. Aadhaar and PAN are needed before the car goes to the floor.{otherThere.length ? ` Other papers received: ${otherThere.map((d) => d.label).join(', ')}.` : ''}</Text>
              </View>
              <View style={U.card}>
                <Text style={U.cardTitle}>Ask the customer</Text>
                {fields(CUSTOMER_FIELDS)}
                {insurance ? (
                  <Choices label="Policy type" value={info.policy.type ?? ''} disabled={off} options={[{ value: 'TMI', label: 'TMI (Tata Motors Insurance)' }, { value: 'Non-TMI', label: 'Non-TMI' }]}
                    onPick={(v) => void run('ptype', () => saveReceive(card.id, { policy: { type: v } }))} />
                ) : null}
              </View>
            </>
          ) : null}

          {here === 'accident' ? <View style={U.card}>{fields(ACCIDENT_FIELDS)}</View> : null}

          {here === 'driver' ? (
            <>
              <View style={U.card}>{fields(DRIVER_FIELDS)}</View>
              <View style={U.card}><Text style={U.cardTitle}>For the insurance company&apos;s form</Text>{fields(FORM_FIELDS)}</View>
            </>
          ) : null}

          {here === 'odometer' ? (
            <View style={U.card}>{fields(ODOMETER_FIELDS)}<Text style={U.hint}>Car photos, towing bill and other papers are asked in Step 2.</Text></View>
          ) : null}

          {here === 'finish' ? (
            <>
              {insurance ? (
                <View style={U.card}>
                  <Text style={U.cardTitle}>Claim form</Text>
                  <Text style={U.body}>1. Print {info.policy.company ? `the ${info.policy.company} form` : "the insurance company's form"}, filled.</Text>
                  <Button kind="primary" disabled={off || beforePrint.length > 0} label={busy === 'print' ? 'Making the form…' : info.pdf_at ? 'Print or share again' : 'Print or share the form'}
                    onPress={() => void run('print', async () => { const f = await printReceiveForm(info); await openOrSharePdf(f.url, f.file_name) }, 'Not printed')} />
                  {beforePrint.length ? <Text style={[U.hint, { color: C.warn }]}>Fill in first: {listShort(beforePrint.map((l) => l.label))}</Text> : null}
                  <Text style={U.body}>2. The customer signs it. Take a photo or upload it.</Text>
                  {papers([{ key: 'doc_claim_form', label: 'Signed claim form', when: 'always', needed: 'always' }])}
                </View>
              ) : null}
              {insurance && info.policy.type === 'Non-TMI' && active ? (
                <ClaimMail key={info.pdf_at ?? ''} cardId={card.id} company={info.policy.company ?? null} disabled={off}
                  onOpen={() => void run('mail', async () => { router.push({ pathname: '/bodyshop-claim-mail/[id]', params: { id: String(card.id) } }) }, 'Not opened')} />
              ) : null}
              <Promised key={card.promised_delivery_at ?? ''} at={card.promised_delivery_at} disabled={off} saving={busy === 'date'}
                onSave={(d, reason) => void run('date', async () => {
                  const r = await setPromisedDelivery(card.id, `${d}T19:00:00+05:30`, reason)
                  if (!r.ok) throw new Error(r.error ?? 'Could not save the date.')
                })} />
              {left.length ? (
                <View style={U.card}>
                  <Text style={U.cardTitle}>What is left: {left.length}</Text>
                  {parts.filter((x) => leftOf(left, x.id).length).map((x) => (
                    <TouchableOpacity key={x.id} onPress={() => go(x.id)} accessibilityRole="button" style={S.leftRow}>
                      <Text style={U.body}><Text style={I.link}>{x.name}: </Text>{listShort(leftOf(left, x.id).map((l) => l.label))}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              ) : null}
            </>
          ) : null}
        </ScrollView>

        <View style={S.footer}>
          {at > 0 ? <View style={{ flex: 1 }}><Button label="← Back" disabled={recording} onPress={() => go(parts[at - 1].id)} /></View> : null}
          <View style={{ flex: 2 }}>
            {at < parts.length - 1
              ? <Button kind="primary" disabled={recording} label={`Next: ${parts[at + 1].name} →`} onPress={() => go(parts[at + 1].id)} />
              : atStep1
                ? <Button kind="primary" disabled={off || saver.saving || left.length > 0} label={busy === 'move' ? 'Moving…' : left.length ? `Move to Step ${next} (${left.length} left)` : `Move to Step ${next} →`} onPress={() => void moveOn()} />
                : <Button label="Close" onPress={leave} />}
          </View>
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  )
}

function Top({ onBack, right, bad }: { onBack: () => void; right?: string; bad?: boolean }) {
  return (
    <View style={U.top}>
      <TouchableOpacity onPress={onBack} style={U.back} accessibilityRole="button" accessibilityLabel="Back"><Text style={{ fontSize: 22, color: C.ink }}>‹</Text></TouchableOpacity>
      <Text style={[U.topTitle, { flex: 1 }]}>Receive the car</Text>
      {right ? <Text style={[U.hint, bad ? { color: C.late, fontWeight: '700' } : null]}>{right}</Text> : null}
    </View>
  )
}

function JobCard({ value, disabled, saving, onSave }: { value: string; disabled: boolean; saving: boolean; onSave: (v: string) => void }) {
  const [draft, setDraft] = useState(value)
  const [seen, setSeen] = useState(value)
  if (seen !== value) { setSeen(value); setDraft(value) }
  const changed = draft.trim().toUpperCase() !== value.toUpperCase()
  const ok = isJobCardNoOk(draft)
  return (
    <View style={I.field}>
      <Label text="Job card no." />
      <TextInput style={[I.input, draft && !ok ? { borderColor: C.late } : null]} value={draft} onChangeText={setDraft} autoCapitalize="characters" autoCorrect={false}
        placeholder="JC-MBTPLT-JP1-2627-001234" placeholderTextColor={C.text3} accessibilityLabel="Job card number" />
      {draft && !ok ? <Text style={I.wrong}>Looks wrong. It should look like JC-MBTPLT-JP1-2627-001234.</Text> : null}
      {changed && ok ? <Button kind="primary" label={saving ? 'Saving…' : 'Save job card no.'} disabled={disabled} onPress={() => onSave(draft)} /> : null}
    </View>
  )
}

function CarDetails({ info, insurance, disabled, saving, onSave }: {
  info: ReceiveInfo; insurance: boolean; disabled: boolean; saving: boolean; onSave: (rc: Record<string, string>, policy: { company?: string; no?: string; valid_till?: string }) => void
}) {
  const [open, setOpen] = useState(false)
  const [rc, setRc] = useState<Record<string, string>>(() => Object.fromEntries(RC_FIELDS.map((f) => [f.key, text(info.rc[f.key])])))
  const [policy, setPolicy] = useState({ company: info.policy.company ?? '', no: info.policy.no ?? '', valid_till: (info.policy.valid_till ?? '').slice(0, 10) })
  const [insurers, setInsurers] = useState<string[]>([])
  useEffect(() => { if (open && insurance) void listInsurers().then(setInsurers) }, [open, insurance])

  const rows: [string, string, boolean][] = [
    ...RC_FIELDS.map((f): [string, string, boolean] => [f.label, f.key === 'reg_date' ? showDate(info.rc[f.key]) : text(info.rc[f.key]), !!f.needed && insurance]),
    ...(insurance ? [['Insurance company', info.policy.company ?? '', true], ['Policy no.', info.policy.no ?? '', true], ['Policy valid till', showDate(info.policy.valid_till), true]] as [string, string, boolean][] : []),
  ]
  if (!open && !rows.some((r) => r[1])) {
    return (
      <>
        <Text style={U.hint}>Owner, car and policy come by themselves.</Text>
        <TouchableOpacity onPress={() => setOpen(true)} accessibilityRole="button" style={I.pickClose}><Text style={I.link}>Type them instead</Text></TouchableOpacity>
      </>
    )
  }
  if (!open) {
    const miss = rows.some((r) => r[2] && !r[1])
    return (
      <View style={[S.found, miss && { backgroundColor: C.warnBg, borderColor: '#F5D9A6' }]}>
        <View style={U.cardHead}>
          <Text style={U.cardTitle}>Details of the car</Text>
          <TouchableOpacity onPress={() => setOpen(true)} disabled={disabled} accessibilityRole="button" style={I.small}><Text style={I.smallText}>Correct</Text></TouchableOpacity>
        </View>
        {rows.map(([label, v, needed]) => (
          <View key={label} style={S.foundRow}>
            <Text style={[U.hint, { width: 118 }]}>{label}</Text>
            <Text style={[S.foundValue, needed && !v ? { color: C.late } : null]}>{v || (needed ? 'Missing' : '—')}</Text>
          </View>
        ))}
      </View>
    )
  }
  return (
    <View style={{ gap: 12 }}>
      {RC_FIELDS.map((f) => (
        <View key={f.key} style={I.field}>
          <Label text={f.label} optional={!f.needed || !insurance} />
          <TextInput style={I.input} value={rc[f.key]} autoCapitalize={f.upper ? 'characters' : 'words'} accessibilityLabel={f.label}
            onChangeText={(v) => setRc((x) => ({ ...x, [f.key]: f.upper ? v.toUpperCase() : v }))} />
        </View>
      ))}
      {insurance ? (
        <>
          <PickOne label="Insurance company" value={policy.company} options={insurers} onPick={(v) => setPolicy((x) => ({ ...x, company: v }))} />
          <View style={I.field}><Label text="Policy no." /><TextInput style={I.input} value={policy.no} autoCapitalize="characters" accessibilityLabel="Policy no." onChangeText={(v) => setPolicy((x) => ({ ...x, no: v }))} /></View>
          <View style={I.field}><Label text="Policy valid till" /><DatePickerField value={policy.valid_till} placeholder="Choose the date" onChange={(v) => setPolicy((x) => ({ ...x, valid_till: v }))} /></View>
        </>
      ) : null}
      <Button kind="primary" label={saving ? 'Saving…' : 'Save details'} disabled={disabled} onPress={() => onSave(Object.fromEntries(Object.entries(rc).map(([k, v]) => [k, v.trim()])), insurance ? policy : {})} />
      <Button label="Close" disabled={disabled} onPress={() => setOpen(false)} />
    </View>
  )
}

/** The claim mail of a Non-TMI car: whether it went out, and the way to it. It does not stop the car. */
function ClaimMail({ cardId, company, disabled, onOpen }: { cardId: number; company: string | null; disabled: boolean; onOpen: () => void }) {
  const [sentAt, setSentAt] = useState<string | null>(null)
  useFocusEffect(useCallback(() => {
    let off = false
    void getClaimIntimation(cardId).then((f) => { if (!off) setSentAt(f.saved?.sent_at ?? null) }).catch(() => undefined)
    return () => { off = true }
  }, [cardId]))
  return (
    <View style={U.card}>
      <Text style={U.cardTitle}>Claim mail to {company ?? 'the insurance company'}</Text>
      {sentAt ? <Text style={[U.body, { color: C.ok, fontWeight: '700' }]}>✓ Sent on {showDate(istDateOnly(sentAt))}</Text> : <Text style={U.hint}>Not needed to move the car on. It can also be sent later from the web.</Text>}
      <Button label={sentAt ? 'Send a corrected mail' : 'Prepare the claim mail'} disabled={disabled} onPress={onOpen} />
    </View>
  )
}

function Promised({ at, disabled, saving, onSave }: { at: string | null; disabled: boolean; saving: boolean; onSave: (date: string, reason?: string) => void }) {
  const saved = istDateOnly(at)
  const [date, setDate] = useState(saved)
  const [reason, setReason] = useState('')
  const changed = !!date && date !== saved
  return (
    <View style={U.card}>
      <Label text="Promised delivery" />
      <DatePickerField value={date} placeholder="Choose the date" onChange={(d) => { if (d) setDate(d) }} />
      {changed && saved ? <TextInput style={I.input} value={reason} onChangeText={setReason} placeholder="Why is the date changing?" placeholderTextColor={C.text3} accessibilityLabel="Reason for the new date" /> : null}
      {changed ? <Button kind="primary" label={saving ? 'Saving…' : 'Save the date'} disabled={disabled || (!!saved && reason.trim().length < 3)} onPress={() => onSave(date, saved ? reason.trim() : undefined)} /> : null}
      {date ? <Text style={U.hint}>{showDate(date)}{changed && saved ? '. The customer gets a WhatsApp with the new date.' : ''}</Text> : null}
    </View>
  )
}

const S = StyleSheet.create({
  tabs: { flexDirection: 'row', backgroundColor: '#fff', borderBottomWidth: 1, borderBottomColor: C.border },
  tab: { flex: 1, minHeight: 52, alignItems: 'center', justifyContent: 'center', borderBottomWidth: 3, borderBottomColor: 'transparent' },
  tabOn: { borderBottomColor: C.primary },
  tabName: { fontSize: 13, fontWeight: '700', color: C.text2 },
  tabLeft: { fontSize: 12, fontWeight: '600' },
  scroll: { padding: 16, gap: 12, paddingBottom: 32 },
  reg: { fontSize: 24, fontWeight: '800', color: C.ink, letterSpacing: 0.5 },
  note: { backgroundColor: C.primaryBg, borderRadius: 10, padding: 12, gap: 8 },
  found: { backgroundColor: C.okBg, borderWidth: 1, borderColor: '#A7D3B5', borderRadius: 10, padding: 12, gap: 6 },
  foundRow: { flexDirection: 'row', gap: 8 },
  foundValue: { flex: 1, fontSize: 14, fontWeight: '600', color: C.ink },
  leftRow: { minHeight: 44, justifyContent: 'center' },
  footer: { flexDirection: 'row', gap: 8, borderTopWidth: 1, borderTopColor: C.border, backgroundColor: '#fff', padding: 12 },
})
