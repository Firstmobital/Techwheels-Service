/**
 * Repair Tracker steps 3 and 4 in the app (insurance cars).
 * Step 3, tell the insurer: claim intimation no. from the insurer portal.
 * Insurance company, policy no. and policy valid till can be corrected here (as on the web).
 * Step 4, survey & approval: customer documents (claim form, RC, licence, policy, Aadhaar, PAN; GST,
 * company PAN and bank details for a firm), survey date and surveyor, approval copy
 * (the customer accepts it in the customer app), approved amount, approved parts, and the share
 * the customer was told. Then "Move to step N"; the database checks each step's gate.
 */
import { useCallback, useRef, useState, type ReactNode } from 'react'
import {
  ActivityIndicator,
  Alert,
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
  amIAdmin,
  bypassCustomerApproval,
  getSurveyorEmailSuggestion,
  listInsurers,
  listSurveyors,
  loadInsuranceCard,
  saveApprovedAmount,
  saveApprovedParts,
  saveClaimNo,
  saveInsuranceDetails,
  saveSurvey,
  sendApprovalAgain,
  setToldShare,
  uploadApprovalCopy,
  uploadCardDoc,
  type CardDoc,
  type InsuranceCard,
  type InsuranceDocKey,
  type PolicyType,
  type Surveyor,
} from '../../lib/api/bodyshopInsurance'
import { getStepChecklist, getStepTiming, isStepsNotInstalled, moveStepForward, type ChecklistItem, type StepTiming } from '../../lib/api/bodyshopSteps'
import { STEP_NAMES, istDate, istTime, nextStep } from '../../lib/bodyshopSteps/appSteps'
import { BIG_ESTIMATE, amountInput, formatRupees, parseRupees } from '../../lib/bodyshopSteps/estimateApp'
import {
  APPROVAL_COPY_TEXT,
  approvalCopyState,
  claimNoProblem,
  cleanClaimNo,
  cleanEmail,
  customerDocList,
  emailAfterPick,
  findSurveyorByName,
  isFirmCustomer,
  partsCount,
  phoneOk,
  shareSuggestion,
  surveyorEmailPrefillNote,
  surveyorEmailProblem,
  surveyorOptionLine,
} from '../../lib/bodyshopSteps/insuranceApp'
import { clockText, formatRegNumber, shortJobCard, stepPosition, type ChipTone } from '../../lib/bodyshopSteps/trackerApp'
import { Button, C, Pill, Section, TopBar, U } from '../../components/bodyshopTracker/ui'

type Busy = string | null
type PickedFile = { uri: string; mime: string; name?: string | null }

const input = { minHeight: 48, borderWidth: 1, borderColor: C.border, borderRadius: 10, paddingHorizontal: 14, fontSize: 16, color: C.ink } as const

/** Ask: PDF / gallery file, or a camera photo of the paper. */
function pickFile(onPicked: (f: PickedFile) => void) {
  Alert.alert('Add document', undefined, [
    {
      text: '📷 Take photo',
      onPress: async () => {
        const perm = await ImagePicker.requestCameraPermissionsAsync()
        if (!perm.granted) { Alert.alert('Camera', 'Allow camera access to photograph the document.'); return }
        const r = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.85 })
        const a = r.canceled ? null : r.assets?.[0]
        if (a?.uri) onPicked({ uri: a.uri, mime: a.mimeType ?? 'image/jpeg' })
      },
    },
    {
      text: 'PDF or photo from phone',
      onPress: async () => {
        const r = await DocumentPicker.getDocumentAsync({ type: ['application/pdf', 'image/*'], copyToCacheDirectory: true })
        const a = r.canceled ? null : r.assets?.[0]
        if (a?.uri) onPicked({ uri: a.uri, mime: a.mimeType || (a.name?.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'image/jpeg'), name: a.name })
      },
    },
    { text: 'Cancel', style: 'cancel' },
  ])
}

export default function InsuranceStepsScreen() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const cardId = Number(id)
  const [card, setCard] = useState<InsuranceCard | null>(null)
  const [docs, setDocs] = useState<Partial<Record<InsuranceDocKey, CardDoc>>>({})
  const [checklist, setChecklist] = useState<ChecklistItem[]>([])
  const [timing, setTiming] = useState<StepTiming | null>(null)
  const [surveyors, setSurveyors] = useState<Surveyor[]>([])
  const [error, setError] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [busy, setBusy] = useState<Busy>(null)
  const [pickSurveyor, setPickSurveyor] = useState(false)
  const [insurers, setInsurers] = useState<string[]>([])
  const [pickInsurer, setPickInsurer] = useState(false)
  // DBL-0235: admin bypass of the customer's app approval
  const [isAdmin, setIsAdmin] = useState(false)
  const [bypassOpen, setBypassOpen] = useState(false)
  const [bypassWhy, setBypassWhy] = useState('')

  // form fields (kept while typing; refreshed from the card otherwise)
  const [claimNo, setClaimNo] = useState('')
  const [insCompany, setInsCompany] = useState('')
  const [policyNo, setPolicyNo] = useState('')
  const [policyType, setPolicyType] = useState<PolicyType | null>(null)
  const [validDate, setValidDate] = useState('')
  const [surveyDate, setSurveyDate] = useState('')
  const [surveyorName, setSurveyorName] = useState('')
  const [surveyorPhone, setSurveyorPhone] = useState('')
  const [surveyorEmail, setSurveyorEmail] = useState('')
  // DBL-0300: email put in the box by a pick / name match (cleared by a later pick without email) and the note under it
  const [emailFromPick, setEmailFromPick] = useState<string | null>(null)
  const [emailNote, setEmailNote] = useState<string | null>(null)
  const [approvedText, setApprovedText] = useState('')
  const [partsText, setPartsText] = useState('')
  const [shareText, setShareText] = useState('')
  const dirty = useRef(new Set<string>())
  const touch = (k: string) => dirty.current.add(k)

  const load = useCallback(async () => {
    if (!Number.isFinite(cardId)) { setError('This car link is not valid.'); return }
    try {
      const { card: c, docs: d } = await loadInsuranceCard(cardId)
      const step = Number(c.step ?? 3)
      const [items, t] = await Promise.all([
        getStepChecklist(cardId, step === 3 || step === 4 ? step : 4),
        getStepTiming(cardId).catch(() => null),
      ])
      setCard(c)
      setDocs(d)
      setChecklist(items)
      setTiming(t)
      const fill = (k: string, set: (v: string) => void, v: string) => { if (!dirty.current.has(k)) set(v) }
      fill('claim', setClaimNo, c.claim_intimation_no ?? '')
      fill('insco', setInsCompany, c.insurance_company ?? '')
      fill('policy', setPolicyNo, c.insurance_policy_no ?? '')
      if (!dirty.current.has('ptype')) setPolicyType(c.insurance_type ?? null)
      fill('valid', setValidDate, (c.insurance_valid_date ?? '').slice(0, 10))
      fill('date', setSurveyDate, c.survey_date ?? '')
      fill('sname', setSurveyorName, c.surveyor_name ?? '')
      fill('sphone', setSurveyorPhone, c.surveyor_contact ?? '')
      if (!dirty.current.has('semail')) {
        setSurveyorEmail(c.surveyor_email ?? '')
        setEmailNote(null)
        // no email saved on the car yet: suggest one from the surveyor list or the last mail to this surveyor
        setEmailFromPick(null)
        if (c.overall_status === 'active' && !cleanEmail(c.surveyor_email) && (c.surveyor_name?.trim() || c.surveyor_contact?.trim())) {
          void getSurveyorEmailSuggestion(c.id).then((sug) => {
            const note = surveyorEmailPrefillNote(sug?.source)
            // the suggestion is for the saved surveyor: skip it once the name / phone / email box has been changed
            if (!sug || !note || ['semail', 'sname', 'sphone'].some((k) => dirty.current.has(k))) return
            setSurveyorEmail(sug.email)
            setEmailFromPick(sug.email)
            setEmailNote(note)
          })
        }
      }
      fill('approved', setApprovedText, amountInput(c.insurance_approved_amount))
      fill('parts', setPartsText, c.approved_parts ?? '')
      fill('share', setShareText, c.customer_told_share_amount != null ? String(Number(c.customer_told_share_amount)) : '')
      setError(null)
    } catch (e) {
      setError(isStepsNotInstalled(e) ? 'The 9-step tracker is not switched on in the database yet.' : e instanceof Error ? e.message : 'Could not load this car')
    } finally {
      setRefreshing(false)
    }
  }, [cardId])

  useFocusEffect(useCallback(() => {
    void load()
    void listSurveyors().then(setSurveyors)
    void listInsurers().then(setInsurers)
    void amIAdmin().then(setIsAdmin).catch(() => setIsAdmin(false))
  }, [load]))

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

  if (!card) {
    return (
      <SafeAreaView style={U.screen} edges={['top']}>
        <TopBar title="Insurance" />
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

  const c = card
  const step = Number(c.step ?? 1)
  const active = c.overall_status === 'active'
  const atStep = active && (step === 3 || step === 4) ? step : null
  const notInsurance = c.payment_type === 'cash' || c.payment_type === 'foc'
  const reg = formatRegNumber(c.reg_number)
  const pos = stepPosition(atStep ?? 4, c.payment_type)
  const next = atStep ? nextStep(atStep, c.payment_type) : null
  const gateLeft = checklist.filter((i) => !i.done)

  const claimProblem = claimNoProblem(claimNo)
  const claimSaved = !!c.claim_intimation_no && cleanClaimNo(claimNo) === c.claim_intimation_no
  const approvedTyped = parseRupees(approvedText)
  const shareTyped = shareText.trim() === '0' ? 0 : parseRupees(shareText)
  const suggestion = shareSuggestion(c.estimated_amount, c.insurance_approved_amount)
  const copy = approvalCopyState({ hasDoc: !!docs.doc_survey_approval, docFlag: c.doc_survey_approval, customerStatus: c.customer_survey_approval_status })
  const insChanged = insCompany.trim() !== (c.insurance_company ?? '') || policyNo.trim() !== (c.insurance_policy_no ?? '') || validDate !== (c.insurance_valid_date ?? '').slice(0, 10) || policyType !== (c.insurance_type ?? null)
  const insMissing = [!insCompany.trim() && 'insurance company', !policyType && 'policy type', !policyNo.trim() && 'policy no.', !validDate && 'policy valid till'].filter(Boolean) as string[]
  const firm = isFirmCustomer(c.customer_type)
  const docList = customerDocList(c.customer_type)
  const docsLeft = docList.filter((d) => !c[d.key]).length
  const surveyChanged = surveyDate !== (c.survey_date ?? '') || surveyorName.trim() !== (c.surveyor_name ?? '') || surveyorPhone.trim() !== (c.surveyor_contact ?? '')
    || cleanEmail(surveyorEmail) !== cleanEmail(c.surveyor_email)
  const emailProblem = surveyorEmailProblem(surveyorEmail)

  /** Picked from the list, or a typed name that is in the list: fill phone and email from the list row. */
  function fillFromList(s: Surveyor, setName: boolean) {
    if (setName) { setSurveyorName(s.name); touch('sname') }
    setSurveyorPhone(s.phone)
    touch('sphone')
    const next = emailAfterPick(surveyorEmail, s.email, emailFromPick)
    // always mark the email box as edited, so a reload (after saving another section) keeps the picked email
    setSurveyorEmail(next)
    touch('semail')
    const fromList = cleanEmail(s.email) || null
    setEmailFromPick(fromList)
    setEmailNote(fromList ? surveyorEmailPrefillNote('surveyor_list') : null)
  }

  let clockTone: ChipTone = 'ok'
  let clockLabel = 'On time'
  if (timing?.status === 'overdue') { clockTone = 'late'; clockLabel = 'Overdue' }
  else if (timing?.status === 'due_soon') { clockTone = 'warn'; clockLabel = 'Due soon' }
  const clock = timing && atStep ? clockText(timing.used_minutes, timing.limit_minutes, timing.day_minutes || 600) : null

  function saveApproved() {
    if (!approvedTyped) return
    const go = () => void run('approved', () => saveApprovedAmount(c.id, approvedTyped), ['approved'])
    if (approvedTyped >= BIG_ESTIMATE || (c.estimated_amount && approvedTyped > Number(c.estimated_amount) * 1.2)) {
      Alert.alert('Check the amount', `${formatRupees(approvedTyped)} approved against an estimate of ${formatRupees(c.estimated_amount)}. Save it?`, [
        { text: 'Change', style: 'cancel' },
        { text: 'Save', onPress: go },
      ])
    } else go()
  }

  function saveShare() {
    if (shareTyped == null) return
    Alert.alert('Customer told?', `Confirm you told ${c.customer_name || 'the customer'} they pay about ${formatRupees(shareTyped)} before the repair.`, [
      { text: 'Not yet', style: 'cancel' },
      {
        text: 'Yes, told',
        onPress: () => void run('share', async () => {
          const r = await setToldShare(c.id, shareTyped)
          if (!r.ok) throw new Error(r.error ?? 'Not saved.')
        }, ['share']),
      },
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
      if (next === 4) await load()
      else router.back()
    } catch (e) {
      Alert.alert('Cannot move yet', e instanceof Error ? e.message : 'Please try again.')
    } finally {
      setBusy(null)
    }
  }

  return (
    <SafeAreaView style={U.screen} edges={['top']}>
      <TopBar title={`${atStep === 3 ? 'Tell the insurer' : 'Survey & approval'} · ${reg}`} />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView
          contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 24 }}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load() }} />}
          keyboardShouldPersistTaps="handled"
        >
          <View style={[U.card, { gap: 6 }]}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <Text style={{ fontSize: 13, color: C.text3, fontWeight: '600' }}>
                {atStep ? `Step ${pos.index} of ${pos.total} · ${STEP_NAMES[atStep]}` : `At step ${step}`}
              </Text>
              {atStep ? <Pill label={clockLabel} tone={clockTone} /> : null}
            </View>
            <Text style={{ fontSize: 24, fontWeight: '800', color: C.ink, letterSpacing: 0.5 }}>{reg}</Text>
            <Text style={U.body}>{[c.customer_name, c.insurance_company || 'Insurer not set', c.insurance_policy_no ? `Policy ${c.insurance_policy_no}` : null].filter(Boolean).join(' · ')}</Text>
            <Text style={U.hint}>{[shortJobCard(c.job_card_no, c.reg_number), c.estimated_amount ? `Estimate ${formatRupees(c.estimated_amount)}` : 'No estimate yet', clock].filter(Boolean).join(' · ')}</Text>
            {notInsurance ? <Text style={[U.hint, { color: C.warn, fontWeight: '600' }]}>This is a {c.payment_type === 'foc' ? 'FOC' : 'cash'} car: it skips steps 3 and 4.</Text> : null}
            {!atStep && !notInsurance ? <Text style={[U.hint, { color: C.warn, fontWeight: '600' }]}>This car is at step {step}. You can still correct the details here.</Text> : null}
          </View>

          {/* ── step 3 ── */}
          <Section title="3 · Claim intimation no." right={c.claim_intimation_no ? 'Saved' : undefined}>
            <Text style={U.hint}>Intimate the claim on the insurer / TMI portal, then type the number it gives.</Text>
            <TextInput
              value={claimNo}
              onChangeText={(t) => { setClaimNo(t); touch('claim') }}
              placeholder="e.g. CLM/2026/001234"
              placeholderTextColor={C.text3}
              autoCapitalize="characters"
              autoCorrect={false}
              style={input}
              accessibilityLabel="Claim intimation number"
            />
            {claimNo && claimProblem ? <Text style={[U.hint, { color: C.late }]}>{claimProblem}</Text> : null}
            {c.claim_intimated_at ? <Text style={U.hint}>Intimated {istDate(c.claim_intimated_at)}, {istTime(c.claim_intimated_at)}</Text> : null}
            <Button
              kind={atStep === 3 ? 'primary' : 'plain'}
              label={busy === 'claim' ? 'Saving…' : c.claim_intimation_no ? 'Update claim no.' : 'Save claim no.'}
              disabled={busy !== null || !!claimProblem || claimSaved}
              onPress={() => void run('claim', () => saveClaimNo(c, claimNo), ['claim'])}
            />
          </Section>

          {!notInsurance ? (
          <Section title="Insurance details" right={insMissing.length ? 'Needed before the floor' : 'Saved'}>
            <Text style={U.hint}>Insurance company, policy type, policy no. and policy valid till are all needed before the car can go to the floor.</Text>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Text style={[U.hint, { fontWeight: '600' }]}>Insurance company *</Text>
              {insurers.length ? (
                <TouchableOpacity onPress={() => setPickInsurer(true)} style={{ minHeight: 44, justifyContent: 'center' }} accessibilityRole="button">
                  <Text style={{ color: C.primary, fontWeight: '600' }}>Pick from list ›</Text>
                </TouchableOpacity>
              ) : null}
            </View>
            <TextInput value={insCompany} onChangeText={(t) => { setInsCompany(t); touch('insco') }} placeholder="Insurance company" placeholderTextColor={C.text3} style={input} accessibilityLabel="Insurance company" />
            {insCompany.trim() && insurers.length && !insurers.includes(insCompany.trim()) ? (
              <Text style={[U.hint, { color: C.warn }]}>Not in the insurer list. Pick from the list if you can.</Text>
            ) : null}
            <Text style={[U.hint, { fontWeight: '600' }]}>Policy type *</Text>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              {(['TMI', 'Non-TMI'] as const).map((p) => {
                const on = policyType === p
                return (
                  <TouchableOpacity key={p} onPress={() => { setPolicyType(p); touch('ptype') }} accessibilityRole="radio" accessibilityState={{ checked: on }} accessibilityLabel={`Policy type ${p}`}
                    style={{ flex: 1, minHeight: 44, borderRadius: 8, borderWidth: on ? 2 : 1, borderColor: on ? C.primary : C.text3, alignItems: 'center', justifyContent: 'center' }}>
                    <Text style={{ color: on ? C.primary : C.text3, fontWeight: '600' }}>{on ? '✓ ' : ''}{p}</Text>
                  </TouchableOpacity>
                )
              })}
            </View>
            <Text style={[U.hint, { fontWeight: '600' }]}>Policy no. *</Text>
            <TextInput value={policyNo} onChangeText={(t) => { setPolicyNo(t); touch('policy') }} placeholder="Policy number" placeholderTextColor={C.text3} autoCapitalize="characters" autoCorrect={false} style={input} accessibilityLabel="Policy number" />
            <Text style={[U.hint, { fontWeight: '600' }]}>Policy valid till *</Text>
            <DatePickerField value={validDate} placeholder="Choose the date" onChange={(d) => { setValidDate(d); touch('valid') }} />
            {insMissing.length ? <Text style={[U.hint, { color: C.warn, fontWeight: '600' }]}>Needed before the floor: {insMissing.join(', ')}.</Text> : null}
            <Button
              label={busy === 'ins' ? 'Saving…' : 'Save insurance details'}
              disabled={busy !== null || !insChanged}
              onPress={() => void run('ins', () => saveInsuranceDetails(c.id, { insurance_company: insCompany, insurance_policy_no: policyNo, insurance_valid_date: validDate, insurance_type: policyType }), ['insco', 'policy', 'valid', 'ptype'])}
            />
          </Section>
          ) : null}

          {/* ── step 4 ── */}
          {atStep !== 3 ? (
            <>
              <Section title="4 · Customer documents" right={docsLeft ? `${docsLeft} left` : 'All in'}>
                <Text style={[U.hint, docsLeft ? { color: C.warn, fontWeight: '600' } : null]}>
                  Needed before the floor: all of these{firm ? ', including the firm papers' : ''}.
                </Text>
                {docList.map((d) => (
                  <DocRow key={d.key} label={d.label} done={!!c[d.key]} doc={docs[d.key]} busy={busy === d.key} disabled={busy !== null}
                    onAdd={() => pickFile((f) => void run(d.key, () => uploadCardDoc(c, d.key, f)))} />
                ))}
              </Section>

              <Section title="Survey" right={c.survey_date ? `On ${istDate(c.survey_date)}` : undefined}>
                <Text style={[U.hint, { fontWeight: '600' }]}>Survey date</Text>
                <DatePickerField value={surveyDate} placeholder="Choose the date" onChange={(d) => { setSurveyDate(d); touch('date') }} />
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                  <Text style={[U.hint, { fontWeight: '600' }]}>Surveyor</Text>
                  {surveyors.length ? (
                    <TouchableOpacity onPress={() => setPickSurveyor(true)} style={{ minHeight: 44, justifyContent: 'center' }} accessibilityRole="button">
                      <Text style={{ color: C.primary, fontWeight: '600' }}>Pick from list ›</Text>
                    </TouchableOpacity>
                  ) : null}
                </View>
                <TextInput
                  value={surveyorName}
                  onChangeText={(t) => {
                    setSurveyorName(t)
                    touch('sname')
                    const m = findSurveyorByName(surveyors, t)
                    if (m) fillFromList(m, false)
                  }}
                  placeholder="Surveyor name"
                  placeholderTextColor={C.text3}
                  style={input}
                />
                <TextInput value={surveyorPhone} onChangeText={(t) => { setSurveyorPhone(t); touch('sphone') }} placeholder="Surveyor phone" placeholderTextColor={C.text3} keyboardType="phone-pad" style={input} />
                {surveyorPhone && !phoneOk(surveyorPhone) ? <Text style={[U.hint, { color: C.late }]}>Phone should have 10 digits.</Text> : null}
                <TextInput
                  value={surveyorEmail}
                  onChangeText={(t) => { setSurveyorEmail(t); touch('semail'); setEmailNote(null); setEmailFromPick(null) }}
                  placeholder="Surveyor email"
                  placeholderTextColor={C.text3}
                  keyboardType="email-address"
                  autoCapitalize="none"
                  autoCorrect={false}
                  autoComplete="email"
                  style={input}
                />
                {emailProblem ? <Text style={[U.hint, { color: C.late }]}>{emailProblem}</Text> : emailNote ? <Text style={U.hint}>{emailNote}</Text> : null}
                <Button
                  label={busy === 'survey' ? 'Saving…' : 'Save survey details'}
                  disabled={busy !== null || !surveyChanged || (!!surveyorPhone && !phoneOk(surveyorPhone)) || !!emailProblem}
                  onPress={() => void run('survey', () => saveSurvey(c, { date: surveyDate || null, name: surveyorName, phone: surveyorPhone, email: surveyorEmail }), ['date', 'sname', 'sphone', 'semail'])}
                />
              </Section>

              <Section title="Approval copy" right={copy === 'approved' ? 'Accepted' : copy === 'waiting_customer' ? 'With customer' : copy === 'rejected' ? 'Not accepted' : undefined}>
                <Text style={[U.hint, copy === 'approved' ? { color: C.ok, fontWeight: '600' } : copy === 'rejected' ? { color: C.late } : null]}>{APPROVAL_COPY_TEXT[copy]}</Text>
                {copy === 'rejected' && c.customer_survey_rejection_reason ? <Text style={U.body}>Customer said: "{c.customer_survey_rejection_reason}"</Text> : null}
                {copy === 'approved' && c.customer_survey_bypassed_at ? (
                  <Text style={U.hint}>
                    Bypassed by admin{c.customer_survey_bypassed_by_name ? ` (${c.customer_survey_bypassed_by_name})` : ''}
                    {c.customer_survey_bypass_reason ? `: ${c.customer_survey_bypass_reason}` : ''}
                  </Text>
                ) : null}
                {docs.doc_survey_approval?.url ? <Button label="View approval copy" onPress={() => void Linking.openURL(docs.doc_survey_approval!.url!)} /> : null}
                <Button
                  kind={copy === 'none' ? 'primary' : 'plain'}
                  label={busy === 'copy' ? 'Uploading…' : docs.doc_survey_approval ? 'Upload new copy' : 'Upload approval copy'}
                  disabled={busy !== null || !c.survey_date}
                  onPress={() => {
                    const upload = () => pickFile((f) => void run('copy', async () => {
                      const missing = await uploadApprovalCopy(c, f, !!docs.doc_survey_approval)
                      return missing.length ? `Uploaded. Still needed on the card: ${missing.join(', ')}.` : 'Uploaded. The customer can accept it in the customer app.'
                    }))
                    if (copy !== 'approved') { upload(); return }
                    Alert.alert('Replace the accepted copy?', 'The customer already accepted the approval. A new copy goes back to them to accept again.', [
                      { text: 'Cancel', style: 'cancel' },
                      { text: 'Replace', onPress: upload },
                    ])
                  }}
                />
                {!c.survey_date ? <Text style={U.hint}>Save the survey date first.</Text> : null}
                {copy === 'rejected' ? (
                  <Button label={busy === 'resend' ? 'Sending…' : 'Send to customer again'} disabled={busy !== null} onPress={() => void run('resend', () => sendApprovalAgain(c.id), [])} />
                ) : null}
                {isAdmin && active && String(c.customer_survey_approval_status ?? '').trim().toLowerCase() !== 'approved' ? (
                  <Button
                    kind="plain"
                    label={busy === 'bypass' ? 'Saving…' : 'Bypass customer approval (admin)'}
                    disabled={busy !== null}
                    onPress={() => { setBypassWhy(''); setBypassOpen(true) }}
                  />
                ) : null}
              </Section>

              <Section title="Approved by the insurer" right={c.insurance_approved_amount ? formatRupees(c.insurance_approved_amount) : undefined}>
                <Text style={[U.hint, { fontWeight: '600' }]}>Approved amount (from the approval copy)</Text>
                <TextInput value={approvedText} onChangeText={(t) => { setApprovedText(t); touch('approved') }} placeholder="e.g. 32200" placeholderTextColor={C.text3} keyboardType="decimal-pad" style={[input, { fontSize: 18, fontWeight: '700' }]} />
                {approvedText && !approvedTyped ? <Text style={[U.hint, { color: C.late }]}>Numbers only, in rupees.</Text> : null}
                <Button
                  label={busy === 'approved' ? 'Saving…' : 'Save approved amount'}
                  disabled={busy !== null || !approvedTyped || approvedTyped === Number(c.insurance_approved_amount ?? 0)}
                  onPress={saveApproved}
                />
                <Text style={[U.hint, { fontWeight: '600', marginTop: 4 }]}>Approved parts ({partsCount(partsText)})</Text>
                <TextInput
                  value={partsText}
                  onChangeText={(t) => { setPartsText(t); touch('parts') }}
                  placeholder={'One part per line, as on the approval\ne.g. Front bumper\nHead lamp LH'}
                  placeholderTextColor={C.text3}
                  multiline
                  style={[input, { minHeight: 110, paddingVertical: 10, textAlignVertical: 'top' }]}
                />
                <Button
                  label={busy === 'parts' ? 'Saving…' : 'Confirm parts list'}
                  disabled={busy !== null || partsCount(partsText) === 0 || partsText.trim() === (c.approved_parts ?? '').trim()}
                  onPress={() => void run('parts', () => saveApprovedParts(c.id, partsText), ['parts'])}
                />
              </Section>

              <Section title="Customer told their share" right={c.customer_told_share_at ? `Told ${istDate(c.customer_told_share_at)}` : undefined}>
                <Text style={U.hint}>Tell the customer what they will pay (depreciation, excess, parts not approved) before the repair starts.</Text>
                {suggestion != null ? (
                  <TouchableOpacity onPress={() => { setShareText(String(suggestion)); touch('share') }} style={{ minHeight: 44, justifyContent: 'center' }} accessibilityRole="button">
                    <Text style={{ color: C.primary, fontWeight: '600' }}>Estimate − approved = {formatRupees(suggestion)} · use this</Text>
                  </TouchableOpacity>
                ) : null}
                <TextInput value={shareText} onChangeText={(t) => { setShareText(t); touch('share') }} placeholder="Amount told to the customer (0 if nothing)" placeholderTextColor={C.text3} keyboardType="decimal-pad" style={[input, { fontSize: 18, fontWeight: '700' }]} />
                {c.customer_told_share_at ? <Text style={U.hint}>Saved {formatRupees(c.customer_told_share_amount)} on {istDate(c.customer_told_share_at)}, {istTime(c.customer_told_share_at)}</Text> : null}
                <Button kind="primary" label={busy === 'share' ? 'Saving…' : 'Customer told this amount'} disabled={busy !== null || shareTyped == null} onPress={saveShare} />
              </Section>
            </>
          ) : null}
        </ScrollView>

        {atStep && next ? (
          <View style={{ backgroundColor: '#fff', borderTopWidth: 1, borderTopColor: C.border, padding: 12, gap: 8 }}>
            <Text style={[U.hint, gateLeft.length ? null : { color: C.ok, fontWeight: '600' }]} numberOfLines={3}>
              {gateLeft.length ? `Left: ${gateLeft.map((i) => i.label.charAt(0).toLowerCase() + i.label.slice(1)).join(', ')}` : 'Everything is done. You can move the car on.'}
            </Text>
            <Button
              kind="primary"
              label={busy === 'move' ? 'Moving…' : `Move to step ${next}: ${STEP_NAMES[next]}`}
              disabled={busy !== null || gateLeft.length > 0}
              onPress={() => void moveOn()}
            />
          </View>
        ) : null}
      </KeyboardAvoidingView>

      <Modal visible={bypassOpen} transparent animationType="slide" onRequestClose={() => setBypassOpen(false)}>
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(17,24,39,0.4)' }}>
          <SafeAreaView edges={['bottom']} style={{ backgroundColor: '#fff', borderTopLeftRadius: 16, borderTopRightRadius: 16, padding: 16, gap: 10 }}>
            <Text style={{ fontSize: 17, fontWeight: '700', color: C.ink }}>Bypass customer approval</Text>
            <Text style={U.hint}>
              Use this only when the customer cannot approve in the customer app. The approval copy is marked approved and the car can go to the floor. Your name and reason are saved.
            </Text>
            <Text style={[U.hint, { fontWeight: '600' }]}>Why are you bypassing it?</Text>
            <TextInput
              value={bypassWhy}
              onChangeText={setBypassWhy}
              placeholder="e.g. customer approved on the phone"
              placeholderTextColor={C.text3}
              multiline
              blurOnSubmit
              returnKeyType="done"
              style={[input, { minHeight: 80, paddingVertical: 10, textAlignVertical: 'top' }]}
            />
            <Button
              kind="danger"
              label="Bypass and mark approved"
              disabled={busy !== null || bypassWhy.trim().length < 5}
              onPress={() => {
                const why = bypassWhy.trim()
                setBypassOpen(false)
                void run('bypass', async () => {
                  await bypassCustomerApproval(c.id, why)
                  return 'Customer approval bypassed. The approval copy is now marked approved.'
                })
              }}
            />
            <Button kind="plain" label="Close" onPress={() => setBypassOpen(false)} />
          </SafeAreaView>
        </KeyboardAvoidingView>
      </Modal>

      <Modal visible={pickInsurer} transparent animationType="slide" onRequestClose={() => setPickInsurer(false)}>
        <View style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(17,24,39,0.4)' }}>
          <SafeAreaView edges={['bottom']} style={{ backgroundColor: '#fff', borderTopLeftRadius: 16, borderTopRightRadius: 16, maxHeight: '80%' }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: 16, paddingBottom: 4 }}>
              <Text style={U.cardTitle}>Pick the insurance company</Text>
              <TouchableOpacity onPress={() => setPickInsurer(false)} style={{ minWidth: 44, minHeight: 44, alignItems: 'flex-end', justifyContent: 'center' }} accessibilityRole="button">
                <Text style={{ color: C.primary, fontWeight: '600', fontSize: 15 }}>Cancel</Text>
              </TouchableOpacity>
            </View>
            <ScrollView contentContainerStyle={{ padding: 16, gap: 8 }}>
              {insurers.map((name) => (
                <TouchableOpacity
                  key={name}
                  onPress={() => { setInsCompany(name); touch('insco'); setPickInsurer(false) }}
                  style={{ minHeight: 52, borderWidth: 1, borderColor: name === insCompany.trim() ? C.primary : C.border, borderRadius: 10, paddingHorizontal: 14, justifyContent: 'center' }}
                  accessibilityRole="button"
                >
                  <Text style={[U.body, { color: C.ink, fontWeight: '600' }]}>{name}</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
          </SafeAreaView>
        </View>
      </Modal>

      <Modal visible={pickSurveyor} transparent animationType="slide" onRequestClose={() => setPickSurveyor(false)}>
        <View style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(17,24,39,0.4)' }}>
          <SafeAreaView edges={['bottom']} style={{ backgroundColor: '#fff', borderTopLeftRadius: 16, borderTopRightRadius: 16, maxHeight: '80%' }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: 16, paddingBottom: 4 }}>
              <Text style={U.cardTitle}>Pick the surveyor</Text>
              <TouchableOpacity onPress={() => setPickSurveyor(false)} style={{ minWidth: 44, minHeight: 44, alignItems: 'flex-end', justifyContent: 'center' }} accessibilityRole="button">
                <Text style={{ color: C.primary, fontWeight: '600', fontSize: 15 }}>Cancel</Text>
              </TouchableOpacity>
            </View>
            <ScrollView contentContainerStyle={{ padding: 16, gap: 8 }}>
              {surveyors.map((s) => (
                <TouchableOpacity
                  key={`${s.name}-${s.phone}`}
                  onPress={() => { fillFromList(s, true); setPickSurveyor(false) }}
                  style={{ minHeight: 52, borderWidth: 1, borderColor: C.border, borderRadius: 10, paddingHorizontal: 14, justifyContent: 'center' }}
                  accessibilityRole="button"
                >
                  <Text style={[U.body, { color: C.ink, fontWeight: '600' }]}>{s.name}</Text>
                  <Text style={U.hint}>{surveyorOptionLine(s)}</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
          </SafeAreaView>
        </View>
      </Modal>
    </SafeAreaView>
  )
}

function DocRow({ label, done, doc, busy, disabled, onAdd }: {
  label: string; done: boolean; doc?: CardDoc; busy: boolean; disabled: boolean; onAdd: () => void
}): ReactNode {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48 }}>
      <Text style={{ fontSize: 18, color: done ? C.ok : C.text3, width: 22 }}>{done ? '✓' : '○'}</Text>
      <View style={{ flex: 1 }}>
        <Text style={[U.body, { color: C.ink, fontWeight: '600' }]}>{label}</Text>
        {doc?.url ? (
          <TouchableOpacity onPress={() => void Linking.openURL(doc.url!)} accessibilityRole="link">
            <Text style={{ color: C.primary, fontSize: 13 }} numberOfLines={1}>View {doc.fileName ?? 'file'}</Text>
          </TouchableOpacity>
        ) : done ? <Text style={U.hint}>Marked received</Text> : <Text style={U.hint}>Not collected yet</Text>}
      </View>
      <View style={{ width: 110 }}>
        <Button label={busy ? '…' : done ? 'Replace' : 'Add'} disabled={disabled} onPress={onAdd} />
      </View>
    </View>
  )
}
