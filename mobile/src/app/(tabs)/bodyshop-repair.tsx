/**
 * mobile/src/app/(tabs)/bodyshop-repair.tsx
 * Replaces the stale file entirely.
 * Ground truth: the classic web page (removed 13 Dec 2026, see docs/bodyshop-repair-tracker-redesign.md phase 8) + src/lib/api/bodyshopRepair.ts
 * Structure: follows floor-incharge.tsx patterns (FlatList, expand/collapse, toast, useFocusEffect)
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import {
  ActivityIndicator, Alert, FlatList, KeyboardAvoidingView, Linking, Modal, Platform, RefreshControl,
  ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { router } from 'expo-router'
import { StaffNavigationChrome, StaffInlineMenuButton } from '../../components/staff/StaffScreenShell'
import { StaffRefreshButton } from '../../components/staff/StaffRefreshButton'
import { OptimisticActionErrorBar } from '../../components/OptimisticActionErrorBar'
import { useOptimisticAction } from '../../hooks/useOptimisticAction'
import { useListSearch } from '../../hooks/useListSearch'
import { supabase } from '../../lib/supabase'
import {
  fetchBodyshopAssignmentsForJobCards,
} from '../../lib/api/bodyshopFloorList'
import { StaffListLoadErrorBanner } from '../../components/staff/StaffListLoadErrorBanner'
import { BodyshopSettlementBilling } from '../../components/BodyshopSettlementBilling'
import { bodyshopBranchLabel, matchesBodyshopBranchFilter } from '../../lib/bodyshopBranchLabel'
import { formatBodyshopDocumentUploadSource } from '../../lib/bodyshopDocumentUploadSource'
import {
  humanizeBodyshopRepairSaveError,
  isBodyshopFloorAssigned,
  normalizeBodyshopSurveyStatusForDb,
  prepareBodyshopRepairPatchForSave,
  validateRepairCardPatchForOperationalStage,
  validateSurveyFieldsForStage9,
  type BodyshopSurveyStatusDb,
} from '../../lib/bodyshopSurveyStatus'
import { isBodyshopSurveyManagerVerified } from '../../lib/bodyshopSurveyManagerVerify'
import { pickBodyshopRepairDocument } from '../../lib/bodyshopRepairDocPicker'
import {
  resendSurveyApprovalToCustomer,
  uploadBodyshopRepairCardDocument,
  uploadBodyshopRepairDocument,
} from '../../lib/api/bodyshopRepairDocumentUpload'
import {
  resolveOperationalStage,
  type OperationalStageContext,
} from '../../../../src/lib/bodyshopOperationalStage'
import type { RepairCard as WebRepairCard } from '../../../../src/lib/api/bodyshopRepair'
import {
  buildBodyshopStageStepper,
  BODYSHOP_STAGE_LABELS,
  currentStageHeadline,
} from '../../lib/bodyshopRepairStageStepper'
import {
  buildFloorRoleSnapshots,
  formatRoleWorkTiming,
  type FloorRoleSnapshot,
} from '../../lib/bodyshopFloorRoleSnapshots'
import { bodyshopFloorAgeSummary, formatIstSinceShort } from '../../lib/bodyshopFloorAge'
import { printMergedTwoSidedDocument } from '../../lib/customer/customerTwoSidedPrint'
import {
  fetchBodyshopRepairBoardCards,
  type BodyshopRepairBoardPeriod,
} from '../../lib/api/bodyshopRepairBoardLoad'
import {
  BODYSHOP_PIPELINE_GROUPS,
  cardMatchesPipelineGroup,
  getPipelineGroupForStage,
} from '../../lib/bodyshopPipelineGroups'
import {
  getBodyshopAdvisorFilterKey,
  getBodyshopAdvisorFilterLabel,
} from '../../lib/bodyshopAdvisorFilter'
import { listActiveInsuranceCompanies, type InsuranceCompanyOption } from '../../../../src/lib/bodyshopInsurerIdentity'

const BODYSHOP_TWO_SIDED_DOC_PAIRS: Record<
  string,
  { frontKey: string; backKey: string; name: string }
> = {
  doc_aadhaar: { frontKey: 'doc_aadhaar', backKey: 'doc_aadhaar_back', name: 'Aadhaar Card' },
  doc_aadhaar_back: { frontKey: 'doc_aadhaar', backKey: 'doc_aadhaar_back', name: 'Aadhaar Card' },
  doc_dl: { frontKey: 'doc_dl', backKey: 'doc_dl_back', name: 'Driving Licence' },
  doc_dl_back: { frontKey: 'doc_dl', backKey: 'doc_dl_back', name: 'Driving Licence' },
  doc_rc: { frontKey: 'doc_rc', backKey: 'doc_rc_back', name: 'Registration Certificate (RC)' },
  doc_rc_back: { frontKey: 'doc_rc', backKey: 'doc_rc_back', name: 'Registration Certificate (RC)' },
}

// ─── Types ────────────────────────────────────────────────────────────────────

type CustomerType = 'individual' | 'firm' | 'foc' | 'cash'
type OverallStatus = 'active' | 'delivered' | 'cancelled'
type RepairTab = 'overview' | 'docs' | 'survey' | 'floor' | 'qc' | 'billing'

interface RepairCard {
  id: number
  reception_entry_id: number | null
  job_card_no: string
  reg_number: string | null
  customer_name: string | null
  customer_phone: string | null
  customer_type: CustomerType | null
  branch: string | null
  sa_employee_code: string | null
  sa_name: string | null
  current_stage: number
  current_stage_name: string | null
  operational_stage?: number | null
  overall_status: OverallStatus
  insurance_policy_no: string | null
  insurance_company: string | null
  insurance_type: 'TMI' | 'Non-TMI' | null
  insurance_valid_date: string | null
  doc_claim_form: boolean
  doc_rc: boolean
  doc_rc_back?: boolean
  doc_insurance: boolean
  doc_dl: boolean
  doc_dl_back?: boolean
  doc_aadhaar: boolean
  doc_aadhaar_back?: boolean
  doc_pan: boolean
  doc_kyc: boolean
  doc_gst: boolean
  doc_company_pan: boolean
  doc_bank_detail: boolean
  doc_tp_affidavit?: boolean
  doc_towing_bill?: boolean
  doc_survey_approval: boolean | null
  doc_rejected_keys?: string[] | null
  survey_date: string | null
  survey_status: string | null
  survey_hold_reason: string | null
  survay_info_by: string | null
  survay_info_updated_by?: string | null
  survay_info_updated_at?: string | null
  customer_survey_approval_status?: string | null
  customer_survey_rejection_reason?: string | null
  customer_survey_decided_at?: string | null
  /** DBL-0235: an admin marked the approval done on the customer's behalf */
  customer_survey_bypassed_at?: string | null
  customer_survey_bypassed_by_name?: string | null
  customer_survey_bypass_reason?: string | null
  bodyshop_survey_manager_verify_status?: string | null
  bodyshop_survey_manager_verified_by?: string | null
  bodyshop_survey_manager_verified_at?: string | null
  bodyshop_survey_manager_verify_remark?: string | null
  bodyshop_floor_since_at?: string | null
  claim_intimation_no: string | null
  surveyor_name: string | null
  surveyor_contact: string | null
  approved_parts: string | null
  customer_approved: boolean
  estimated_amount: number | null
  bodyshop_floor: string | null
  floor_hold_reason: string | null
  additional_approval: string | null
  qc_status: string | null
  qc_checked_by: string | null
  qc_checked_at: string | null
  qc_passed_by: string | null
  qc_passed_at: string | null
  qc_fail_reason: string | null
  reinspection_status: string | null
  reinspection_type: string | null
  reinspection_by: string | null
  reinspection_at: string | null
  parts_entry_status: string | null
  billed_amount: number | null
  do_status: string | null
  do_amount: number | null
  customer_diff_amount: number | null
  payment_status: string | null
  do_payment_status: string | null
  customer_payment_status: string | null
  customer_settlement_kind: 'due' | 'refund' | 'none' | null
  delivery_status: string | null
  received_at: string | null
  delivered_at: string | null
  created_at: string
  updated_at?: string | null
}


// ─── Constants ────────────────────────────────────────────────────────────────

const STAGE_LABELS: Record<number, string> = {
  1: 'Vehicle Receiving', 2: 'Receiving Photos', 3: 'Job Card',
  4: 'Customer Group', 5: 'Documentation', 6: 'Estimation',
  7: 'Estimation Approval', 8: 'Claim Intimation', 9: 'Survey',
  10: 'Assign Floor', 11: 'Floor Assignment', 12: 'Additional Approval',
  13: 'Quality Check', 14: 'Re-Inspection', 15: 'Billing',
  16: 'DO Status', 17: 'Payment', 18: 'Delivery',
}

/** BODYSHOP-QUEUE-RULES-v2 — resolved stage with DB projection (see operational write guard). */
function workflowStageForCard(card: RepairCard, ctx: OperationalStageContext = {}): number {
  const resolved = resolveOperationalStage(card as WebRepairCard, ctx)
  const op = Number(card.operational_stage)
  if (Number.isFinite(op) && op >= 1 && op <= 18) return Math.max(op, resolved)
  return resolved
}

function getWorkflowStageForCard(card: RepairCard): number {
  return workflowStageForCard(card)
}

function mandatoryDocKeysForCustomerType(ct: CustomerType): string[] {
  return DOC_DEFS.filter((d) => d.mandatoryFor.includes(ct)).map((d) => String(d.key))
}

function getDisplayGroup(stage: number) {
  return getPipelineGroupForStage(stage)
}

const RI_DONE_BY_OPTIONS = [
  { value: 'floor_incharge', label: 'Floor Incharge' },
  { value: 'surveyor', label: 'Surveyor' },
  { value: 'other', label: 'Other' },
] as const

function normalizeRiDoneBy(raw: string | null | undefined): string {
  const value = String(raw ?? '').trim().toLowerCase()
  if (value === 'team_member') return 'floor_incharge'
  if (value === 'floor_incharge' || value === 'surveyor' || value === 'other') return value
  return value
}

function labelForRiDoneBy(raw: string | null | undefined): string {
  const value = normalizeRiDoneBy(raw)
  const match = RI_DONE_BY_OPTIONS.find(opt => opt.value === value)
  return match?.label ?? (value || '—')
}

type DocDef = { key: keyof RepairCard; label: string; mandatoryFor: CustomerType[]; optionalHint?: string }
const DOC_DEFS: DocDef[] = [
  { key: 'doc_claim_form',  label: 'Claim Form',   mandatoryFor: ['individual', 'firm'] },
  { key: 'doc_rc',          label: 'RC (Front)',   mandatoryFor: ['individual', 'firm'] },
  { key: 'doc_rc_back',     label: 'RC (Back)',    mandatoryFor: ['individual', 'firm'] },
  { key: 'doc_insurance',   label: 'Insurance',    mandatoryFor: ['individual', 'firm'] },
  { key: 'doc_dl',          label: 'DL (Front)',   mandatoryFor: ['individual', 'firm'] },
  { key: 'doc_dl_back',     label: 'DL (Back)',    mandatoryFor: ['individual', 'firm'] },
  { key: 'doc_aadhaar',     label: 'Aadhaar (Front)', mandatoryFor: ['individual', 'firm'] },
  { key: 'doc_aadhaar_back',label: 'Aadhaar (Back)',  mandatoryFor: ['individual', 'firm'] },
  { key: 'doc_pan',         label: 'PAN',          mandatoryFor: ['individual', 'firm'] },
  { key: 'doc_kyc',         label: 'KYC',          mandatoryFor: [], optionalHint: 'Firm Applicable' },
  { key: 'doc_gst',         label: 'GST',          mandatoryFor: ['firm'] },
  { key: 'doc_company_pan', label: 'Company PAN',  mandatoryFor: ['firm'] },
  { key: 'doc_bank_detail', label: 'Bank Detail',  mandatoryFor: ['firm'] },
  { key: 'doc_tp_affidavit', label: 'T/P Affidavit', mandatoryFor: [], optionalHint: 'Firm Applicable' },
  { key: 'doc_towing_bill', label: 'Towing Bill', mandatoryFor: [], optionalHint: 'Individual & Firm' },
  { key: 'doc_survey_approval', label: 'Survey Approval', mandatoryFor: [] },
]

const CUSTOMER_TYPES: { value: CustomerType; label: string }[] = [
  { value: 'individual', label: 'Individual' },
  { value: 'firm',       label: 'Firm' },
  { value: 'foc',        label: 'FOC' },
  { value: 'cash',       label: 'Cash' },
]

const STATUS_FILTER: { value: string; label: string }[] = [
  { value: 'all',       label: 'All' },
  { value: 'active',    label: 'Active' },
  { value: 'delivered', label: 'Delivered' },
  { value: 'cancelled', label: 'Cancelled' },
]

const DOC_REJECTION_REASON_PRESETS = [
  'Photo Blurred',
  'Wrong Side Uploaded',
  'Upload Original Copy',
  'Expired Document',
  'Name / Details Mismatch',
] as const

/** KYC keys eligible for 1-click reuse on repeat vehicles (excludes doc_claim_form and current visit insurance). */
const REUSABLE_KYC_DOC_KEYS: (keyof RepairCard)[] = [
  'doc_rc',
  'doc_rc_back',
  'doc_dl',
  'doc_dl_back',
  'doc_aadhaar',
  'doc_aadhaar_back',
  'doc_pan',
  'doc_kyc',
  'doc_gst',
  'doc_company_pan',
  'doc_bank_detail',
]

function parseRejectedDocReasonMap(card: RepairCard): Record<string, string | null> {
  const raw = card.doc_rejected_keys
  const map: Record<string, string | null> = {}
  if (!Array.isArray(raw)) return map
  for (const item of raw) {
    const str = String(item ?? '').trim()
    if (!str) continue
    const sepIdx = str.indexOf('::')
    if (sepIdx === -1) {
      map[str] = null
    } else {
      const k = str.slice(0, sepIdx).trim()
      const reason = str.slice(sepIdx + 2).trim()
      if (k) map[k] = reason || null
    }
  }
  return map
}

function rejectedDocKeys(card: RepairCard): string[] {
  return Object.keys(parseRejectedDocReasonMap(card))
}

function rejectedDocReason(card: RepairCard, docKey: string): string | null {
  return parseRejectedDocReasonMap(card)[docKey] ?? null
}

function stripRejectedDocEntry(rawList: unknown, docKey: string): string[] {
  if (!Array.isArray(rawList)) return []
  return rawList
    .map(String)
    .filter((entry) => entry !== docKey && !entry.startsWith(`${docKey}::`))
}

function upsertRejectedDocEntry(rawList: unknown, docKey: string, reason?: string | null): string[] {
  const cleaned = stripRejectedDocEntry(rawList, docKey)
  const trimmedReason = String(reason ?? '').trim()
  return [...cleaned, trimmedReason ? `${docKey}::${trimmedReason}` : docKey]
}

const STUCK_VEHICLE_THRESHOLD_MS = 3 * 24 * 60 * 60 * 1000

function isCardStuck3PlusDays(card: RepairCard): boolean {
  if (card.overall_status !== 'active') return false
  const rawStage = getWorkflowStageForCard(card)
  if (rawStage >= 16) return false
  const partsStatus = String(card.parts_entry_status ?? '').trim().toLowerCase()
  if (partsStatus === 'billed' && card.billed_amount != null) return false
  const doStatus = String(card.do_status ?? '').trim().toLowerCase()
  if (doStatus === 'received' && card.do_amount != null) return false
  const doPay = String(card.do_payment_status ?? '').trim().toLowerCase()
  if (doPay === 'partial' || doPay === 'received') return false
  const timestamps = [
    card.updated_at,
    card.reinspection_at,
    card.qc_passed_at,
    card.qc_checked_at,
    card.bodyshop_floor_since_at,
    card.survay_info_updated_at,
    card.customer_survey_decided_at,
    card.received_at,
    card.created_at,
  ]
  let latestMs = 0
  for (const ts of timestamps) {
    if (!ts) continue
    const ms = new Date(ts).getTime()
    if (!Number.isNaN(ms) && ms > latestMs) latestMs = ms
  }
  if (!latestMs) return false
  return Date.now() - latestMs >= STUCK_VEHICLE_THRESHOLD_MS
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function fmtTs(v: string | null | undefined): string {
  if (!v) return '—'
  const d = new Date(v)
  if (isNaN(d.getTime())) return '—'
  return d.toLocaleString('en-IN', { day: '2-digit', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit' })
}

function fmtDate(v: string | null | undefined): string {
  if (!v) return '—'
  const d = new Date(v)
  if (isNaN(d.getTime())) return '—'
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
}

function parseAdditionalApprovalPending(raw: string | null | undefined): boolean {
  const t = String(raw ?? '').trim()
  if (!t) return false
  try {
    const j = JSON.parse(t) as Record<string, unknown>
    const st = String((j.decision as Record<string, string>)?.status ?? '').toLowerCase()
    if (st === 'pending') return true
    const parts = (j.request as { parts?: unknown[] })?.parts
    if (!Array.isArray(parts) || parts.length === 0) return false
    const decisions = (j.decision as { parts?: { status?: string }[] })?.parts ?? []
    for (let i = 0; i < parts.length; i++) {
      const s = String(decisions[i]?.status ?? st).toLowerCase()
      if (s === 'pending' || !s) return true
    }
    return false
  } catch {
    return true
  }
}

function parseQcNames(raw: string | null | undefined): string[] {
  return String(raw ?? '').split(',').map(s => s.trim()).filter(Boolean)
    .filter((v, i, a) => a.findIndex(x => x.toLowerCase() === v.toLowerCase()) === i)
}

function joinQcNames(names: string[]): string {
  return names.filter(Boolean).join(', ')
}

function parseApprovedPartsCount(raw: string | null | undefined): number {
  if (!raw) return 0
  try {
    const p = JSON.parse(raw)
    const parts = p?.parts ?? p?.approved_parts ?? []
    return Array.isArray(parts) ? parts.filter((x: unknown) => x).length : 0
  } catch { return 0 }
}

// ─── Component ────────────────────────────────────────────────────────────────

export default function BodyshopRepairScreen() {
  const [loading,    setLoading]    = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [toast,      setToast]      = useState<{ msg: string; type: 'success' | 'error' } | null>(null)

  const [cards,     setCards]     = useState<RepairCard[]>([])
  const [employees, setEmployees] = useState<Array<{ employee_name: string; department: string | null }>>([])
  const [floorPrimaryByJc, setFloorPrimaryByJc] = useState<Record<string, Record<string, unknown>>>({})

  const [statusFilter, setStatusFilter] = useState<string>('active')
  const [receivedPeriod, setReceivedPeriod] = useState<BodyshopRepairBoardPeriod>('this-month')
  const [pipelineGroupFilter, setPipelineGroupFilter] = useState<string>('all')
  const [advisorFilter, setAdvisorFilter] = useState('all')
  const [branchFilter, setBranchFilter] = useState('all')
  const listSearch = useListSearch()
  const [loadError,    setLoadError]    = useState<string | null>(null)

  const [selectedCard, setSelectedCard] = useState<RepairCard | null>(null)
  const [activeTab,    setActiveTab]    = useState<RepairTab>('overview')
  const [patch,        setPatch]        = useState<Partial<RepairCard>>({})
  const [saving,       setSaving]       = useState(false)
  const optimistic = useOptimisticAction()
  const [qcOtherOpen,  setQcOtherOpen]  = useState(false)
  const [qcOtherSearch,setQcOtherSearch]= useState('')
  const employeesLoadedRef = useRef(false)
  const boardShownRef = useRef(false)
  const [insuranceCatalog, setInsuranceCatalog] = useState<InsuranceCompanyOption[]>([])
  const [insurancePickerOpen, setInsurancePickerOpen] = useState(false)
  // DBL-0235: admin bypass of the customer's app approval
  const [isAdmin, setIsAdmin] = useState(false)
  const [bypassOpen, setBypassOpen] = useState(false)
  const [bypassWhy, setBypassWhy] = useState('')
  const [bypassBusy, setBypassBusy] = useState(false)
  useEffect(() => {
    let off = false
    void supabase.rpc('is_admin').then(({ data }) => { if (!off) setIsAdmin(data === true) })
    return () => { off = true }
  }, [])

  useEffect(() => {
    void listActiveInsuranceCompanies()
      .then((rows) => setInsuranceCatalog(rows))
      .catch(() => setInsuranceCatalog([]))
  }, [])

  // ── Load ─────────────────────────────────────────────────────────────────

  const loadAll = useCallback(async (isRefresh = false) => {
    if (!isRefresh && !boardShownRef.current) setLoading(true)
    else setRefreshing(true)
    setLoadError(null)
    try {
      const employeesPromise =
        employeesLoadedRef.current
          ? Promise.resolve(null)
          : supabase
              .from('employee_master')
              .select('employee_name, department')
              .eq('is_active', true)
              .ilike('department', '%BODY%')
              .limit(200)

      const [cardList, empRes] = await Promise.all([
        fetchBodyshopRepairBoardCards<RepairCard>({
          status: statusFilter,
          period: receivedPeriod,
        }),
        employeesPromise,
      ])
      setCards(cardList)
      boardShownRef.current = true
      if (empRes && !employeesLoadedRef.current) {
        employeesLoadedRef.current = true
        if (empRes.data) {
          setEmployees(empRes.data as Array<{ employee_name: string; department: string | null }>)
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Load failed'
      setLoadError(msg)
      showToast(msg, 'error')
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [statusFilter, receivedPeriod])

  useEffect(() => {
    void loadAll(false)
  }, [loadAll])

  // ── Helpers ───────────────────────────────────────────────────────────────

  function showToast(msg: string, type: 'success' | 'error') {
    setToast({ msg, type })
    setTimeout(() => setToast(null), 3500)
  }

  const [uploadedDocsByKey, setUploadedDocsByKey] = useState<
    Record<string, { id: number; file_name: string; storage_path: string; drive_url?: string | null; uploaded_by?: string | null }>
  >({})
  const [loadingDocs, setLoadingDocs] = useState(false)
  const [uploadingDocKey, setUploadingDocKey] = useState<string | null>(null)
  const [operationalCtx, setOperationalCtx] = useState<OperationalStageContext>({})
  const [surveyDocFeedback, setSurveyDocFeedback] = useState<{ tone: 'ok' | 'error' | 'info'; text: string } | null>(null)
  const [rejectingDocKey, setRejectingDocKey] = useState<string | null>(null)
  const [reusingKyc, setReusingKyc] = useState(false)

  const loadUploadedDocs = useCallback(async (cardId: number) => {
    setLoadingDocs(true)
    try {
      const { data, error } = await supabase
        .from('bodyshop_repair_card_documents')
        .select('id, doc_key, file_name, storage_path, drive_url, uploaded_by, created_at')
        .eq('repair_card_id', cardId)
      if (!error && data) {
        const map: Record<string, any> = {}
        data.forEach((r: any) => {
          if (r.doc_key) map[r.doc_key] = r
        })
        setUploadedDocsByKey(map)
      }
    } catch {
      // ignore
    } finally {
      setLoadingDocs(false)
    }
  }, [])

  const refreshFloorPrimaryForJc = useCallback((jc: string) => {
    const key = jc.trim().toUpperCase()
    if (!key) return
    void fetchBodyshopAssignmentsForJobCards<Record<string, unknown>>([key]).then((rows) => {
      const row = rows[0]
      if (!row) return
      setFloorPrimaryByJc((prev) => ({ ...prev, [key]: row }))
    })
  }, [])

  useEffect(() => {
    if (activeTab !== 'floor' || !selectedCard) return
    const jc = String(selectedCard.job_card_no ?? '').trim().toUpperCase()
    if (!jc) return
    refreshFloorPrimaryForJc(jc)
  }, [activeTab, selectedCard?.id, selectedCard?.job_card_no, refreshFloorPrimaryForJc])

  const loadOperationalContext = useCallback(async (card: RepairCard) => {
    const receptionId = Number(card.reception_entry_id)
    let hasKmReading = false
    let intakePhotoCount = 0
    if (Number.isFinite(receptionId) && receptionId > 0) {
      const { data: rec } = await supabase
        .from('service_reception_entries')
        .select('km_reading')
        .eq('id', receptionId)
        .maybeSingle()
      hasKmReading = rec?.km_reading != null
      const { count } = await supabase
        .from('bodyshop_intake_vehicle_photos')
        .select('id', { count: 'exact', head: true })
        .eq('reception_entry_id', receptionId)
      intakePhotoCount = count ?? 0
    }
    const ct = card.customer_type ?? 'individual'
    setOperationalCtx({
      hasKmReading,
      intakePhotoCount,
      mandatoryDocKeys: mandatoryDocKeysForCustomerType(ct),
    })
  }, [])

  function openDetail(card: RepairCard) {
    setSelectedCard(card)
    setActiveTab('overview')
    setPatch({})
    setQcOtherOpen(false)
    setSurveyDocFeedback(null)
    setRejectingDocKey(null)
    setOperationalCtx({})
    void loadUploadedDocs(card.id)
    void loadOperationalContext(card)
    const jc = String(card.job_card_no ?? '').trim().toUpperCase()
    if (!jc || floorPrimaryByJc[jc]) return
    void fetchBodyshopAssignmentsForJobCards<Record<string, unknown>>([jc]).then((rows) => {
      const row = rows[0]
      if (!row) return
      setFloorPrimaryByJc((prev) => ({ ...prev, [jc]: row }))
    })
  }

  async function saveDocDecision(docKey: string, approved: boolean, rejectionReason?: string) {
    if (!selectedCard) return
    const cardId = selectedCard.id
    const nextRejected = approved
      ? stripRejectedDocEntry(selectedCard.doc_rejected_keys, docKey)
      : upsertRejectedDocEntry(selectedCard.doc_rejected_keys, docKey, rejectionReason)

    const updatePayload = {
      [docKey]: approved,
      doc_rejected_keys: nextRejected,
    } as Partial<RepairCard>

    const writeGuard = validateRepairCardPatchForOperationalStage(
      selectedCard as unknown as Parameters<typeof validateRepairCardPatchForOperationalStage>[0],
      updatePayload as unknown as Parameters<typeof validateRepairCardPatchForOperationalStage>[1],
      operationalCtx,
    )
    if (!writeGuard.ok) {
      showToast(writeGuard.message, 'error')
      return
    }

    const prevSelected = selectedCard
    const prevCards = cards
    const merged = { ...selectedCard, ...updatePayload }
    setRejectingDocKey(null)

    await optimistic.run(`doc-${docKey}`, {
      apply: () => {
        setSelectedCard(merged)
        setCards((prev) => prev.map((c) => (c.id === merged.id ? merged : c)))
      },
      rollback: () => {
        setSelectedCard(prevSelected)
        setCards(prevCards)
      },
      execute: async () => {
        const { error } = await supabase
          .from('bodyshop_repair_cards')
          .update(updatePayload)
          .eq('id', cardId)
        if (error) throw error
      },
      onSuccess: () =>
        showToast(
          approved
            ? 'Document Approved'
            : rejectionReason
              ? `Document Rejected: ${rejectionReason}`
              : 'Document Rejected',
          'success',
        ),
    })
  }

  async function handleReusePreviousKycDocuments() {
    if (!selectedCard) return
    const regNo = String(selectedCard.reg_number ?? '').trim().toUpperCase()
    if (!regNo) {
      showToast('Vehicle registration number is required to find previous KYC documents.', 'error')
      return
    }
    setReusingKyc(true)
    try {
      const { data: prevCards, error: cardsErr } = await supabase
        .from('bodyshop_repair_cards')
        .select('id, doc_rc, doc_rc_back, doc_dl, doc_dl_back, doc_aadhaar, doc_aadhaar_back, doc_pan, doc_kyc, doc_gst, doc_company_pan, doc_bank_detail')
        .ilike('reg_number', regNo)
        .neq('id', selectedCard.id)
        .order('id', { ascending: false })
        .limit(10)
      if (cardsErr) throw cardsErr
      if (!prevCards || prevCards.length === 0) {
        showToast(`No previous repair card found for ${regNo}.`, 'error')
        return
      }

      const prevCardIds = prevCards.map((c: any) => Number(c.id)).filter(Boolean)
      const { data: prevDocs, error: docsErr } = await supabase
        .from('bodyshop_repair_card_documents')
        .select('repair_card_id, doc_key, file_name, storage_path, drive_url, mime_type, file_size_bytes, uploaded_by')
        .in('repair_card_id', prevCardIds)
        .in('doc_key', REUSABLE_KYC_DOC_KEYS as string[])
        .order('id', { ascending: false })
      if (docsErr) throw docsErr

      const latestDocByKey: Record<string, any> = {}
      for (const row of prevDocs ?? []) {
        const key = String(row.doc_key ?? '')
        if (!key || !(REUSABLE_KYC_DOC_KEYS as string[]).includes(key)) continue
        if (!latestDocByKey[key]) latestDocByKey[key] = row
      }

      const keysToCopy = Object.keys(latestDocByKey)
      const booleanPatch: Record<string, boolean> = {}
      for (const k of REUSABLE_KYC_DOC_KEYS) {
        const keyStr = String(k)
        if (latestDocByKey[keyStr]) {
          booleanPatch[keyStr] = true
        } else if (prevCards.some((pc: any) => Boolean(pc[keyStr]))) {
          booleanPatch[keyStr] = true
        }
      }

      if (keysToCopy.length === 0 && Object.keys(booleanPatch).length === 0) {
        showToast(`No reusable KYC documents found on previous visits for ${regNo}.`, 'error')
        return
      }

      for (const key of keysToCopy) {
        if (uploadedDocsByKey[key]) continue
        const src = latestDocByKey[key]
        await supabase.from('bodyshop_repair_card_documents').insert({
          repair_card_id: selectedCard.id,
          doc_key: key,
          file_name: src.file_name,
          storage_path: src.storage_path,
          drive_url: src.drive_url ?? null,
          mime_type: src.mime_type ?? null,
          file_size_bytes: src.file_size_bytes ?? null,
          uploaded_by: 'Reused from previous visit',
        })
      }

      let nextRejected = Array.isArray(selectedCard.doc_rejected_keys)
        ? selectedCard.doc_rejected_keys.map(String)
        : []
      for (const k of Object.keys(booleanPatch)) {
        nextRejected = stripRejectedDocEntry(nextRejected, k)
      }

      const updatePayload: Partial<RepairCard> = {
        ...(booleanPatch as Partial<RepairCard>),
        doc_rejected_keys: nextRejected,
      }

      const { error: updErr } = await supabase
        .from('bodyshop_repair_cards')
        .update(updatePayload)
        .eq('id', selectedCard.id)
      if (updErr) throw updErr

      const merged = { ...selectedCard, ...updatePayload }
      setSelectedCard(merged)
      setCards((prev) => prev.map((c) => (c.id === merged.id ? merged : c)))
      await loadUploadedDocs(selectedCard.id)
      showToast(`Reused ${Object.keys(booleanPatch).length} KYC document(s) (Claim Form excluded).`, 'success')
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to reuse previous KYC documents', 'error')
    } finally {
      setReusingKyc(false)
    }
  }

  async function refreshSurveyCustomerStatus(silent = false) {
    if (!selectedCard) return
    try {
      const { data, error } = await supabase
        .from('bodyshop_repair_cards')
        .select('customer_survey_approval_status, customer_survey_rejection_reason, customer_survey_decided_at, doc_survey_approval, customer_survey_bypassed_at, customer_survey_bypassed_by_name, customer_survey_bypass_reason')
        .eq('id', selectedCard.id)
        .maybeSingle()
      if (error) throw error
      if (!data) return
      const merged = { ...selectedCard, ...data }
      setSelectedCard(merged)
      setCards((prev) => prev.map((c) => (c.id === merged.id ? merged : c)))
    } catch (err) {
      if (!silent) showToast(err instanceof Error ? err.message : 'Could not refresh customer status', 'error')
    }
  }

  async function startCardDocUpload(docKey: string, mode: 'upload' | 'replace') {
    if (!effectiveCard) return
    const picked = await pickBodyshopRepairDocument()
    if (!picked) return
    setUploadingDocKey(docKey)
    try {
      const docRow = await uploadBodyshopRepairCardDocument({
        card: effectiveCard,
        docKey,
        localUri: picked.uri,
        fileName: picked.fileName,
        contentType: picked.contentType,
        fileSizeBytes: picked.fileSizeBytes,
        mode,
      })
      setUploadedDocsByKey((prev) => ({
        ...prev,
        [docKey]: {
          id: docRow.id,
          file_name: docRow.file_name,
          storage_path: docRow.storage_path,
          drive_url: docRow.drive_url ?? null,
        },
      }))
      showToast('Document uploaded', 'success')
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Upload failed', 'error')
    } finally {
      setUploadingDocKey(null)
    }
  }

  async function startSurveyApprovalUpload(mode: 'upload' | 'replace') {
    if (!effectiveCard) return
    if (normalizeBodyshopSurveyStatusForDb(effectiveCard.survey_status) !== 'approved') {
      showToast('Set Survey Status to Approved before uploading the survey approval document.', 'error')
      return
    }
    const picked = await pickBodyshopRepairDocument()
    if (!picked) return

    setUploadingDocKey('doc_survey_approval')
    setSurveyDocFeedback(null)
    try {
      const { docRow, cardPatch, missingFields } = await uploadBodyshopRepairDocument({
        card: effectiveCard,
        draftPatch: patch as Record<string, unknown>,
        docKey: 'doc_survey_approval',
        localUri: picked.uri,
        fileName: picked.fileName,
        contentType: picked.contentType,
        fileSizeBytes: picked.fileSizeBytes,
        mode,
      })

      const { error: cardUpdateErr } = await supabase
        .from('bodyshop_repair_cards')
        .update(cardPatch)
        .eq('id', effectiveCard.id)
      if (cardUpdateErr) throw cardUpdateErr

      const mergedCard = { ...effectiveCard, ...cardPatch } as RepairCard
      setSelectedCard(mergedCard)
      setCards((prev) => prev.map((c) => (c.id === mergedCard.id ? mergedCard : c)))
      setPatch({})
      setUploadedDocsByKey((prev) => ({
        ...prev,
        doc_survey_approval: {
          id: docRow.id,
          file_name: docRow.file_name,
          storage_path: docRow.storage_path,
          drive_url: docRow.drive_url,
        },
      }))

      if (missingFields.length === 0) {
        setSurveyDocFeedback({
          tone: 'ok',
          text: mode === 'replace'
            ? 'Document replaced. Sent to customer app for approval.'
            : 'Document uploaded. Customer will approve or reject in the app.',
        })
        showToast('Survey approval document uploaded', 'success')
      } else {
        setSurveyDocFeedback({
          tone: 'info',
          text: `Document sent to customer app. Complete ${missingFields.join(', ')} and Save when ready.`,
        })
        showToast('Uploaded — finish survey fields and Save', 'success')
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Upload failed'
      setSurveyDocFeedback({ tone: 'error', text: msg })
      showToast(msg, 'error')
    } finally {
      setUploadingDocKey(null)
    }
  }

  async function handleResendSurveyApprovalToCustomer() {
    if (!selectedCard) return
    if (!uploadedDocsByKey.doc_survey_approval) {
      showToast('Upload a survey approval document first', 'error')
      return
    }
    try {
      const cardPatch = await resendSurveyApprovalToCustomer(selectedCard.id)
      const merged = { ...selectedCard, ...cardPatch } as RepairCard
      setSelectedCard(merged)
      setCards((prev) => prev.map((c) => (c.id === merged.id ? merged : c)))
      showToast('Sent again to customer app for approval', 'success')
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Resend failed', 'error')
    }
  }

  async function handleBypassCustomerApproval() {
    if (!selectedCard) return
    const why = bypassWhy.trim()
    if (why.length < 5) {
      showToast('Write why you are bypassing the customer approval', 'error')
      return
    }
    setBypassBusy(true)
    try {
      const { data, error } = await supabase.rpc('bodyshop_admin_bypass_customer_survey_approval', {
        p_card_id: selectedCard.id,
        p_reason: why,
      })
      if (error) throw new Error(error.message)
      const r = (data ?? {}) as { ok?: boolean; error?: string }
      if (!r.ok) throw new Error(r.error || 'Could not bypass the customer approval')
      setBypassOpen(false)
      setBypassWhy('')
      // the bypass can also move the stage on: reload the whole card, not just the approval fields
      const { data: fresh } = await supabase.from('bodyshop_repair_cards').select('*').eq('id', selectedCard.id).maybeSingle()
      if (fresh) {
        const merged = { ...selectedCard, ...fresh } as RepairCard
        setSelectedCard(merged)
        setCards((prev) => prev.map((c) => (c.id === merged.id ? merged : c)))
      } else {
        await refreshSurveyCustomerStatus(true)
      }
      showToast('Customer approval bypassed. The approval copy is now marked approved.', 'success')
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not bypass the customer approval', 'error')
    } finally {
      setBypassBusy(false)
    }
  }

  async function resolveUploadedDocViewUrl(
    doc: { storage_path: string; drive_url?: string | null },
  ): Promise<string | null> {
    const driveUrl = String(doc.drive_url ?? '').trim()
    if (driveUrl) return driveUrl
    if (doc.storage_path) {
      const { data } = await supabase.storage.from('autodoc').createSignedUrl(doc.storage_path, 3600)
      return data?.signedUrl?.trim() || null
    }
    return null
  }

  async function openUploadedDoc(docKey: string) {
    const pair = BODYSHOP_TWO_SIDED_DOC_PAIRS[docKey]
    if (pair && selectedCard) {
      const frontDoc = uploadedDocsByKey[pair.frontKey]
      const backDoc = uploadedDocsByKey[pair.backKey]
      if (frontDoc && backDoc) {
        try {
          const [frontUrl, backUrl] = await Promise.all([
            resolveUploadedDocViewUrl(frontDoc),
            resolveUploadedDocViewUrl(backDoc),
          ])
          if (frontUrl && backUrl) {
            await printMergedTwoSidedDocument({
              docName: pair.name,
              regNumber: selectedCard.reg_number?.trim() || 'Vehicle',
              frontUrl,
              backUrl,
            })
            return
          }
        } catch (err) {
          showToast(err instanceof Error ? err.message : 'Merged print failed', 'error')
          return
        }
      }
    }

    const doc = uploadedDocsByKey[docKey]
    if (!doc) return
    const viewUrl = await resolveUploadedDocViewUrl(doc)
    if (viewUrl) {
      const ok = await Linking.canOpenURL(viewUrl)
      if (ok) await Linking.openURL(viewUrl)
    }
  }

  function applyPatch(update: Partial<RepairCard>) {
    setPatch(prev => ({ ...prev, ...update }))
  }

  const effectiveCard = useMemo((): RepairCard | null => {
    if (!selectedCard) return null
    return { ...selectedCard, ...patch }
  }, [selectedCard, patch])

  const hasPendingChanges = Object.keys(patch).length > 0

  async function savePatch() {
    if (!selectedCard || !hasPendingChanges) return
    const blocked = new Set([
      'payment_status',
      'customer_diff_amount',
      'do_payment_status',
      'customer_payment_status',
      'customer_settlement_kind',
      'parts_entry_status',
      'billed_amount',
      'do_status',
      'do_amount',
    ])
    const nextPatch = Object.fromEntries(
      Object.entries(patch).filter(([key]) => !blocked.has(key)),
    ) as Partial<RepairCard>
    if (Object.keys(nextPatch).length === 0) {
      setPatch({})
      return
    }
    const prevSelected = selectedCard
    const prevCards = cards
    const prevPatch = patch
    const merged = { ...selectedCard, ...nextPatch }
    const { data: authData } = await supabase.auth.getUser()
    const actor = authData.user?.email ?? authData.user?.id ?? null
    const prepared = prepareBodyshopRepairPatchForSave(merged, nextPatch as Record<string, unknown>, actor)
    if (!prepared.ok) {
      showToast(prepared.message, 'error')
      return
    }
    const dbPatch = prepared.patch as Partial<RepairCard>
    const writeGuard = validateRepairCardPatchForOperationalStage(
      selectedCard as unknown as Parameters<typeof validateRepairCardPatchForOperationalStage>[0],
      dbPatch as unknown as Parameters<typeof validateRepairCardPatchForOperationalStage>[1],
      operationalCtx,
    )
    if (!writeGuard.ok) {
      showToast(writeGuard.message, 'error')
      return
    }
    const mergedSaved = { ...merged, ...dbPatch }

    await optimistic.run('save-patch', {
      apply: () => {
        setSelectedCard(mergedSaved)
        setCards((prev) => prev.map((c) => (c.id === mergedSaved.id ? mergedSaved : c)))
        setPatch({})
      },
      rollback: () => {
        setSelectedCard(prevSelected)
        setCards(prevCards)
        setPatch(prevPatch)
      },
      execute: async () => {
        const { error } = await supabase.from('bodyshop_repair_cards').update(dbPatch).eq('id', selectedCard.id)
        if (error) throw error
      },
      onSuccess: () => showToast('Saved', 'success'),
      errorMessage: humanizeBodyshopRepairSaveError,
    })
  }

  async function sendToBodyshopFloor(floorValue: 'Floor 2' | 'Floor 3') {
    if (!effectiveCard) return
    const card = effectiveCard
    const currentFloor = String(card.bodyshop_floor ?? '').trim()
    if (currentFloor === floorValue) {
      showToast(`Already on ${floorValue}`, 'success')
      return
    }
    if (!uploadedDocsByKey.doc_survey_approval) {
      showToast('Upload Survey Approval document on SA & Docs tab first.', 'error')
      return
    }
    const customerSurvey = String(card.customer_survey_approval_status ?? '').trim().toLowerCase()
    if (customerSurvey !== 'approved') {
      showToast(
        customerSurvey === 'rejected'
          ? 'Customer rejected the survey document. Re-upload and get approval in the customer app.'
          : 'Waiting for customer to approve the survey document in the customer app.',
        'error',
      )
      return
    }
    const surveyCheck = validateSurveyFieldsForStage9({
      ...card,
      bodyshop_floor: floorValue,
    })
    if (!surveyCheck.ok) {
      showToast(surveyCheck.message, 'error')
      return
    }
    const status = normalizeBodyshopSurveyStatusForDb(card.survey_status)!
    const holdReason = String(card.survey_hold_reason ?? '').trim()
    const { data: authData } = await supabase.auth.getUser()
    const actor = authData.user?.email ?? authData.user?.id ?? null
    const now = new Date().toISOString()
    const update: Partial<RepairCard> = {
      bodyshop_floor: floorValue,
      survey_date: String(card.survey_date ?? '').trim(),
      survey_status: status,
      survey_hold_reason: status === 'hold' ? holdReason : null,
      surveyor_name: String(card.surveyor_name ?? '').trim() || null,
      surveyor_contact: String(card.surveyor_contact ?? '').trim() || null,
      survay_info_updated_by: actor,
      survay_info_updated_at: now,
    }
    if (!card.survay_info_by && actor) update.survay_info_by = actor
    if (!isBodyshopFloorAssigned(card.bodyshop_floor) && !card.bodyshop_floor_since_at) {
      update.bodyshop_floor_since_at = now
    }
    if (getWorkflowStageForCard(card) === 9) {
      update.current_stage = 10
      update.current_stage_name = STAGE_LABELS[10] ?? 'Assign Floor'
    }

    const prevSelected = selectedCard
    const prevCards = cards
    const prevPatch = patch
    await optimistic.run(`floor-${card.id}`, {
      apply: () => {
        const merged = { ...card, ...update }
        setSelectedCard(merged)
        setCards((prev) => prev.map((c) => (c.id === merged.id ? merged : c)))
        setPatch({})
      },
      rollback: () => {
        if (prevSelected) setSelectedCard(prevSelected)
        setCards(prevCards)
        setPatch(prevPatch)
      },
      execute: async () => {
        const { error } = await supabase.from('bodyshop_repair_cards').update(update).eq('id', card.id)
        if (error) throw error
      },
      onSuccess: () => showToast(`Sent to ${floorValue}${getWorkflowStageForCard(card) === 9 ? ' · Stage 10' : ''}`, 'success'),
      errorMessage: humanizeBodyshopRepairSaveError,
    })
  }

  // ── Derived ───────────────────────────────────────────────────────────────

  const branches = useMemo(
    () => Array.from(new Set(cards.map((c) => bodyshopBranchLabel(c.branch)))).sort(),
    [cards],
  )

  const scopedCards = useMemo(() => {
    let list = [...cards]
    if (statusFilter !== 'all') list = list.filter(c => c.overall_status === statusFilter)
    if (branchFilter !== 'all') list = list.filter(c => matchesBodyshopBranchFilter(c.branch, branchFilter))
    if (listSearch.appliedNorm) {
      const q = listSearch.appliedNorm
      list = list.filter(c =>
        String(c.job_card_no ?? '').toLowerCase().includes(q) ||
        String(c.reg_number ?? '').toLowerCase().includes(q) ||
        String(c.customer_name ?? '').toLowerCase().includes(q)
      )
    }
    return list
  }, [cards, statusFilter, branchFilter, listSearch.appliedNorm])

  const advisorOptions = useMemo(() => {
    const optionMap = new Map<string, { label: string; count: number }>()
    for (const card of scopedCards) {
      const key = getBodyshopAdvisorFilterKey(card)
      const existing = optionMap.get(key)
      if (existing) {
        existing.count += 1
      } else {
        optionMap.set(key, {
          label: getBodyshopAdvisorFilterLabel(card),
          count: 1,
        })
      }
    }
    return Array.from(optionMap.entries())
      .map(([value, meta]) => ({ value, label: meta.label, count: meta.count }))
      .sort((a, b) => a.label.localeCompare(b.label))
  }, [scopedCards])

  const advisorScopedCards = useMemo(() => {
    if (advisorFilter === 'all') return scopedCards
    return scopedCards.filter((c) => getBodyshopAdvisorFilterKey(c) === advisorFilter)
  }, [scopedCards, advisorFilter])

  useEffect(() => {
    if (advisorFilter === 'all') return
    if (advisorOptions.some((o) => o.value === advisorFilter)) return
    setAdvisorFilter('all')
  }, [advisorFilter, advisorOptions])

  const stageCounts = useMemo(
    () =>
      BODYSHOP_PIPELINE_GROUPS.map((g) => ({
        ...g,
        count: advisorScopedCards.filter((c) =>
          cardMatchesPipelineGroup(c, getWorkflowStageForCard(c), g.stages),
        ).length,
      })),
    [advisorScopedCards],
  )

  const stuckCardsCount = useMemo(
    () => advisorScopedCards.filter((c) => isCardStuck3PlusDays(c)).length,
    [advisorScopedCards],
  )

  const filtered = useMemo(() => {
    if (pipelineGroupFilter === 'all') return advisorScopedCards
    if (pipelineGroupFilter === 'stuck') {
      return advisorScopedCards.filter((c) => isCardStuck3PlusDays(c))
    }
    const group = BODYSHOP_PIPELINE_GROUPS.find((g) => g.label === pipelineGroupFilter)
    if (!group) return advisorScopedCards
    return advisorScopedCards.filter((c) =>
      cardMatchesPipelineGroup(c, getWorkflowStageForCard(c), group.stages),
    )
  }, [advisorScopedCards, pipelineGroupFilter])

  const hasExtraFilters =
    pipelineGroupFilter !== 'all'
    || advisorFilter !== 'all'
    || branchFilter !== 'all'
    || statusFilter !== 'active'
    || receivedPeriod !== 'this-month'
    || listSearch.hasApplied

  const clearAllFilters = useCallback(() => {
    setPipelineGroupFilter('all')
    setAdvisorFilter('all')
    setBranchFilter('all')
    setStatusFilter('active')
    setReceivedPeriod('this-month')
    listSearch.clear()
  }, [listSearch])

  const bodyshopEmpNames = useMemo(() => {
    const seen = new Set<string>()
    return employees
      .filter(e => String(e.department ?? '').toUpperCase().includes('BODY'))
      .map(e => String(e.employee_name ?? '').trim())
      .filter(n => {
        if (!n) return false
        const k = n.toLowerCase()
        if (seen.has(k)) return false
        seen.add(k)
        return true
      })
      .sort((a, b) => a.localeCompare(b))
  }, [employees])

  const filterHeader = useMemo((): ReactElement => (
    <View style={S.filtersBlock}>
      <Text style={S.filterSectionLabel}>Pipeline — tap stage group</Text>
      <ScrollView
        horizontal
        nestedScrollEnabled
        showsHorizontalScrollIndicator
        style={S.filterScrollRow}
        contentContainerStyle={S.filterScrollContent}
      >
        {stageCounts.map(g => {
          const active = pipelineGroupFilter === g.label
          return (
            <TouchableOpacity
              key={g.label}
              onPress={() => setPipelineGroupFilter(active ? 'all' : g.label)}
              style={[
                S.pipelineChip,
                { backgroundColor: g.bg, borderColor: g.color },
                active && S.pipelineChipActive,
              ]}
              activeOpacity={0.85}
            >
              <Text style={{ fontSize: 10, fontWeight: '700', color: g.color }}>{g.label}</Text>
              <Text style={{ fontSize: 15, fontWeight: '800', color: g.color, marginTop: 2 }}>{g.count}</Text>
              {active ? <Text style={S.pipelineChipActiveHint}>Selected</Text> : null}
            </TouchableOpacity>
          )
        })}
        <TouchableOpacity
          key="stuck"
          onPress={() => setPipelineGroupFilter(pipelineGroupFilter === 'stuck' ? 'all' : 'stuck')}
          style={[
            S.pipelineChip,
            { backgroundColor: '#fef2f2', borderColor: '#dc2626' },
            pipelineGroupFilter === 'stuck' && S.pipelineChipActive,
          ]}
          activeOpacity={0.85}
        >
          <Text style={{ fontSize: 10, fontWeight: '700', color: '#dc2626' }}>Stuck (3+ Days)</Text>
          <Text style={{ fontSize: 15, fontWeight: '800', color: '#dc2626', marginTop: 2 }}>{stuckCardsCount}</Text>
          {pipelineGroupFilter === 'stuck' ? <Text style={S.pipelineChipActiveHint}>Selected</Text> : null}
        </TouchableOpacity>
      </ScrollView>

      <View style={[S.searchWrap, { flexDirection: 'row', alignItems: 'center', gap: 8 }]}>
        <TextInput
          style={[S.searchInput, { flex: 1 }]}
          placeholder="JC / reg… tap Search when ready"
          placeholderTextColor="#a7a99f"
          value={listSearch.draft}
          onChangeText={listSearch.setDraft}
          returnKeyType="search"
          onSubmitEditing={listSearch.apply}
          clearButtonMode="while-editing"
        />
        <TouchableOpacity style={S.searchApplyBtn} onPress={listSearch.apply}>
          <Text style={S.searchApplyBtnText}>Search</Text>
        </TouchableOpacity>
      </View>
      {listSearch.hasApplied ? (
        <Text style={S.searchAppliedHint}>Matches for “{listSearch.applied}”</Text>
      ) : null}

      <Text style={S.filterSectionLabel}>Received (IST)</Text>
      <ScrollView
        horizontal
        nestedScrollEnabled
        showsHorizontalScrollIndicator
        style={S.filterScrollRow}
        contentContainerStyle={S.filterScrollContent}
      >
        <TouchableOpacity
          onPress={() => setReceivedPeriod('this-month')}
          style={[S.chip, receivedPeriod === 'this-month' && { backgroundColor: '#2a4cd0', borderColor: '#2a4cd0' }]}
        >
          <Text style={[S.chipText, receivedPeriod === 'this-month' && { color: '#fff' }]}>This month</Text>
        </TouchableOpacity>
        <TouchableOpacity
          onPress={() => setReceivedPeriod('all')}
          style={[S.chip, receivedPeriod === 'all' && { backgroundColor: '#41617f', borderColor: '#41617f' }]}
        >
          <Text style={[S.chipText, receivedPeriod === 'all' && { color: '#fff' }]}>All time</Text>
        </TouchableOpacity>
      </ScrollView>

      <Text style={S.filterSectionLabel}>Status</Text>
      <ScrollView
        horizontal
        nestedScrollEnabled
        showsHorizontalScrollIndicator
        style={S.filterScrollRow}
        contentContainerStyle={S.filterScrollContent}
      >
        {STATUS_FILTER.map(f => {
          const active = statusFilter === f.value
          const col =
            f.value === 'active' ? '#2a4cd0'
            : f.value === 'delivered' ? '#1c8f63'
            : f.value === 'cancelled' ? '#c33b53'
            : '#1a1b21'
          return (
            <TouchableOpacity
              key={f.value}
              onPress={() => setStatusFilter(f.value)}
              style={[S.chip, active && { backgroundColor: col, borderColor: col }]}
            >
              <Text style={[S.chipText, active && { color: '#fff' }]}>{f.label}</Text>
            </TouchableOpacity>
          )
        })}
      </ScrollView>

      <Text style={S.filterSectionLabel}>Service advisor</Text>
      <ScrollView
        horizontal
        nestedScrollEnabled
        showsHorizontalScrollIndicator
        style={S.filterScrollRow}
        contentContainerStyle={S.filterScrollContent}
      >
        <TouchableOpacity
          onPress={() => setAdvisorFilter('all')}
          style={[S.chip, advisorFilter === 'all' && { backgroundColor: '#2a4cd0', borderColor: '#2a4cd0' }]}
        >
          <Text style={[S.chipText, advisorFilter === 'all' && { color: '#fff' }]}>All advisors</Text>
        </TouchableOpacity>
        {advisorOptions.map((opt) => {
          const active = advisorFilter === opt.value
          return (
            <TouchableOpacity
              key={opt.value}
              onPress={() => setAdvisorFilter(active ? 'all' : opt.value)}
              style={[S.advisorChip, active && S.advisorChipActive]}
            >
              <Text style={[S.advisorChipLabel, active && S.advisorChipLabelActive]} numberOfLines={2}>
                {opt.label}
              </Text>
              <Text style={[S.advisorChipCount, active && S.advisorChipCountActive]}>{opt.count}</Text>
            </TouchableOpacity>
          )
        })}
      </ScrollView>

      <Text style={S.filterSectionLabel}>Branch</Text>
      <ScrollView
        horizontal
        nestedScrollEnabled
        showsHorizontalScrollIndicator
        style={[S.filterScrollRow, S.filterScrollRowLast]}
        contentContainerStyle={S.filterScrollContent}
      >
        <TouchableOpacity
          onPress={() => setBranchFilter('all')}
          style={[S.chip, branchFilter === 'all' && { backgroundColor: '#41617f', borderColor: '#41617f' }]}
        >
          <Text style={[S.chipText, branchFilter === 'all' && { color: '#fff' }]}>All branches</Text>
        </TouchableOpacity>
        {branches.map(b => {
          const active = branchFilter === b
          return (
            <TouchableOpacity
              key={b}
              onPress={() => setBranchFilter(active ? 'all' : b)}
              style={[S.chip, active && { backgroundColor: '#41617f', borderColor: '#41617f' }]}
            >
              <Text style={[S.chipText, active && { color: '#fff' }]}>{b}</Text>
            </TouchableOpacity>
          )
        })}
      </ScrollView>

      {hasExtraFilters ? (
        <TouchableOpacity onPress={clearAllFilters} style={S.clearFiltersBtn}>
          <Text style={S.clearFiltersBtnText}>Clear filters</Text>
        </TouchableOpacity>
      ) : null}

      <Text style={S.listHint}>
        Showing {filtered.length} of {advisorScopedCards.length}
        {pipelineGroupFilter !== 'all' ? ` · ${pipelineGroupFilter === 'stuck' ? 'Stuck (3+ Days)' : pipelineGroupFilter}` : ''}
        {receivedPeriod === 'this-month' ? ' · This month' : ' · All time'}
        {statusFilter !== 'all' ? ` · ${statusFilter}` : ''}
        {advisorFilter !== 'all'
          ? ` · ${advisorOptions.find((o) => o.value === advisorFilter)?.label ?? 'Advisor'}`
          : ''}
        {branchFilter !== 'all' ? ` · ${branchFilter}` : ''}
      </Text>
    </View>
  ), [
    stageCounts,
    stuckCardsCount,
    pipelineGroupFilter,
    listSearch.hasApplied,
    listSearch.applied,
    receivedPeriod,
    statusFilter,
    advisorFilter,
    advisorOptions,
    branchFilter,
    branches,
    filtered.length,
    advisorScopedCards.length,
    hasExtraFilters,
    clearAllFilters,
  ])

  // ── Loading ───────────────────────────────────────────────────────────────

  if (loading) {
    return (
      <SafeAreaView style={S.root}>
        <ActivityIndicator style={{ marginTop: 60 }} size="large" color="#2a4cd0" />
      </SafeAreaView>
    )
  }

  // ── Detail view ──────────────────────────────────────────────────────────
  if (selectedCard && effectiveCard) {
    const card = effectiveCard
    const workflowStage = workflowStageForCard(card, operationalCtx)
    const group = getDisplayGroup(workflowStage)
    const estimationUnlocked = workflowStage >= 6
    const jcKey = String(card.job_card_no ?? '').trim().toUpperCase()
    const floorPrimaryRow = floorPrimaryByJc[jcKey]
    const floorRoleSnapshots = buildFloorRoleSnapshots(floorPrimaryRow)
    const floorStageCompleted = Boolean(String(floorPrimaryRow?.bs_floor_completed_at ?? '').trim())
    const floorWorkStarted = Boolean(floorPrimaryRow)
    const floorAge = bodyshopFloorAgeSummary(card)
    const stageStepperRows = buildBodyshopStageStepper({
      card: card as WebRepairCard,
      workflowStage,
      detailStage: workflowStage,
      ctx: operationalCtx,
      floorWorkStarted,
      floorStageCompleted,
    })
    const stageHeadline = currentStageHeadline(
      workflowStage,
      floorWorkStarted,
      parseAdditionalApprovalPending(card.additional_approval),
    )
    const ct: CustomerType = card.customer_type ?? 'individual'
    const showInsurance = ct !== 'cash' && ct !== 'foc'
    const mandatoryDocs = DOC_DEFS.filter(d => d.mandatoryFor.includes(ct))
    const optionalDocs = DOC_DEFS.filter(
      (d) => d.mandatoryFor.length === 0 && d.key !== 'doc_survey_approval',
    )
    const mandatoryDone = mandatoryDocs.filter(d => Boolean(card[d.key])).length
    const qcCheckers = parseQcNames(card.qc_checked_by)
    const otherNorm = qcOtherSearch.trim().toLowerCase()
    const otherEmpNames = bodyshopEmpNames.filter(n => {
      if (qcCheckers.some(s => s.toLowerCase() === n.toLowerCase())) return false
      if (otherNorm && !n.toLowerCase().includes(otherNorm)) return false
      return true
    })

    return (
      <SafeAreaView style={S.root}>
        {optimistic.failure ? (
        <OptimisticActionErrorBar
          message={optimistic.failure.message}
          onRetry={() => void optimistic.retry()}
          onDismiss={optimistic.clearFailure}
        />
      ) : null}
      {toast && <View style={[S.toast, toast.type === 'error' && S.toastError]}><Text style={S.toastText}>{toast.type === 'error' ? '✗' : '✓'}  {toast.msg}</Text></View>}

        <View style={S.detailHeader}>
          <StaffInlineMenuButton />
          <TouchableOpacity onPress={() => { setSelectedCard(null); setPatch({}) }} style={S.backBtn}>
            <Text style={S.backBtnText}>‹ Back</Text>
          </TouchableOpacity>
          <View style={{ flex: 1 }}>
            <Text style={S.detailTitle} numberOfLines={1}>{card.job_card_no} — {card.reg_number ?? '—'}</Text>
            <Text style={S.detailSub} numberOfLines={1}>{[
              String(card.reg_number ?? '').trim().toUpperCase() !== String(card.job_card_no ?? '').trim().toUpperCase() ? card.reg_number : null,
              card.customer_name,
              card.branch,
            ].filter(Boolean).join(' · ')}</Text>
          </View>
          <View style={[S.stageBadge, { backgroundColor: group.bg }]}>
            <Text style={{ fontSize: 10, fontWeight: '700', color: group.color }}>
              Stage {workflowStage}
            </Text>
          </View>
        </View>

        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ backgroundColor: '#fff', borderBottomWidth: 1, borderBottomColor: '#e7e3d9', maxHeight: 44 }} contentContainerStyle={{ paddingHorizontal: 8, alignItems: 'center', gap: 4 }}>
          {(['overview','docs','survey','floor','qc','billing'] as RepairTab[]).map(tab => {
            const active = activeTab === tab
            const labels: Record<RepairTab, string> = { overview: 'Overview', docs: 'SA & Docs', survey: 'Survey', floor: 'Floor', qc: 'QC/RI', billing: 'Billing' }
            return (
              <TouchableOpacity key={tab} onPress={() => setActiveTab(tab)} style={[S.tabBtn, active && S.tabBtnActive]}>
                <Text style={[S.tabBtnText, active && S.tabBtnTextActive]}>{labels[tab]}</Text>
              </TouchableOpacity>
            )
          })}
        </ScrollView>

        {/* 9-step tracker: cars still at step 1 open the new receive checklist (shown only once the server update is in). */}
        {(card as { step?: number | null }).step === 1 && (
          <TouchableOpacity
            onPress={() => router.push({ pathname: '/bodyshop-receive/[id]', params: { id: String(card.id) } })}
            style={{ backgroundColor: '#E8EEFC', paddingHorizontal: 14, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', gap: 8 }}
            accessibilityRole="button"
          >
            <Text style={{ flex: 1, fontSize: 14, fontWeight: '700', color: '#1E3A8A' }}>Step 1 · Receive the car: open the checklist</Text>
            <Text style={{ fontSize: 16, color: '#1E3A8A' }}>→</Text>
          </TouchableOpacity>
        )}

        {hasPendingChanges && (
          <View style={S.saveBar}>
            <Text style={{ fontSize: 12, color: '#1a1b21', flex: 1 }}>Unsaved changes</Text>
            <TouchableOpacity onPress={() => setPatch({})} style={{ marginRight: 12 }}>
              <Text style={{ fontSize: 13, fontWeight: '700', color: '#82858f' }}>Discard</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={savePatch} disabled={saving} style={[S.saveBtnSmall, saving && { opacity: 0.5 }]}>
              {saving ? <ActivityIndicator color="#fff" size="small" /> : <Text style={{ color: '#fff', fontWeight: '700', fontSize: 13 }}>Save</Text>}
            </TouchableOpacity>
          </View>
        )}

        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 14, paddingBottom: 80 }}>

          {activeTab === 'overview' && (
            <>
              <View style={S.kvCard}>
                {[
                  ['SA',        card.sa_name ?? '—'],
                  ['Branch',    card.branch ?? '—'],
                  ['Customer',  card.customer_name ?? '—'],
                  ['Phone',     card.customer_phone ?? '—'],
                  ['Received',  fmtDate(card.received_at)],
                  ['Delivered', fmtDate(card.delivered_at)],
                  ['Stage',     stageHeadline],
                  ['Status',    card.overall_status],
                ].map(([label, value]) => (
                  <View key={label} style={S.kvRow}>
                    <Text style={S.kvLabel}>{label}</Text>
                    <Text style={S.kvValue}>{value}</Text>
                  </View>
                ))}
              </View>

              <Text style={S.sectionTitle}>18 Stages (same as web tracker)</Text>
              <Text style={{ fontSize: 11, color: '#82858f', marginBottom: 8 }}>
                ✓ done · ← now = current stage
              </Text>
              <View style={S.stageStepperGrid}>
                {stageStepperRows.map((row) => (
                  <View
                    key={row.stage}
                    style={[
                      S.stageStepperCell,
                      row.isCurrent && { borderColor: row.color, backgroundColor: '#f8faff' },
                      row.isDone && !row.isCurrent && { borderColor: '#86efac', backgroundColor: '#f0fdf4' },
                    ]}
                  >
                    <Text
                      style={{
                        fontSize: 9,
                        fontWeight: '800',
                        color: row.isCurrent ? row.color : row.isDone ? '#15803d' : '#64748b',
                      }}
                      numberOfLines={2}
                    >
                      {row.stage}. {row.label}
                    </Text>
                    {row.isCurrent ? (
                      <Text style={{ fontSize: 8, fontWeight: '800', color: row.color, marginTop: 2 }}>← now</Text>
                    ) : row.isDone ? (
                      <Text style={{ fontSize: 8, color: '#15803d', marginTop: 2 }}>✓</Text>
                    ) : null}
                  </View>
                ))}
              </View>
            </>
          )}

          {activeTab === 'docs' && (
            <>
              {workflowStage < 5 ? (
                <Text style={{ fontSize: 12, color: '#b45309', marginBottom: 10 }}>
                  Complete vehicle receiving (KM, intake photos, job card) if pending. You can upload documents below; approve each file after upload.
                </Text>
              ) : null}
              {/* Customer Type */}
              <Text style={S.sectionTitle}>Customer Type</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 16 }}>
                {CUSTOMER_TYPES.map(ct2 => {
                  const active = ct === ct2.value
                  return (
                    <TouchableOpacity key={ct2.value} onPress={() => applyPatch({ customer_type: ct2.value })}>
                      <View style={[S.chip, active && S.chipActive]}>
                        <Text style={[S.chipText, active && S.chipTextActive]}>{ct2.label}</Text>
                      </View>
                    </TouchableOpacity>
                  )
                })}
              </View>

              {/* Insurance Details — editable, hidden for cash/foc */}
              {showInsurance && (
                <>
                  <Text style={S.sectionTitle}>Insurance Details</Text>
                  <View style={S.formCard}>
                    <Text style={S.fieldLabel}>Policy No.</Text>
                    <TextInput style={S.input} placeholder="Policy number" placeholderTextColor="#a7a99f"
                      value={card.insurance_policy_no ?? ''} onChangeText={t => applyPatch({ insurance_policy_no: t || null })} />

                    <Text style={[S.fieldLabel, { marginTop: 10 }]}>Insurance Company</Text>
                    <TouchableOpacity
                      style={[S.input, { justifyContent: 'center' }]}
                      onPress={() => setInsurancePickerOpen(true)}
                      activeOpacity={0.8}
                    >
                      <Text style={{ color: card.insurance_company ? '#1f2937' : '#a7a99f', fontSize: 14 }}>
                        {card.insurance_company || 'Select insurance company'}
                      </Text>
                    </TouchableOpacity>
                    <Modal
                      visible={insurancePickerOpen}
                      animationType="slide"
                      transparent
                      onRequestClose={() => setInsurancePickerOpen(false)}
                    >
                      <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.35)', justifyContent: 'flex-end' }}>
                        <View style={{ maxHeight: '70%', backgroundColor: '#fff', borderTopLeftRadius: 12, borderTopRightRadius: 12, padding: 16 }}>
                          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                            <Text style={{ fontSize: 16, fontWeight: '700', color: '#111' }}>Insurance company</Text>
                            <TouchableOpacity onPress={() => setInsurancePickerOpen(false)}>
                              <Text style={{ fontSize: 14, fontWeight: '700', color: '#2f63cf' }}>Close</Text>
                            </TouchableOpacity>
                          </View>
                          <ScrollView keyboardShouldPersistTaps="handled">
                            <TouchableOpacity
                              style={{ paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: '#eee' }}
                              onPress={() => {
                                applyPatch({ insurance_company: null })
                                setInsurancePickerOpen(false)
                              }}
                            >
                              <Text style={{ color: '#6b7280' }}>Clear selection</Text>
                            </TouchableOpacity>
                            {card.insurance_company &&
                              !insuranceCatalog.some((c) => c.display_name === card.insurance_company) && (
                                <TouchableOpacity
                                  style={{ paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: '#eee' }}
                                  onPress={() => setInsurancePickerOpen(false)}
                                >
                                  <Text style={{ fontWeight: '600', color: '#111' }}>
                                    {card.insurance_company} (legacy)
                                  </Text>
                                </TouchableOpacity>
                              )}
                            {insuranceCatalog.map((c) => {
                              const active = card.insurance_company === c.display_name
                              return (
                                <TouchableOpacity
                                  key={c.id}
                                  style={{ paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: '#eee', backgroundColor: active ? '#eff6ff' : '#fff' }}
                                  onPress={() => {
                                    applyPatch({ insurance_company: c.display_name })
                                    setInsurancePickerOpen(false)
                                  }}
                                >
                                  <Text style={{ fontWeight: active ? '700' : '500', color: active ? '#1d4ed8' : '#111' }}>
                                    {c.display_name}
                                  </Text>
                                </TouchableOpacity>
                              )
                            })}
                          </ScrollView>
                        </View>
                      </View>
                    </Modal>

                    <Text style={[S.fieldLabel, { marginTop: 10 }]}>Insurance Type</Text>
                    <View style={{ flexDirection: 'row', gap: 8 }}>
                      {['TMI', 'Non-TMI'].map(t => {
                        const active = card.insurance_type === t
                        return (
                          <TouchableOpacity key={t} style={{ flex: 1 }} onPress={() => applyPatch({ insurance_type: t as 'TMI' | 'Non-TMI' })}>
                            <View style={[S.segChip, active && { backgroundColor: '#e9f0fd', borderColor: '#2f63cf' }]}>
                              <Text style={{ fontSize: 12, fontWeight: '700', color: active ? '#2f63cf' : '#82858f' }}>{t}</Text>
                            </View>
                          </TouchableOpacity>
                        )
                      })}
                    </View>

                    <Text style={[S.fieldLabel, { marginTop: 10 }]}>Valid Until (YYYY-MM-DD)</Text>
                    <TextInput style={S.input} placeholder="2025-12-31" placeholderTextColor="#a7a99f"
                      value={card.insurance_valid_date ?? ''} onChangeText={t => applyPatch({ insurance_valid_date: t || null })} />
                  </View>
                </>
              )}

              {/* Mandatory Docs */}
              {mandatoryDocs.length > 0 && (
                <>
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, marginTop: 16, marginBottom: 6 }}>
                    <Text style={[S.sectionTitle, { marginTop: 0, marginBottom: 0 }]}>Mandatory Documents ({mandatoryDone}/{mandatoryDocs.length})</Text>
                    <TouchableOpacity
                      onPress={() => void handleReusePreviousKycDocuments()}
                      disabled={reusingKyc || !card.reg_number}
                      style={{
                        backgroundColor: '#eff6ff',
                        borderColor: '#bfdbfe',
                        borderWidth: 1,
                        borderRadius: 6,
                        paddingHorizontal: 9,
                        paddingVertical: 5,
                        opacity: reusingKyc || !card.reg_number ? 0.55 : 1,
                      }}
                    >
                      <Text style={{ fontSize: 11, fontWeight: '700', color: '#1d4ed8' }}>
                        {reusingKyc ? 'Checking Previous KYC...' : 'Reuse Previous KYC (Excl. Claim Form)'}
                      </Text>
                    </TouchableOpacity>
                  </View>
                  <View style={{ height: 6, backgroundColor: '#e7e3d9', borderRadius: 3, marginBottom: 10 }}>
                    <View style={{ height: 6, borderRadius: 3, backgroundColor: '#2a4cd0', width: `${mandatoryDocs.length ? (mandatoryDone / mandatoryDocs.length) * 100 : 0}%` }} />
                  </View>
                  <View style={S.formCard}>
                    {mandatoryDocs.map((doc, i) => {
                      const docKeyStr = String(doc.key)
                      const approved = Boolean(card[doc.key])
                      const rejKeys = rejectedDocKeys(card)
                      const rejected = !approved && rejKeys.includes(docKeyStr)
                      const rejectReason = rejected ? rejectedDocReason(card, docKeyStr) : null
                      const uploaded = uploadedDocsByKey[docKeyStr]
                      const uploadSourceLabel = formatBodyshopDocumentUploadSource(uploaded)
                      const isPickingReason = rejectingDocKey === docKeyStr
                      return (
                        <View key={doc.key} style={[i < mandatoryDocs.length - 1 && { borderBottomWidth: 1, borderBottomColor: '#f6f4ee' }, { paddingVertical: 10 }]}>
                          <View style={S.docRow}>
                            <View style={{ flex: 1, marginRight: 8 }}>
                              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                <Text style={{ fontSize: 13, color: approved ? '#1a1b21' : '#475569', fontWeight: approved ? '700' : '500' }}>{doc.label}</Text>
                                {approved ? (
                                  <View style={[S.statusPill, { backgroundColor: '#e4f4ec', borderColor: '#1c8f63' }]}>
                                    <Text style={{ fontSize: 10, fontWeight: '700', color: '#1c8f63' }}>Approved</Text>
                                  </View>
                                ) : rejected ? (
                                  <View style={[S.statusPill, { backgroundColor: '#fee2e2', borderColor: '#ef4444' }]}>
                                    <Text style={{ fontSize: 10, fontWeight: '700', color: '#b91c1c' }}>
                                      {rejectReason ? `Rejected (${rejectReason})` : 'Rejected'}
                                    </Text>
                                  </View>
                                ) : uploaded ? (
                                  <View style={[S.statusPill, { backgroundColor: '#eff6ff', borderColor: '#3b82f6' }]}>
                                    <Text style={{ fontSize: 10, fontWeight: '700', color: '#1d4ed8' }}>Uploaded</Text>
                                  </View>
                                ) : (
                                  <View style={[S.statusPill, { backgroundColor: '#fef3c7', borderColor: '#f59e0b' }]}>
                                    <Text style={{ fontSize: 10, fontWeight: '700', color: '#92400e' }}>Pending</Text>
                                  </View>
                                )}
                              </View>
                              {uploaded?.file_name ? (
                                <Text style={{ fontSize: 11, color: '#64748b', marginTop: 3 }} numberOfLines={1}>
                                  {uploaded.file_name}
                                </Text>
                              ) : null}
                              {uploadSourceLabel ? (
                                <Text style={{ fontSize: 11, color: '#64748b', marginTop: 2 }} numberOfLines={2}>
                                  Source: {uploadSourceLabel}
                                </Text>
                              ) : null}
                            </View>
                            <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                              {!uploaded ? (
                                <TouchableOpacity
                                  disabled={uploadingDocKey === docKeyStr}
                                  onPress={() => void startCardDocUpload(docKeyStr, 'upload')}
                                  style={{ backgroundColor: '#1a1b21', borderRadius: 6, paddingHorizontal: 8, paddingVertical: 5, opacity: uploadingDocKey === docKeyStr ? 0.6 : 1 }}
                                >
                                  <Text style={{ fontSize: 11, fontWeight: '700', color: '#fff' }}>
                                    {uploadingDocKey === docKeyStr ? '…' : 'Upload'}
                                  </Text>
                                </TouchableOpacity>
                              ) : (
                                <>
                                  <TouchableOpacity
                                    onPress={() => void openUploadedDoc(docKeyStr)}
                                    style={{ backgroundColor: '#eff6ff', borderColor: '#bfdbfe', borderWidth: 1, borderRadius: 6, paddingHorizontal: 7, paddingVertical: 5 }}
                                  >
                                    <Text style={{ fontSize: 11, fontWeight: '700', color: '#1d4ed8' }}>View</Text>
                                  </TouchableOpacity>
                                  <TouchableOpacity
                                    disabled={uploadingDocKey === docKeyStr}
                                    onPress={() => void startCardDocUpload(docKeyStr, 'replace')}
                                    style={{ backgroundColor: '#f6f4ee', borderColor: '#e7e3d9', borderWidth: 1, borderRadius: 6, paddingHorizontal: 7, paddingVertical: 5 }}
                                  >
                                    <Text style={{ fontSize: 11, fontWeight: '700', color: '#1a1b21' }}>
                                      {uploadingDocKey === docKeyStr ? '…' : 'Replace'}
                                    </Text>
                                  </TouchableOpacity>
                                </>
                              )}
                              <TouchableOpacity
                                onPress={() => void saveDocDecision(docKeyStr, true)}
                                style={{ backgroundColor: approved ? '#dcfce7' : '#f0fdf4', borderColor: '#86efac', borderWidth: 1, borderRadius: 6, paddingHorizontal: 7, paddingVertical: 5 }}
                              >
                                <Text style={{ fontSize: 11, fontWeight: '700', color: '#15803d' }}>{approved ? 'Approved' : 'Approve'}</Text>
                              </TouchableOpacity>
                              <TouchableOpacity
                                onPress={() => setRejectingDocKey(isPickingReason ? null : docKeyStr)}
                                style={{ backgroundColor: rejected || isPickingReason ? '#fee2e2' : '#fef2f2', borderColor: '#fca5a5', borderWidth: 1, borderRadius: 6, paddingHorizontal: 7, paddingVertical: 5 }}
                              >
                                <Text style={{ fontSize: 11, fontWeight: '700', color: '#b91c1c' }}>{rejected ? 'Rejected' : 'Reject'}</Text>
                              </TouchableOpacity>
                            </View>
                          </View>
                          {isPickingReason ? (
                            <View style={{ marginTop: 8, paddingTop: 8, borderTopWidth: 1, borderTopColor: '#fecaca', flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                              <Text style={{ fontSize: 11, fontWeight: '700', color: '#b91c1c', width: '100%' }}>Select rejection reason:</Text>
                              {DOC_REJECTION_REASON_PRESETS.map((reason) => (
                                <TouchableOpacity
                                  key={reason}
                                  onPress={() => void saveDocDecision(docKeyStr, false, reason)}
                                  style={{ backgroundColor: '#fef2f2', borderColor: '#fca5a5', borderWidth: 1, borderRadius: 5, paddingHorizontal: 8, paddingVertical: 4 }}
                                >
                                  <Text style={{ fontSize: 11, fontWeight: '700', color: '#991b1b' }}>{reason}</Text>
                                </TouchableOpacity>
                              ))}
                              <TouchableOpacity
                                onPress={() => setRejectingDocKey(null)}
                                style={{ backgroundColor: '#f8fafc', borderColor: '#cbd5e1', borderWidth: 1, borderRadius: 5, paddingHorizontal: 8, paddingVertical: 4 }}
                              >
                                <Text style={{ fontSize: 11, fontWeight: '600', color: '#475569' }}>Cancel</Text>
                              </TouchableOpacity>
                            </View>
                          ) : null}
                        </View>
                      )
                    })}
                  </View>
                </>
              )}

              {/* Optional Docs */}
              {optionalDocs.length > 0 && (
                <>
                  <Text style={[S.sectionTitle, { marginTop: 16 }]}>Optional Documents</Text>
                  <View style={S.formCard}>
                    {optionalDocs.map((doc, i) => {
                      const docKeyStr = String(doc.key)
                      const approved = Boolean(card[doc.key])
                      const rejKeys = rejectedDocKeys(card)
                      const rejected = !approved && rejKeys.includes(docKeyStr)
                      const rejectReason = rejected ? rejectedDocReason(card, docKeyStr) : null
                      const uploaded = uploadedDocsByKey[docKeyStr]
                      const isPickingReason = rejectingDocKey === docKeyStr
                      return (
                        <View key={doc.key} style={[i < optionalDocs.length - 1 && { borderBottomWidth: 1, borderBottomColor: '#f6f4ee' }, { paddingVertical: 10 }]}>
                          <View style={S.docRow}>
                            <View style={{ flex: 1, marginRight: 8 }}>
                              {doc.optionalHint ? (
                                <Text style={{ fontSize: 10, color: '#94a3b8', marginBottom: 2 }}>{doc.optionalHint}</Text>
                              ) : null}
                              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                <Text style={{ fontSize: 13, color: approved ? '#1a1b21' : '#475569', fontWeight: approved ? '700' : '400' }}>{doc.label}</Text>
                                {approved ? (
                                  <View style={[S.statusPill, { backgroundColor: '#e4f4ec', borderColor: '#1c8f63' }]}>
                                    <Text style={{ fontSize: 10, fontWeight: '700', color: '#1c8f63' }}>Approved</Text>
                                  </View>
                                ) : rejected ? (
                                  <View style={[S.statusPill, { backgroundColor: '#fee2e2', borderColor: '#ef4444' }]}>
                                    <Text style={{ fontSize: 10, fontWeight: '700', color: '#b91c1c' }}>
                                      {rejectReason ? `Rejected (${rejectReason})` : 'Rejected'}
                                    </Text>
                                  </View>
                                ) : uploaded ? (
                                  <View style={[S.statusPill, { backgroundColor: '#eff6ff', borderColor: '#3b82f6' }]}>
                                    <Text style={{ fontSize: 10, fontWeight: '700', color: '#1d4ed8' }}>Uploaded</Text>
                                  </View>
                                ) : (
                                  <View style={[S.statusPill, { backgroundColor: '#f6f4ee', borderColor: '#d9d4c7' }]}>
                                    <Text style={{ fontSize: 10, fontWeight: '700', color: '#a7a99f' }}>—</Text>
                                  </View>
                                )}
                              </View>
                              {uploaded?.file_name ? (
                                <Text style={{ fontSize: 11, color: '#64748b', marginTop: 3 }} numberOfLines={1}>
                                  {uploaded.file_name}
                                </Text>
                              ) : null}
                            </View>
                            <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                              {!uploaded ? (
                                <TouchableOpacity
                                  disabled={uploadingDocKey === docKeyStr}
                                  onPress={() => void startCardDocUpload(docKeyStr, 'upload')}
                                  style={{ backgroundColor: '#1a1b21', borderRadius: 6, paddingHorizontal: 8, paddingVertical: 5, opacity: uploadingDocKey === docKeyStr ? 0.6 : 1 }}
                                >
                                  <Text style={{ fontSize: 11, fontWeight: '700', color: '#fff' }}>
                                    {uploadingDocKey === docKeyStr ? '…' : 'Upload'}
                                  </Text>
                                </TouchableOpacity>
                              ) : (
                                <>
                                  <TouchableOpacity
                                    onPress={() => void openUploadedDoc(docKeyStr)}
                                    style={{ backgroundColor: '#eff6ff', borderColor: '#bfdbfe', borderWidth: 1, borderRadius: 6, paddingHorizontal: 7, paddingVertical: 5 }}
                                  >
                                    <Text style={{ fontSize: 11, fontWeight: '700', color: '#1d4ed8' }}>View</Text>
                                  </TouchableOpacity>
                                  <TouchableOpacity
                                    disabled={uploadingDocKey === docKeyStr}
                                    onPress={() => void startCardDocUpload(docKeyStr, 'replace')}
                                    style={{ backgroundColor: '#f6f4ee', borderColor: '#e7e3d9', borderWidth: 1, borderRadius: 6, paddingHorizontal: 7, paddingVertical: 5 }}
                                  >
                                    <Text style={{ fontSize: 11, fontWeight: '700', color: '#1a1b21' }}>
                                      {uploadingDocKey === docKeyStr ? '…' : 'Replace'}
                                    </Text>
                                  </TouchableOpacity>
                                </>
                              )}
                              <TouchableOpacity
                                onPress={() => void saveDocDecision(docKeyStr, true)}
                                style={{ backgroundColor: approved ? '#dcfce7' : '#f0fdf4', borderColor: '#86efac', borderWidth: 1, borderRadius: 6, paddingHorizontal: 7, paddingVertical: 5 }}
                              >
                                <Text style={{ fontSize: 11, fontWeight: '700', color: '#15803d' }}>{approved ? 'Approved' : 'Approve'}</Text>
                              </TouchableOpacity>
                              <TouchableOpacity
                                onPress={() => setRejectingDocKey(isPickingReason ? null : docKeyStr)}
                                style={{ backgroundColor: rejected || isPickingReason ? '#fee2e2' : '#fef2f2', borderColor: '#fca5a5', borderWidth: 1, borderRadius: 6, paddingHorizontal: 7, paddingVertical: 5 }}
                              >
                                <Text style={{ fontSize: 11, fontWeight: '700', color: '#b91c1c' }}>{rejected ? 'Rejected' : 'Reject'}</Text>
                              </TouchableOpacity>
                            </View>
                          </View>
                          {isPickingReason ? (
                            <View style={{ marginTop: 8, paddingTop: 8, borderTopWidth: 1, borderTopColor: '#fecaca', flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                              <Text style={{ fontSize: 11, fontWeight: '700', color: '#b91c1c', width: '100%' }}>Select rejection reason:</Text>
                              {DOC_REJECTION_REASON_PRESETS.map((reason) => (
                                <TouchableOpacity
                                  key={reason}
                                  onPress={() => void saveDocDecision(docKeyStr, false, reason)}
                                  style={{ backgroundColor: '#fef2f2', borderColor: '#fca5a5', borderWidth: 1, borderRadius: 5, paddingHorizontal: 8, paddingVertical: 4 }}
                                >
                                  <Text style={{ fontSize: 11, fontWeight: '700', color: '#991b1b' }}>{reason}</Text>
                                </TouchableOpacity>
                              ))}
                              <TouchableOpacity
                                onPress={() => setRejectingDocKey(null)}
                                style={{ backgroundColor: '#f8fafc', borderColor: '#cbd5e1', borderWidth: 1, borderRadius: 5, paddingHorizontal: 8, paddingVertical: 4 }}
                              >
                                <Text style={{ fontSize: 11, fontWeight: '600', color: '#475569' }}>Cancel</Text>
                              </TouchableOpacity>
                            </View>
                          ) : null}
                        </View>
                      )
                    })}
                  </View>
                </>
              )}
            </>
          )}

          {activeTab === 'survey' && (
            <>
              {/* Claim Intimation */}
              <Text style={S.sectionTitle}>Claim Intimation</Text>
              <View style={S.formCard}>
                <Text style={S.fieldLabel}>Claim Intimation No.</Text>
                <TextInput style={S.input} placeholder="Enter claim no." placeholderTextColor="#a7a99f"
                  value={card.claim_intimation_no ?? ''} onChangeText={t => applyPatch({ claim_intimation_no: t || null })} />
              </View>

              {/* Surveyor */}
              <Text style={[S.sectionTitle, { marginTop: 16 }]}>Surveyor</Text>
              <View style={S.formCard}>
                <Text style={S.fieldLabel}>Surveyor Name</Text>
                <TextInput style={S.input} placeholder="Surveyor full name" placeholderTextColor="#a7a99f"
                  value={card.surveyor_name ?? ''} onChangeText={t => applyPatch({ surveyor_name: t || null })} />

                <Text style={[S.fieldLabel, { marginTop: 10 }]}>Surveyor Contact</Text>
                <TextInput style={S.input} placeholder="Mobile number" placeholderTextColor="#a7a99f" keyboardType="phone-pad"
                  value={card.surveyor_contact ?? ''} onChangeText={t => applyPatch({ surveyor_contact: t || null })} />

                <Text style={[S.fieldLabel, { marginTop: 10 }]}>Survey Status</Text>
                <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
                  {([
                    { value: 'pending' as BodyshopSurveyStatusDb, label: 'Pending' },
                    { value: 'hold' as BodyshopSurveyStatusDb, label: 'Hold' },
                    { value: 'approved' as BodyshopSurveyStatusDb, label: 'Approved' },
                  ]).map(({ value, label }) => {
                    const active = normalizeBodyshopSurveyStatusForDb(card.survey_status) === value
                    return (
                      <TouchableOpacity key={value} onPress={() => applyPatch({ survey_status: value })}>
                        <View style={[S.chip, active && { backgroundColor: '#7048cf', borderColor: '#7048cf' }]}>
                          <Text style={[S.chipText, active && { color: '#fff' }]}>{label}</Text>
                        </View>
                      </TouchableOpacity>
                    )
                  })}
                </View>

                {normalizeBodyshopSurveyStatusForDb(card.survey_status) === 'hold' && (
                  <>
                    <Text style={[S.fieldLabel, { marginTop: 10 }]}>Hold Remark</Text>
                    <TextInput
                      style={S.input}
                      placeholder="Why survey is on hold"
                      placeholderTextColor="#a7a99f"
                      value={card.survey_hold_reason ?? ''}
                      onChangeText={(t) => applyPatch({ survey_hold_reason: t || null })}
                    />
                  </>
                )}

                <Text style={[S.fieldLabel, { marginTop: 10 }]}>Survey Date (YYYY-MM-DD)</Text>
                <TextInput style={S.input} placeholder="2025-07-01" placeholderTextColor="#a7a99f"
                  value={card.survey_date ?? ''} onChangeText={t => applyPatch({ survey_date: t || null })} />
              </View>

              {normalizeBodyshopSurveyStatusForDb(card.survey_status) === 'approved' && (
                <>
                  <Text style={[S.sectionTitle, { marginTop: 16 }]}>Survey approval document</Text>
                  <View style={[S.formCard, { borderColor: '#e7e3d9' }]}>
                    <Text style={{ fontSize: 13, color: '#1a1b21', fontWeight: '600' }}>
                      {uploadedDocsByKey.doc_survey_approval?.file_name ?? 'Upload insurer / surveyor approval (photo or PDF)'}
                    </Text>
                    {!uploadedDocsByKey.doc_survey_approval ? (
                      <Text style={{ fontSize: 12, color: '#82858f', marginTop: 6 }}>
                        After upload, the customer approves or rejects this document in the customer app.
                      </Text>
                    ) : null}
                    {surveyDocFeedback?.text ? (
                      <Text
                        style={{
                          fontSize: 12,
                          marginTop: 8,
                          color: surveyDocFeedback.tone === 'error' ? '#b91c1c' : surveyDocFeedback.tone === 'ok' ? '#15803d' : '#b45309',
                        }}
                      >
                        {surveyDocFeedback.text}
                      </Text>
                    ) : null}
                    <View style={{ flexDirection: 'row', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
                      {!uploadedDocsByKey.doc_survey_approval ? (
                        <TouchableOpacity
                          disabled={uploadingDocKey === 'doc_survey_approval'}
                          onPress={() => void startSurveyApprovalUpload('upload')}
                          style={[S.saveBtnSmall, uploadingDocKey === 'doc_survey_approval' && { opacity: 0.6 }]}
                        >
                          <Text style={{ color: '#fff', fontWeight: '700', fontSize: 13 }}>
                            {uploadingDocKey === 'doc_survey_approval' ? 'Uploading…' : 'Upload document'}
                          </Text>
                        </TouchableOpacity>
                      ) : (
                        <>
                          <TouchableOpacity
                            onPress={() => void openUploadedDoc('doc_survey_approval')}
                            style={{ backgroundColor: '#eff6ff', borderColor: '#bfdbfe', borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8 }}
                          >
                            <Text style={{ fontSize: 13, fontWeight: '700', color: '#1d4ed8' }}>View</Text>
                          </TouchableOpacity>
                          <TouchableOpacity
                            disabled={uploadingDocKey === 'doc_survey_approval'}
                            onPress={() => void startSurveyApprovalUpload('replace')}
                            style={{ backgroundColor: '#f6f4ee', borderColor: '#e7e3d9', borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8 }}
                          >
                            <Text style={{ fontSize: 13, fontWeight: '700', color: '#1a1b21' }}>
                              {uploadingDocKey === 'doc_survey_approval' ? 'Uploading…' : 'Replace'}
                            </Text>
                          </TouchableOpacity>
                        </>
                      )}
                    </View>

                    {uploadedDocsByKey.doc_survey_approval ? (
                      <View style={{ marginTop: 14, paddingTop: 12, borderTopWidth: 1, borderTopColor: '#f6f4ee' }}>
                        <Text style={S.fieldLabel}>Customer app status</Text>
                        {(() => {
                          const st = String(card.customer_survey_approval_status ?? '').trim().toLowerCase()
                          const bypassed = st === 'approved' && !!card.customer_survey_bypassed_at
                          const label = bypassed ? `Bypassed by admin${card.customer_survey_bypassed_by_name ? ` (${card.customer_survey_bypassed_by_name})` : ''}`
                            : st === 'approved' ? 'Approved by customer'
                            : st === 'rejected' ? 'Rejected by customer'
                              : st === 'pending' ? 'Waiting for customer approval'
                                : 'Not sent yet'
                          const color = st === 'approved' ? '#15803d' : st === 'rejected' ? '#b91c1c' : '#b45309'
                          return (
                            <>
                              <Text style={{ fontSize: 13, fontWeight: '700', color, marginTop: 4 }}>{label}</Text>
                              {st === 'rejected' && card.customer_survey_rejection_reason ? (
                                <Text style={{ fontSize: 12, color: '#b91c1c', marginTop: 4 }}>
                                  Customer remark: {card.customer_survey_rejection_reason}
                                </Text>
                              ) : null}
                              {st === 'pending' ? (
                                <Text style={{ fontSize: 12, color: '#82858f', marginTop: 6 }}>
                                  Customer must approve in the mobile app. Then use Floor tab → Send to Floor 2/3.
                                </Text>
                              ) : null}
                              {bypassed && card.customer_survey_bypass_reason ? (
                                <Text style={{ fontSize: 12, color: '#82858f', marginTop: 4 }}>
                                  Bypass reason: {card.customer_survey_bypass_reason}
                                </Text>
                              ) : null}
                              {st === 'approved' ? (
                                <Text style={{ fontSize: 12, color: '#15803d', marginTop: 6 }}>
                                  You can send this vehicle to Floor 2 or Floor 3 from the Floor tab.
                                </Text>
                              ) : null}
                            </>
                          )
                        })()}
                        <View style={{ flexDirection: 'row', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
                          <TouchableOpacity onPress={() => void refreshSurveyCustomerStatus(false)}>
                            <Text style={{ fontSize: 12, fontWeight: '700', color: '#2f63cf' }}>Refresh status</Text>
                          </TouchableOpacity>
                          {String(card.customer_survey_approval_status ?? '').trim().toLowerCase() === 'rejected' ? (
                            <TouchableOpacity onPress={() => void handleResendSurveyApprovalToCustomer()}>
                              <Text style={{ fontSize: 12, fontWeight: '700', color: '#7048cf' }}>Resend to customer app</Text>
                            </TouchableOpacity>
                          ) : null}
                          {isAdmin && card.overall_status === 'active'
                            && String(card.customer_survey_approval_status ?? '').trim().toLowerCase() !== 'approved' ? (
                            <TouchableOpacity onPress={() => { setBypassWhy(''); setBypassOpen(true) }}>
                              <Text style={{ fontSize: 12, fontWeight: '700', color: '#b91c1c' }}>Bypass customer approval (admin)</Text>
                            </TouchableOpacity>
                          ) : null}
                        </View>
                        <Modal visible={bypassOpen} animationType="slide" transparent onRequestClose={() => setBypassOpen(false)}>
                          <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.35)', justifyContent: 'flex-end' }}>
                            <View style={{ backgroundColor: '#fff', borderTopLeftRadius: 12, borderTopRightRadius: 12, padding: 16 }}>
                              <Text style={{ fontSize: 16, fontWeight: '700', color: '#111' }}>Bypass customer approval</Text>
                              <Text style={{ fontSize: 13, color: '#4b5563', marginTop: 8 }}>
                                Use this only when the customer cannot approve in the customer app. The approval copy is marked approved and the car can go to the floor. Your name and reason are saved.
                              </Text>
                              <Text style={[S.fieldLabel, { marginTop: 12 }]}>Why are you bypassing it?</Text>
                              <TextInput
                                value={bypassWhy}
                                onChangeText={setBypassWhy}
                                placeholder="e.g. customer approved on the phone"
                                multiline
                                blurOnSubmit
                                returnKeyType="done"
                                style={{ borderWidth: 1, borderColor: '#d1d5db', borderRadius: 8, padding: 10, minHeight: 70, marginTop: 4, textAlignVertical: 'top', color: '#111' }}
                              />
                              <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 16, marginTop: 14 }}>
                                <TouchableOpacity onPress={() => setBypassOpen(false)} disabled={bypassBusy}>
                                  <Text style={{ fontSize: 14, fontWeight: '700', color: '#4b5563' }}>Close</Text>
                                </TouchableOpacity>
                                <TouchableOpacity onPress={() => void handleBypassCustomerApproval()} disabled={bypassBusy || bypassWhy.trim().length < 5}>
                                  <Text style={{ fontSize: 14, fontWeight: '700', color: bypassBusy || bypassWhy.trim().length < 5 ? '#d1d5db' : '#b91c1c' }}>
                                    {bypassBusy ? 'Saving…' : 'Bypass and mark approved'}
                                  </Text>
                                </TouchableOpacity>
                              </View>
                            </View>
                          </KeyboardAvoidingView>
                        </Modal>
                      </View>
                    ) : null}
                  </View>
                </>
              )}

              {/* Estimation */}
              <Text style={[S.sectionTitle, { marginTop: 16 }]}>Estimation</Text>
              <View style={S.formCard}>
                {!estimationUnlocked ? (
                  <Text style={{ fontSize: 12, color: '#b45309', marginBottom: 10 }}>
                    Complete mandatory documents on SA & Docs first (Stage 5), then enter estimate here.
                  </Text>
                ) : null}
                <Text style={S.fieldLabel}>Estimate upload (required on web)</Text>
                <View style={{ flexDirection: 'row', gap: 8, marginBottom: 12, flexWrap: 'wrap', alignItems: 'center' }}>
                  {uploadedDocsByKey.doc_estimate ? (
                    <>
                      <TouchableOpacity
                        onPress={() => void openUploadedDoc('doc_estimate')}
                        style={{ backgroundColor: '#eff6ff', borderColor: '#bfdbfe', borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8 }}
                      >
                        <Text style={{ fontSize: 13, fontWeight: '700', color: '#1d4ed8' }}>View estimate</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        disabled={!estimationUnlocked || uploadingDocKey === 'doc_estimate'}
                        onPress={() => void startCardDocUpload('doc_estimate', 'replace')}
                        style={{ backgroundColor: '#f6f4ee', borderColor: '#e7e3d9', borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8, opacity: estimationUnlocked ? 1 : 0.5 }}
                      >
                        <Text style={{ fontSize: 13, fontWeight: '700', color: '#1a1b21' }}>Replace</Text>
                      </TouchableOpacity>
                    </>
                  ) : (
                    <TouchableOpacity
                      disabled={!estimationUnlocked || uploadingDocKey === 'doc_estimate'}
                      onPress={() => void startCardDocUpload('doc_estimate', 'upload')}
                      style={[S.saveBtnSmall, (!estimationUnlocked || uploadingDocKey === 'doc_estimate') && { opacity: 0.55 }]}
                    >
                      <Text style={{ color: '#fff', fontWeight: '700', fontSize: 13 }}>
                        {uploadingDocKey === 'doc_estimate' ? 'Uploading…' : 'Upload estimate'}
                      </Text>
                    </TouchableOpacity>
                  )}
                  {uploadedDocsByKey.doc_estimate?.file_name ? (
                    <Text style={{ fontSize: 11, color: '#64748b', flex: 1 }} numberOfLines={2}>
                      {uploadedDocsByKey.doc_estimate.file_name}
                    </Text>
                  ) : null}
                </View>
                <Text style={S.fieldLabel}>Estimated Amount (₹)</Text>
                <TextInput
                  style={[S.input, !estimationUnlocked && { opacity: 0.5 }]}
                  placeholder="0"
                  placeholderTextColor="#a7a99f"
                  keyboardType="numeric"
                  editable={estimationUnlocked}
                  value={card.estimated_amount != null ? String(card.estimated_amount) : ''}
                  onChangeText={t => applyPatch({ estimated_amount: t ? Number(t) : null })}
                />

                <Text style={[S.fieldLabel, { marginTop: 10 }]}>Customer Approved</Text>
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  {[{ v: true, label: 'Yes' }, { v: false, label: 'No' }].map(o => {
                    const active = card.customer_approved === o.v
                    return (
                      <TouchableOpacity key={o.label} style={{ flex: 1 }} onPress={() => applyPatch({ customer_approved: o.v })}>
                        <View style={[S.segChip, active && { backgroundColor: o.v ? '#e4f4ec' : '#fbe9ec', borderColor: o.v ? '#1c8f63' : '#c33b53' }]}>
                          <Text style={{ fontSize: 12, fontWeight: '700', color: active ? (o.v ? '#1c8f63' : '#c33b53') : '#82858f' }}>{o.label}</Text>
                        </View>
                      </TouchableOpacity>
                    )
                  })}
                </View>
              </View>

              {/* Approved Parts summary */}
              <Text style={[S.sectionTitle, { marginTop: 16 }]}>Approved Parts</Text>
              <View style={S.formCard}>
                <Text style={{ fontSize: 13, color: card.approved_parts ? '#1a1b21' : '#82858f' }}>
                  {card.approved_parts
                    ? `${parseApprovedPartsCount(card.approved_parts)} part${parseApprovedPartsCount(card.approved_parts) !== 1 ? 's' : ''} approved`
                    : 'No approved parts recorded yet'}
                </Text>
              </View>
            </>
          )}

          {activeTab === 'floor' && (
            <>
              <Text style={S.sectionTitle}>Physical floor</Text>
              <View style={S.formCard}>
                {(() => {
                  const customerSurvey = String(card.customer_survey_approval_status ?? '').trim().toLowerCase()
                  const surveyDoc = Boolean(uploadedDocsByKey.doc_survey_approval)
                  const customerOk = customerSurvey === 'approved'
                  const lockMsg = !surveyDoc
                    ? 'Upload Survey Approval on SA & Docs, then wait for customer approval in the app.'
                    : customerSurvey === 'rejected'
                      ? `Customer rejected survey${card.customer_survey_rejection_reason ? `: ${card.customer_survey_rejection_reason}` : ''}`
                      : !customerOk
                        ? 'Waiting for customer approval in the customer app.'
                        : null
                  return (
                    <>
                      {lockMsg ? (
                        <Text style={{ fontSize: 12, color: '#b45309', marginBottom: 10 }}>{lockMsg}</Text>
                      ) : null}
                      <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
                        {(['Floor 2', 'Floor 3'] as const).map((fl) => {
                          const selected = String(card.bodyshop_floor ?? '').trim() === fl
                          const disabled = Boolean(lockMsg) || saving
                          return (
                            <TouchableOpacity
                              key={fl}
                              disabled={disabled}
                              onPress={() => void sendToBodyshopFloor(fl)}
                              style={{ flex: 1, minWidth: '40%', opacity: disabled ? 0.5 : 1 }}
                            >
                              <View style={[S.segChip, selected && { backgroundColor: '#efeafb', borderColor: '#7048cf' }]}>
                                <Text style={{ fontSize: 12, fontWeight: '700', color: selected ? '#7048cf' : '#82858f' }}>
                                  {selected ? `On ${fl}` : `Send to ${fl}`}
                                </Text>
                              </View>
                            </TouchableOpacity>
                          )
                        })}
                      </View>
                      <Text style={{ fontSize: 11, color: '#82858f', marginTop: 8 }}>
                        Current: {card.bodyshop_floor ?? 'Not on floor yet'}
                        {card.current_stage === 9 ? ' · Completing survey sends vehicle to Stage 10' : ''}
                      </Text>
                    </>
                  )
                })()}
              </View>

              <Text style={[S.sectionTitle, { marginTop: 16 }]}>Floor work timing</Text>
              <View style={[S.kvCard, { marginBottom: 12 }]}>
                {floorAge.label ? (
                  <View style={S.kvRow}>
                    <Text style={S.kvLabel}>On floor</Text>
                    <Text style={[S.kvValue, floorAge.color ? { color: floorAge.color } : null]}>
                      {floorAge.label}
                      {formatIstSinceShort(floorAge.sinceIso) ? ` · since ${formatIstSinceShort(floorAge.sinceIso)}` : ''}
                    </Text>
                  </View>
                ) : null}
                {floorStageCompleted ? (
                  <View style={S.kvRow}>
                    <Text style={S.kvLabel}>Floor completed</Text>
                    <Text style={S.kvValue}>{fmtTs(String(floorPrimaryRow?.bs_floor_completed_at ?? ''))}</Text>
                  </View>
                ) : floorWorkStarted ? (
                  <View style={S.kvRow}>
                    <Text style={S.kvLabel}>Floor status</Text>
                    <Text style={S.kvValue}>Work in process</Text>
                  </View>
                ) : null}
              </View>

              <Text style={[S.sectionTitle, { marginTop: 0 }]}>Floor Assignment (read-only)</Text>
              <Text style={{ fontSize: 12, color: '#82858f', marginBottom: 12 }}>Edit assignments in Bodyshop Floor. Times match web IN/OUT.</Text>
              {floorRoleSnapshots.filter((r) => r.assigned).length === 0 ? (
                <Text style={{ fontSize: 13, color: '#82858f' }}>No floor assignments found.</Text>
              ) : floorRoleSnapshots.filter((r) => r.assigned).map((r: FloorRoleSnapshot) => {
                const ws = r.workStatus ?? ''
                const statusColor = ws === 'completed' ? '#1c8f63' : ws === 'hold' ? '#c9751b' : ws === 'work_inprocess' ? '#2f63cf' : '#82858f'
                const statusBg    = ws === 'completed' ? '#e4f4ec' : ws === 'hold' ? '#fbefdd' : ws === 'work_inprocess' ? '#e9f0fd' : '#f6f4ee'
                const timing = formatRoleWorkTiming(r)
                return (
                  <View key={r.role} style={S.floorRow}>
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontSize: 12, fontWeight: '700', color: '#82858f', textTransform: 'uppercase', letterSpacing: 0.3 }}>{r.roleLabel}</Text>
                      <Text style={{ fontSize: 13, color: r.employeeName ? '#1a1b21' : '#a7a99f', fontWeight: r.employeeName ? '600' : '400', marginTop: 1 }}>{r.employeeName ?? 'Not assigned'}</Text>
                      {timing ? (
                        <Text style={{ fontSize: 11, color: '#64748b', marginTop: 4 }}>{timing}</Text>
                      ) : null}
                      {r.inTs ? (
                        <Text style={{ fontSize: 10, color: '#94a3b8', marginTop: 2 }}>Started: {fmtTs(r.inTs)}</Text>
                      ) : null}
                    </View>
                    {r.employeeName && (
                      <View style={[S.statusPill, { backgroundColor: statusBg, borderColor: statusColor }]}>
                        <Text style={{ fontSize: 10, fontWeight: '700', color: statusColor }}>
                          {r.displayStatus}
                        </Text>
                      </View>
                    )}
                  </View>
                )
              })}
              <View style={[S.kvCard, { marginTop: 14 }]}>
                <View style={S.kvRow}>
                  <Text style={S.kvLabel}>Floor</Text>
                  <Text style={S.kvValue}>{card.bodyshop_floor ?? '—'}</Text>
                </View>
                {card.floor_hold_reason && (
                  <View style={S.kvRow}>
                    <Text style={S.kvLabel}>Hold Reason</Text>
                    <Text style={S.kvValue}>{card.floor_hold_reason}</Text>
                  </View>
                )}
              </View>
            </>
          )}

          {activeTab === 'qc' && (
            <>
              <Text style={S.sectionTitle}>Quality Check</Text>
              <Text style={S.fieldLabel}>QC Status</Text>
              <View style={{ flexDirection: 'row', gap: 8, marginBottom: 14 }}>
                {['pending','pass','fail'].map(o => {
                  const active = (card.qc_status ?? 'pending') === o
                  const col = o === 'pass' ? '#1c8f63' : o === 'fail' ? '#c33b53' : '#82858f'
                  return (
                    <TouchableOpacity key={o} style={{ flex: 1 }} onPress={() => applyPatch({ qc_status: o })}>
                      <View style={[S.statusChip, active && { backgroundColor: `${col}15`, borderColor: col }]}>
                        <Text style={{ fontSize: 12, fontWeight: active ? '700' : '500', color: active ? col : '#82858f', textTransform: 'capitalize' }}>{o}</Text>
                      </View>
                    </TouchableOpacity>
                  )
                })}
              </View>

              <Text style={S.fieldLabel}>Checked By</Text>
              {qcCheckers.length > 0 && (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
                  {qcCheckers.map(name => (
                    <TouchableOpacity key={name} style={S.checkerChip} onPress={() => {
                      applyPatch({ qc_checked_by: joinQcNames(qcCheckers.filter(n => n.toLowerCase() !== name.toLowerCase())) })
                    }}>
                      <Text style={{ fontSize: 11, fontWeight: '700', color: '#1d4ed8' }}>{name} ×</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              )}

              <Text style={[S.fieldLabel, { marginTop: 4, marginBottom: 6 }]}>Bodyshop Employees</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
                {bodyshopEmpNames.slice(0, 20).map(name => {
                  const active = qcCheckers.some(s => s.toLowerCase() === name.toLowerCase())
                  return (
                    <TouchableOpacity key={name} onPress={() => {
                      const next = active ? qcCheckers.filter(s => s.toLowerCase() !== name.toLowerCase()) : [...qcCheckers, name]
                      applyPatch({ qc_checked_by: joinQcNames(next) })
                    }}>
                      <View style={[S.chip, active && S.chipActive]}>
                        <Text style={[S.chipText, active && S.chipTextActive]}>{name}</Text>
                      </View>
                    </TouchableOpacity>
                  )
                })}
              </View>

              <TouchableOpacity onPress={() => setQcOtherOpen(prev => !prev)} style={[S.chip, { alignSelf: 'flex-start', marginBottom: 8 }]}>
                <Text style={S.chipText}>{qcOtherOpen ? 'Hide others' : 'Other Employees'}</Text>
              </TouchableOpacity>
              {qcOtherOpen && (
                <View style={{ marginBottom: 12 }}>
                  <TextInput style={S.searchInputSm} placeholder="Search..." placeholderTextColor="#a7a99f" value={qcOtherSearch} onChangeText={setQcOtherSearch} />
                  {otherEmpNames.slice(0, 30).map(name => {
                    const active = qcCheckers.some(s => s.toLowerCase() === name.toLowerCase())
                    return (
                      <TouchableOpacity key={name} onPress={() => {
                        const next = active ? qcCheckers.filter(s => s.toLowerCase() !== name.toLowerCase()) : [...qcCheckers, name]
                        applyPatch({ qc_checked_by: joinQcNames(next) })
                      }}>
                        <Text style={{ fontSize: 13, padding: 6, color: active ? '#2a4cd0' : '#1a1b21', fontWeight: active ? '700' : '400' }}>{name}</Text>
                      </TouchableOpacity>
                    )
                  })}
                </View>
              )}

              {(card.qc_status ?? 'pending') === 'fail' && (
                <View style={{ marginBottom: 12 }}>
                  <Text style={S.fieldLabel}>Fail Reason *</Text>
                  <TextInput style={S.remarkInput} multiline placeholder="Describe the fail reason..." placeholderTextColor="#a7a99f"
                    value={card.qc_fail_reason ?? ''} onChangeText={t => applyPatch({ qc_fail_reason: t })} />
                </View>
              )}

              <View style={S.kvCard}>
                {[
                  ['Checked At',    fmtTs(card.qc_checked_at)],
                  ['Passed By',     card.qc_passed_by ?? '—'],
                  ['Passed At',     fmtTs(card.qc_passed_at)],
                ].map(([label, value]) => (
                  <View key={label} style={S.kvRow}>
                    <Text style={S.kvLabel}>{label}</Text>
                    <Text style={S.kvValue}>{value}</Text>
                  </View>
                ))}
              </View>

              <Text style={[S.sectionTitle, { marginTop: 16 }]}>Re-Inspection</Text>
              <Text style={S.fieldLabel}>RI Status</Text>
              <View style={{ flexDirection: 'row', gap: 8, marginBottom: 14 }}>
                {['pending', 'completed'].map(o => {
                  const active = (card.reinspection_status ?? 'pending') === o
                  const col = o === 'completed' ? '#1c8f63' : '#82858f'
                  return (
                    <TouchableOpacity key={o} style={{ flex: 1 }} onPress={() => applyPatch({ reinspection_status: o })}>
                      <View style={[S.statusChip, active && { backgroundColor: `${col}15`, borderColor: col }]}>
                        <Text style={{ fontSize: 12, fontWeight: active ? '700' : '500', color: active ? col : '#82858f', textTransform: 'capitalize' }}>{o}</Text>
                      </View>
                    </TouchableOpacity>
                  )
                })}
              </View>

              <Text style={S.fieldLabel}>RI Done By</Text>
              <View style={{ flexDirection: 'row', gap: 6, marginBottom: 12, flexWrap: 'wrap' }}>
                {RI_DONE_BY_OPTIONS.map(opt => {
                  const active = normalizeRiDoneBy(card.reinspection_type) === opt.value
                  return (
                    <TouchableOpacity key={opt.value} style={{ flexGrow: 1, minWidth: '30%' }} onPress={() => applyPatch({
                      reinspection_type: opt.value,
                      reinspection_by: opt.value === 'other' ? (card.reinspection_by ?? '') : null,
                    })}>
                      <View style={[S.statusChip, active && { backgroundColor: '#e9effe', borderColor: '#2a4cd0' }]}>
                        <Text style={{ fontSize: 11, fontWeight: active ? '700' : '500', color: active ? '#2a4cd0' : '#82858f' }}>{opt.label}</Text>
                      </View>
                    </TouchableOpacity>
                  )
                })}
              </View>

              {normalizeRiDoneBy(card.reinspection_type) === 'other' && (
                <View style={{ marginBottom: 12 }}>
                  <Text style={S.fieldLabel}>Other Name *</Text>
                  <TextInput style={S.input} placeholder="Enter name" placeholderTextColor="#a7a99f"
                    value={card.reinspection_by ?? ''} onChangeText={t => applyPatch({ reinspection_by: t || null })} />
                </View>
              )}

              <View style={S.kvCard}>
                <View style={S.kvRow}>
                  <Text style={S.kvLabel}>RI Done At</Text>
                  <Text style={S.kvValue}>{fmtTs(card.reinspection_at)}</Text>
                </View>
                {normalizeRiDoneBy(card.reinspection_type) && normalizeRiDoneBy(card.reinspection_type) !== 'other' && (
                  <View style={S.kvRow}>
                    <Text style={S.kvLabel}>Done By</Text>
                    <Text style={S.kvValue}>{labelForRiDoneBy(card.reinspection_type)}</Text>
                  </View>
                )}
              </View>
            </>
          )}

          {activeTab === 'billing' && (
            <>
              <BodyshopSettlementBilling
                card={card}
                styles={S}
                onToast={showToast}
                onCardChange={(next) => {
                  setSelectedCard(next)
                  setCards(prev => prev.map(c => c.id === next.id ? next : c))
                }}
              />

              {/* Delivery */}
              <Text style={[S.sectionTitle, { marginTop: 16 }]}>Delivery</Text>
              <View style={S.formCard}>
                <Text style={S.fieldLabel}>Delivery Status</Text>
                <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap', marginBottom: 2 }}>
                  {['pending', 'ready', 'delivered'].map(s => {
                    const active = (card.delivery_status ?? '') === s
                    return (
                      <TouchableOpacity key={s} onPress={() => applyPatch({ delivery_status: s })}>
                        <View style={[S.chip, active && { backgroundColor: s === 'delivered' ? '#1c8f63' : '#2a4cd0', borderColor: s === 'delivered' ? '#1c8f63' : '#2a4cd0' }]}>
                          <Text style={[S.chipText, active && { color: '#fff' }]}>{s.charAt(0).toUpperCase() + s.slice(1)}</Text>
                        </View>
                      </TouchableOpacity>
                    )
                  })}
                </View>

                {card.delivered_at && (
                  <View style={{ marginTop: 10 }}>
                    <Text style={S.fieldLabel}>Delivered At</Text>
                    <Text style={{ fontSize: 13, color: '#1a1b21', fontWeight: '600' }}>{fmtTs(card.delivered_at)}</Text>
                  </View>
                )}
              </View>
            </>
          )}
        </ScrollView>
      </SafeAreaView>
    )
  }

  // ── List view ──────────────────────────────────────────────────────────────
  return (
    <SafeAreaView style={S.root}>
      {optimistic.failure ? (
        <OptimisticActionErrorBar
          message={optimistic.failure.message}
          onRetry={() => void optimistic.retry()}
          onDismiss={optimistic.clearFailure}
        />
      ) : null}
      {toast && <View style={[S.toast, toast.type === 'error' && S.toastError]}><Text style={S.toastText}>{toast.type === 'error' ? '✗' : '✓'}  {toast.msg}</Text></View>}

      <StaffListLoadErrorBanner message={loadError ?? ''} onRetry={() => void loadAll(true)} />

      <StaffNavigationChrome
        title="Bodyshop Repair"
        subtitle={`${filtered.length} shown${receivedPeriod === 'this-month' ? ' · this month' : ''}${pipelineGroupFilter !== 'all' ? ` · ${pipelineGroupFilter}` : ''}`}
        rightAction={<StaffRefreshButton onPress={() => loadAll(true)} />}
      />

      <FlatList
        style={S.listFlex}
        data={filtered}
        keyExtractor={item => String(item.id)}
        ListHeaderComponent={filterHeader}
        stickyHeaderIndices={undefined}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => loadAll(true)} />}
        contentContainerStyle={{ paddingHorizontal: 14, paddingBottom: 80, gap: 10 }}
        ListEmptyComponent={<View style={S.empty}><Text style={S.emptyIcon}>🔧</Text><Text style={S.emptyText}>No vehicles match these filters</Text></View>}
        renderItem={({ item: card }) => {
          const workflowStage = getWorkflowStageForCard(card)
    const group = getDisplayGroup(workflowStage)
          const statusColor = card.overall_status === 'active' ? '#2a4cd0' : card.overall_status === 'delivered' ? '#1c8f63' : '#c33b53'
          const statusBg    = card.overall_status === 'active' ? '#e9effe' : card.overall_status === 'delivered' ? '#e4f4ec' : '#fbe9ec'
          return (
            <TouchableOpacity style={S.card} onPress={() => openDetail(card)} activeOpacity={0.8}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 3 }}>
                <Text style={S.cardJc}>{card.job_card_no}</Text>
                <View style={[S.statusPill, { backgroundColor: statusBg, borderColor: statusColor }]}>
                  <Text style={{ fontSize: 10, fontWeight: '700', color: statusColor, textTransform: 'capitalize' }}>{card.overall_status}</Text>
                </View>
              </View>
              <Text style={S.cardReg}>{[
                String(card.reg_number ?? '').trim().toUpperCase() !== String(card.job_card_no ?? '').trim().toUpperCase() ? card.reg_number : null,
                card.customer_name,
                bodyshopBranchLabel(card.branch) !== 'Unknown' ? bodyshopBranchLabel(card.branch) : null,
              ].filter(Boolean).join(' · ')}</Text>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 8 }}>
                <View style={[S.stageBadge, { backgroundColor: group.bg }]}>
                  <Text style={{ fontSize: 10, fontWeight: '700', color: group.color }}>
                    Stage {workflowStage}: {BODYSHOP_STAGE_LABELS[workflowStage] ?? STAGE_LABELS[workflowStage] ?? ''}
                  </Text>
                </View>
                <Text style={{ fontSize: 11, color: '#a7a99f' }}>{fmtDate(card.received_at)}</Text>
              </View>
              {card.sa_name && <Text style={{ fontSize: 11, color: '#82858f', marginTop: 4 }}>SA: {card.sa_name}</Text>}
            </TouchableOpacity>
          )
        }}
      />
    </SafeAreaView>
  )
}

// ─── Styles ───────────────────────────────────────────────────────────────────
const S = StyleSheet.create({
  root:             { flex: 1, backgroundColor: '#f4f2ec' },
  toast:            { position: 'absolute', top: 60, left: 16, right: 16, zIndex: 999, backgroundColor: '#1c8f63', borderRadius: 10, padding: 12 },
  toastError:       { backgroundColor: '#c33b53' },
  toastText:        { color: '#fff', fontWeight: '700', fontSize: 13 },
  topBar:           { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', padding: 14, paddingBottom: 8 },
  screenTitle:      { fontSize: 20, fontWeight: '800', color: '#1a1b21' },
  screenSubtitle:   { fontSize: 12.5, color: '#82858f', fontWeight: '500', marginTop: 2 },
  refreshBtn:       { padding: 8 },
  refreshBtnText:   { fontSize: 20, color: '#2a4cd0' },
  listFlex:         { flex: 1 },
  filtersBlock:     { paddingBottom: 4 },
  filterSectionLabel: {
    fontSize: 10.5,
    fontWeight: '800',
    color: '#82858f',
    textTransform: 'uppercase',
    letterSpacing: 0.4,
    marginTop: 8,
    marginBottom: 6,
  },
  filterScrollRow:  { flexGrow: 0, flexShrink: 0, maxHeight: 88 },
  filterScrollRowLast: { marginBottom: 4 },
  filterScrollContent: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingRight: 20,
    gap: 8,
    paddingVertical: 2,
  },
  searchWrap:       { marginTop: 4, marginBottom: 4 },
  pipelineChip:     { paddingHorizontal: 12, paddingVertical: 10, borderRadius: 12, borderWidth: 1, alignItems: 'center', minWidth: 78 },
  pipelineChipActive: { borderWidth: 2.5, transform: [{ scale: 1.02 }] },
  pipelineChipActiveHint: { fontSize: 8, fontWeight: '800', color: '#1a1b21', marginTop: 2, textTransform: 'uppercase' },
  clearFiltersBtn:  { alignSelf: 'flex-start', marginTop: 8, paddingVertical: 6, paddingHorizontal: 10 },
  clearFiltersBtnText: { fontSize: 12, fontWeight: '700', color: '#2a4cd0' },
  listHint:         { fontSize: 11, color: '#82858f', marginTop: 8, marginBottom: 4 },
  searchInput:      { backgroundColor: '#fff', borderWidth: 1, borderColor: '#e7e3d9', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 9, fontSize: 13.5, color: '#1a1b21' },
  searchApplyBtn:   { backgroundColor: '#1a1b21', borderRadius: 10, paddingHorizontal: 14, paddingVertical: 10 },
  searchApplyBtnText:{ color: '#fff', fontSize: 13, fontWeight: '800' },
  searchAppliedHint:{ fontSize: 11, color: '#82858f', marginBottom: 6, paddingHorizontal: 2 },
  searchInputSm:    { backgroundColor: '#fff', borderWidth: 1, borderColor: '#e7e3d9', borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, fontSize: 13, color: '#1a1b21', marginBottom: 6 },
  chip:             { paddingHorizontal: 11, paddingVertical: 6, borderRadius: 14, backgroundColor: '#fbfaf6', borderWidth: 1, borderColor: '#e7e3d9' },
  chipActive:       { backgroundColor: '#1a1b21', borderColor: '#1a1b21' },
  chipText:         { fontSize: 11.5, fontWeight: '700', color: '#4b4e59' },
  chipTextActive:   { color: '#fff' },
  advisorChip:      { paddingHorizontal: 10, paddingVertical: 8, borderRadius: 12, borderWidth: 1, borderColor: '#c5d4f5', backgroundColor: '#f4f7fd', alignItems: 'center', minWidth: 88, maxWidth: 160 },
  advisorChipActive:{ backgroundColor: '#2a4cd0', borderColor: '#2a4cd0' },
  advisorChipLabel: { fontSize: 11, fontWeight: '700', color: '#2a4cd0', textAlign: 'center' },
  advisorChipLabelActive: { color: '#fff' },
  advisorChipCount: { fontSize: 13, fontWeight: '800', color: '#41617f', marginTop: 2 },
  advisorChipCountActive: { color: '#e9effe' },
  card:             { backgroundColor: '#fff', borderRadius: 14, padding: 13, borderWidth: 1, borderColor: '#e7e3d9', shadowColor: '#000', shadowOpacity: 0.04, shadowRadius: 3, elevation: 1 },
  cardJc:           { fontSize: 14.5, fontWeight: '700', color: '#1a1b21' },
  cardReg:          { fontSize: 12.5, color: '#4b4e59', fontWeight: '500', marginTop: 2 },
  stageBadge:       { paddingHorizontal: 9, paddingVertical: 3, borderRadius: 6 },
  statusPill:       { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, borderWidth: 1 },
  statusChip:       { padding: 8, borderRadius: 8, alignItems: 'center', backgroundColor: '#f6f4ee', borderWidth: 1, borderColor: 'transparent' },
  empty:            { alignItems: 'center', marginTop: 60, gap: 8 },
  emptyIcon:        { fontSize: 40 },
  emptyText:        { fontSize: 14, color: '#82858f' },
  detailHeader:     { backgroundColor: '#fff', padding: 14, paddingBottom: 12, borderBottomWidth: 1, borderBottomColor: '#e7e3d9', flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  backBtn:          { paddingRight: 4, paddingTop: 2 },
  backBtnText:      { fontSize: 16, fontWeight: '700', color: '#2a4cd0' },
  detailTitle:      { fontSize: 15.5, fontWeight: '800', color: '#1a1b21' },
  detailSub:        { fontSize: 12, color: '#4b4e59', marginTop: 2 },
  tabBtn:           { paddingHorizontal: 12, paddingVertical: 10, borderBottomWidth: 2, borderBottomColor: 'transparent' },
  tabBtnActive:     { borderBottomColor: '#2a4cd0' },
  tabBtnText:       { fontSize: 12.5, fontWeight: '700', color: '#82858f' },
  tabBtnTextActive: { color: '#2a4cd0' },
  saveBar:          { flexDirection: 'row', alignItems: 'center', backgroundColor: '#fff', padding: 10, paddingHorizontal: 14, borderBottomWidth: 1, borderBottomColor: '#e7e3d9' },
  saveBtnSmall:     { backgroundColor: '#2a4cd0', borderRadius: 8, paddingHorizontal: 14, paddingVertical: 8, alignItems: 'center' },
  sectionTitle:     { fontSize: 13, fontWeight: '800', color: '#1a1b21', marginBottom: 8 },
  fieldLabel:       { fontSize: 10.5, fontWeight: '700', color: '#82858f', marginBottom: 4, textTransform: 'uppercase', letterSpacing: 0.3 },
  kvCard:           { backgroundColor: '#fff', borderRadius: 12, borderWidth: 1, borderColor: '#e7e3d9', padding: 12, marginBottom: 8 },
  kvRow:            { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 5 },
  kvLabel:          { fontSize: 12, color: '#82858f', fontWeight: '600', flex: 1 },
  kvValue:          { fontSize: 12, color: '#1a1b21', fontWeight: '600', flex: 2, textAlign: 'right' },
  stageChip:        { paddingHorizontal: 9, paddingVertical: 5, borderRadius: 8, backgroundColor: '#f6f4ee', borderWidth: 1, borderColor: '#e7e3d9' },
  stageStepperGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  stageStepperCell: {
    width: '31%',
    flexGrow: 1,
    minWidth: 104,
    paddingVertical: 6,
    paddingHorizontal: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#e7e3d9',
    backgroundColor: '#fbfaf6',
  },
  docRow:           { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: '#f6f4ee' },
  checkbox:         { width: 22, height: 22, borderRadius: 6, borderWidth: 1.5, borderColor: '#d9d4c7', backgroundColor: '#f6f4ee', alignItems: 'center', justifyContent: 'center' },
  checkboxChecked:  { backgroundColor: '#2a4cd0', borderColor: '#2a4cd0' },
  floorRow:         { flexDirection: 'row', alignItems: 'center', backgroundColor: '#fff', borderRadius: 10, padding: 12, marginBottom: 6, borderWidth: 1, borderColor: '#e7e3d9' },
  remarkInput:      { backgroundColor: '#f6f4ee', borderWidth: 1, borderColor: '#e7e3d9', borderRadius: 8, padding: 10, fontSize: 13, minHeight: 60, color: '#1a1b21' },
  checkerChip:      { backgroundColor: '#e9effe', borderWidth: 1, borderColor: '#b3c5fc', borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
  formCard:         { backgroundColor: '#fff', borderRadius: 12, borderWidth: 1, borderColor: '#e7e3d9', padding: 14, marginBottom: 8 },
  input:            { backgroundColor: '#f6f4ee', borderWidth: 1, borderColor: '#e7e3d9', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 10, fontSize: 13, color: '#1a1b21' },
  segChip:          { padding: 9, borderRadius: 8, alignItems: 'center', backgroundColor: '#f6f4ee', borderWidth: 1, borderColor: '#e7e3d9' },
  loadMoreBtn: {
    alignSelf: 'center',
    marginVertical: 12,
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: 10,
    backgroundColor: '#2a4cd0',
  },
  loadMoreBtnText: { color: '#fff', fontWeight: '800', fontSize: 14 },
})
