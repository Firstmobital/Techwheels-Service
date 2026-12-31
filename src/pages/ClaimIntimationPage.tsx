import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  DAMAGED_PART_OPTIONS,
  RC_FIELD_GROUPS,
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
  type ClaimIntimationAccidentData,
  type ClaimIntimationApplication,
  type ClaimIntimationRcData,
  type ClaimIntimationSummaryRow,
  type GeneratedPdfInfo,
  type InsurerOption,
} from '../lib/api/claimIntimationForm'
import { TMI_DAMAGE } from '../lib/api/bodyshopTmiIntimation'
import { claimIntimationProblems, INDIAN_STATES, savedPoliceCase, savedThirdParty, tmiByHandReasons, tmiDescription } from '../lib/claimIntimationTmi'

const PDF_MODE_LABELS: Record<string, string> = {
  acroform: 'Official Insurer Form Auto-Filled',
  overlay: 'Official Insurer Form Stamped',
  schedule_with_template: 'Auto-Filled Schedule + Official Insurer Form',
  standard_form: 'Standard Motor Claim Form',
}

function fmtDateTimeIst(iso: string | null | undefined): string {
  if (!iso) return ''
  try {
    return new Date(iso).toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    })
  } catch {
    return iso
  }
}

function displayRcValue(val: unknown, kind?: 'text' | 'textarea' | 'boolean' | 'json'): string {
  if (val === null || val === undefined) return ''
  if (kind === 'json') {
    if (typeof val === 'string') return val
    try {
      return JSON.stringify(val)
    } catch {
      return ''
    }
  }
  if (kind === 'boolean') {
    if (val === true) return 'true'
    if (val === false) return 'false'
    return ''
  }
  return String(val)
}

export default function ClaimIntimationPage() {
  const [insurers, setInsurers] = useState<InsurerOption[]>([])
  const [history, setHistory] = useState<ClaimIntimationSummaryRow[]>([])
  const [historySearch, setHistorySearch] = useState('')
  const [historyFilter, setHistoryFilter] = useState<'' | 'customer' | 'staff'>('')
  const [loadingHistory, setLoadingHistory] = useState(false)

  // Active application form state
  const [appId, setAppId] = useState<number | null>(null)
  const [appNo, setAppNo] = useState<string | null>(null)
  const [regInput, setRegInput] = useState('')
  const [rtoIdspayId, setRtoIdspayId] = useState<string | null>(null)
  const [rcSource, setRcSource] = useState<'rto_idspay' | 'live' | 'manual'>('manual')
  const [rcFetchedAt, setRcFetchedAt] = useState<string | null>(null)
  const [rcSnapshot, setRcSnapshot] = useState<Record<string, unknown> | null>(null)
  const [rcData, setRcData] = useState<ClaimIntimationRcData>({})
  const [accident, setAccident] = useState<ClaimIntimationAccidentData>(() => emptyAccidentData())
  const [insurerId, setInsurerId] = useState<number | null>(null)
  const [insurerName, setInsurerName] = useState('')
  const [showAllRcFields, setShowAllRcFields] = useState(false)
  const [lastPdf, setLastPdf] = useState<GeneratedPdfInfo | null>(null)

  const [fetchingRc, setFetchingRc] = useState(false)
  const [saving, setSaving] = useState(false)
  const [generatingPdf, setGeneratingPdf] = useState(false)
  const [notice, setNotice] = useState<{ tone: 'ok' | 'err' | 'info'; text: string } | null>(null)

  // Voice-to-AI cause of accident mode: 'ai' (speak only) vs 'manual' (type by hand)
  const [causeMode, setCauseMode] = useState<'ai' | 'manual'>('ai')
  const [recordingVoice, setRecordingVoice] = useState(false)
  const [recordingSec, setRecordingSec] = useState(0)
  const [transcribingVoice, setTranscribingVoice] = useState(false)
  const [rawVoiceTranscript, setRawVoiceTranscript] = useState('')
  const [voiceError, setVoiceError] = useState<string | null>(null)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const timerRef = useRef<number | null>(null)

  const stopTracks = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current)
      timerRef.current = null
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop())
      streamRef.current = null
    }
  }, [])

  useEffect(() => {
    return () => {
      try {
        if (recorderRef.current && recorderRef.current.state !== 'inactive') {
          recorderRef.current.stop()
        }
      } catch {
        // ignore unmount stop errors
      }
      stopTracks()
    }
  }, [stopTracks])

  const startVoiceRecording = async () => {
    setVoiceError(null)
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setVoiceError('Microphone recording is not supported in this browser. Switch to "I\'ll Write Myself" to type.')
      return
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      streamRef.current = stream
      const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg']
      const mimeType = candidates.find((m) => MediaRecorder.isTypeSupported(m)) ?? ''
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream)
      chunksRef.current = []
      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data)
      }
      recorder.onstop = async () => {
        stopTracks()
        setRecordingVoice(false)
        const recordedMime = recorder.mimeType || mimeType || 'audio/webm'
        const blob = new Blob(chunksRef.current, { type: recordedMime })
        chunksRef.current = []
        if (blob.size < 400) {
          setVoiceError('Recording was too short. Please tap Speak and explain the accident for at least 2 seconds.')
          return
        }
        setTranscribingVoice(true)
        setVoiceError(null)
        try {
          const base64 = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader()
            reader.onloadend = () => resolve(String(reader.result ?? ''))
            reader.onerror = () => reject(new Error('Could not read audio recording.'))
            reader.readAsDataURL(blob)
          })
          const res = await transcribeAccidentVoice({
            audio_base64: base64,
            mime_type: recordedMime,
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
      recorderRef.current = recorder
      recorder.start()
      setRecordingSec(0)
      setRecordingVoice(true)
      const started = Date.now()
      timerRef.current = window.setInterval(() => {
        const secs = Math.floor((Date.now() - started) / 1000)
        setRecordingSec(secs)
        if (secs >= 120 && recorderRef.current?.state === 'recording') {
          recorderRef.current.stop()
        }
      }, 500)
    } catch (e) {
      stopTracks()
      setRecordingVoice(false)
      setVoiceError(
        e instanceof Error && e.name === 'NotAllowedError'
          ? 'Microphone permission was denied. Please allow microphone access in your browser and try again.'
          : 'Could not access microphone. Please check your device settings or switch to "I\'ll Write Myself".',
      )
    }
  }

  const stopVoiceRecording = () => {
    if (recorderRef.current && recorderRef.current.state === 'recording') {
      recorderRef.current.stop()
    }
  }

  const selectedInsurer = useMemo(
    () => insurers.find((i) => i.id === insurerId) ?? null,
    [insurers, insurerId],
  )

  const tmi = accident.policy_type === 'TMI'
  const byHand = tmiByHandReasons(accident)

  const loadHistory = useCallback(async (search = historySearch, filter = historyFilter) => {
    setLoadingHistory(true)
    try {
      const items = await listClaimApplications({ search, submitted_by_kind: filter, limit: 60 })
      setHistory(items)
    } catch {
      // Non-fatal on initial load
    } finally {
      setLoadingHistory(false)
    }
  }, [historySearch, historyFilter])

  useEffect(() => {
    void listClaimInsurers().then(setInsurers).catch(() => undefined)
  }, [])

  useEffect(() => {
    const t = window.setTimeout(() => void loadHistory(historySearch, historyFilter), 200)
    return () => window.clearTimeout(t)
  }, [historySearch, historyFilter, loadHistory])

  const resetForm = () => {
    stopVoiceRecording()
    setAppId(null)
    setAppNo(null)
    setRegInput('')
    setRtoIdspayId(null)
    setRcSource('manual')
    setRcFetchedAt(null)
    setRcSnapshot(null)
    setRcData({})
    setAccident(emptyAccidentData())
    setInsurerId(null)
    setInsurerName('')
    setLastPdf(null)
    setRawVoiceTranscript('')
    setVoiceError(null)
    setNotice(null)
  }

  const applyApplication = (app: ClaimIntimationApplication) => {
    setAppId(app.id)
    setAppNo(app.application_no)
    setRegInput(app.reg_no)
    setRtoIdspayId(app.rto_idspay_id)
    setRcSource(app.rc_source)
    setRcFetchedAt(app.rc_fetched_at)
    setRcSnapshot(app.rc_snapshot)
    setRcData(app.rc_data ?? {})
    const saved = app.accident_data ?? {}
    setAccident({ ...emptyAccidentData(), ...saved, third_party: savedThirdParty(saved), police_case: savedPoliceCase(saved) })
    setInsurerId(app.insurer_company_id)
    setInsurerName(app.insurer_display_name ?? String(app.rc_data?.vehicle_insurance_company_name ?? ''))
    setLastPdf(null)
    setNotice({ tone: 'info', text: `Loaded ${app.application_no} (${formatRegNo(app.reg_no)}).` })
  }

  const handleOpenSaved = async (id: number) => {
    setNotice(null)
    try {
      const app = await getClaimApplication(id)
      applyApplication(app)
      window.scrollTo({ top: 0, behavior: 'smooth' })
    } catch (e) {
      setNotice({ tone: 'err', text: e instanceof Error ? e.message : 'Could not open application.' })
    }
  }

  const handleQuickDownload = async (id: number) => {
    setNotice(null)
    try {
      const res = await downloadClaimFormPdf(id)
      window.open(res.url, '_blank', 'noopener,noreferrer')
    } catch (e) {
      setNotice({ tone: 'err', text: e instanceof Error ? e.message : 'Could not open PDF.' })
    }
  }

  const handleFetchRc = async (forceRefresh = false) => {
    const clean = normalizeRegNo(regInput)
    if (clean.length < 4) {
      setNotice({ tone: 'err', text: 'Enter a valid vehicle registration number first (e.g. RJ14AB1234).' })
      return
    }
    setFetchingRc(true)
    setNotice({ tone: 'info', text: forceRefresh ? 'Refreshing live RC details from IDSPay (~7s)…' : 'Fetching RC details…' })
    try {
      const res = await fetchRcForClaim(clean, forceRefresh)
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
        text: `${res.from_cache ? 'Loaded from RC cache' : 'Fetched live from IDSPay'} for ${formatRegNo(res.reg_no)}${
          res.matched_insurer
            ? ` · Matched insurer: ${res.matched_insurer.display_name}${res.matched_insurer.has_pdf ? ' (Claim Form PDF ready)' : ''}`
            : ''
        }.`,
      })
    } catch (e) {
      setNotice({
        tone: 'err',
        text: `${e instanceof Error ? e.message : 'RC lookup failed.'} You can still fill the details manually below.`,
      })
    } finally {
      setFetchingRc(false)
    }
  }

  const updateRcField = (key: string, rawVal: string, kind?: 'text' | 'textarea' | 'boolean' | 'json') => {
    let nextVal: unknown = rawVal
    if (kind === 'boolean') {
      nextVal = rawVal === 'true' ? true : rawVal === 'false' ? false : null
    } else if (kind === 'json') {
      try {
        nextVal = rawVal.trim() ? JSON.parse(rawVal) : null
      } catch {
        nextVal = rawVal
      }
    }
    setRcData((prev) => {
      const updated = { ...prev, [key]: nextVal }
      if (key === 'owner_name' && accident.driver_same_as_owner) {
        setAccident((a) => ({ ...a, driver_name: String(rawVal) }))
      }
      return updated
    })
  }

  const toggleDamagedPart = (part: string) => {
    setAccident((prev) => {
      const exists = prev.damaged_parts.includes(part)
      return {
        ...prev,
        damaged_parts: exists
          ? prev.damaged_parts.filter((p) => p !== part)
          : [...prev.damaged_parts, part],
      }
    })
  }

  const buildPayload = () => {
    const cleanReg = normalizeRegNo(regInput || String(rcData.reg_no ?? ''))
    const effectiveAccident: ClaimIntimationAccidentData = {
      ...accident,
      driver_name: accident.driver_same_as_owner
        ? (accident.driver_name.trim() || String(rcData.owner_name ?? '').trim())
        : accident.driver_name.trim(),
    }
    return {
      id: appId,
      reg_no: cleanReg,
      rto_idspay_id: rtoIdspayId,
      rc_source: rcSource,
      rc_fetched_at: rcFetchedAt,
      rc_snapshot: rcSnapshot,
      rc_data: { ...rcData, reg_no: cleanReg },
      accident_data: effectiveAccident,
      insurer_company_id: insurerId,
      insurer_display_name: selectedInsurer?.display_name ?? insurerName,
    }
  }

  const handleSaveDraft = async () => {
    const payload = buildPayload()
    if (payload.reg_no.length < 4) {
      setNotice({ tone: 'err', text: 'Enter a valid registration number before saving.' })
      return
    }
    setSaving(true)
    setNotice(null)
    try {
      const saved = await saveClaimApplication({ ...payload, status: 'draft' })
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
      setNotice({ tone: 'err', text: 'Enter the vehicle registration number and fetch RC details first.' })
      return
    }
    const problems = claimIntimationProblems(payload.accident_data, String(rcData.vehicle_insurance_policy_number ?? ''))
    if (problems.length) {
      setNotice({ tone: 'err', text: problems.join(' ') })
      window.scrollTo({ top: 0, behavior: 'smooth' })
      return
    }
    setGeneratingPdf(true)
    setNotice({ tone: 'info', text: 'Generating filled Insurance Claim Form PDF…' })
    try {
      const res = await generateClaimFormPdf(payload)
      setAppId(res.application.id)
      setAppNo(res.application.application_no)
      setLastPdf(res.pdf)
      setNotice({
        tone: 'ok',
        text: `PDF ready (${res.application.application_no} · ${PDF_MODE_LABELS[res.pdf.mode] ?? res.pdf.mode}, ${res.pdf.page_count} page${res.pdf.page_count === 1 ? '' : 's'}). Print and take customer signature.`,
      })
      window.open(res.pdf.url, '_blank', 'noopener,noreferrer')
      void loadHistory()
    } catch (e) {
      setNotice({ tone: 'err', text: e instanceof Error ? e.message : 'Could not generate PDF.' })
    } finally {
      setGeneratingPdf(false)
    }
  }

  const rcPopulated = Object.keys(rcData).length > 0

  return (
    <div style={{ maxWidth: 1360, margin: '0 auto', padding: '1.25rem 1rem 3rem' }}>
      {/* Header */}
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem', marginBottom: '1.25rem' }}>
        <div>
          <h1 style={{ margin: 0, fontSize: '1.45rem', fontWeight: 800, color: '#0f172a' }}>
            Claim Intimation · Fast RC Auto-Fill &amp; Insurer PDF
          </h1>
          <p style={{ margin: '0.2rem 0 0', fontSize: '0.88rem', color: '#475569' }}>
            Enter the car registration number, fetch all RC &amp; policy details automatically, add the accident details, and generate the filled claim form PDF for printout &amp; customer signature.
          </p>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
          {appNo && (
            <span style={{ background: '#e0f2fe', color: '#0369a1', fontWeight: 700, fontSize: '0.8rem', padding: '0.3rem 0.7rem', borderRadius: 999 }}>
              Editing {appNo}
            </span>
          )}
          <button
            type="button"
            onClick={resetForm}
            style={{ background: '#fff', border: '1px solid #cbd5e1', borderRadius: 8, padding: '0.5rem 0.9rem', fontWeight: 700, fontSize: '0.84rem', color: '#334155', cursor: 'pointer' }}
          >
            + New Intimation
          </button>
        </div>
      </div>

      {/* Status Notice */}
      {notice && (
        <div
          role={notice.tone === 'err' ? 'alert' : 'status'}
          style={{
            marginBottom: '1rem',
            padding: '0.75rem 1rem',
            borderRadius: 10,
            fontWeight: 600,
            fontSize: '0.88rem',
            background: notice.tone === 'ok' ? '#dcfce7' : notice.tone === 'err' ? '#fee2e2' : '#e0f2fe',
            color: notice.tone === 'ok' ? '#166534' : notice.tone === 'err' ? '#991b1b' : '#075985',
            border: `1px solid ${notice.tone === 'ok' ? '#86efac' : notice.tone === 'err' ? '#fca5a5' : '#7dd3fc'}`,
          }}
        >
          {notice.text}
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.85fr) minmax(300px, 1fr)', gap: '1.25rem', alignItems: 'start' }}>
        {/* LEFT COLUMN: 3-Step Fast Claim Form */}
        <div style={{ display: 'grid', gap: '1rem' }}>
          {/* STEP 1: RC Lookup & Insurer */}
          <section style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 14, padding: '1.1rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.75rem', flexWrap: 'wrap', gap: '0.5rem' }}>
              <h2 style={{ margin: 0, fontSize: '1.02rem', fontWeight: 800, color: '#0f172a' }}>
                1. Vehicle Registration Number &amp; Insurance Company
              </h2>
              {rcFetchedAt && (
                <span style={{ fontSize: '0.75rem', fontWeight: 700, padding: '0.2rem 0.6rem', borderRadius: 999, background: rcSource === 'live' ? '#dcfce7' : '#f1f5f9', color: rcSource === 'live' ? '#166534' : '#334155' }}>
                  {rcSource === 'live' ? 'Live IDSPay' : 'RC Cache'} · {fmtDateTimeIst(rcFetchedAt)}
                </span>
              )}
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(200px, 1fr) auto auto', gap: '0.6rem', alignItems: 'end' }}>
              <label style={{ display: 'grid', gap: '0.3rem', fontSize: '0.82rem', fontWeight: 700, color: '#334155' }}>
                Registration Number (RC No.)
                <input
                  value={regInput}
                  onChange={(e) => setRegInput(e.target.value.toUpperCase())}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void handleFetchRc(false) } }}
                  placeholder="RJ14 AB 1234"
                  maxLength={16}
                  style={{
                    fontSize: '1.15rem',
                    fontWeight: 800,
                    letterSpacing: '0.06em',
                    textTransform: 'uppercase',
                    padding: '0.6rem 0.8rem',
                    borderRadius: 9,
                    border: '2px solid #0f6680',
                    color: '#0f172a',
                  }}
                />
              </label>
              <button
                type="button"
                disabled={fetchingRc}
                onClick={() => void handleFetchRc(false)}
                style={{
                  minHeight: 46,
                  padding: '0 1.25rem',
                  borderRadius: 9,
                  border: 0,
                  background: '#0f6680',
                  color: '#fff',
                  fontWeight: 800,
                  fontSize: '0.9rem',
                  cursor: fetchingRc ? 'wait' : 'pointer',
                }}
              >
                {fetchingRc ? 'Fetching RC…' : 'Fetch RC Details'}
              </button>
              {rcPopulated && (
                <button
                  type="button"
                  disabled={fetchingRc}
                  onClick={() => void handleFetchRc(true)}
                  title="Force fresh live lookup from IDSPay"
                  style={{
                    minHeight: 46,
                    padding: '0 0.85rem',
                    borderRadius: 9,
                    border: '1px solid #cbd5e1',
                    background: '#f8fafc',
                    color: '#334155',
                    fontWeight: 700,
                    fontSize: '0.8rem',
                    cursor: fetchingRc ? 'wait' : 'pointer',
                  }}
                >
                  Refresh Live
                </button>
              )}
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.3fr) minmax(0, 1fr)', gap: '0.75rem', marginTop: '0.9rem' }}>
              <label style={{ display: 'grid', gap: '0.3rem', fontSize: '0.82rem', fontWeight: 700, color: '#334155' }}>
                Insurance Company (Claim Form Template)
                <select
                  value={insurerId ?? ''}
                  onChange={(e) => {
                    const id = Number(e.target.value) || null
                    setInsurerId(id)
                    const hit = insurers.find((i) => i.id === id)
                    if (hit) setInsurerName(hit.display_name)
                  }}
                  style={{ padding: '0.55rem 0.7rem', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: '0.88rem', background: '#fff' }}
                >
                  <option value="">-- Auto-matched or select insurer --</option>
                  {insurers.map((ins) => (
                    <option key={ins.id} value={ins.id}>
                      {ins.display_name} {ins.has_pdf ? '✓ (Claim Form PDF on file)' : '(Standard Form)'}
                    </option>
                  ))}
                </select>
              </label>
              <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', gap: '0.25rem' }}>
                {selectedInsurer ? (
                  <div style={{
                    padding: '0.55rem 0.75rem',
                    borderRadius: 8,
                    fontSize: '0.8rem',
                    fontWeight: 700,
                    background: selectedInsurer.has_pdf ? '#ecfdf5' : '#fffbeb',
                    color: selectedInsurer.has_pdf ? '#065f46' : '#92400e',
                    border: `1px solid ${selectedInsurer.has_pdf ? '#a7f3d0' : '#fde68a'}`,
                  }}>
                    {selectedInsurer.has_pdf
                      ? `Official PDF linked: ${selectedInsurer.pdf_name || selectedInsurer.display_name}`
                      : `No blank PDF uploaded for ${selectedInsurer.display_name} yet — generates Standard Claim Form`}
                  </div>
                ) : insurerName ? (
                  <div style={{ padding: '0.55rem 0.75rem', borderRadius: 8, fontSize: '0.8rem', background: '#f8fafc', border: '1px solid #e2e8f0', color: '#475569' }}>
                    RC Insurer: <strong>{insurerName}</strong> (pick matching company to attach official PDF)
                  </div>
                ) : null}
              </div>
            </div>
          </section>

          {/* STEP 2: The 5-6 Accident & Damage Fields */}
          <section style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 14, padding: '1.1rem' }}>
            <h2 style={{ margin: '0 0 0.75rem', fontSize: '1.02rem', fontWeight: 800, color: '#0f172a' }}>
              2. Accident, Driver &amp; Damage Details (Required for Claim Intimation)
            </h2>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '0.75rem' }}>
              <label style={{ display: 'grid', gap: '0.3rem', fontSize: '0.82rem', fontWeight: 700, color: '#334155', alignContent: 'start' }}>
                <span>Policy Type <span style={{ color: '#dc2626' }}>*</span></span>
                <select
                  value={accident.policy_type}
                  onChange={(e) => setAccident((a) => ({ ...a, policy_type: e.target.value as ClaimIntimationAccidentData['policy_type'] }))}
                  style={{ padding: '0.5rem 0.7rem', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: '0.88rem', background: '#fff' }}
                >
                  <option value="">Choose</option>
                  <option value="TMI">TMI</option>
                  <option value="Non-TMI">Non-TMI</option>
                </select>
              </label>
              <label style={{ display: 'grid', gap: '0.3rem', fontSize: '0.82rem', fontWeight: 700, color: '#334155' }}>
                <span>Driver Name <span style={{ color: '#dc2626' }}>*</span></span>
                <input
                  value={accident.driver_name}
                  onChange={(e) => setAccident((a) => ({ ...a, driver_name: e.target.value, driver_same_as_owner: false }))}
                  placeholder="Full name as on Driving Licence"
                  style={{ padding: '0.5rem 0.7rem', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: '0.88rem' }}
                />
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', fontWeight: 600, fontSize: '0.76rem', color: '#0f6680', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={accident.driver_same_as_owner}
                    onChange={(e) => {
                      const checked = e.target.checked
                      setAccident((a) => ({
                        ...a,
                        driver_same_as_owner: checked,
                        driver_name: checked ? String(rcData.owner_name ?? a.driver_name) : a.driver_name,
                      }))
                    }}
                  />
                  Same as Registered Owner
                </label>
              </label>

              <label style={{ display: 'grid', gap: '0.3rem', fontSize: '0.82rem', fontWeight: 700, color: '#334155', alignContent: 'start' }}>
                <span>Driving Licence No. <span style={{ color: '#dc2626' }}>*</span></span>
                <input
                  value={accident.dl_no}
                  onChange={(e) => setAccident((a) => ({ ...a, dl_no: e.target.value.toUpperCase() }))}
                  placeholder="RJ14 20180012345"
                  style={{ padding: '0.5rem 0.7rem', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: '0.88rem', textTransform: 'uppercase' }}
                />
              </label>

              <label style={{ display: 'grid', gap: '0.3rem', fontSize: '0.82rem', fontWeight: 700, color: '#334155', alignContent: 'start' }}>
                <span>Customer Mobile No. <span style={{ color: '#dc2626' }}>*</span></span>
                <input
                  value={accident.customer_mobile}
                  onChange={(e) => setAccident((a) => ({ ...a, customer_mobile: e.target.value.replace(/[^\d+\s-]/g, '') }))}
                  placeholder="10-digit mobile"
                  inputMode="tel"
                  style={{ padding: '0.5rem 0.7rem', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: '0.88rem' }}
                />
              </label>

              <label style={{ display: 'grid', gap: '0.3rem', fontSize: '0.82rem', fontWeight: 700, color: '#334155', alignContent: 'start' }}>
                <span>Date of Accident <span style={{ color: '#dc2626' }}>*</span></span>
                <input
                  type="date"
                  value={accident.accident_date}
                  onChange={(e) => setAccident((a) => ({ ...a, accident_date: e.target.value }))}
                  style={{ padding: '0.5rem 0.7rem', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: '0.88rem' }}
                />
              </label>

              <label style={{ display: 'grid', gap: '0.3rem', fontSize: '0.82rem', fontWeight: 700, color: '#334155', alignContent: 'start' }}>
                <span>Time of Accident {tmi && <span style={{ color: '#dc2626' }}>*</span>}</span>
                <input
                  type="time"
                  value={accident.accident_time}
                  onChange={(e) => setAccident((a) => ({ ...a, accident_time: e.target.value }))}
                  style={{ padding: '0.5rem 0.7rem', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: '0.88rem' }}
                />
              </label>

              <label style={{ display: 'grid', gap: '0.3rem', fontSize: '0.82rem', fontWeight: 700, color: '#334155', alignContent: 'start' }}>
                <span>Place of Accident <span style={{ color: '#dc2626' }}>*</span></span>
                <input
                  value={accident.accident_place}
                  onChange={(e) => setAccident((a) => ({ ...a, accident_place: e.target.value }))}
                  placeholder="Area / road / landmark"
                  style={{ padding: '0.5rem 0.7rem', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: '0.88rem' }}
                />
              </label>
              <label style={{ display: 'grid', gap: '0.3rem', fontSize: '0.82rem', fontWeight: 700, color: '#334155', alignContent: 'start' }}>
                <span>City of Accident {tmi && <span style={{ color: '#dc2626' }}>*</span>}</span>
                <input
                  value={accident.accident_city}
                  onChange={(e) => setAccident((a) => ({ ...a, accident_city: e.target.value }))}
                  maxLength={60}
                  style={{ padding: '0.5rem 0.7rem', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: '0.88rem', background: '#fff' }}
                />
              </label>
              <label style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: '0.3rem', fontSize: '0.82rem', fontWeight: 700, color: '#334155', alignContent: 'start' }}>
                <span>State of Accident {tmi && <span style={{ color: '#dc2626' }}>*</span>}</span>
                <select
                  value={accident.accident_state}
                  onChange={(e) => setAccident((a) => ({ ...a, accident_state: e.target.value as ClaimIntimationAccidentData['accident_state'] }))}
                  style={{ width: '100%', minWidth: 0, padding: '0.5rem 0.7rem', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: '0.88rem', background: '#fff' }}
                >
                  <option value="">Choose</option>
                  {INDIAN_STATES.map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
              </label>
              <label style={{ display: 'grid', gap: '0.3rem', fontSize: '0.82rem', fontWeight: 700, color: '#334155', alignContent: 'start' }}>
                <span>Pincode of Accident Place {tmi && <span style={{ color: '#dc2626' }}>*</span>}</span>
                <input
                  value={accident.accident_pincode}
                  onChange={(e) => setAccident((a) => ({ ...a, accident_pincode: e.target.value.replace(/\D/g, '').slice(0, 6) }))}
                  inputMode="numeric"
                  style={{ padding: '0.5rem 0.7rem', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: '0.88rem', background: '#fff' }}
                />
              </label>
              <label style={{ display: 'grid', gap: '0.3rem', fontSize: '0.82rem', fontWeight: 700, color: '#334155', alignContent: 'start' }}>
                <span>Type of Loss {tmi && <span style={{ color: '#dc2626' }}>*</span>}</span>
                <select
                  value={accident.loss_type}
                  onChange={(e) => setAccident((a) => ({ ...a, loss_type: e.target.value as ClaimIntimationAccidentData['loss_type'] }))}
                  style={{ padding: '0.5rem 0.7rem', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: '0.88rem', background: '#fff' }}
                >
                  <option value="">Choose</option>
                  <option value="partial">Partial loss (repair)</option>
                  <option value="total">Total loss</option>
                  <option value="theft">Theft</option>
                </select>
              </label>
              <label style={{ display: 'grid', gap: '0.3rem', fontSize: '0.82rem', fontWeight: 700, color: '#334155', alignContent: 'start' }}>
                <span>Was the Vehicle Parked? {tmi && <span style={{ color: '#dc2626' }}>*</span>}</span>
                <select
                  value={accident.vehicle_parked}
                  onChange={(e) => setAccident((a) => ({ ...a, vehicle_parked: e.target.value as ClaimIntimationAccidentData['vehicle_parked'] }))}
                  style={{ padding: '0.5rem 0.7rem', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: '0.88rem', background: '#fff' }}
                >
                  <option value="">Choose</option>
                  <option value="no">No</option>
                  <option value="yes">Yes</option>
                </select>
              </label>
              <label style={{ display: 'grid', gap: '0.3rem', fontSize: '0.82rem', fontWeight: 700, color: '#334155', alignContent: 'start' }}>
                <span>Any Injury / Third-Party Damage? <span style={{ color: '#dc2626' }}>*</span></span>
                <select
                  value={accident.third_party}
                  onChange={(e) => setAccident((a) => ({ ...a, third_party: e.target.value as ClaimIntimationAccidentData['third_party'], third_party_injury: e.target.value === 'yes' }))}
                  style={{ padding: '0.5rem 0.7rem', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: '0.88rem', background: '#fff' }}
                >
                  <option value="">Choose</option>
                  <option value="no">No</option>
                  <option value="yes">Yes</option>
                </select>
              </label>
              <label style={{ display: 'grid', gap: '0.3rem', fontSize: '0.82rem', fontWeight: 700, color: '#334155', alignContent: 'start' }}>
                <span>Police FIR / GD Reported? <span style={{ color: '#dc2626' }}>*</span></span>
                <select
                  value={accident.police_case}
                  onChange={(e) => setAccident((a) => ({ ...a, police_case: e.target.value as ClaimIntimationAccidentData['police_case'], police_reported: e.target.value === 'yes' }))}
                  style={{ padding: '0.5rem 0.7rem', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: '0.88rem', background: '#fff' }}
                >
                  <option value="">Choose</option>
                  <option value="no">No</option>
                  <option value="yes">Yes</option>
                </select>
              </label>
              {accident.police_reported && (
                <>
                  <label style={{ display: 'grid', gap: '0.3rem', fontSize: '0.82rem', fontWeight: 700, color: '#334155', alignContent: 'start' }}>
                    Police Station
                    <input
                      maxLength={80}
                      value={accident.police_station}
                      onChange={(e) => setAccident((a) => ({ ...a, police_station: e.target.value }))}
                      style={{ padding: '0.5rem 0.7rem', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: '0.88rem', background: '#fff' }}
                    />
                  </label>
                  <label style={{ display: 'grid', gap: '0.3rem', fontSize: '0.82rem', fontWeight: 700, color: '#334155', alignContent: 'start' }}>
                    FIR / GD No.
                    <input
                      maxLength={80}
                      value={accident.police_fir_no}
                      onChange={(e) => setAccident((a) => ({ ...a, police_fir_no: e.target.value }))}
                      style={{ padding: '0.5rem 0.7rem', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: '0.88rem', background: '#fff' }}
                    />
                  </label>
                  <label style={{ display: 'grid', gap: '0.3rem', fontSize: '0.82rem', fontWeight: 700, color: '#334155', alignContent: 'start' }}>
                    FIR / GD Date
                    <input
                      type="date"
                      value={accident.police_fir_date}
                      onChange={(e) => setAccident((a) => ({ ...a, police_fir_date: e.target.value }))}
                      style={{ padding: '0.5rem 0.7rem', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: '0.88rem', background: '#fff' }}
                    />
                  </label>
                </>
              )}
            </div>

            <div style={{ marginTop: '0.85rem' }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', marginBottom: '0.45rem' }}>
                <span style={{ fontSize: '0.82rem', fontWeight: 700, color: '#334155' }}>
                  Brief Cause / How the Accident Happened <span style={{ color: '#dc2626' }}>*</span>
                </span>
                <div
                  role="tablist"
                  aria-label="Choose how to enter accident reason"
                  style={{ display: 'inline-flex', background: '#f1f5f9', padding: 3, borderRadius: 10, border: '1px solid #cbd5e1', gap: 3 }}
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={causeMode === 'ai'}
                    onClick={() => setCauseMode('ai')}
                    style={{
                      padding: '0.35rem 0.75rem',
                      borderRadius: 7,
                      border: 0,
                      fontSize: '0.78rem',
                      fontWeight: 800,
                      cursor: 'pointer',
                      background: causeMode === 'ai' ? '#0f6680' : 'transparent',
                      color: causeMode === 'ai' ? '#fff' : '#475569',
                    }}
                  >
                    🎙️ Let AI Write (Speak)
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={causeMode === 'manual'}
                    onClick={() => {
                      stopVoiceRecording()
                      setCauseMode('manual')
                    }}
                    style={{
                      padding: '0.35rem 0.75rem',
                      borderRadius: 7,
                      border: 0,
                      fontSize: '0.78rem',
                      fontWeight: 800,
                      cursor: 'pointer',
                      background: causeMode === 'manual' ? '#0f172a' : 'transparent',
                      color: causeMode === 'manual' ? '#fff' : '#475569',
                    }}
                  >
                    ✍️ I&apos;ll Write Myself
                  </button>
                </div>
              </div>

              {causeMode === 'ai' ? (
                <div style={{ border: '1.5px solid #bae6fd', background: '#f0f9ff', borderRadius: 12, padding: '0.85rem', display: 'grid', gap: '0.65rem' }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem' }}>
                    <div style={{ flex: '1 1 220px' }}>
                      <div style={{ fontSize: '0.84rem', fontWeight: 800, color: '#0c4a6e' }}>
                        {recordingVoice
                          ? `Listening… (${Math.floor(recordingSec / 60)}:${String(recordingSec % 60).padStart(2, '0')})`
                          : transcribingVoice
                            ? 'AI is converting your voice into a proper English claim reason…'
                            : 'Speak in Hindi, Hinglish, or English — AI will write the proper claim reason'}
                      </div>
                      <div style={{ fontSize: '0.75rem', color: '#475569', marginTop: 2 }}>
                        {recordingVoice
                          ? 'Speak clearly about how the accident happened, then tap Stop.'
                          : 'Voice-only mode: tap the mic button and explain what happened.'}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={transcribingVoice}
                      onClick={() => {
                        if (recordingVoice) stopVoiceRecording()
                        else void startVoiceRecording()
                      }}
                      style={{
                        minHeight: 44,
                        padding: '0.55rem 1.15rem',
                        borderRadius: 999,
                        border: 0,
                        fontWeight: 800,
                        fontSize: '0.86rem',
                        cursor: transcribingVoice ? 'wait' : 'pointer',
                        background: recordingVoice ? '#dc2626' : '#0f6680',
                        color: '#fff',
                        boxShadow: recordingVoice ? '0 0 0 4px rgba(220,38,38,0.22)' : '0 4px 10px rgba(15,102,128,0.2)',
                      }}
                    >
                      {transcribingVoice
                        ? 'AI Writing…'
                        : recordingVoice
                          ? '⏹ Stop & Convert'
                          : accident.cause_of_loss
                            ? '🎙️ Speak Again'
                            : '🎙️ Tap to Speak'}
                    </button>
                  </div>

                  {voiceError && (
                    <div role="alert" style={{ background: '#fee2e2', color: '#991b1b', border: '1px solid #fca5a5', borderRadius: 8, padding: '0.5rem 0.7rem', fontSize: '0.8rem', fontWeight: 600 }}>
                      {voiceError}
                    </div>
                  )}

                  {accident.cause_of_loss ? (
                    <div style={{ background: '#fff', border: '1px solid #7dd3fc', borderRadius: 10, padding: '0.75rem' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.35rem', gap: '0.5rem' }}>
                        <span style={{ fontSize: '0.72rem', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.04em', color: '#0369a1' }}>
                          ✓ AI-Written Accident Reason (Ready for Claim Form)
                        </span>
                        <button
                          type="button"
                          onClick={() => setCauseMode('manual')}
                          style={{ background: 'transparent', border: 0, color: '#0f6680', fontSize: '0.74rem', fontWeight: 700, cursor: 'pointer', textDecoration: 'underline' }}
                        >
                          Edit by hand
                        </button>
                      </div>
                      <p style={{ margin: 0, fontSize: '0.9rem', lineHeight: 1.5, color: '#0f172a', fontWeight: 600 }}>
                        {accident.cause_of_loss}
                      </p>
                      {rawVoiceTranscript && (
                        <details style={{ marginTop: '0.45rem', fontSize: '0.75rem', color: '#64748b' }}>
                          <summary style={{ cursor: 'pointer', fontWeight: 700 }}>Original voice transcript</summary>
                          <p style={{ margin: '0.3rem 0 0', fontStyle: 'italic' }}>&ldquo;{rawVoiceTranscript}&rdquo;</p>
                        </details>
                      )}
                    </div>
                  ) : (
                    <div style={{ fontSize: '0.78rem', color: '#64748b', background: '#fff', border: '1px dashed #94a3b8', borderRadius: 9, padding: '0.65rem 0.75rem' }}>
                      No voice recorded yet. Tap <strong>🎙️ Tap to Speak</strong> above — AI will transcribe and polish the grammar automatically.
                    </div>
                  )}
                </div>
              ) : (
                <textarea
                  rows={3}
                  value={accident.cause_of_loss}
                  onChange={(e) => setAccident((a) => ({ ...a, cause_of_loss: e.target.value }))}
                  placeholder="e.g. While driving near Tonk Road, another vehicle braked suddenly and hit the front bumper and bonnet."
                  style={{ width: '100%', boxSizing: 'border-box', padding: '0.55rem 0.75rem', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: '0.88rem', fontFamily: 'inherit' }}
                />
              )}
            </div>

            {tmi && (
              <p style={{ margin: '0.35rem 0 0', fontSize: '0.76rem', color: '#64748b' }}>
                For TMI: 20 to 250 letters and numbers. Now {tmiDescription(accident.cause_of_loss).length}.
              </p>
            )}

            <fieldset style={{ margin: '0.75rem 0 0', padding: 0, border: 0 }}>
              <legend style={{ padding: 0, fontSize: '0.82rem', fontWeight: 700, color: '#334155', marginBottom: '0.4rem' }}>
                Damaged Side, as seen from the driver&apos;s seat {tmi && <span style={{ color: '#dc2626' }}>*</span>}
              </legend>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem 1rem' }}>
                {TMI_DAMAGE.map(([side, label]) => (
                  <label key={side} style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.83rem', fontWeight: 600, color: '#334155', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={accident.damage_sides.includes(side)}
                      onChange={(e) => {
                        const on = e.target.checked
                        setAccident((a) => ({ ...a, damage_sides: on ? [...a.damage_sides, side] : a.damage_sides.filter((x) => x !== side) }))
                      }}
                    />
                    {label}
                  </label>
                ))}
              </div>
            </fieldset>

            <div style={{ marginTop: '0.75rem' }}>
              <div style={{ fontSize: '0.82rem', fontWeight: 700, color: '#334155', marginBottom: '0.4rem' }}>
                Damaged Areas (Tap to select)
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem' }}>
                {DAMAGED_PART_OPTIONS.map((part) => {
                  const active = accident.damaged_parts.includes(part)
                  return (
                    <button
                      key={part}
                      type="button"
                      onClick={() => toggleDamagedPart(part)}
                      style={{
                        padding: '0.35rem 0.7rem',
                        borderRadius: 999,
                        fontSize: '0.78rem',
                        fontWeight: 700,
                        cursor: 'pointer',
                        border: `1px solid ${active ? '#0f6680' : '#cbd5e1'}`,
                        background: active ? '#0f6680' : '#f8fafc',
                        color: active ? '#fff' : '#334155',
                      }}
                    >
                      {active ? '✓ ' : ''}{part}
                    </button>
                  )
                })}
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', gap: '0.75rem', marginTop: '0.85rem' }}>
              <label style={{ display: 'grid', gap: '0.25rem', fontSize: '0.8rem', fontWeight: 700, color: '#475569' }}>
                Odometer / KM Reading
                <input
                  value={accident.odometer_km}
                  onChange={(e) => setAccident((a) => ({ ...a, odometer_km: e.target.value.replace(/\D/g, '') }))}
                  placeholder="e.g. 24500"
                  inputMode="numeric"
                  style={{ width: '100%', minWidth: 0, boxSizing: 'border-box', padding: '0.45rem 0.65rem', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: '0.86rem' }}
                />
              </label>
              <label style={{ display: 'grid', gap: '0.25rem', fontSize: '0.8rem', fontWeight: 700, color: '#475569' }}>
                DL Valid Till (Optional)
                <input
                  type="date"
                  value={accident.dl_valid_till}
                  onChange={(e) => setAccident((a) => ({ ...a, dl_valid_till: e.target.value }))}
                  style={{ padding: '0.45rem 0.65rem', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: '0.86rem' }}
                />
              </label>
              <label style={{ display: 'grid', gap: '0.25rem', fontSize: '0.8rem', fontWeight: 700, color: '#475569' }}>
                Customer Email (Optional)
                <input
                  type="email"
                  value={accident.customer_email}
                  onChange={(e) => setAccident((a) => ({ ...a, customer_email: e.target.value }))}
                  placeholder="name@email.com"
                  style={{ width: '100%', minWidth: 0, boxSizing: 'border-box', padding: '0.45rem 0.65rem', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: '0.86rem' }}
                />
              </label>
              <label style={{ display: 'grid', gap: '0.25rem', fontSize: '0.8rem', fontWeight: 700, color: '#475569' }}>
                Workshop Branch
                <select
                  value={accident.workshop_branch}
                  onChange={(e) => setAccident((a) => ({ ...a, workshop_branch: e.target.value }))}
                  style={{ padding: '0.45rem 0.65rem', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: '0.86rem', background: '#fff' }}
                >
                  {WORKSHOP_BRANCHES.map((b) => <option key={b} value={b}>{b}</option>)}
                </select>
              </label>
            </div>
          </section>

          {byHand.length > 0 && (
            <div role="status" style={{ background: '#fffbeb', color: '#92400e', border: '1px solid #fde68a', borderRadius: 10, padding: '0.65rem 0.85rem', fontSize: '0.84rem', fontWeight: 600 }}>
              File this claim on the TMI portal by hand ({byHand.join(', ')}). The AI employee does not file such claims.
            </div>
          )}

          {/* STEP 3: Auto-Filled RC Details (Editable) */}
          <section style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 14, padding: '1.1rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem', flexWrap: 'wrap', gap: '0.5rem' }}>
              <h2 style={{ margin: 0, fontSize: '1.02rem', fontWeight: 800, color: '#0f172a' }}>
                3. Auto-Filled RC Details (Verify or Edit Before Printing)
              </h2>
              <button
                type="button"
                onClick={() => setShowAllRcFields((v) => !v)}
                style={{ background: '#f8fafc', border: '1px solid #cbd5e1', borderRadius: 8, padding: '0.35rem 0.75rem', fontSize: '0.8rem', fontWeight: 700, color: '#334155', cursor: 'pointer' }}
              >
                {showAllRcFields ? 'Hide Extra RC Fields' : 'Show All 59 RC Fields'}
              </button>
            </div>

            {RC_FIELD_GROUPS.filter((g) => g.primary || showAllRcFields).map((group) => (
              <div key={group.title} style={{ marginBottom: '1rem' }}>
                <div style={{ fontSize: '0.78rem', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.04em', color: '#0f6680', marginBottom: '0.5rem' }}>
                  {group.title}
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '0.65rem' }}>
                  {group.fields.map((field) => {
                    const value = displayRcValue(rcData[field.key], field.kind)
                    const spanFull = field.kind === 'textarea' || field.kind === 'json'
                    return (
                      <label
                        key={field.key}
                        style={{
                          display: 'grid',
                          gap: '0.25rem',
                          fontSize: '0.78rem',
                          fontWeight: 700,
                          color: '#475569',
                          gridColumn: spanFull ? '1 / -1' : undefined,
                        }}
                      >
                        {field.label}
                        {field.kind === 'boolean' ? (
                          <select
                            value={value}
                            onChange={(e) => updateRcField(field.key, e.target.value, 'boolean')}
                            style={{ padding: '0.45rem 0.65rem', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: '0.85rem', background: '#fff' }}
                          >
                            <option value="">—</option>
                            <option value="true">Yes</option>
                            <option value="false">No</option>
                          </select>
                        ) : field.kind === 'textarea' || field.kind === 'json' ? (
                          <textarea
                            rows={2}
                            value={value}
                            onChange={(e) => updateRcField(field.key, e.target.value, field.kind)}
                            style={{ padding: '0.45rem 0.65rem', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: '0.84rem', fontFamily: field.kind === 'json' ? 'monospace' : 'inherit' }}
                          />
                        ) : (
                          <input
                            value={value}
                            onChange={(e) => updateRcField(field.key, e.target.value, field.kind)}
                            style={{ padding: '0.45rem 0.65rem', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: '0.86rem', color: '#0f172a', background: value ? '#f8fafc' : '#fff' }}
                          />
                        )}
                      </label>
                    )
                  })}
                </div>
              </div>
            ))}
          </section>

          {/* Action Bar */}
          <div
            style={{
              position: 'sticky',
              bottom: 12,
              background: '#0f172a',
              color: '#fff',
              borderRadius: 14,
              padding: '0.85rem 1rem',
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '0.75rem',
              boxShadow: '0 10px 25px rgba(15,23,42,0.22)',
            }}
          >
            <div style={{ fontSize: '0.84rem', color: '#cbd5e1' }}>
              {lastPdf ? (
                <span>
                  Last PDF: <strong style={{ color: '#fff' }}>{lastPdf.file_name}</strong> ({PDF_MODE_LABELS[lastPdf.mode] ?? lastPdf.mode})
                </span>
              ) : (
                <span>Fill Step 1 &amp; Step 2, then generate the filled Claim Form PDF for printout &amp; signature.</span>
              )}
            </div>
            <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
              <button
                type="button"
                disabled={saving || generatingPdf}
                onClick={() => void handleSaveDraft()}
                style={{
                  padding: '0.6rem 1rem',
                  borderRadius: 9,
                  border: '1px solid #475569',
                  background: '#1e293b',
                  color: '#fff',
                  fontWeight: 700,
                  fontSize: '0.86rem',
                  cursor: saving ? 'wait' : 'pointer',
                }}
              >
                {saving ? 'Saving…' : 'Save Draft'}
              </button>
              {lastPdf && (
                <button
                  type="button"
                  onClick={() => window.open(lastPdf.url, '_blank', 'noopener,noreferrer')}
                  style={{
                    padding: '0.6rem 1rem',
                    borderRadius: 9,
                    border: '1px solid #38bdf8',
                    background: '#0369a1',
                    color: '#fff',
                    fontWeight: 700,
                    fontSize: '0.86rem',
                    cursor: 'pointer',
                  }}
                >
                  Open / Print PDF
                </button>
              )}
              <button
                type="button"
                disabled={generatingPdf || saving}
                onClick={() => void handleGeneratePdf()}
                style={{
                  padding: '0.65rem 1.3rem',
                  borderRadius: 9,
                  border: 0,
                  background: '#ffd23f',
                  color: '#191c47',
                  fontWeight: 800,
                  fontSize: '0.92rem',
                  cursor: generatingPdf ? 'wait' : 'pointer',
                }}
              >
                {generatingPdf ? 'Generating PDF…' : 'Generate Filled Claim PDF'}
              </button>
            </div>
          </div>
        </div>

        {/* RIGHT COLUMN: Saved & Customer-Submitted Applications Queue */}
        <aside style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 14, padding: '1rem', position: 'sticky', top: 76 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.65rem' }}>
            <h2 style={{ margin: 0, fontSize: '0.98rem', fontWeight: 800, color: '#0f172a' }}>
              Recent Intimations
            </h2>
            <button
              type="button"
              onClick={() => void loadHistory()}
              style={{ background: 'transparent', border: 0, color: '#0f6680', fontWeight: 700, fontSize: '0.78rem', cursor: 'pointer' }}
            >
              Refresh
            </button>
          </div>

          <input
            value={historySearch}
            onChange={(e) => setHistorySearch(e.target.value)}
            placeholder="Search CI no., RC no., owner, policy…"
            style={{ width: '100%', padding: '0.48rem 0.7rem', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: '0.84rem', marginBottom: '0.55rem', boxSizing: 'border-box' }}
          />

          <div style={{ display: 'flex', gap: '0.35rem', marginBottom: '0.75rem' }}>
            {([['', 'All'], ['customer', 'Customer App'], ['staff', 'Advisor / Staff']] as const).map(([key, label]) => (
              <button
                key={label}
                type="button"
                onClick={() => setHistoryFilter(key)}
                style={{
                  flex: 1,
                  padding: '0.35rem 0.45rem',
                  borderRadius: 7,
                  border: `1px solid ${historyFilter === key ? '#0f6680' : '#e2e8f0'}`,
                  background: historyFilter === key ? '#e0f2fe' : '#f8fafc',
                  color: historyFilter === key ? '#0369a1' : '#475569',
                  fontSize: '0.74rem',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                {label}
              </button>
            ))}
          </div>

          {loadingHistory && !history.length ? (
            <p style={{ fontSize: '0.82rem', color: '#64748b' }}>Loading recent intimations…</p>
          ) : !history.length ? (
            <p style={{ fontSize: '0.82rem', color: '#64748b' }}>No claim intimations saved yet.</p>
          ) : (
            <div style={{ display: 'grid', gap: '0.55rem', maxHeight: '72vh', overflowY: 'auto', paddingRight: 2 }}>
              {history.map((item) => (
                <div
                  key={item.id}
                  style={{
                    border: `1px solid ${appId === item.id ? '#0f6680' : '#e2e8f0'}`,
                    background: appId === item.id ? '#f0f9ff' : '#fff',
                    borderRadius: 10,
                    padding: '0.65rem',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.4rem' }}>
                    <strong style={{ fontSize: '0.88rem', color: '#0f172a' }}>{formatRegNo(item.reg_no)}</strong>
                    <span style={{
                      fontSize: '0.68rem',
                      fontWeight: 800,
                      padding: '0.15rem 0.45rem',
                      borderRadius: 999,
                      background: item.submitted_by_kind === 'customer' ? '#fef3c7' : '#e2e8f0',
                      color: item.submitted_by_kind === 'customer' ? '#92400e' : '#334155',
                    }}>
                      {item.submitted_by_kind === 'customer' ? 'Customer App' : 'Advisor'}
                    </span>
                  </div>
                  <div style={{ fontSize: '0.78rem', color: '#334155', marginTop: '0.2rem' }}>
                    {item.owner_name || 'Owner pending'} · {item.model || 'Model pending'}
                  </div>
                  <div style={{ fontSize: '0.73rem', color: '#64748b', marginTop: '0.15rem' }}>
                    {item.application_no} · {item.insurer_display_name || 'Insurer pending'} · {fmtDateTimeIst(item.created_at)}
                  </div>
                  <div style={{ display: 'flex', gap: '0.4rem', marginTop: '0.5rem' }}>
                    <button
                      type="button"
                      onClick={() => void handleOpenSaved(item.id)}
                      style={{ flex: 1, padding: '0.32rem 0.5rem', borderRadius: 7, border: '1px solid #cbd5e1', background: '#fff', fontSize: '0.75rem', fontWeight: 700, color: '#334155', cursor: 'pointer' }}
                    >
                      Open / Edit
                    </button>
                    {item.generated_pdf_path && (
                      <button
                        type="button"
                        onClick={() => void handleQuickDownload(item.id)}
                        style={{ flex: 1, padding: '0.32rem 0.5rem', borderRadius: 7, border: 0, background: '#0f6680', fontSize: '0.75rem', fontWeight: 700, color: '#fff', cursor: 'pointer' }}
                      >
                        Print PDF
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </aside>
      </div>
    </div>
  )
}
