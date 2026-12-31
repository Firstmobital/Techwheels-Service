import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  Linking,
  Modal,
  Platform,
  ScrollView,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native'
import * as FileSystem from 'expo-file-system/legacy'
import * as Sharing from 'expo-sharing'
import { Icon } from '../ui/Icon'
import { VoiceNoteRecorder } from '../driver/VoiceNotes'
import {
  DAMAGED_PART_OPTIONS,
  WORKSHOP_BRANCHES,
  downloadClaimFormPdf,
  emptyAccidentData,
  fetchRcForClaim,
  formatRegNo,
  generateClaimFormPdf,
  getClaimApplication,
  listClaimApplications,
  listClaimInsurers,
  normalizeRegNo,
  saveClaimApplication,
  transcribeAccidentVoice,
  type ClaimAuthContext,
  type ClaimIntimationAccidentData,
  type ClaimIntimationApplication,
  type ClaimIntimationRcData,
  type ClaimIntimationSummaryRow,
  type GeneratedPdfInfo,
  type InsurerOption,
} from '../../lib/api/claimIntimationForm'

type Props = {
  auth: ClaimAuthContext
  initialRegNo?: string | null
  initialPhone?: string | null
  title?: string
  subtitle?: string
}

const EDITABLE_RC_FIELDS: Array<{ key: string; label: string; multiline?: boolean }> = [
  { key: 'owner_name', label: 'Owner / Insured Name' },
  { key: 'owner_father_name', label: "Father's Name" },
  { key: 'vehicle_manufacturer_name', label: 'Make / Manufacturer' },
  { key: 'model', label: 'Model' },
  { key: 'chassis', label: 'Chassis No.' },
  { key: 'engine', label: 'Engine No.' },
  { key: 'vehicle_insurance_company_name', label: 'RC Insurance Company' },
  { key: 'vehicle_insurance_policy_number', label: 'Policy Number' },
  { key: 'vehicle_insurance_upto', label: 'Policy Valid Upto' },
  { key: 'rc_financer', label: 'Financer / Hypothecation' },
  { key: 'vehicle_colour', label: 'Colour' },
  { key: 'type', label: 'Fuel Type' },
  { key: 'vehicle_manufacturing_month_year', label: 'Mfg. Month / Year' },
  { key: 'reg_date', label: 'Reg. Date' },
  { key: 'reg_authority', label: 'RTO Authority' },
  { key: 'present_address', label: 'Present Address', multiline: true },
]

async function openOrSharePdf(url: string, fileName: string) {
  if (Platform.OS === 'web') {
    await Linking.openURL(url)
    return
  }
  try {
    const safe = fileName.replace(/[^a-zA-Z0-9._-]+/g, '_')
    const target = `${FileSystem.cacheDirectory ?? ''}${safe}`
    if (target) {
      const dl = await FileSystem.downloadAsync(url, target)
      if (dl.status === 200 && (await Sharing.isAvailableAsync())) {
        await Sharing.shareAsync(dl.uri, {
          mimeType: 'application/pdf',
          dialogTitle: 'Share or Print Claim Form PDF',
          UTI: 'com.adobe.pdf',
        })
        return
      }
    }
  } catch {
    // Fallback to opening signed PDF directly in browser/viewer
  }
  await Linking.openURL(url)
}

export function ClaimIntimationFormView({
  auth,
  initialRegNo,
  initialPhone,
  title = 'Insurance Claim Intimation',
  subtitle = 'Enter your car number, fetch RC details automatically, add the 5 accident fields, and generate your filled Claim Form PDF.',
}: Props) {
  const [insurers, setInsurers] = useState<InsurerOption[]>([])
  const [insurerPickerOpen, setInsurerPickerOpen] = useState(false)
  const [history, setHistory] = useState<ClaimIntimationSummaryRow[]>([])
  const [historySearch, setHistorySearch] = useState('')
  const [loadingHistory, setLoadingHistory] = useState(false)

  const [appId, setAppId] = useState<number | null>(null)
  const [appNo, setAppNo] = useState<string | null>(null)
  const [regInput, setRegInput] = useState(() => normalizeRegNo(initialRegNo ?? ''))
  const [rtoIdspayId, setRtoIdspayId] = useState<string | null>(null)
  const [rcSource, setRcSource] = useState<'rto_idspay' | 'live' | 'manual'>('manual')
  const [rcFetchedAt, setRcFetchedAt] = useState<string | null>(null)
  const [rcSnapshot, setRcSnapshot] = useState<Record<string, unknown> | null>(null)
  const [rcData, setRcData] = useState<ClaimIntimationRcData>({})
  const [accident, setAccident] = useState<ClaimIntimationAccidentData>(() =>
    emptyAccidentData(initialPhone ?? ''),
  )
  const [insurerId, setInsurerId] = useState<number | null>(null)
  const [insurerName, setInsurerName] = useState('')
  const [editRcOpen, setEditRcOpen] = useState(false)
  const [lastPdf, setLastPdf] = useState<GeneratedPdfInfo | null>(null)

  const [fetchingRc, setFetchingRc] = useState(false)
  const [saving, setSaving] = useState(false)
  const [generatingPdf, setGeneratingPdf] = useState(false)
  const [notice, setNotice] = useState<{ tone: 'ok' | 'err' | 'info'; text: string } | null>(null)

  const [causeMode, setCauseMode] = useState<'ai' | 'manual'>('ai')
  const [transcribingVoice, setTranscribingVoice] = useState(false)
  const [rawVoiceTranscript, setRawVoiceTranscript] = useState('')
  const [voiceError, setVoiceError] = useState<string | null>(null)

  const handleVoiceRecorded = async (uri: string) => {
    setVoiceError(null)
    setTranscribingVoice(true)
    try {
      const base64 = await FileSystem.readAsStringAsync(uri, {
        encoding: FileSystem.EncodingType.Base64,
      })
      const isVideo = uri.toLowerCase().endsWith('.mp4')
      const res = await transcribeAccidentVoice(auth, {
        audio_base64: base64,
        mime_type: isVideo ? 'video/mp4' : 'audio/mp4',
        file_name: isVideo ? 'accident.mp4' : 'accident.m4a',
        damaged_parts: accident.damaged_parts,
        accident_place: accident.accident_place,
      })
      setRawVoiceTranscript(res.raw_transcript)
      setAccident((prev) => ({ ...prev, cause_of_loss: res.polished_cause }))
      setNotice({ tone: 'ok', text: 'AI converted your voice into a proper English accident reason.' })
    } catch (e) {
      setVoiceError(e instanceof Error ? e.message : 'Could not convert voice to text. Please try speaking again.')
    } finally {
      setTranscribingVoice(false)
    }
  }

  const selectedInsurer = useMemo(
    () => insurers.find((i) => i.id === insurerId) ?? null,
    [insurers, insurerId],
  )

  const loadHistory = useCallback(async () => {
    setLoadingHistory(true)
    try {
      const items = await listClaimApplications(auth, {
        search: historySearch.trim() || undefined,
        limit: 30,
      })
      setHistory(items)
    } catch {
      // Non-blocking
    } finally {
      setLoadingHistory(false)
    }
  }, [auth, historySearch])

  useEffect(() => {
    void listClaimInsurers(auth).then(setInsurers).catch(() => undefined)
  }, [auth])

  useEffect(() => {
    void loadHistory()
  }, [loadHistory])

  useEffect(() => {
    const clean = normalizeRegNo(initialRegNo ?? '')
    if (clean && !regInput && !appId) {
      setRegInput(clean)
    }
  }, [initialRegNo, regInput, appId])

  const resetForm = () => {
    setAppId(null)
    setAppNo(null)
    setRegInput(normalizeRegNo(initialRegNo ?? ''))
    setRtoIdspayId(null)
    setRcSource('manual')
    setRcFetchedAt(null)
    setRcSnapshot(null)
    setRcData({})
    setAccident(emptyAccidentData(initialPhone ?? ''))
    setInsurerId(null)
    setInsurerName('')
    setLastPdf(null)
    setNotice(null)
  }

  const handleFetchRc = async (forceRefresh = false) => {
    const clean = normalizeRegNo(regInput)
    if (clean.length < 4) {
      setNotice({ tone: 'err', text: 'Please enter a valid car registration number (e.g. RJ14AB1234).' })
      return
    }
    setFetchingRc(true)
    setNotice({ tone: 'info', text: 'Fetching car & insurance details from RC…' })
    try {
      const res = await fetchRcForClaim(auth, clean, forceRefresh)
      setRegInput(res.reg_no)
      setRtoIdspayId(res.rto_idspay_id)
      setRcSource(res.source)
      setRcFetchedAt(res.fetched_at)
      setRcSnapshot(res.data)
      setRcData(res.data)

      if (res.matched_insurer) {
        setInsurerId(res.matched_insurer.id)
        setInsurerName(res.matched_insurer.display_name)
      } else {
        setInsurerId(null)
        setInsurerName(String(res.data.vehicle_insurance_company_name ?? ''))
      }

      const ownerName = String(res.data.owner_name ?? '').trim()
      const rcMobile = String(res.data.mobile_number ?? '').replace(/\D/g, '').slice(-10)
      setAccident((prev) => ({
        ...prev,
        driver_name: prev.driver_same_as_owner && ownerName ? ownerName : prev.driver_name,
        customer_mobile: prev.customer_mobile || rcMobile,
      }))

      setNotice({
        tone: 'ok',
        text: `Car details fetched (${res.from_cache ? 'from RC cache' : 'live'}). Please fill the accident details below and tap Generate PDF.`,
      })
    } catch (e) {
      setNotice({
        tone: 'err',
        text: `${e instanceof Error ? e.message : 'RC lookup failed.'} You can tap "Edit RC details" to fill manually.`,
      })
      setEditRcOpen(true)
    } finally {
      setFetchingRc(false)
    }
  }

  const toggleDamagedPart = (part: string) => {
    setAccident((prev) => ({
      ...prev,
      damaged_parts: prev.damaged_parts.includes(part)
        ? prev.damaged_parts.filter((p) => p !== part)
        : [...prev.damaged_parts, part],
    }))
  }

  const buildPayload = () => {
    const cleanReg = normalizeRegNo(regInput || String(rcData.reg_no ?? ''))
    return {
      id: appId,
      reg_no: cleanReg,
      rto_idspay_id: rtoIdspayId,
      rc_source: rcSource,
      rc_fetched_at: rcFetchedAt,
      rc_snapshot: rcSnapshot,
      rc_data: { ...rcData, reg_no: cleanReg },
      accident_data: {
        ...accident,
        driver_name: accident.driver_same_as_owner
          ? (accident.driver_name.trim() || String(rcData.owner_name ?? '').trim())
          : accident.driver_name.trim(),
      },
      insurer_company_id: insurerId,
      insurer_display_name: selectedInsurer?.display_name ?? insurerName,
    }
  }

  const handleSaveDraft = async () => {
    const payload = buildPayload()
    if (payload.reg_no.length < 4) {
      setNotice({ tone: 'err', text: 'Enter the car registration number first.' })
      return
    }
    setSaving(true)
    setNotice(null)
    try {
      const saved = await saveClaimApplication(auth, { ...payload, status: 'draft' })
      setAppId(saved.id)
      setAppNo(saved.application_no)
      setNotice({ tone: 'ok', text: `Saved draft ${saved.application_no}.` })
      void loadHistory()
    } catch (e) {
      setNotice({ tone: 'err', text: e instanceof Error ? e.message : 'Could not save draft.' })
    } finally {
      setSaving(false)
    }
  }

  const handleGeneratePdf = async () => {
    const payload = buildPayload()
    if (payload.reg_no.length < 4) {
      setNotice({ tone: 'err', text: 'Enter the car registration number and fetch RC details first.' })
      return
    }
    setGeneratingPdf(true)
    setNotice({ tone: 'info', text: 'Generating filled Insurance Claim Form PDF…' })
    try {
      const res = await generateClaimFormPdf(auth, payload)
      setAppId(res.application.id)
      setAppNo(res.application.application_no)
      setLastPdf(res.pdf)
      setNotice({
        tone: 'ok',
        text: `Claim Form PDF ready (${res.application.application_no})! Print and sign at the workshop.`,
      })
      void loadHistory()
      await openOrSharePdf(res.pdf.url, res.pdf.file_name)
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Could not generate Claim Form PDF.'
      setNotice({ tone: 'err', text: msg })
      Alert.alert('Check Required Fields', msg)
    } finally {
      setGeneratingPdf(false)
    }
  }

  const handleOpenSaved = async (id: number) => {
    try {
      const app: ClaimIntimationApplication = await getClaimApplication(auth, id)
      setAppId(app.id)
      setAppNo(app.application_no)
      setRegInput(app.reg_no)
      setRtoIdspayId(app.rto_idspay_id)
      setRcSource(app.rc_source)
      setRcFetchedAt(app.rc_fetched_at)
      setRcSnapshot(app.rc_snapshot)
      setRcData(app.rc_data ?? {})
      setAccident({ ...emptyAccidentData(initialPhone ?? ''), ...(app.accident_data ?? {}) })
      setInsurerId(app.insurer_company_id)
      setInsurerName(app.insurer_display_name ?? String(app.rc_data?.vehicle_insurance_company_name ?? ''))
      setLastPdf(null)
      setNotice({ tone: 'info', text: `Loaded ${app.application_no} (${formatRegNo(app.reg_no)}).` })
    } catch (e) {
      setNotice({ tone: 'err', text: e instanceof Error ? e.message : 'Could not load record.' })
    }
  }

  const handleDownloadSavedPdf = async (row: ClaimIntimationSummaryRow) => {
    try {
      const res = await downloadClaimFormPdf(auth, row.id)
      await openOrSharePdf(res.url, res.file_name ?? `${row.application_no}.pdf`)
    } catch (e) {
      Alert.alert('PDF Unavailable', e instanceof Error ? e.message : 'Could not open PDF.')
    }
  }

  const hasRc = Object.keys(rcData).length > 0

  return (
    <View style={{ gap: 14, paddingBottom: 32 }}>
      {/* Intro header */}
      <View style={{ backgroundColor: '#0f172a', borderRadius: 16, padding: 16 }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <Text style={{ color: '#fff', fontSize: 18, fontWeight: '800', flex: 1 }}>{title}</Text>
          {appNo ? (
            <View style={{ backgroundColor: '#0ea5e9', paddingHorizontal: 10, paddingVertical: 3, borderRadius: 999 }}>
              <Text style={{ color: '#fff', fontSize: 11, fontWeight: '800' }}>{appNo}</Text>
            </View>
          ) : null}
        </View>
        <Text style={{ color: '#cbd5e1', fontSize: 12.5, lineHeight: 18, marginTop: 6 }}>{subtitle}</Text>
      </View>

      {/* Notice */}
      {notice ? (
        <View
          style={{
            padding: 12,
            borderRadius: 12,
            backgroundColor: notice.tone === 'ok' ? '#dcfce7' : notice.tone === 'err' ? '#fee2e2' : '#e0f2fe',
            borderWidth: 1,
            borderColor: notice.tone === 'ok' ? '#86efac' : notice.tone === 'err' ? '#fca5a5' : '#7dd3fc',
          }}
        >
          <Text
            style={{
              fontSize: 12.5,
              fontWeight: '700',
              color: notice.tone === 'ok' ? '#166534' : notice.tone === 'err' ? '#991b1b' : '#075985',
            }}
          >
            {notice.text}
          </Text>
        </View>
      ) : null}

      {/* STEP 1: RC Fetch */}
      <View style={{ backgroundColor: '#fff', borderRadius: 16, padding: 14, borderWidth: 1, borderColor: '#e2e8f0', gap: 10 }}>
        <Text style={{ fontSize: 14, fontWeight: '800', color: '#0f172a' }}>1. Car Registration Number</Text>
        <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
          <TextInput
            value={regInput}
            onChangeText={(t) => setRegInput(t.toUpperCase())}
            placeholder="RJ14 AB 1234"
            autoCapitalize="characters"
            autoCorrect={false}
            maxLength={16}
            style={{
              flex: 1,
              borderWidth: 2,
              borderColor: '#0f6680',
              borderRadius: 10,
              paddingHorizontal: 12,
              paddingVertical: 11,
              fontSize: 17,
              fontWeight: '800',
              letterSpacing: 1,
              color: '#0f172a',
              backgroundColor: '#f8fafc',
            }}
          />
          <TouchableOpacity
            disabled={fetchingRc}
            onPress={() => void handleFetchRc(false)}
            activeOpacity={0.85}
            style={{
              backgroundColor: '#0f6680',
              borderRadius: 10,
              paddingHorizontal: 14,
              paddingVertical: 13,
              minWidth: 104,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            {fetchingRc ? (
              <ActivityIndicator color="#fff" size="small" />
            ) : (
              <Text style={{ color: '#fff', fontWeight: '800', fontSize: 13.5 }}>Fetch RC</Text>
            )}
          </TouchableOpacity>
        </View>

        {/* Insurer selector */}
        <TouchableOpacity
          onPress={() => setInsurerPickerOpen(true)}
          activeOpacity={0.8}
          style={{
            borderWidth: 1,
            borderColor: '#cbd5e1',
            borderRadius: 10,
            padding: 11,
            backgroundColor: '#f8fafc',
            flexDirection: 'row',
            justifyContent: 'space-between',
            alignItems: 'center',
          }}
        >
          <View style={{ flex: 1, paddingRight: 8 }}>
            <Text style={{ fontSize: 11, fontWeight: '700', color: '#64748b' }}>INSURANCE COMPANY</Text>
            <Text style={{ fontSize: 14, fontWeight: '800', color: '#0f172a', marginTop: 2 }}>
              {selectedInsurer?.display_name || insurerName || 'Tap to choose insurance company'}
            </Text>
            {selectedInsurer ? (
              <Text style={{ fontSize: 11, fontWeight: '700', color: selectedInsurer.has_pdf ? '#059669' : '#b45309', marginTop: 2 }}>
                {selectedInsurer.has_pdf ? '✓ Official Claim Form PDF ready' : 'Uses Standard Motor Claim Form'}
              </Text>
            ) : null}
          </View>
          <Icon name="chevron-right" size={18} color="#64748b" />
        </TouchableOpacity>

        {/* Compact RC Summary Preview */}
        {hasRc ? (
          <View style={{ backgroundColor: '#f0f9ff', borderRadius: 12, padding: 11, borderWidth: 1, borderColor: '#bae6fd', gap: 4 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Text style={{ fontSize: 12, fontWeight: '800', color: '#0369a1' }}>AUTO-FILLED FROM RC</Text>
              <TouchableOpacity onPress={() => setEditRcOpen((v) => !v)}>
                <Text style={{ fontSize: 12, fontWeight: '800', color: '#0f6680' }}>
                  {editRcOpen ? 'Hide RC edit' : 'Edit RC details'}
                </Text>
              </TouchableOpacity>
            </View>
            <Text style={{ fontSize: 13, fontWeight: '800', color: '#0f172a' }}>
              {String(rcData.owner_name || '—')} · {String(rcData.model || rcData.vehicle_manufacturer_name || '—')}
            </Text>
            <Text style={{ fontSize: 12, color: '#334155' }}>
              Policy: {String(rcData.vehicle_insurance_policy_number || '—')} (Valid upto {String(rcData.vehicle_insurance_upto || '—')})
            </Text>
            <Text style={{ fontSize: 11.5, color: '#475569' }}>
              Chassis: {String(rcData.chassis || '—')} · Engine: {String(rcData.engine || '—')}
            </Text>
          </View>
        ) : (
          <TouchableOpacity onPress={() => setEditRcOpen((v) => !v)}>
            <Text style={{ fontSize: 12, fontWeight: '700', color: '#0f6680' }}>
              {editRcOpen ? 'Hide manual RC fields' : 'Or enter RC details manually'}
            </Text>
          </TouchableOpacity>
        )}

        {editRcOpen ? (
          <View style={{ gap: 8, paddingTop: 6, borderTopWidth: 1, borderTopColor: '#e2e8f0' }}>
            {EDITABLE_RC_FIELDS.map((f) => (
              <View key={f.key}>
                <Text style={{ fontSize: 11.5, fontWeight: '700', color: '#475569', marginBottom: 3 }}>{f.label}</Text>
                <TextInput
                  value={String(rcData[f.key] ?? '')}
                  multiline={f.multiline}
                  onChangeText={(t) => {
                    setRcData((prev) => ({ ...prev, [f.key]: t }))
                    if (f.key === 'owner_name' && accident.driver_same_as_owner) {
                      setAccident((a) => ({ ...a, driver_name: t }))
                    }
                  }}
                  style={{
                    borderWidth: 1,
                    borderColor: '#cbd5e1',
                    borderRadius: 8,
                    paddingHorizontal: 10,
                    paddingVertical: 8,
                    fontSize: 13.5,
                    color: '#0f172a',
                    backgroundColor: '#fff',
                  }}
                />
              </View>
            ))}
          </View>
        ) : null}
      </View>

      {/* STEP 2: 5-6 Quick Accident & Damage Fields */}
      <View style={{ backgroundColor: '#fff', borderRadius: 16, padding: 14, borderWidth: 1, borderColor: '#e2e8f0', gap: 11 }}>
        <Text style={{ fontSize: 14, fontWeight: '800', color: '#0f172a' }}>2. Accident &amp; Driver Details</Text>

        {/* Driver Name + Same as Owner */}
        <View>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
            <Text style={{ fontSize: 12, fontWeight: '700', color: '#334155' }}>Driver Name *</Text>
            <TouchableOpacity
              onPress={() => {
                const next = !accident.driver_same_as_owner
                setAccident((a) => ({
                  ...a,
                  driver_same_as_owner: next,
                  driver_name: next ? String(rcData.owner_name ?? a.driver_name) : a.driver_name,
                }))
              }}
              style={{
                paddingHorizontal: 10,
                paddingVertical: 3,
                borderRadius: 999,
                backgroundColor: accident.driver_same_as_owner ? '#0f6680' : '#f1f5f9',
              }}
            >
              <Text style={{ fontSize: 11, fontWeight: '700', color: accident.driver_same_as_owner ? '#fff' : '#334155' }}>
                {accident.driver_same_as_owner ? '✓ Same as Owner' : 'Same as Owner'}
              </Text>
            </TouchableOpacity>
          </View>
          <TextInput
            value={accident.driver_name}
            onChangeText={(t) => setAccident((a) => ({ ...a, driver_name: t, driver_same_as_owner: false }))}
            placeholder="Full name as on Driving Licence"
            style={{ borderWidth: 1, borderColor: '#cbd5e1', borderRadius: 9, paddingHorizontal: 11, paddingVertical: 9, fontSize: 14, color: '#0f172a' }}
          />
        </View>

        {/* DL No. & Mobile */}
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 12, fontWeight: '700', color: '#334155', marginBottom: 4 }}>Driving Licence No. *</Text>
            <TextInput
              value={accident.dl_no}
              onChangeText={(t) => setAccident((a) => ({ ...a, dl_no: t.toUpperCase() }))}
              autoCapitalize="characters"
              placeholder="RJ14 20180012345"
              style={{ borderWidth: 1, borderColor: '#cbd5e1', borderRadius: 9, paddingHorizontal: 11, paddingVertical: 9, fontSize: 13.5, color: '#0f172a' }}
            />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 12, fontWeight: '700', color: '#334155', marginBottom: 4 }}>Mobile No. *</Text>
            <TextInput
              value={accident.customer_mobile}
              onChangeText={(t) => setAccident((a) => ({ ...a, customer_mobile: t.replace(/[^\d]/g, '').slice(0, 10) }))}
              keyboardType="phone-pad"
              placeholder="10-digit mobile"
              maxLength={10}
              style={{ borderWidth: 1, borderColor: '#cbd5e1', borderRadius: 9, paddingHorizontal: 11, paddingVertical: 9, fontSize: 13.5, color: '#0f172a' }}
            />
          </View>
        </View>

        {/* Date & Time */}
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 12, fontWeight: '700', color: '#334155', marginBottom: 4 }}>Accident Date *</Text>
            <TextInput
              value={accident.accident_date}
              onChangeText={(t) => setAccident((a) => ({ ...a, accident_date: t }))}
              placeholder="YYYY-MM-DD"
              style={{ borderWidth: 1, borderColor: '#cbd5e1', borderRadius: 9, paddingHorizontal: 11, paddingVertical: 9, fontSize: 13.5, color: '#0f172a' }}
            />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 12, fontWeight: '700', color: '#334155', marginBottom: 4 }}>Time (Optional)</Text>
            <TextInput
              value={accident.accident_time}
              onChangeText={(t) => setAccident((a) => ({ ...a, accident_time: t }))}
              placeholder="e.g. 10:30 AM"
              style={{ borderWidth: 1, borderColor: '#cbd5e1', borderRadius: 9, paddingHorizontal: 11, paddingVertical: 9, fontSize: 13.5, color: '#0f172a' }}
            />
          </View>
        </View>

        {/* Place */}
        <View>
          <Text style={{ fontSize: 12, fontWeight: '700', color: '#334155', marginBottom: 4 }}>Place of Accident *</Text>
          <TextInput
            value={accident.accident_place}
            onChangeText={(t) => setAccident((a) => ({ ...a, accident_place: t }))}
            placeholder="Area, road, city"
            style={{ borderWidth: 1, borderColor: '#cbd5e1', borderRadius: 9, paddingHorizontal: 11, paddingVertical: 9, fontSize: 14, color: '#0f172a' }}
          />
        </View>

        {/* Cause: Two-mode toggle (Let AI Write via Speak vs I'll Write Myself) */}
        <View style={{ gap: 8 }}>
          <Text style={{ fontSize: 12, fontWeight: '700', color: '#334155' }}>How Did the Accident Happen? *</Text>
          <View style={{ flexDirection: 'row', backgroundColor: '#f1f5f9', borderRadius: 10, padding: 3, borderWidth: 1, borderColor: '#cbd5e1', gap: 4 }}>
            <TouchableOpacity
              onPress={() => setCauseMode('ai')}
              activeOpacity={0.85}
              style={{
                flex: 1,
                paddingVertical: 8,
                borderRadius: 7,
                alignItems: 'center',
                backgroundColor: causeMode === 'ai' ? '#0f6680' : 'transparent',
              }}
            >
              <Text style={{ fontSize: 12, fontWeight: '800', color: causeMode === 'ai' ? '#fff' : '#475569' }}>
                🎙️ Let AI Write (Speak)
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => setCauseMode('manual')}
              activeOpacity={0.85}
              style={{
                flex: 1,
                paddingVertical: 8,
                borderRadius: 7,
                alignItems: 'center',
                backgroundColor: causeMode === 'manual' ? '#0f172a' : 'transparent',
              }}
            >
              <Text style={{ fontSize: 12, fontWeight: '800', color: causeMode === 'manual' ? '#fff' : '#475569' }}>
                ✍️ I&apos;ll Write Myself
              </Text>
            </TouchableOpacity>
          </View>

          {causeMode === 'ai' ? (
            <View style={{ borderWidth: 1.5, borderColor: '#bae6fd', backgroundColor: '#f0f9ff', borderRadius: 12, padding: 12, gap: 10 }}>
              <Text style={{ fontSize: 12, fontWeight: '700', color: '#0c4a6e' }}>
                Speak in Hindi, Hinglish, or English — AI will write the proper English accident reason.
              </Text>

              {transcribingVoice ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8 }}>
                  <ActivityIndicator color="#0f6680" size="small" />
                  <Text style={{ fontSize: 12.5, fontWeight: '700', color: '#0369a1' }}>
                    AI is converting your voice into proper English…
                  </Text>
                </View>
              ) : (
                <VoiceNoteRecorder
                  disabled={transcribingVoice}
                  onRecorded={handleVoiceRecorded}
                />
              )}

              {voiceError ? (
                <View style={{ backgroundColor: '#fee2e2', borderWidth: 1, borderColor: '#fca5a5', borderRadius: 8, padding: 8 }}>
                  <Text style={{ fontSize: 12, fontWeight: '700', color: '#991b1b' }}>{voiceError}</Text>
                </View>
              ) : null}

              {accident.cause_of_loss ? (
                <View style={{ backgroundColor: '#fff', borderWidth: 1, borderColor: '#7dd3fc', borderRadius: 10, padding: 10, gap: 4 }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                    <Text style={{ fontSize: 10.5, fontWeight: '800', color: '#0369a1' }}>✓ AI-WRITTEN ACCIDENT REASON</Text>
                    <TouchableOpacity onPress={() => setCauseMode('manual')}>
                      <Text style={{ fontSize: 11, fontWeight: '800', color: '#0f6680' }}>Edit by hand</Text>
                    </TouchableOpacity>
                  </View>
                  <Text style={{ fontSize: 13.5, lineHeight: 19, color: '#0f172a', fontWeight: '600' }}>
                    {accident.cause_of_loss}
                  </Text>
                  {rawVoiceTranscript ? (
                    <Text style={{ fontSize: 11, color: '#64748b', fontStyle: 'italic', marginTop: 2 }}>
                      Spoken: &ldquo;{rawVoiceTranscript}&rdquo;
                    </Text>
                  ) : null}
                </View>
              ) : (
                <Text style={{ fontSize: 11.5, color: '#64748b' }}>
                  Voice-only mode: tap the microphone above and speak how the accident happened.
                </Text>
              )}
            </View>
          ) : (
            <TextInput
              value={accident.cause_of_loss}
              onChangeText={(t) => setAccident((a) => ({ ...a, cause_of_loss: t }))}
              multiline
              numberOfLines={3}
              placeholder="Brief description of what happened"
              style={{
                borderWidth: 1,
                borderColor: '#cbd5e1',
                borderRadius: 9,
                paddingHorizontal: 11,
                paddingVertical: 9,
                fontSize: 14,
                color: '#0f172a',
                minHeight: 72,
                textAlignVertical: 'top',
              }}
            />
          )}
        </View>

        {/* Damaged Areas chips */}
        <View>
          <Text style={{ fontSize: 12, fontWeight: '700', color: '#334155', marginBottom: 6 }}>Damaged Areas</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {DAMAGED_PART_OPTIONS.map((part) => {
              const active = accident.damaged_parts.includes(part)
              return (
                <TouchableOpacity
                  key={part}
                  onPress={() => toggleDamagedPart(part)}
                  style={{
                    paddingHorizontal: 10,
                    paddingVertical: 6,
                    borderRadius: 999,
                    backgroundColor: active ? '#0f6680' : '#f1f5f9',
                    borderWidth: 1,
                    borderColor: active ? '#0f6680' : '#cbd5e1',
                  }}
                >
                  <Text style={{ fontSize: 11.5, fontWeight: '700', color: active ? '#fff' : '#334155' }}>
                    {active ? '✓ ' : ''}{part}
                  </Text>
                </TouchableOpacity>
              )
            })}
          </View>
        </View>

        {/* Branch & KM */}
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 12, fontWeight: '700', color: '#334155', marginBottom: 4 }}>Odometer KM</Text>
            <TextInput
              value={accident.odometer_km}
              onChangeText={(t) => setAccident((a) => ({ ...a, odometer_km: t.replace(/\D/g, '') }))}
              keyboardType="numeric"
              placeholder="e.g. 24500"
              style={{ borderWidth: 1, borderColor: '#cbd5e1', borderRadius: 9, paddingHorizontal: 11, paddingVertical: 9, fontSize: 13.5, color: '#0f172a' }}
            />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 12, fontWeight: '700', color: '#334155', marginBottom: 4 }}>Workshop Branch</Text>
            <View style={{ flexDirection: 'row', gap: 4 }}>
              {WORKSHOP_BRANCHES.map((b) => {
                const active = accident.workshop_branch === b
                return (
                  <TouchableOpacity
                    key={b}
                    onPress={() => setAccident((a) => ({ ...a, workshop_branch: b }))}
                    style={{
                      flex: 1,
                      paddingVertical: 9,
                      borderRadius: 8,
                      alignItems: 'center',
                      backgroundColor: active ? '#0f172a' : '#f1f5f9',
                    }}
                  >
                    <Text style={{ fontSize: 10.5, fontWeight: '800', color: active ? '#fff' : '#334155' }} numberOfLines={1}>
                      {b.split(' ')[0]}
                    </Text>
                  </TouchableOpacity>
                )
              })}
            </View>
          </View>
        </View>

        {/* Police / Injury toggles */}
        <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
          <TouchableOpacity
            onPress={() => setAccident((a) => ({ ...a, police_reported: !a.police_reported }))}
            style={{
              paddingHorizontal: 11,
              paddingVertical: 7,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: accident.police_reported ? '#dc2626' : '#cbd5e1',
              backgroundColor: accident.police_reported ? '#fef2f2' : '#f8fafc',
            }}
          >
            <Text style={{ fontSize: 12, fontWeight: '700', color: accident.police_reported ? '#b91c1c' : '#334155' }}>
              {accident.police_reported ? '✓ Police FIR Reported' : 'Police FIR: No'}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => setAccident((a) => ({ ...a, third_party_injury: !a.third_party_injury }))}
            style={{
              paddingHorizontal: 11,
              paddingVertical: 7,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: accident.third_party_injury ? '#dc2626' : '#cbd5e1',
              backgroundColor: accident.third_party_injury ? '#fef2f2' : '#f8fafc',
            }}
          >
            <Text style={{ fontSize: 12, fontWeight: '700', color: accident.third_party_injury ? '#b91c1c' : '#334155' }}>
              {accident.third_party_injury ? '✓ Third-Party / Injury' : 'Injury / 3rd Party: No'}
            </Text>
          </TouchableOpacity>
        </View>
        {accident.police_reported ? (
          <TextInput
            value={accident.police_fir_no}
            onChangeText={(t) => setAccident((a) => ({ ...a, police_fir_no: t }))}
            placeholder="Police Station & FIR / GD Number"
            style={{ borderWidth: 1, borderColor: '#cbd5e1', borderRadius: 9, paddingHorizontal: 11, paddingVertical: 9, fontSize: 13.5, color: '#0f172a' }}
          />
        ) : null}
      </View>

      {/* Primary Action Buttons */}
      <View style={{ gap: 10 }}>
        <TouchableOpacity
          disabled={generatingPdf || saving}
          onPress={() => void handleGeneratePdf()}
          activeOpacity={0.85}
          style={{
            backgroundColor: '#ffd23f',
            borderRadius: 12,
            paddingVertical: 15,
            alignItems: 'center',
            justifyContent: 'center',
            flexDirection: 'row',
            gap: 8,
          }}
        >
          {generatingPdf ? (
            <ActivityIndicator color="#191c47" size="small" />
          ) : (
            <Icon name="file-text" size={18} color="#191c47" strokeWidth={2.4} />
          )}
          <Text style={{ color: '#191c47', fontSize: 15, fontWeight: '900' }}>
            {generatingPdf ? 'Generating Filled Claim PDF…' : 'Save & Generate Claim Form PDF'}
          </Text>
        </TouchableOpacity>

        <View style={{ flexDirection: 'row', gap: 10 }}>
          <TouchableOpacity
            disabled={saving || generatingPdf}
            onPress={() => void handleSaveDraft()}
            style={{ flex: 1, backgroundColor: '#fff', borderWidth: 1, borderColor: '#cbd5e1', borderRadius: 10, paddingVertical: 11, alignItems: 'center' }}
          >
            <Text style={{ color: '#334155', fontWeight: '800', fontSize: 13 }}>{saving ? 'Saving…' : 'Save Draft'}</Text>
          </TouchableOpacity>
          {lastPdf ? (
            <TouchableOpacity
              onPress={() => void openOrSharePdf(lastPdf.url, lastPdf.file_name)}
              style={{ flex: 1, backgroundColor: '#0f6680', borderRadius: 10, paddingVertical: 11, alignItems: 'center' }}
            >
              <Text style={{ color: '#fff', fontWeight: '800', fontSize: 13 }}>Open / Share PDF</Text>
            </TouchableOpacity>
          ) : (
            <TouchableOpacity
              onPress={resetForm}
              style={{ flex: 1, backgroundColor: '#f8fafc', borderWidth: 1, borderColor: '#e2e8f0', borderRadius: 10, paddingVertical: 11, alignItems: 'center' }}
            >
              <Text style={{ color: '#475569', fontWeight: '700', fontSize: 13 }}>Reset Form</Text>
            </TouchableOpacity>
          )}
        </View>
      </View>

      {/* Saved / Recent Intimations */}
      <View style={{ backgroundColor: '#fff', borderRadius: 16, padding: 14, borderWidth: 1, borderColor: '#e2e8f0', gap: 10 }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <Text style={{ fontSize: 14, fontWeight: '800', color: '#0f172a' }}>
            {auth.mode === 'customer' ? 'Your Claim Intimations' : 'Recent Intimations (Customer & Advisor)'}
          </Text>
          <TouchableOpacity onPress={() => void loadHistory()}>
            <Text style={{ fontSize: 12, fontWeight: '800', color: '#0f6680' }}>Refresh</Text>
          </TouchableOpacity>
        </View>

        {auth.mode === 'staff' ? (
          <TextInput
            value={historySearch}
            onChangeText={setHistorySearch}
            onSubmitEditing={() => void loadHistory()}
            placeholder="Search CI no., RC no., owner…"
            style={{ borderWidth: 1, borderColor: '#cbd5e1', borderRadius: 9, paddingHorizontal: 10, paddingVertical: 8, fontSize: 13, color: '#0f172a' }}
          />
        ) : null}

        {loadingHistory && !history.length ? (
          <ActivityIndicator color="#0f6680" />
        ) : !history.length ? (
          <Text style={{ fontSize: 12.5, color: '#64748b' }}>No claim intimations saved yet.</Text>
        ) : (
          history.map((item) => (
            <View
              key={item.id}
              style={{ borderWidth: 1, borderColor: '#e2e8f0', borderRadius: 12, padding: 11, gap: 4, backgroundColor: '#f8fafc' }}
            >
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                <Text style={{ fontSize: 14, fontWeight: '800', color: '#0f172a' }}>
                  {formatRegNo(item.reg_no)} · {item.application_no}
                </Text>
                <Text style={{ fontSize: 11, fontWeight: '700', color: item.submitted_by_kind === 'customer' ? '#b45309' : '#475569' }}>
                  {item.submitted_by_kind === 'customer' ? 'Customer' : 'Advisor'}
                </Text>
              </View>
              <Text style={{ fontSize: 12, color: '#334155' }}>
                {item.owner_name || '—'} · {item.insurer_display_name || 'Insurer pending'}
              </Text>
              <View style={{ flexDirection: 'row', gap: 8, marginTop: 6 }}>
                <TouchableOpacity
                  onPress={() => void handleOpenSaved(item.id)}
                  style={{ flex: 1, borderWidth: 1, borderColor: '#cbd5e1', backgroundColor: '#fff', borderRadius: 8, paddingVertical: 7, alignItems: 'center' }}
                >
                  <Text style={{ fontSize: 12, fontWeight: '700', color: '#334155' }}>Open / Edit</Text>
                </TouchableOpacity>
                {item.generated_pdf_path ? (
                  <TouchableOpacity
                    onPress={() => void handleDownloadSavedPdf(item)}
                    style={{ flex: 1, backgroundColor: '#0f6680', borderRadius: 8, paddingVertical: 7, alignItems: 'center' }}
                  >
                    <Text style={{ fontSize: 12, fontWeight: '800', color: '#fff' }}>Print / Share PDF</Text>
                  </TouchableOpacity>
                ) : null}
              </View>
            </View>
          ))
        )}
      </View>

      {/* Insurer Picker Modal */}
      <Modal visible={insurerPickerOpen} animationType="slide" transparent onRequestClose={() => setInsurerPickerOpen(false)}>
        <View style={{ flex: 1, backgroundColor: 'rgba(15,23,42,0.5)', justifyContent: 'flex-end' }}>
          <View style={{ backgroundColor: '#fff', borderTopLeftRadius: 20, borderTopRightRadius: 20, maxHeight: '75%', padding: 16 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <Text style={{ fontSize: 16, fontWeight: '800', color: '#0f172a' }}>Select Insurance Company</Text>
              <TouchableOpacity onPress={() => setInsurerPickerOpen(false)}>
                <Text style={{ fontSize: 14, fontWeight: '800', color: '#0f6680' }}>Close</Text>
              </TouchableOpacity>
            </View>
            <ScrollView>
              {insurers.map((ins) => (
                <TouchableOpacity
                  key={ins.id}
                  onPress={() => {
                    setInsurerId(ins.id)
                    setInsurerName(ins.display_name)
                    setInsurerPickerOpen(false)
                  }}
                  style={{
                    paddingVertical: 12,
                    borderBottomWidth: 1,
                    borderBottomColor: '#f1f5f9',
                    flexDirection: 'row',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                  }}
                >
                  <Text style={{ fontSize: 14, fontWeight: insurerId === ins.id ? '900' : '600', color: '#0f172a' }}>
                    {ins.display_name}
                  </Text>
                  <Text style={{ fontSize: 11, fontWeight: '700', color: ins.has_pdf ? '#059669' : '#64748b' }}>
                    {ins.has_pdf ? 'Official PDF' : 'Standard'}
                  </Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </View>
  )
}
