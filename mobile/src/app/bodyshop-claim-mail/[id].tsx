/**
 * Claim intimation mail to the insurance company, for Non-TMI cars (DBL-0302, DBL-0393). Opened from the last part of
 * "Receive the car". It opens filled; the advisor checks it, sees the mail and sends it from the workshop's mailbox.
 * The web has the same in src/pages/bodyshopRepair/ClaimIntimation.tsx.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Alert, KeyboardAvoidingView, Platform, ScrollView, Text, TextInput, TouchableOpacity, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { router, useLocalSearchParams } from 'expo-router'
import DatePickerField from '../../components/common/DatePickerField'
import { Label, S as I, TimeInput } from '../../components/bodyshopTracker/receive/ReceiveInputs'
import { Button, C, Section, TopBar, U } from '../../components/bodyshopTracker/ui'
import { getClaimIntimation, readClaimDocuments, saveClaimIntimationDraft, sendClaimIntimation } from '../../lib/api/bodyshopClaimIntimation'
import {
  buildIntimationEmail, filesSignature, fillBlanks, initialDetails, intimationAttachments, intimationConfirmReason, intimationProblems, intimationWarnings,
  type IntimationDetails, type IntimationFacts, type IntimationKey,
} from '../../lib/bodyshopMail/claimIntimation'
import { splitEmails } from '../../lib/bodyshopMail/reinspectionEmail'
import { showDate } from '../../lib/bodyshopSteps/receiveCar'
import { formatRegNumber } from '../../lib/bodyshopSteps/trackerApp'

type Field = { key: IntimationKey; label: string; kind?: 'date' | 'area' | 'phone' | 'number' | 'email' | 'caps'; optional?: boolean; hint?: string }
const GROUPS: { title: string; fields: Field[] }[] = [
  { title: 'Accident', fields: [
    { key: 'accident_at', label: 'Date and time of accident' },
    { key: 'place', label: 'Place of accident' },
    { key: 'cause', label: 'Cause of loss', kind: 'area' },
    { key: 'loss_type', label: 'Loss type' },
    { key: 'injury', label: 'Who is hurt (driver, passenger, third party)', optional: true },
    { key: 'police_no', label: 'Police GD / FIR no. and date', optional: true },
    { key: 'spot_surveyor', label: 'Spot surveyor name and mobile', optional: true },
  ] },
  { title: 'Driver and insured', fields: [
    { key: 'driver_name', label: 'Driver name' },
    { key: 'dl_no', label: 'Driving licence no.', kind: 'caps' },
    { key: 'dl_expiry', label: 'Licence valid till', kind: 'date', optional: true },
    { key: 'insured_name', label: 'Insured name' },
    { key: 'insured_mobile', label: 'Insured mobile no.', kind: 'phone' },
    { key: 'insured_email', label: 'Insured email', kind: 'email', optional: true },
  ] },
  { title: 'Policy, car and sender', fields: [
    { key: 'period_from', label: 'Policy start date', kind: 'date', hint: 'It is written on the policy' },
    { key: 'idv', label: 'IDV (₹)', kind: 'number', hint: 'Compare with the policy' },
    { key: 'make_model', label: 'Make and model' },
    { key: 'intimator_name', label: 'Intimator name' },
    { key: 'intimator_mobile', label: 'Intimator mobile no.', kind: 'phone' },
  ] },
]
const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Please try again.')

export default function ClaimMailScreen() {
  const cardId = Number(useLocalSearchParams<{ id?: string }>().id)
  const [facts, setFacts] = useState<IntimationFacts | null>(null)
  const [error, setError] = useState<string | null>(null)
  const load = useCallback(async () => {
    try {
      setError(null)
      setFacts(await getClaimIntimation(cardId))
    } catch (e) {
      setError(errorText(e))
    }
  }, [cardId])
  useEffect(() => { void load() }, [load])
  return (
    <SafeAreaView style={U.screen} edges={['top', 'bottom']}>
      {facts ? <Composer initial={facts} /> : (
        <>
          <TopBar title="Claim mail" />
          <View style={U.center}>
            {error ? <><Text style={[U.body, { textAlign: 'center' }]}>{error}</Text><Button label="Try again" onPress={() => void load()} /></> : <ActivityIndicator size="large" color={C.primary} />}
          </View>
        </>
      )}
    </SafeAreaView>
  )
}

function Composer({ initial }: { initial: IntimationFacts }) {
  const [facts, setFacts] = useState(initial)
  const [d, setD] = useState<IntimationDetails>(() => initialDetails(initial))
  const [to, setTo] = useState(initial.insurer?.email ?? initial.insurer?.claim_email ?? '')
  const [cc, setCc] = useState((initial.saved?.cc ?? initial.workshop?.intimation_cc ?? []).join(', '))
  const [preview, setPreview] = useState(false)
  const [busy, setBusy] = useState<'send' | 'draft' | null>(null)
  const [reading, setReading] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const c = facts.card
  const docs = facts.documents
  const canRead = Boolean(docs.doc_claim_form || docs.doc_dl || docs.doc_dl_back)

  const read = useCallback(async () => {
    setReading(true)
    setNote(null)
    try {
      const r = await readClaimDocuments(initial.card.id)
      setFacts((f) => ({ ...f, saved: { ...(f.saved ?? { details: {}, cc: null, status: 'draft', error: null, sent_at: null, sent_count: 0, version: 1 }), reading: r } }))
      setD((x) => fillBlanks(x, r.fields))
    } catch (e) {
      setNote(errorText(e))
    } finally {
      setReading(false)
    }
  }, [initial.card.id])
  // read once by itself when there is no reading yet, or a paper was replaced since
  const auto = useRef(false)
  useEffect(() => {
    if (auto.current || !canRead || initial.saved?.sent_at || initial.saved?.reading?.files === filesSignature(initial.documents)) return
    auto.current = true
    void read()
  }, [canRead, initial, read])

  const set = (k: IntimationKey, v: string) => setD((x) => ({ ...x, [k]: v }))
  const toList = splitEmails(to)
  const ccList = splitEmails(cc).filter((e) => !toList.includes(e))
  const problems = intimationProblems(facts, d, toList, ccList)
  const warnings = intimationWarnings(facts, d)
  const confirmReason = intimationConfirmReason(facts)
  const files = intimationAttachments(facts)
  const email = buildIntimationEmail(facts, d)
  const off = busy !== null || reading

  const saveDraft = async () => {
    setBusy('draft')
    try {
      await saveClaimIntimationDraft(c.id, d, toList, ccList)
      setNote('Saved. You can send it later.')
    } catch (e) {
      Alert.alert('Not saved', errorText(e))
    } finally {
      setBusy(null)
    }
  }
  const send = async () => {
    setBusy('send')
    try {
      await saveClaimIntimationDraft(c.id, d, toList, ccList)
      const warning = await sendClaimIntimation(c.id, email.text, facts.saved?.sent_at ?? null, confirmReason !== null)
      Alert.alert('Mail sent', warning ?? `Sent to ${toList.join(', ')}.`)
      router.back()
    } catch (e) {
      Alert.alert('Not sent', errorText(e))
    } finally {
      setBusy(null)
    }
  }
  const ask = () => Alert.alert(confirmReason ? 'Send it anyway?' : 'Send the mail?',
    [confirmReason, ...warnings, `To: ${toList.join(', ')}`, 'Have you checked all details? Wrong details stop the surveyor.'].filter(Boolean).join('\n\n'), [
      { text: 'Go back', style: 'cancel' },
      { text: 'Send', onPress: () => void send() },
    ])

  const input = (f: Field) => {
    const v = d[f.key]
    if (f.key === 'accident_at') {
      const [day = '', time = ''] = v.split('T')
      return (
        <View style={{ gap: 8 }}>
          <DatePickerField value={day} placeholder="Choose the date" onChange={(x) => set(f.key, `${x}T${time}`)} />
          <TimeInput value={time} onChange={(x) => set(f.key, `${day}T${x}`)} />
        </View>
      )
    }
    if (f.kind === 'date') return <><DatePickerField value={v} placeholder="Choose the date" onChange={(x) => set(f.key, x)} />{v ? <Text style={U.hint}>{showDate(v)}</Text> : null}</>
    return (
      <TextInput style={[I.input, f.kind === 'area' && I.area]} value={v} editable={!busy} multiline={f.kind === 'area'} onChangeText={(x) => set(f.key, x)} accessibilityLabel={f.label}
        keyboardType={f.kind === 'phone' ? 'phone-pad' : f.kind === 'number' ? 'number-pad' : f.kind === 'email' ? 'email-address' : 'default'}
        autoCapitalize={f.kind === 'caps' ? 'characters' : f.kind === 'email' ? 'none' : 'sentences'} />
    )
  }

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <TopBar title={`Claim mail · ${formatRegNumber(c.reg_number)}`} />
      <ScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 32 }} keyboardShouldPersistTaps="handled">
        {confirmReason ? <View style={[U.card, { backgroundColor: C.warnBg }]}><Text style={U.body}>{confirmReason}</Text></View> : null}
        {facts.saved?.status === 'failed' && facts.saved.error ? <Text style={I.wrong}>Last try was not sent: {facts.saved.error}</Text> : null}
        <Text style={U.hint}>{reading ? 'Reading the driving licence and claim form…' : 'Filled from what is saved for the car, the driving licence and the claim form. Check it and type what is missing.'}</Text>
        {canRead && !reading ? <Button label="Read the papers again" disabled={off} onPress={() => void read()} /> : null}

        <Section title={facts.insurer?.name ?? c.insurance_company ?? 'Insurance company'}>
          <View style={I.field}>
            <Label text="Email of the insurance company" />
            <TextInput style={I.input} value={to} onChangeText={setTo} editable={!busy} placeholder="Not saved yet: type it" placeholderTextColor={C.text3} keyboardType="email-address" autoCapitalize="none" autoCorrect={false} accessibilityLabel="Email of the insurance company" />
            <Text style={U.hint}>{facts.insurer ? `Saved for all cars of ${facts.insurer.name}` : 'This insurance company is not in the list'}</Text>
          </View>
          <View style={I.field}>
            <Text style={I.label}>Copy to (CC)</Text>
            <TextInput style={I.input} value={cc} onChangeText={setCc} editable={!busy} placeholder="Separate with commas" placeholderTextColor={C.text3} keyboardType="email-address" autoCapitalize="none" autoCorrect={false} accessibilityLabel="Copy to" />
            <Text style={U.hint}>From: {facts.workshop?.email ?? 'not set'}</Text>
          </View>
        </Section>

        {GROUPS.map((g) => (
          <Section key={g.title} title={g.title}>
            {g.fields.map((f) => (
              <View key={f.key} style={I.field}>
                <Label text={f.label} optional={f.optional} />
                {input(f)}
                {f.hint ? <Text style={U.hint}>{f.hint}</Text> : null}
              </View>
            ))}
          </Section>
        ))}

        <Section title="The mail">
          <Text style={U.hint}>Attached: {files.map((a) => a.filename).join(', ') || 'nothing uploaded yet'}</Text>
          <TouchableOpacity onPress={() => setPreview((x) => !x)} accessibilityRole="button" accessibilityState={{ expanded: preview }} style={I.pickClose}><Text style={I.link}>{preview ? 'Hide the mail' : 'See the mail'}</Text></TouchableOpacity>
          {preview ? <><Text style={[U.body, { fontWeight: '700' }]}>{email.subject}</Text><Text style={U.body} selectable>{email.text}</Text></> : null}
        </Section>
        {warnings.map((w) => <Text key={w} style={[U.hint, { color: C.warn }]}>• {w}</Text>)}
      </ScrollView>
      <View style={{ backgroundColor: '#fff', borderTopWidth: 1, borderTopColor: C.border, padding: 12, gap: 8 }}>
        {problems.length ? <Text style={[U.hint, { color: C.warn }]} numberOfLines={5}>{problems.map((x) => `• ${x}`).join('\n')}</Text> : null}
        {note ? <Text style={U.hint}>{note}</Text> : null}
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <View style={{ flex: 1 }}><Button label={busy === 'draft' ? 'Saving…' : 'Save'} disabled={off} onPress={() => void saveDraft()} /></View>
          <View style={{ flex: 2 }}><Button kind="primary" label={busy === 'send' ? 'Sending…' : 'Send mail'} disabled={off || problems.length > 0} onPress={ask} /></View>
        </View>
      </View>
    </KeyboardAvoidingView>
  )
}
