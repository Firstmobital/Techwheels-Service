import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as XLSX from 'xlsx'
import {
  listServiceAdvisorEntriesByDateRangePage,
  listReceptionEntriesByDateRangePage,
  getDefaultReceptionLookbackDateRange,
  RECEPTION_DEFAULT_LOOKBACK_DAYS,
  fetchServiceAdvisorSummaryCounts,
  updateServiceAdvisorEntry,
  uploadServiceAdvisorEstimate,
  getDealerScopeContext,
  generateComplaintLink,
  listServiceAdvisorEstimateIds,
  fetchServiceAdvisorEstimate,
  type ReceptionEntryPageCursor,
  type ReceptionEntryPageResult,
  type ReceptionEntryRow,
  type ServiceAdvisorSummaryCounts,
} from '../lib/api'
import DateRangeFilter, { currentMonthRange, type DateRange } from '../components/DateRangeFilter'
import { supabase } from '../lib/supabase'
import Icon from '../components/Icon'
import RevisitBadge from '../components/RevisitBadge'
import UpdationAvailableBadge from '../components/UpdationAvailableBadge'
import OemComplaintIndicatorBadge from '../components/OemComplaintIndicatorBadge'
import OemComplaintHistoryModal from '../components/OemComplaintHistoryModal'
import {
  getOemComplaintSummariesBatch,
  type OemComplaintSummary,
  type ReceptionOemComplaintContext,
} from '../lib/api/oemComplaint'
import { formatOemComplaintSubtitle } from '../lib/oemComplaintUi'
import PartsRequirementSection from '../components/PartsRequirementSection'
import CustomerRemarkModal from '../components/CustomerRemarkModal'
import { CustomerPortalAdminModal } from '../components/CustomerPortalAdminModal'
import { ServiceAdvisorEstimateModal } from '../components/ServiceAdvisorEstimateModal'
import { openServiceAdvisorEstimatePrint } from '../lib/printServiceAdvisorEstimate'
import { cleanAdvisorPersonName } from '../lib/api/customer'

type RowDraft = {
  service_type: string
  jc_number: string
  km_reading: string
  remark: string
  invoice_amount: string
}

const DEFAULT_SERVICE_TYPE_OPTIONS = [
  'Running Repairs',
  'First Free Service',
  'Second Free Service',
  'Third Free Service',
  'Paid Service',
  'Mini Paid Service',
  'Accident',
  'Rusting',
  'PDI',
  'Campaign',
  'E Breakdown',
  'Updation',
]

const FLOOR_INCHARGE_ALLOWED_SERVICE_TYPES = new Set([
  'running repairs',
  'first free service',
  'second free service',
  'third free service',
  'paid service',
  'mini paid service',
  'updation',
  'e breakdown',
  'campaign',
])

type CategoryFilter = 'all' | 'floor' | 'bodyshop' | 'others' | 'null'
type SummaryCardFilter = 'all' | 'today' | 'today_pending' | 'old_hold_wip' | 'job_card_pending' | 'sr_type_pending' | 'estimate_pending' | 'invoice_pending' | 'no_technician' | 'floor_hold' | 'in_process' | 'completed'

const EMPTY_DRAFT: RowDraft = {
  service_type: '',
  jc_number: '',
  km_reading: '',
  remark: '',
  invoice_amount: '',
}

const UNKNOWN_FUEL_TYPE = 'Unknown'
const ASSIGNMENT_JOB_CARD_BATCH_SIZE = 100

type AssignmentStatusRow = {
  job_card_number: string | null
  work_status: string | null
}

type AssignmentStatusSets = {
  completed: Set<string>
  hold: Set<string>
  inProcess: Set<string>
  allAssigned: Set<string>
}

interface CustomerProblemSummary {
  count: number
  issues: string[]
  summary: string
  fullText: string
  kmReading?: string | null
  dateTime?: string | null
  rawRecord?: unknown
}

export interface CustomerEstimateStatus {
  estimateNo: string
  status: 'Approved' | 'Rejected' | 'Sent' | 'Draft' | 'Supplementary_Pending'
  amount?: number
  approvedAt?: string | null
  rejectionReason?: string | null
  dateTime?: string | null
}

function parseCustomerProblemFeedback(feedbackText: string | null | undefined): { issues: string[]; summary: string; km?: string } {
  if (!feedbackText) return { issues: [], summary: '' }
  const text = feedbackText.trim()

  // Ignore technical JSON payloads (estimates, payments, etc.)
  if (text.startsWith('{') || text.startsWith('{"')) {
    return { issues: [], summary: '' }
  }

  const issueMatch = text.match(/Issue:\s*([^|]+)/i)
  const kmMatch = text.match(/KM:\s*([^|]+)/i)
  const km = kmMatch ? kmMatch[1].trim() : undefined

  if (issueMatch) {
    const issueRaw = issueMatch[1].trim()
    const parts = issueRaw
      .split(/;\s*|\s+(?=\d+\.\s+)/)
      .map((p) => p.replace(/^\d+\.\s*/, '').trim())
      .filter(Boolean)
    if (parts.length > 0) {
      return {
        issues: parts,
        summary: parts.join(', '),
        km: km && km !== 'N/A' ? km : undefined,
      }
    }
  }

  const clean = text.replace(/^\[Complaint\s*-[^\]]+\]\s*/i, '').replace(/^Customer Remark[^:]*:\s*/i, '').trim()
  return {
    issues: clean ? [clean] : [],
    summary: clean,
    km: km && km !== 'N/A' ? km : undefined,
  }
}

function normalizeJobCardKey(jobCardNumber: unknown): string {
  return String(jobCardNumber ?? '').trim().toUpperCase()
}

function collectVisibleJobCardNumbers(rows: ReceptionEntryRow[]): string[] {
  const numbers: string[] = []
  const seen = new Set<string>()

  for (const row of rows) {
    const jc = String(row.jc_number ?? '').trim()
    if (!jc) continue

    const key = jc.toUpperCase()
    if (seen.has(key)) continue

    seen.add(key)
    numbers.push(jc)
  }

  return numbers
}

function buildAssignmentStatusSets(rows: AssignmentStatusRow[]): AssignmentStatusSets {
  const completed = new Set<string>()
  const hold = new Set<string>()
  const inProcess = new Set<string>()
  const allAssigned = new Set<string>()

  for (const row of rows) {
    const jobCardNum = normalizeJobCardKey(row.job_card_number)
    const status = String(row.work_status ?? '').trim().toLowerCase()
    if (!jobCardNum) continue

    allAssigned.add(jobCardNum)
    if (status === 'completed') completed.add(jobCardNum)
    if (status === 'hold') hold.add(jobCardNum)
    if (status === 'work_inprocess') inProcess.add(jobCardNum)
  }

  return { completed, hold, inProcess, allAssigned }
}

function formatDate(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString('en-IN', { dateStyle: 'short', timeStyle: 'short' })
}

function normalizeServiceType(value: string): string {
  return value.trim().replace(/\s+/g, ' ')
}

function getFuelTypeLabel(value: string | null | undefined): string {
  const trimmed = String(value ?? '').trim()
  return trimmed || UNKNOWN_FUEL_TYPE
}

function getAdvisorFilterKey(row: ReceptionEntryRow): string {
  const code = String(row.sa_employee_code ?? '').trim().toUpperCase()
  if (code) return `code:${code}`

  const displayName = String(row.sa_display_name ?? row.sa_name ?? '').trim()
  if (displayName) return `name:${displayName.toLowerCase()}`

  return 'unknown'
}

function applySummaryCardFilter(
  rows: ReceptionEntryRow[],
  selectedSummaryCard: SummaryCardFilter,
  completedJobCardNumbers: Set<string>,
  holdJobCardNumbers: Set<string>,
  inProcessJobCardNumbers: Set<string>,
  allAssignedJobCardNumbers: Set<string>,
): ReceptionEntryRow[] {
  const isCompleted = (row: ReceptionEntryRow): boolean => {
    const jcNumber = String(row.jc_number ?? '').trim().toUpperCase()
    return Boolean(jcNumber) && completedJobCardNumbers.has(jcNumber)
  }

  const isHold = (row: ReceptionEntryRow): boolean => {
    const jcNumber = String(row.jc_number ?? '').trim().toUpperCase()
    return Boolean(jcNumber) && holdJobCardNumbers.has(jcNumber)
  }

  const isInProcess = (row: ReceptionEntryRow): boolean => {
    const jcNumber = String(row.jc_number ?? '').trim().toUpperCase()
    return Boolean(jcNumber) && inProcessJobCardNumbers.has(jcNumber)
  }

  const isFloorApplicable = (row: ReceptionEntryRow): boolean => {
    return getCategoryForServiceType(row.service_type) === 'floor'
  }

  if (selectedSummaryCard === 'all') return rows

  // ── Today's Data filters ──────────────────────────────────────────────
  if (selectedSummaryCard === 'today') {
    return rows.filter((row) => isEntryToday(row.created_at))
  }
  if (selectedSummaryCard === 'today_pending') {
    return rows.filter((row) => {
      if (!isEntryToday(row.created_at)) return false
      const jcNum = String(row.jc_number ?? '').trim().toUpperCase()
      if (jcNum && completedJobCardNumbers.has(jcNum)) return false
      return true
    })
  }
  if (selectedSummaryCard === 'old_hold_wip') {
    // Last 90 days: only Hold and WIP entries (not all non-completed)
    return rows.filter((row) => {
      if (!isEntryOlderThanToday(row.created_at)) return false
      const jcNum = String(row.jc_number ?? '').trim().toUpperCase()
      if (!jcNum) return false
      if (holdJobCardNumbers.has(jcNum)) return true
      if (inProcessJobCardNumbers.has(jcNum)) return true
      return false
    })
  }

  if (selectedSummaryCard === 'job_card_pending') {
    return rows.filter((row) => isJobCardPending(row.jc_number))
  }
  if (selectedSummaryCard === 'sr_type_pending') {
    return rows.filter((row) => isServiceTypeMissing(row.service_type))
  }
  if (selectedSummaryCard === 'estimate_pending') {
    return rows.filter((row) => !isBodyshopServiceType(row.service_type) && !isNoEstimateInvoiceRequiredServiceType(row.service_type) && !row.estimate_storage_path)
  }
  if (selectedSummaryCard === 'no_technician') {
    // Match Floor Incharge's "Unassigned" logic: entries with NO assignment row
    const filtered = rows.filter((row) => {
      if (!isFloorApplicable(row)) return false
      const jcNumber = String(row.jc_number ?? '').trim().toUpperCase()
      // Entry has no JC number → no assignment row possible
      if (!jcNumber) return true
      // Entry has JC number → check if assignment row exists
      return !allAssignedJobCardNumbers.has(jcNumber)
    })
    return filtered
  }
  if (selectedSummaryCard === 'floor_hold') {
    return rows.filter((row) => isHold(row))
  }
  if (selectedSummaryCard === 'in_process') {
    return rows.filter((row) => isInProcess(row))
  }
  if (selectedSummaryCard === 'completed') {
    return rows.filter((row) => isCompleted(row) && Boolean(row.invoice_done_at))
  }
  return rows.filter((row) => !isBodyshopServiceType(row.service_type) && !isNoEstimateInvoiceRequiredServiceType(row.service_type) && isCompleted(row) && !row.invoice_done_at)
}

function mergeServiceTypes(...groups: Array<string[]>): string[] {
  const defaults = DEFAULT_SERVICE_TYPE_OPTIONS.map(normalizeServiceType)
  const seen = new Set(defaults.map((value) => value.toLowerCase()))
  const extras: string[] = []

  groups.forEach((group) => {
    group.forEach((raw) => {
      const value = normalizeServiceType(String(raw ?? ''))
      if (!value) return
      const key = value.toLowerCase()
      if (seen.has(key)) return
      seen.add(key)
      extras.push(value)
    })
  })

  extras.sort((a, b) => a.localeCompare(b))
  return [...defaults, ...extras]
}

function getCategoryForServiceType(serviceType: string | null | undefined): Exclude<CategoryFilter, 'all'> {
  const normalized = normalizeServiceType(String(serviceType ?? '')).toLowerCase()
  if (!normalized) return 'null'
  if (normalized === 'accident') return 'bodyshop'
  if (normalized === 'rusting') return 'others'
  if (FLOOR_INCHARGE_ALLOWED_SERVICE_TYPES.has(normalized)) return 'floor'
  return 'others'
}

function isJobCardPending(jcNumber: string | null | undefined): boolean {
  return !String(jcNumber ?? '').trim()
}

function isServiceTypeMissing(serviceType: string | null | undefined): boolean {
  return !String(serviceType ?? '').trim()
}

function isWithinDateRange(createdAt: string | null | undefined, range: DateRange): boolean {
  if (!range.from || !range.to) return true
  const date = new Date(String(createdAt ?? ''))
  if (Number.isNaN(date.getTime())) return false

  const dateKey = date.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
  return dateKey >= range.from && dateKey <= range.to
}

// ── Today's Data // ── Today's Data & Old Pending helpers ────────────────────────────────── Last 90 Days Hold/WIP helpers ──────────────────────────
function getTodayISTDate(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
}

function isEntryToday(createdAt: string | null | undefined): boolean {
  const dateKey = new Date(String(createdAt ?? '')).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
  return dateKey === getTodayISTDate()
}

function isEntryOlderThanToday(createdAt: string | null | undefined): boolean {
  const dateKey = new Date(String(createdAt ?? '')).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
  return dateKey < getTodayISTDate()
}

// Last 90 days range (from 90 days ago to yesterday — today excluded)
function getOldHoldWipLookbackRange(_dateRange: DateRange): DateRange | null {
  const today = new Date()
  const start = new Date(today)
  start.setDate(start.getDate() - 90)
  const end = new Date(today)
  end.setDate(end.getDate() - 1)

  return {
    from: start.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }),
    to: end.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }),
  }
}

// Row urgency classification for color-coded indicators
type RowUrgency = 'today' | 'old_hold' | 'old_wip' | 'old_other' | 'today_done' | 'normal'

function classifyRowUrgency(
  row: ReceptionEntryRow,
  isCompleted: boolean,
  isHold: boolean,
  isInProcess: boolean,
): RowUrgency {
  const today = isEntryToday(row.created_at)
  if (today) {
    return isCompleted ? 'today_done' : 'today'
  }
  // Old entry (from earlier in the month)
  if (isCompleted) return 'normal' // completed old entries don't need attention
  if (isHold) return 'old_hold'
  if (isInProcess) return 'old_wip'
  return 'old_other'
}

function isBodyshopServiceType(serviceType: string | null | undefined): boolean {
  return getCategoryForServiceType(serviceType) === 'bodyshop'
}

function isNoEstimateInvoiceRequiredServiceType(serviceType: string | null | undefined): boolean {
  const normalized = normalizeServiceType(serviceType ?? '').toLowerCase()
  return normalized === 'rusting'
}

function parseKmInput(value: string): number | null {
  const trimmed = String(value ?? '').trim()
  if (!trimmed) return null
  const parsed = Number.parseInt(trimmed, 10)
  if (!Number.isFinite(parsed) || parsed < 0) return null
  return parsed
}

function formatInvoiceAmountDraft(value: number | string | null | undefined): string {
  if (value == null || value === '') return ''
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return ''
  return String(parsed)
}

function sanitizeInvoiceAmountInput(value: string): string {
  const next = String(value ?? '').replace(/[^0-9.]/g, '')
  const firstDot = next.indexOf('.')
  if (firstDot === -1) return next
  return `${next.slice(0, firstDot + 1)}${next.slice(firstDot + 1).replace(/\./g, '')}`
}

function parseInvoiceAmountInput(value: string): { ok: true; value: number | null } | { ok: false; error: string } {
  const trimmed = String(value ?? '').trim()
  if (!trimmed) return { ok: true, value: null }
  const parsed = Number(trimmed)
  if (!Number.isFinite(parsed)) return { ok: false, error: 'Invoice Amount must be a valid number' }
  if (parsed < 0) return { ok: false, error: 'Invoice Amount cannot be negative' }
  return { ok: true, value: Math.round(parsed * 100) / 100 }
}

function canCaptureInvoiceAmount(args: {
  isCompleted: boolean
  isBodyshop: boolean
  isNoActionRequired: boolean
}): boolean {
  return args.isCompleted && !args.isBodyshop && !args.isNoActionRequired
}

function draftFromRow(row: ReceptionEntryRow): RowDraft {
  return {
    service_type: typeof row.service_type === 'string' ? row.service_type : '',
    jc_number: row.jc_number ?? '',
    km_reading: row.km_reading == null ? '' : String(row.km_reading),
    remark: row.remark ?? '',
    invoice_amount: formatInvoiceAmountDraft(row.expected_invoice_amount),
  }
}

function getAdvisorFilterLabel(row: ReceptionEntryRow): string {
  const displayName = String(row.sa_display_name ?? row.sa_name ?? '').trim()
  const code = String(row.sa_employee_code ?? '').trim().toUpperCase()

  if (displayName && code) return `${displayName} (${code})`
  if (displayName) return displayName
  if (code) return code
  return 'Unknown advisor'
}

function computeClientSummaryCounts(
  metricRows: ReceptionEntryRow[],
  assignmentSets: AssignmentStatusSets,
): ServiceAdvisorSummaryCounts {
  let floor = 0
  let bodyshop = 0
  let others = 0
  let nullCategory = 0
  let jobCardPending = 0
  let srTypePending = 0
  let estimatePending = 0
  let invoicePending = 0
  let noTechnician = 0
  let hold = 0
  let inProcess = 0
  let completed = 0
  let todayCount = 0
  let todayPendingCount = 0
  let oldHoldWipCount = 0

  for (const row of metricRows) {
    const category = getCategoryForServiceType(row.service_type)
    if (category === 'floor') floor += 1
    else if (category === 'bodyshop') bodyshop += 1
    else if (category === 'others') others += 1
    else nullCategory += 1

    if (isJobCardPending(row.jc_number)) jobCardPending += 1
    if (isServiceTypeMissing(row.service_type)) srTypePending += 1

    if (
      !isBodyshopServiceType(row.service_type)
      && !isNoEstimateInvoiceRequiredServiceType(row.service_type)
      && !row.estimate_storage_path
    ) {
      estimatePending += 1
    }

    const jcNumber = String(row.jc_number ?? '').trim().toUpperCase()
    const isCompleted = Boolean(jcNumber) && assignmentSets.completed.has(jcNumber)

    // Today's Data counts
    if (isEntryToday(row.created_at)) {
      todayCount += 1
      if (!isCompleted) todayPendingCount += 1
    } else if (!isCompleted) {
      oldHoldWipCount += 1
    }
    const isHold = Boolean(jcNumber) && assignmentSets.hold.has(jcNumber)
    const isInProc = Boolean(jcNumber) && assignmentSets.inProcess.has(jcNumber)

    if (
      !isBodyshopServiceType(row.service_type)
      && !isNoEstimateInvoiceRequiredServiceType(row.service_type)
      && isCompleted
      && !row.invoice_done_at
    ) {
      invoicePending += 1
    }

    if (category === 'floor') {
      if (!jcNumber || !assignmentSets.allAssigned.has(jcNumber)) noTechnician += 1
    }

    if (isHold) hold += 1
    if (isInProc) inProcess += 1
    if (isCompleted && row.invoice_done_at) completed += 1
  }

  const branchSet = new Set<string>()
  const fuelSet = new Set<string>()
  const advisorMap = new Map<string, { label: string; count: number }>()

  for (const row of metricRows) {
    const branch = String(row.branch ?? '').trim()
    if (branch) branchSet.add(branch)
    fuelSet.add(getFuelTypeLabel(row.fuel_type))

    const key = getAdvisorFilterKey(row)
    const existing = advisorMap.get(key)
    if (existing) existing.count += 1
    else advisorMap.set(key, { label: getAdvisorFilterLabel(row), count: 1 })
  }

  return {
    total: metricRows.length,
    job_card_pending: jobCardPending,
    sr_type_pending: srTypePending,
    estimate_pending: estimatePending,
    invoice_pending: invoicePending,
    no_technician: noTechnician,
    hold,
    in_process: inProcess,
    completed,
    today: todayCount,
    today_pending: todayPendingCount,
    old_pending: oldHoldWipCount,
    category_counts: {
      all: metricRows.length,
      floor,
      bodyshop,
      others,
      null: nullCategory,
    },
    branches: Array.from(branchSet).sort(),
    fuel_types: Array.from(fuelSet).sort(),
    advisors: Array.from(advisorMap.entries())
      .map(([key, meta]) => ({ key, label: meta.label, count: meta.count }))
      .sort((a, b) => a.label.localeCompare(b.label)),
    location_total: metricRows.length,
  }
}

export default function ServiceAdvisorPage() {
  const fileInputRefs = useRef<Record<number, HTMLInputElement | null>>({})
  const assignmentRealtimeChannelRef = useRef<ReturnType<typeof supabase.channel> | null>(null)
  const visibleJobCardKeysRef = useRef<Set<string>>(new Set())

  const [rows, setRows] = useState<ReceptionEntryRow[]>([])
  const [drafts, setDrafts] = useState<Record<number, RowDraft>>({})
  const [dirtyRowIds, setDirtyRowIds] = useState<Set<number>>(new Set())
  const [isAdmin, setIsAdmin] = useState(false)
  const [pageMode, setPageMode] = useState<'jobcards' | 'parts'>('jobcards')
  const [isSuperAdmin, setIsSuperAdmin] = useState(false)
  const [selectedBranch, setSelectedBranch] = useState<string | 'all'>('all')
  const [selectedCategory, setSelectedCategory] = useState<CategoryFilter>('all')
  const [selectedSummaryCard, setSelectedSummaryCard] = useState<SummaryCardFilter>('all')
  const [selectedFuelType, setSelectedFuelType] = useState<string | 'all'>('all')
  const [selectedAdvisor, setSelectedAdvisor] = useState<string>('all')
  const [search, setSearch] = useState('')
  const [, setHasMultipleDealers] = useState(false)

  const [summaryCounts, setSummaryCounts] = useState<ServiceAdvisorSummaryCounts | null>(null)
  const [summaryFromClient, setSummaryFromClient] = useState(false)
  const [categoryOptionCounts, setCategoryOptionCounts] = useState<ServiceAdvisorSummaryCounts['category_counts'] | null>(null)
  const [advisorOptions, setAdvisorOptions] = useState<Array<{ value: string; label: string; count: number }>>([])
  const [locationOptionTotal, setLocationOptionTotal] = useState(0)
  const [availableBranches, setAvailableBranches] = useState<string[]>([])
  const [summaryLoading, setSummaryLoading] = useState(false)
  const [listCursor, setListCursor] = useState<ReceptionEntryPageCursor | null>(null)
  const [hasMoreRows, setHasMoreRows] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [exporting, setExporting] = useState(false)

  const [loading, setLoading] = useState(true)
  const [dateRange, setDateRange] = useState<DateRange>(currentMonthRange())
  const [error, setError] = useState<string | null>(null)
  const [toastMsg, setToastMsg] = useState<string | null>(null)
  const [savingId, setSavingId] = useState<number | null>(null)
  const [uploadingId, setUploadingId] = useState<number | null>(null)
  const [serviceTypeOptions, setServiceTypeOptions] = useState<string[]>(DEFAULT_SERVICE_TYPE_OPTIONS)
  const [fuelTypeOptions, setFuelTypeOptions] = useState<string[]>([])
  const [completedJobCardNumbers, setCompletedJobCardNumbers] = useState<Set<string>>(new Set())
  const [holdJobCardNumbers, setHoldJobCardNumbers] = useState<Set<string>>(new Set())
  const [inProcessJobCardNumbers, setInProcessJobCardNumbers] = useState<Set<string>>(new Set())
  const [allAssignedJobCardNumbers, setAllAssignedJobCardNumbers] = useState<Set<string>>(new Set())
  const [oldHoldWipRows, setOldPendingRows] = useState<ReceptionEntryRow[]>([])
  const [oldHoldWipLoading, setOldPendingLoading] = useState(false)

  // Complaint link modal state
  const [complaintLinkModal, setComplaintLinkModal] = useState<{ open: boolean; url: string | null; regNumber: string | null }>({ open: false, url: null, regNumber: null })
  const [generatingComplaintLink, setGeneratingComplaintLink] = useState<number | null>(null)
  const [customerRemarkModalOpen, setCustomerRemarkModalOpen] = useState(false)
  const [customerPortalModalOpen, setCustomerPortalModalOpen] = useState(false)
  const [selectedPortalRegNumber, setSelectedPortalRegNumber] = useState<string | undefined>(undefined)
  const [customerProblemsMap, setCustomerProblemsMap] = useState<Record<string, CustomerProblemSummary>>({})
  const [oemComplaintMap, setOemComplaintMap] = useState<Record<string, OemComplaintSummary>>({})
  const [oemComplaintModal, setOemComplaintModal] = useState<{
    regNumber: string
    context: ReceptionOemComplaintContext
  } | null>(null)
  const [customerEstimatesMap, setCustomerEstimatesMap] = useState<Record<string, CustomerEstimateStatus>>({})
  const [estimateModalRow, setEstimateModalRow] = useState<ReceptionEntryRow | null>(null)
  const [estimateModalServiceType, setEstimateModalServiceType] = useState('')
  const [savedEstimateIds, setSavedEstimateIds] = useState<Set<number>>(new Set())

  async function loadOemComplaintSummaries(regNumbers: string[]) {
    if (regNumbers.length === 0) {
      setOemComplaintMap({})
      return
    }
    try {
      const result = await getOemComplaintSummariesBatch(regNumbers)
      if (result.data) {
        setOemComplaintMap((prev) => ({ ...prev, ...result.data }))
      }
    } catch (e) {
      console.warn('Failed to load OEM complaint summaries:', e)
    }
  }

  function oemSummaryToContext(summary: OemComplaintSummary): ReceptionOemComplaintContext {
    return {
      has_oem_complaint_history: true,
      total_count: summary.total_count,
      service_request_count: summary.service_request_count,
      open_count: summary.open_count,
      pre_or_dissat_count: summary.pre_or_dissat_count,
      indicator_tier: summary.indicator_tier,
    }
  }

  async function loadCustomerProblems() {
    try {
      const problemsMap: Record<string, CustomerProblemSummary> = {}
      const estimatesMap: Record<string, CustomerEstimateStatus> = {}

      // 1. Fetch from customer_estimates table
      try {
        const { data: estData, error: estErr } = await supabase
          .from('customer_estimates')
          .select('*')
          .order('created_at', { ascending: false })
          .limit(500)

        if (!estErr && estData) {
          for (const row of estData) {
            const reg = String(row.vehicle_registration_number || '').trim().toUpperCase().replace(/[\s-]/g, '')
            if (!reg || estimatesMap[reg]) continue

            estimatesMap[reg] = {
              estimateNo: row.estimate_no,
              status: (row.status as CustomerEstimateStatus['status']) || 'Draft',
              amount: Number(row.grand_total || row.subtotal || 0),
              approvedAt: row.approved_at,
              rejectionReason: row.rejection_reason,
              dateTime: row.updated_at || row.created_at,
            }
          }
        }
      } catch (e) {
        console.warn('Failed to fetch customer_estimates for SA page:', e)
      }

      // 2. Fetch from post_feedback_bot_data for complaints & real-time approval events
      const { data, error } = await supabase
        .from('post_feedback_bot_data')
        .select('*')
        .order('complaint_date_time', { ascending: false })
        .limit(600)

      if (!error && data) {
        for (const row of data) {
          const reg = String(row.vehicle_registration_number || '').trim().toUpperCase().replace(/[\s-]/g, '')
          if (!reg) continue

          // Handle Estimate approval/rejection events
          if (row.mode === 'customer_estimate_approval' || row.mode === 'customer_estimate_rejection') {
            const isApproved = row.mode === 'customer_estimate_approval'
            const dt = row.complaint_date_time || row.created_at
            if (!estimatesMap[reg] || (dt && (!estimatesMap[reg].dateTime || dt > estimatesMap[reg].dateTime!))) {
              let rejReason: string | undefined = undefined
              if (!isApproved && row.feedback_text) {
                const rMatch = row.feedback_text.match(/Reason:\s*(.+)$/i)
                rejReason = rMatch ? rMatch[1].trim() : row.feedback_text
              }
              const estNoMatch = row.feedback_text?.match(/Estimate\s*#?([A-Za-z0-9_-]+)/i)
              const estNo = estNoMatch ? estNoMatch[1] : (estimatesMap[reg]?.estimateNo || 'EST')

              estimatesMap[reg] = {
                estimateNo: estNo,
                status: isApproved ? 'Approved' : 'Rejected',
                amount: estimatesMap[reg]?.amount,
                approvedAt: isApproved ? dt : undefined,
                rejectionReason: rejReason,
                dateTime: dt,
              }
            }
            continue
          }

          // Handle customer_estimate_payload JSON records
          if (row.mode === 'customer_estimate_payload' || row.feedback_text?.trim().startsWith('{"estimate_no"')) {
            try {
              const parsed = JSON.parse(row.feedback_text)
              const dt = row.complaint_date_time || row.created_at
              if (parsed && parsed.estimate_no && (!estimatesMap[reg] || (dt && (!estimatesMap[reg].dateTime || dt > estimatesMap[reg].dateTime!)))) {
                estimatesMap[reg] = {
                  estimateNo: parsed.estimate_no,
                  status: parsed.status || 'Sent',
                  amount: Number(parsed.grand_total || parsed.subtotal || 0),
                  approvedAt: parsed.approved_at,
                  rejectionReason: parsed.rejection_reason,
                  dateTime: dt,
                }
              }
            } catch {
              // ignore
            }
            continue
          }

          if (row.mode === 'customer_payment_payload') continue
          if (row.feedback_text?.trim().startsWith('{')) continue

          // Strictly filter for problem/complaint records, do NOT treat customer reviews / PSF feedback as vehicle breakdown problems
          const isConcern =
            row.mode === 'customer_portal_concern' ||
            row.mode === 'customer_complaint' ||
            row.mode === 'customer_complaint_portal' ||
            row.mode === 'customer_mobile_pwa' ||
            String(row.service_type || '').toLowerCase().includes('issues') ||
            String(row.service_type || '').toLowerCase().includes('concern') ||
            String(row.service_type || '').toLowerCase().includes('complaint') ||
            String(row.feedback_text || '').includes('Issue:') ||
            String(row.feedback_text || '').includes('[Complaint') ||
            String(row.feedback_text || '').includes('Point 1:')

          if (!isConcern) continue

          const parsed = parseCustomerProblemFeedback(row.feedback_text)
          if (parsed.issues.length === 0) continue

          if (!problemsMap[reg]) {
            problemsMap[reg] = {
              count: parsed.issues.length || 1,
              issues: parsed.issues,
              summary: parsed.summary || row.feedback_text,
              fullText: row.feedback_text,
              kmReading: parsed.km,
              dateTime: row.complaint_date_time || row.created_at,
              rawRecord: row,
            }
          }
        }
      }

      setCustomerProblemsMap(problemsMap)
      setCustomerEstimatesMap(estimatesMap)
    } catch (err) {
      console.warn('Error fetching customer problems for ServiceAdvisorPage:', err)
    }
  }

  function handleRemarkSaved(updatedRow: ReceptionEntryRow, newRemark: string) {
    setRows((prev) => prev.map((r) => (r.id === updatedRow.id ? { ...r, remark: newRemark || null } : r)))
    setDrafts((prev) => ({
      ...prev,
      [updatedRow.id]: {
        ...(prev[updatedRow.id] ?? EMPTY_DRAFT),
        remark: newRemark,
      },
    }))
  }

  const searchQuery = useMemo(() => search.trim().toLowerCase(), [search])
  // Include old pending job card numbers so their assignment statuses are fetched too
  const allVisibleRows = useMemo(() => {
    const seenIds = new Set(rows.map((row) => row.id))
    const merged = [...rows]
    oldHoldWipRows.forEach((row) => {
      if (!seenIds.has(row.id)) merged.push(row)
    })
    return merged
  }, [rows, oldHoldWipRows])

  const visibleJobCardNumbers = useMemo(() => collectVisibleJobCardNumbers(allVisibleRows), [allVisibleRows])

  const matchesSearch = (row: ReceptionEntryRow): boolean => {
    if (!searchQuery) return true

    const regKey = String(row.reg_number || '').trim().toUpperCase().replace(/[\s-]/g, '')
    const problemInfo = customerProblemsMap[regKey]
    const problemSummaryText = problemInfo ? problemInfo.summary : ''
    const estimateInfo = customerEstimatesMap[regKey]
    const estimateSearchText = estimateInfo ? `${estimateInfo.status} ${estimateInfo.estimateNo} ${estimateInfo.rejectionReason || ''}` : ''

    const haystack = [
      row.reg_number,
      String(row.km_reading ?? ''),
      row.model ?? '',
      row.sa_name ?? '',
      row.jc_number ?? '',
      row.owner_name ?? '',
      row.owner_phone ?? '',
      row.source,
      row.branch ?? '',
      row.created_by,
      problemSummaryText,
      estimateSearchText,
    ]
      .join(' ')
      .toLowerCase()

    return haystack.includes(searchQuery)
  }

  const branchFilteredRows = useMemo(() => {
    if (selectedBranch === 'all') return rows
    return rows.filter((row) => row.branch === selectedBranch)
  }, [rows, selectedBranch])

  const fuelTypeFilteredRows = useMemo(() => {
    if (selectedFuelType === 'all') return branchFilteredRows
    return branchFilteredRows.filter((row) => {
      return getFuelTypeLabel(row.fuel_type) === selectedFuelType
    })
  }, [branchFilteredRows, selectedFuelType])

  const categoryFilteredRows = useMemo(() => {
    if (selectedCategory === 'all') return fuelTypeFilteredRows
    return fuelTypeFilteredRows.filter((row) => getCategoryForServiceType(row.service_type) === selectedCategory)
  }, [fuelTypeFilteredRows, selectedCategory])

  const displayedRows = useMemo(() => {
    const advisorScoped = selectedAdvisor === 'all'
      ? categoryFilteredRows
      : categoryFilteredRows.filter((row) => getAdvisorFilterKey(row) === selectedAdvisor)
    return advisorScoped.filter((row) => matchesSearch(row))
  }, [categoryFilteredRows, selectedAdvisor, searchQuery])

  const searchFilteredRows = useMemo(
    () => rows.filter((row) => matchesSearch(row)),
    [rows, searchQuery],
  )

  const kpiCardActive = selectedSummaryCard !== 'all'

  const withKpiCard = useCallback(
    (inputRows: ReceptionEntryRow[]) => {
      if (!kpiCardActive) return inputRows
      return applySummaryCardFilter(
        inputRows,
        selectedSummaryCard,
        completedJobCardNumbers,
        holdJobCardNumbers,
        inProcessJobCardNumbers,
        allAssignedJobCardNumbers,
      )
    },
    [
      kpiCardActive,
      selectedSummaryCard,
      completedJobCardNumbers,
      holdJobCardNumbers,
      inProcessJobCardNumbers,
      allAssignedJobCardNumbers,
    ],
  )

  const locCountRows = useMemo(() => {
    if (!kpiCardActive) return []
    return withKpiCard(
      searchFilteredRows.filter((row) => {
        if (selectedFuelType !== 'all' && getFuelTypeLabel(row.fuel_type) !== selectedFuelType) return false
        if (selectedCategory !== 'all' && getCategoryForServiceType(row.service_type) !== selectedCategory) return false
        if (selectedAdvisor !== 'all' && getAdvisorFilterKey(row) !== selectedAdvisor) return false
        return true
      }),
    )
  }, [kpiCardActive, searchFilteredRows, selectedFuelType, selectedCategory, selectedAdvisor, withKpiCard])

  const portalCountRows = useMemo(() => {
    if (!kpiCardActive) return []
    return withKpiCard(
      searchFilteredRows.filter((row) => {
        if (selectedBranch !== 'all' && row.branch !== selectedBranch) return false
        if (selectedCategory !== 'all' && getCategoryForServiceType(row.service_type) !== selectedCategory) return false
        if (selectedAdvisor !== 'all' && getAdvisorFilterKey(row) !== selectedAdvisor) return false
        return true
      }),
    )
  }, [kpiCardActive, searchFilteredRows, selectedBranch, selectedCategory, selectedAdvisor, withKpiCard])

  const categoryCountRows = useMemo(() => {
    if (!kpiCardActive) return []
    return withKpiCard(
      searchFilteredRows.filter((row) => {
        if (selectedBranch !== 'all' && row.branch !== selectedBranch) return false
        if (selectedFuelType !== 'all' && getFuelTypeLabel(row.fuel_type) !== selectedFuelType) return false
        if (selectedAdvisor !== 'all' && getAdvisorFilterKey(row) !== selectedAdvisor) return false
        return true
      }),
    )
  }, [kpiCardActive, searchFilteredRows, selectedBranch, selectedFuelType, selectedAdvisor, withKpiCard])

  const advisorCountRows = useMemo(() => {
    if (!kpiCardActive) return []
    return withKpiCard(
      searchFilteredRows.filter((row) => {
        if (selectedBranch !== 'all' && row.branch !== selectedBranch) return false
        if (selectedFuelType !== 'all' && getFuelTypeLabel(row.fuel_type) !== selectedFuelType) return false
        if (selectedCategory !== 'all' && getCategoryForServiceType(row.service_type) !== selectedCategory) return false
        return true
      }),
    )
  }, [kpiCardActive, searchFilteredRows, selectedBranch, selectedFuelType, selectedCategory, withKpiCard])

  const assignmentSets = useMemo(
    () => ({
      completed: completedJobCardNumbers,
      hold: holdJobCardNumbers,
      inProcess: inProcessJobCardNumbers,
      allAssigned: allAssignedJobCardNumbers,
    }),
    [completedJobCardNumbers, holdJobCardNumbers, inProcessJobCardNumbers, allAssignedJobCardNumbers],
  )

  const kpiSyncedAdvisorCounts = useMemo(
    () => (kpiCardActive ? computeClientSummaryCounts(advisorCountRows, assignmentSets) : null),
    [kpiCardActive, advisorCountRows, assignmentSets],
  )

  const kpiSyncedCategoryCounts = useMemo(
    () => (kpiCardActive ? computeClientSummaryCounts(categoryCountRows, assignmentSets) : null),
    [kpiCardActive, categoryCountRows, assignmentSets],
  )

  const kpiSyncedLocationCounts = useMemo(
    () => (kpiCardActive ? computeClientSummaryCounts(locCountRows, assignmentSets) : null),
    [kpiCardActive, locCountRows, assignmentSets],
  )

  const kpiSyncedPortalFuelTypes = useMemo(() => {
    if (!kpiCardActive) return null
    const fuelTypes = new Set(portalCountRows.map((row) => getFuelTypeLabel(row.fuel_type)))
    return Array.from(fuelTypes).sort()
  }, [kpiCardActive, portalCountRows])

  const clientSummaryCounts = useMemo(
    () => computeClientSummaryCounts(displayedRows, {
      completed: completedJobCardNumbers,
      hold: holdJobCardNumbers,
      inProcess: inProcessJobCardNumbers,
      allAssigned: allAssignedJobCardNumbers,
    }),
    [
      displayedRows,
      completedJobCardNumbers,
      holdJobCardNumbers,
      inProcessJobCardNumbers,
      allAssignedJobCardNumbers,
    ],
  )

  const preferClientSummary = rows.length > 0 && (
    summaryFromClient
    || !summaryCounts
    || (summaryCounts.total ?? 0) === 0
  )

  const activeSummaryCounts = preferClientSummary ? clientSummaryCounts : summaryCounts

  const categoryCounts = (kpiCardActive && kpiSyncedCategoryCounts
    ? kpiSyncedCategoryCounts.category_counts
    : preferClientSummary
      ? activeSummaryCounts?.category_counts
      : (categoryOptionCounts ?? activeSummaryCounts?.category_counts)) ?? {
    all: 0,
    floor: 0,
    bodyshop: 0,
    others: 0,
    null: 0,
  }

  const effectiveAdvisorOptions = useMemo(() => {
    if (kpiCardActive && kpiSyncedAdvisorCounts) {
      return kpiSyncedAdvisorCounts.advisors.map((advisor) => ({
        value: advisor.key,
        label: advisor.label,
        count: advisor.count,
      }))
    }
    if (!preferClientSummary) return advisorOptions
    return clientSummaryCounts.advisors.map((advisor) => ({
      value: advisor.key,
      label: advisor.label,
      count: advisor.count,
    }))
  }, [kpiCardActive, kpiSyncedAdvisorCounts, preferClientSummary, advisorOptions, clientSummaryCounts.advisors])

  const effectiveAvailableBranches = useMemo(() => {
    if (kpiCardActive && kpiSyncedLocationCounts) return kpiSyncedLocationCounts.branches
    if (!preferClientSummary) return availableBranches
    return clientSummaryCounts.branches
  }, [kpiCardActive, kpiSyncedLocationCounts, preferClientSummary, availableBranches, clientSummaryCounts.branches])

  const effectiveLocationOptionTotal = kpiCardActive && kpiSyncedLocationCounts
    ? (kpiSyncedLocationCounts.location_total ?? kpiSyncedLocationCounts.total)
    : !preferClientSummary
      ? locationOptionTotal
      : clientSummaryCounts.location_total ?? clientSummaryCounts.total

  const effectiveFuelTypeOptions = kpiCardActive && kpiSyncedPortalFuelTypes
    ? kpiSyncedPortalFuelTypes
    : fuelTypeOptions

  const showLocationFilter = effectiveAvailableBranches.length > 0
  const showFuelTypeFilter = effectiveFuelTypeOptions.length > 1
  const showCategoryFilter = [
    categoryCounts.floor,
    categoryCounts.bodyshop,
    categoryCounts.others,
    categoryCounts.null,
  ].filter((count) => count > 0).length > 1
  const showAdvisorFilter = effectiveAdvisorOptions.length > 1

  // Apply branch/fuel/category/advisor/search filters to old pending rows too
  const oldHoldWipFiltered = useMemo(() => {
    let result = oldHoldWipRows
    if (selectedBranch !== 'all') {
      result = result.filter((row) => row.branch === selectedBranch)
    }
    if (selectedFuelType !== 'all') {
      result = result.filter((row) => getFuelTypeLabel(row.fuel_type) === selectedFuelType)
    }
    if (selectedCategory !== 'all') {
      result = result.filter((row) => getCategoryForServiceType(row.service_type) === selectedCategory)
    }
    if (selectedAdvisor !== 'all') {
      result = result.filter((row) => getAdvisorFilterKey(row) === selectedAdvisor)
    }
    if (searchQuery) {
      result = result.filter((row) => matchesSearch(row))
    }
    return result
  }, [oldHoldWipRows, selectedBranch, selectedFuelType, selectedCategory, selectedAdvisor, searchQuery])

  const cardFilteredRows = useMemo(() => {
    // When 'old_hold_wip' is selected, merge displayed rows with 90-day old Hold/WIP rows
    if (selectedSummaryCard === 'old_hold_wip') {
      // Deduplicate by id (in case old pending rows overlap with current date range rows)
      const seenIds = new Set(displayedRows.map((row) => row.id))
      const merged = [
        ...displayedRows.filter((row) => isEntryOlderThanToday(row.created_at)),
        ...oldHoldWipFiltered.filter((row) => !seenIds.has(row.id)),
      ]
      return applySummaryCardFilter(
        merged,
        selectedSummaryCard,
        completedJobCardNumbers,
        holdJobCardNumbers,
        inProcessJobCardNumbers,
        allAssignedJobCardNumbers,
      )
    }
    return applySummaryCardFilter(
      displayedRows,
      selectedSummaryCard,
      completedJobCardNumbers,
      holdJobCardNumbers,
      inProcessJobCardNumbers,
      allAssignedJobCardNumbers,
    )
  }, [displayedRows, oldHoldWipFiltered, selectedSummaryCard, completedJobCardNumbers, holdJobCardNumbers, inProcessJobCardNumbers, allAssignedJobCardNumbers])

  useEffect(() => {
    const ids = cardFilteredRows.map((row) => row.id)
    if (ids.length === 0) {
      setSavedEstimateIds(new Set())
      return
    }
    let cancelled = false
    void listServiceAdvisorEstimateIds(ids)
      .then((next) => {
        if (!cancelled) setSavedEstimateIds(next)
      })
      .catch(() => {
        if (!cancelled) setSavedEstimateIds(new Set())
      })
    return () => {
      cancelled = true
    }
  }, [cardFilteredRows])

  const hasBaseRows = useMemo(
    () => (activeSummaryCounts?.total ?? 0) > 0 || rows.length > 0,
    [activeSummaryCounts?.total, rows.length],
  )
  const hasRows = useMemo(() => cardFilteredRows.length > 0, [cardFilteredRows.length])

  useEffect(() => {
    if (selectedAdvisor === 'all') return
    if (effectiveAdvisorOptions.some((option) => option.value === selectedAdvisor)) return
    setSelectedAdvisor('all')
  }, [effectiveAdvisorOptions, selectedAdvisor])

  const advisorBranch = useMemo(() => {
    if (isAdmin && selectedBranch !== 'all') return selectedBranch
    if (isAdmin) return 'All branches'

    const uniqueBranches = effectiveAvailableBranches

    if (uniqueBranches.length === 0) return 'Unknown'
    if (uniqueBranches.length === 1) return uniqueBranches[0]
    return 'Multiple branches'
  }, [effectiveAvailableBranches, isAdmin, selectedBranch])

  const filteredTotalCount = activeSummaryCounts?.total ?? 0
  const pendingEstimateCount = activeSummaryCounts?.estimate_pending ?? 0
  // Always use client-side computation for Today/Today Pending — ensures accuracy
  // regardless of server RPC behavior or date range selection
  const todayCount = useMemo(() => {
    return displayedRows.filter((row) => isEntryToday(row.created_at)).length
  }, [displayedRows])

  const todayPendingCount = useMemo(() => {
    return displayedRows.filter((row) => {
      if (!isEntryToday(row.created_at)) return false
      const jcNum = String(row.jc_number ?? '').trim().toUpperCase()
      if (jcNum && completedJobCardNumbers.has(jcNum)) return false
      return true
    }).length
  }, [displayedRows, completedJobCardNumbers])
  const oldHoldWipCount = useMemo(() => {
    // Count Hold + WIP entries from the last 90 days (excluding today)
    // From the fetched 90-day rows that are outside the current date range
    const currentRowIds = new Set(rows.map((row) => row.id))
    // Also count Hold/WIP from current rows that are older than today
    const currentOldHoldWip = rows.filter((row) => {
      if (!isEntryOlderThanToday(row.created_at)) return false
      const jcNum = String(row.jc_number ?? '').trim().toUpperCase()
      if (!jcNum) return false
      return holdJobCardNumbers.has(jcNum) || inProcessJobCardNumbers.has(jcNum)
    }).length
    const extraOldHoldWip = oldHoldWipRows.filter((row) => {
      if (currentRowIds.has(row.id)) return false
      return true
    }).length
    return currentOldHoldWip + extraOldHoldWip
  }, [oldHoldWipRows, rows, holdJobCardNumbers, inProcessJobCardNumbers])
  const pendingJobCardCount = activeSummaryCounts?.job_card_pending ?? 0
  const pendingServiceTypeCount = activeSummaryCounts?.sr_type_pending ?? 0
  const pendingInvoiceCount = activeSummaryCounts?.invoice_pending ?? 0
  const noTechnicianCount = activeSummaryCounts?.no_technician ?? 0
  const holdCount = activeSummaryCounts?.hold ?? 0
  const inProcessCount = activeSummaryCounts?.in_process ?? 0
  const completedCount = activeSummaryCounts?.completed ?? 0
  const advisorOptionTotal = effectiveAdvisorOptions.reduce((sum, option) => sum + option.count, 0)

  useEffect(() => {
    if (selectedSummaryCard === 'all') return

    const countByCard: Record<Exclude<SummaryCardFilter, 'all'>, number> = {
      job_card_pending: pendingJobCardCount,
      sr_type_pending: pendingServiceTypeCount,
      estimate_pending: pendingEstimateCount,
      invoice_pending: pendingInvoiceCount,
      no_technician: noTechnicianCount,
      floor_hold: holdCount,
      in_process: inProcessCount,
      completed: completedCount,
      today: todayCount,
      today_pending: todayPendingCount,
      old_hold_wip: oldHoldWipCount,
    }

    if (countByCard[selectedSummaryCard] === 0) {
      setSelectedSummaryCard('all')
    }
  }, [
    selectedSummaryCard,
    pendingJobCardCount,
    pendingServiceTypeCount,
    pendingEstimateCount,
    pendingInvoiceCount,
    noTechnicianCount,
    holdCount,
    inProcessCount,
    completedCount,
  ])

  // Detect admin/super_admin and get dealer scope
  async function checkIfAdmin() {
    try {
      const { data: session } = await supabase.auth.getSession()
      if (!session.session?.user) {
        setIsAdmin(false)
        setIsSuperAdmin(false)
        setHasMultipleDealers(false)
        return false
      }

      const userId = session.session.user.id

      const { data: profile } = await supabase
        .from('users')
        .select('role, is_active')
        .eq('id', userId)
        .maybeSingle()

      const role = String((profile as { role?: string | null } | null)?.role ?? '').trim().toLowerCase()
      const isActive = (profile as { is_active?: boolean | null } | null)?.is_active === true
      const nextIsAdmin = role === 'admin' && isActive
      const nextIsSuperAdmin = role === 'super_admin' && isActive

      setIsAdmin(nextIsAdmin)
      setIsSuperAdmin(nextIsSuperAdmin)

      // Get dealer scope context
      const scopeRes = await getDealerScopeContext()
      if (scopeRes.data) {
        setHasMultipleDealers((scopeRes.data.dealerCodes ?? []).length > 1)
      }

      return nextIsAdmin || nextIsSuperAdmin
    } catch {
      setIsAdmin(false)
      setIsSuperAdmin(false)
      setHasMultipleDealers(false)
      return false
    }
  }

  function getLoadRange(): DateRange {
    return dateRange.from && dateRange.to ? dateRange : getDefaultReceptionLookbackDateRange()
  }

  async function loadSummaryMetrics(loadRange: DateRange) {
    setSummaryLoading(true)

    const filters = {
      branch: selectedBranch,
      fuelType: selectedFuelType,
      category: selectedCategory,
      advisorKey: selectedAdvisor,
      searchQuery,
    }

    const summaryRes = await fetchServiceAdvisorSummaryCounts(loadRange, filters)
    const loadedRowCount = rows.length

    if (summaryRes.data && (summaryRes.data.total ?? 0) > 0) {
      setSummaryCounts(summaryRes.data)
      setSummaryFromClient(false)
      setCategoryOptionCounts(summaryRes.data.category_counts)
      setAdvisorOptions(
        summaryRes.data.advisors.map((advisor) => ({
          value: advisor.key,
          label: advisor.label,
          count: advisor.count,
        })),
      )
      setAvailableBranches(summaryRes.data.branches)
      setLocationOptionTotal(summaryRes.data.location_total ?? summaryRes.data.total)
      if (summaryRes.data.fuel_types.length > 0) {
        setFuelTypeOptions(summaryRes.data.fuel_types)
      }
    } else {
      setSummaryCounts(summaryRes.data ?? null)
      const useClientFallback = loadedRowCount > 0
      setSummaryFromClient(useClientFallback)
      if (summaryRes.error && !useClientFallback) {
        setError((prev) => prev ?? `Summary counts unavailable (${summaryRes.error}).`)
      } else if (!summaryRes.error && !useClientFallback && loadedRowCount === 0) {
        setError((prev) => prev ?? 'Summary counts unavailable from server.')
      }
    }

    setSummaryLoading(false)
  }

  async function fetchEntryPage(
    loadRange: DateRange,
    cursor: ReceptionEntryPageCursor | null,
    adminScope: boolean,
  ) {
    const searchOptions = searchQuery ? { searchQuery } : undefined
    return adminScope
      ? listReceptionEntriesByDateRangePage(loadRange, cursor, searchOptions)
      : listServiceAdvisorEntriesByDateRangePage(loadRange, cursor, searchOptions)
  }

  async function loadRows() {
    setLoading(true)
    setError(null)
    setListCursor(null)
    setHasMoreRows(false)

    const nextIsAdmin = await checkIfAdmin()

    const loadRange = getLoadRange()
    const res = await fetchEntryPage(loadRange, null, nextIsAdmin)

    if (res.error) {
      setRows([])
      setDrafts({})
      setDirtyRowIds(new Set())
      setLoading(false)
      setError(res.error)
      return
    }

    const page = res.data ?? { rows: [], nextCursor: null, hasMore: false }
    const rawData = page.rows
    const data = rawData.filter((row) => isWithinDateRange(row.created_at, dateRange))

    if (nextIsAdmin) {
      setRows(data)
      setSelectedBranch('all')
      setSelectedAdvisor('all')
    } else {
      setRows(data)
      setSelectedAdvisor('all')
    }

    setListCursor(page.nextCursor)
    setHasMoreRows(page.hasMore)

    const mappedDrafts: Record<number, RowDraft> = {}
    data.forEach((row) => {
      mappedDrafts[row.id] = draftFromRow(row)
    })

    setServiceTypeOptions((prev) => mergeServiceTypes(prev, data.map((row) => row.service_type ?? '')))

    const fuelTypes = Array.from(
      new Set(
        data
          .map((row) => getFuelTypeLabel(row.fuel_type)),
      ),
    ).sort()
    setFuelTypeOptions(fuelTypes)

    setDrafts(mappedDrafts)
    setDirtyRowIds(new Set())
    setLoading(false)

    void loadOemComplaintSummaries(data.map((row) => row.reg_number))

    // Fetch last 90 days Hold/WIP entries (today excluded)
    void loadOldHoldWipRows(nextIsAdmin)
  }

  // Fetch entries from the last 90 days (excluding today) that have Hold or WIP status.
  // These are merged into the 'Last 90 Days' view only — no other view is affected.
  async function loadOldHoldWipRows(adminScope: boolean) {
    const lookbackRange = getOldHoldWipLookbackRange(getLoadRange())
    if (!lookbackRange) {
      setOldPendingRows([])
      return
    }

    setOldPendingLoading(true)
    try {
      let allRows: ReceptionEntryRow[] = []
      let cursor: ReceptionEntryPageCursor | null = null
      let hasMore = true

      while (hasMore) {
        const res = await fetchEntryPage(lookbackRange, cursor, adminScope)
        if (res.error) break

        const page: ReceptionEntryPageResult = res.data ?? { rows: [], nextCursor: null, hasMore: false }
        allRows = allRows.concat(page.rows)
        cursor = page.nextCursor
        hasMore = page.hasMore
      }

      // Filter to only entries within the lookback range
      const filtered = allRows.filter((row) => isWithinDateRange(row.created_at, lookbackRange))
      setOldPendingRows(filtered)
    } catch (err) {
      console.error('Failed to load old Hold/WIP rows:', err)
      setOldPendingRows([])
    } finally {
      setOldPendingLoading(false)
    }
  }

  async function loadMoreRows() {
    if (!hasMoreRows || !listCursor || loadingMore || loading) return

    setLoadingMore(true)
    setError(null)

    const loadRange = getLoadRange()
    const res = await fetchEntryPage(loadRange, listCursor, isAdmin)

    if (res.error) {
      setLoadingMore(false)
      setError(res.error)
      return
    }

    const page = res.data ?? { rows: [], nextCursor: null, hasMore: false }
    const data = page.rows.filter((row) => isWithinDateRange(row.created_at, dateRange))

    setRows((prev) => {
      const seen = new Set(prev.map((row) => row.id))
      const merged = [...prev]
      data.forEach((row) => {
        if (seen.has(row.id)) return
        merged.push(row)
      })
      return merged
    })

    setDrafts((prev) => {
      const next = { ...prev }
      data.forEach((row) => {
        if (next[row.id]) return
        next[row.id] = draftFromRow(row)
      })
      return next
    })

    setServiceTypeOptions((prev) => mergeServiceTypes(prev, data.map((row) => row.service_type ?? '')))
    setFuelTypeOptions((prev) => {
      const merged = new Set(prev)
      data.forEach((row) => merged.add(getFuelTypeLabel(row.fuel_type)))
      return Array.from(merged).sort()
    })

    setListCursor(page.nextCursor)
    setHasMoreRows(page.hasMore)
    setLoadingMore(false)
    void loadOemComplaintSummaries(data.map((row) => row.reg_number))
  }

  async function fetchAssignmentStatusSetsForExport(jobCardNumbers: string[]): Promise<AssignmentStatusSets> {
    if (jobCardNumbers.length === 0) {
      return { completed: new Set(), hold: new Set(), inProcess: new Set(), allAssigned: new Set() }
    }

    const assignmentRows: AssignmentStatusRow[] = []

    for (let offset = 0; offset < jobCardNumbers.length; offset += ASSIGNMENT_JOB_CARD_BATCH_SIZE) {
      const chunk = jobCardNumbers.slice(offset, offset + ASSIGNMENT_JOB_CARD_BATCH_SIZE)
      const res = await supabase
        .from('technician_assignments')
        .select('job_card_number, work_status')
        .in('job_card_number', chunk)

      if (res.error) {
        throw res.error
      }

      assignmentRows.push(...((res.data ?? []) as AssignmentStatusRow[]))
    }

    return buildAssignmentStatusSets(assignmentRows)
  }

  async function handleExportExcel() {
    setExporting(true)
    setError(null)

    try {
      const adminScope = isAdmin || await checkIfAdmin()
      const loadRange = getLoadRange()

      let allRows: ReceptionEntryRow[] = []
      let cursor: ReceptionEntryPageCursor | null = null
      let hasMore = true

      while (hasMore) {
        const res = await fetchEntryPage(loadRange, cursor, adminScope)

        if (res.error) {
          setError(res.error)
          return
        }

        const page: ReceptionEntryPageResult = res.data ?? { rows: [], nextCursor: null, hasMore: false }
        allRows = allRows.concat(page.rows.filter((row: ReceptionEntryRow) => isWithinDateRange(row.created_at, dateRange)))
        cursor = page.nextCursor
        hasMore = page.hasMore
      }

      let filtered = allRows

      if (selectedBranch !== 'all') {
        filtered = filtered.filter((row) => row.branch === selectedBranch)
      }

      if (selectedFuelType !== 'all') {
        filtered = filtered.filter((row) => getFuelTypeLabel(row.fuel_type) === selectedFuelType)
      }

      if (selectedCategory !== 'all') {
        filtered = filtered.filter((row) => getCategoryForServiceType(row.service_type) === selectedCategory)
      }

      if (selectedAdvisor !== 'all') {
        filtered = filtered.filter((row) => getAdvisorFilterKey(row) === selectedAdvisor)
      }

      filtered = filtered.filter((row) => matchesSearch(row))

      const assignmentDependentCards = new Set<SummaryCardFilter>([
        'no_technician',
        'floor_hold',
        'in_process',
        'completed',
        'invoice_pending',
      ])

      let exportAssignmentSets = assignmentSets
      if (assignmentDependentCards.has(selectedSummaryCard)) {
        exportAssignmentSets = await fetchAssignmentStatusSetsForExport(collectVisibleJobCardNumbers(filtered))
      }

      const exportRows = applySummaryCardFilter(
        filtered,
        selectedSummaryCard,
        exportAssignmentSets.completed,
        exportAssignmentSets.hold,
        exportAssignmentSets.inProcess,
        exportAssignmentSets.allAssigned,
      )

      const header = [
        'Created',
        'Source',
        'Reg No',
        'KM Reading',
        'Customer Problems',
        'Model',
        'Service Type',
        'JC Number',
        'Owner Name',
        'Owner Phone',
        'Remark',
        'Branch',
        'Portal',
        'Advisor',
        'Estimate',
        'Invoice Amount (₹)',
        'Invoice',
      ]

      const dataRows = exportRows.map((row) => {
        const draft = drafts[row.id]
        const serviceType = String(draft?.service_type || row.service_type || '')
        const jcNumber = String(draft?.jc_number ?? row.jc_number ?? '')
        const kmReading = draft?.km_reading ?? (row.km_reading == null ? '' : String(row.km_reading))
        const remark = String(draft?.remark ?? row.remark ?? '')
        const invoiceAmount = String(draft?.invoice_amount ?? formatInvoiceAmountDraft(row.expected_invoice_amount))
        const isBodyshopRow = isBodyshopServiceType(serviceType)
        const isNoActionRequiredRow = isNoEstimateInvoiceRequiredServiceType(serviceType)

        const regKey = String(row.reg_number || '').trim().toUpperCase().replace(/[\s-]/g, '')
        const problemSummary = customerProblemsMap[regKey]?.summary || ''
        const estimateInfo = customerEstimatesMap[regKey]
        const combinedProblemExport = [
          estimateInfo ? `[Estimate ${estimateInfo.status}${estimateInfo.amount ? `: ₹${estimateInfo.amount}` : ''}${estimateInfo.rejectionReason ? ` - ${estimateInfo.rejectionReason}` : ''}]` : null,
          problemSummary || null,
        ].filter(Boolean).join(' | ')

        let estimateStatus = 'Pending'
        if (isBodyshopRow) {
          estimateStatus = 'Managed in Bodyshop Repair'
        } else if (isNoActionRequiredRow) {
          estimateStatus = 'Not required'
        } else if (row.estimate_storage_path) {
          estimateStatus = row.estimate_file_name || 'Uploaded'
        }

        let invoiceStatus = 'Pending'
        if (isBodyshopRow) {
          invoiceStatus = 'Managed in Bodyshop Repair'
        } else if (isNoActionRequiredRow) {
          invoiceStatus = 'Not required'
        } else if (row.invoice_done_at) {
          invoiceStatus = 'Done'
        }

        let invoiceAmountExport: string | number = invoiceAmount
        if (isBodyshopRow) invoiceAmountExport = 'Not applicable'
        else if (isNoActionRequiredRow) invoiceAmountExport = 'Not required'

        return [
          formatDate(row.created_at),
          row.source || '',
          row.reg_number || '',
          kmReading,
          combinedProblemExport || '—',
          row.model || '',
          serviceType,
          jcNumber,
          row.owner_name || '',
          row.owner_phone || '',
          remark,
          row.branch || '',
          getFuelTypeLabel(row.fuel_type),
          row.sa_display_name || row.sa_name || '',
          estimateStatus,
          invoiceAmountExport,
          invoiceStatus,
        ]
      })

      const wb = XLSX.utils.book_new()
      const ws = XLSX.utils.aoa_to_sheet([header, ...dataRows])
      ws['!cols'] = [
        { wch: 20 },
        { wch: 14 },
        { wch: 14 },
        { wch: 12 },
        { wch: 16 },
        { wch: 18 },
        { wch: 16 },
        { wch: 20 },
        { wch: 14 },
        { wch: 28 },
        { wch: 24 },
        { wch: 16 },
        { wch: 10 },
        { wch: 20 },
        { wch: 24 },
        { wch: 16 },
        { wch: 14 },
      ]
      XLSX.utils.book_append_sheet(wb, ws, 'Service Advisor')

      const dateStr = dateRange.from && dateRange.to
        ? (dateRange.from === dateRange.to ? dateRange.from : `${dateRange.from}_to_${dateRange.to}`)
        : 'all'
      const filterParts = [
        selectedBranch !== 'all' ? selectedBranch : null,
        selectedFuelType !== 'all' ? selectedFuelType : null,
        selectedCategory !== 'all' ? selectedCategory : null,
        selectedAdvisor !== 'all' ? effectiveAdvisorOptions.find((option) => option.value === selectedAdvisor)?.label ?? selectedAdvisor : null,
        selectedSummaryCard !== 'all' ? selectedSummaryCard : null,
        searchQuery ? `search_${searchQuery.slice(0, 20)}` : null,
      ].filter(Boolean)
      const suffix = filterParts.length > 0 ? `_${filterParts.join('_')}` : ''

      XLSX.writeFile(wb, `ServiceAdvisor_${dateStr}${suffix}.xlsx`)
    } catch (err) {
      setError(`Export failed: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setExporting(false)
    }
  }

  useEffect(() => {
    void loadRows()
    void loadCustomerProblems()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dateRange, searchQuery])

  // Realtime customer complaints & estimate approvals sync
  useEffect(() => {
    const channel = supabase
      .channel('sa-customer-complaints-realtime')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'post_feedback_bot_data' },
        () => {
          void loadCustomerProblems()
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'customer_estimates' },
        () => {
          void loadCustomerProblems()
        }
      )
      .subscribe()

    const onEstimateUpdate = () => {
      void loadCustomerProblems()
    }
    window.addEventListener('techwheels_estimate_updated', onEstimateUpdate)

    return () => {
      void supabase.removeChannel(channel)
      window.removeEventListener('techwheels_estimate_updated', onEstimateUpdate)
    }
  }, [])

  useEffect(() => {
    if (loading) return
    const loadRange = getLoadRange()
    void loadSummaryMetrics(loadRange)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, rows.length, dateRange, searchQuery, selectedBranch, selectedFuelType, selectedCategory, selectedAdvisor])

  useEffect(() => {
    visibleJobCardKeysRef.current = new Set(
      visibleJobCardNumbers.map((jobCardNumber) => jobCardNumber.toUpperCase()),
    )
  }, [visibleJobCardNumbers])

  // Load assignment status only for job cards visible in the current date-scoped rows.
  useEffect(() => {
    let cancelled = false

    const fetchAssignmentStatusForJobCards = async (jobCardNumbers: string[]) => {
      try {
        if (jobCardNumbers.length === 0) {
          if (cancelled) return
          setCompletedJobCardNumbers(new Set())
          setHoldJobCardNumbers(new Set())
          setInProcessJobCardNumbers(new Set())
          setAllAssignedJobCardNumbers(new Set())
          return
        }

        const allRows: AssignmentStatusRow[] = []

        for (let offset = 0; offset < jobCardNumbers.length; offset += ASSIGNMENT_JOB_CARD_BATCH_SIZE) {
          const chunk = jobCardNumbers.slice(offset, offset + ASSIGNMENT_JOB_CARD_BATCH_SIZE)
          const res = await supabase
            .from('technician_assignments')
            .select('job_card_number, work_status')
            .in('job_card_number', chunk)

          if (res.error) {
            throw res.error
          }

          allRows.push(...((res.data ?? []) as AssignmentStatusRow[]))
        }

        if (cancelled) return

        const statusSets = buildAssignmentStatusSets(allRows)
        setCompletedJobCardNumbers(statusSets.completed)
        setHoldJobCardNumbers(statusSets.hold)
        setInProcessJobCardNumbers(statusSets.inProcess)
        setAllAssignedJobCardNumbers(statusSets.allAssigned)
      } catch (err) {
        console.error('Failed to fetch assignment status job cards:', err)
      }
    }

    void fetchAssignmentStatusForJobCards(visibleJobCardNumbers)

    return () => {
      cancelled = true
    }
  }, [visibleJobCardNumbers])

  // Subscribe to real-time assignment updates; apply incremental changes for visible job cards only.
  useEffect(() => {
    if (assignmentRealtimeChannelRef.current) return

    const applyAssignmentRealtimeChange = (payload: {
      eventType: 'INSERT' | 'UPDATE' | 'DELETE'
      new: Record<string, unknown>
      old: Record<string, unknown>
    }) => {
      const record = payload.eventType === 'DELETE' ? payload.old : payload.new
      const jobCardKey = normalizeJobCardKey(record?.job_card_number)
      if (!jobCardKey || !visibleJobCardKeysRef.current.has(jobCardKey)) return

      if (payload.eventType === 'DELETE') {
        setCompletedJobCardNumbers((prev) => {
          const next = new Set(prev)
          next.delete(jobCardKey)
          return next
        })
        setHoldJobCardNumbers((prev) => {
          const next = new Set(prev)
          next.delete(jobCardKey)
          return next
        })
        setInProcessJobCardNumbers((prev) => {
          const next = new Set(prev)
          next.delete(jobCardKey)
          return next
        })
        setAllAssignedJobCardNumbers((prev) => {
          const next = new Set(prev)
          next.delete(jobCardKey)
          return next
        })
        return
      }

      const status = String(record.work_status ?? '').trim().toLowerCase()

      setAllAssignedJobCardNumbers((prev) => {
        const next = new Set(prev)
        next.add(jobCardKey)
        return next
      })
      setCompletedJobCardNumbers((prev) => {
        const next = new Set(prev)
        if (status === 'completed') next.add(jobCardKey)
        else next.delete(jobCardKey)
        return next
      })
      setHoldJobCardNumbers((prev) => {
        const next = new Set(prev)
        if (status === 'hold') next.add(jobCardKey)
        else next.delete(jobCardKey)
        return next
      })
      setInProcessJobCardNumbers((prev) => {
        const next = new Set(prev)
        if (status === 'work_inprocess') next.add(jobCardKey)
        else next.delete(jobCardKey)
        return next
      })
    }

    const channel = supabase
      .channel('service-advisor-technician-assignments')
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'technician_assignments',
        },
        (payload) => {
          applyAssignmentRealtimeChange(payload as {
            eventType: 'INSERT' | 'UPDATE' | 'DELETE'
            new: Record<string, unknown>
            old: Record<string, unknown>
          })
        },
      )
      .subscribe()

    assignmentRealtimeChannelRef.current = channel

    return () => {
      if (assignmentRealtimeChannelRef.current) {
        void supabase.removeChannel(assignmentRealtimeChannelRef.current)
        assignmentRealtimeChannelRef.current = null
      }
    }
  }, [])

  function patchDraft(id: number, patch: Partial<RowDraft>) {
    setDrafts((prev) => ({
      ...prev,
      [id]: {
        ...(prev[id] ?? EMPTY_DRAFT),
        ...patch,
      },
    }))
    setDirtyRowIds((prev) => new Set([...prev, id]))
  }

  function showToast(msg: string) {
    setToastMsg(msg)
    const timeout = setTimeout(() => setToastMsg(null), 2200)
    return () => clearTimeout(timeout)
  }

  async function saveRow(id: number) {
    const draft = drafts[id]
    if (!draft) return

    setError(null)

    const row = rows.find((r) => r.id === id)
    const effectiveServiceType = String(draft.service_type ?? row?.service_type ?? '').trim()
    const isBodyshopRow = isBodyshopServiceType(effectiveServiceType)
    const isNoActionRequiredRow = isNoEstimateInvoiceRequiredServiceType(effectiveServiceType)
    const jcNumber = String(draft.jc_number ?? row?.jc_number ?? '').trim().toUpperCase()
    const isCompleted = Boolean(jcNumber) && completedJobCardNumbers.has(jcNumber)
    const canSetInvoiceAmount = canCaptureInvoiceAmount({
      isCompleted,
      isBodyshop: isBodyshopRow,
      isNoActionRequired: isNoActionRequiredRow,
    })

    if (isBodyshopRow) {
      if (!jcNumber) {
        setError('JC Number is required for Accident entries.')
        return
      }
    }

    const updatePayload: Parameters<typeof updateServiceAdvisorEntry>[1] = {
      service_type: draft.service_type,
      jc_number: draft.jc_number,
      km_reading: parseKmInput(draft.km_reading),
      remark: draft.remark,
    }

    let invoiceAmountToSave: number | null | undefined
    if (canSetInvoiceAmount) {
      const parsedAmount = parseInvoiceAmountInput(draft.invoice_amount)
      if (!parsedAmount.ok) {
        setError(parsedAmount.error)
        return
      }
      invoiceAmountToSave = parsedAmount.value
      updatePayload.expected_invoice_amount = parsedAmount.value
    }

    setSavingId(id)

    const res = await updateServiceAdvisorEntry(id, updatePayload)

    setSavingId(null)

    if (res.error) {
      setError(res.error)
      return
    }

    if (isBodyshopRow && row) {
      const jcNumber = String(draft.jc_number ?? '').trim().toUpperCase()

      const byReceptionRes = await supabase
        .from('bodyshop_repair_cards')
        .select('id')
        .eq('reception_entry_id', row.id)
        .order('updated_at', { ascending: false })
        .order('created_at', { ascending: false })
        .limit(1)

      if (byReceptionRes.error) {
        setError(byReceptionRes.error.message)
        return
      }

      const existingCard = ((byReceptionRes.data ?? []) as Array<{ id: number }>)[0] ?? null

      const cardPayload = {
        job_card_no: jcNumber,
        reg_number: row.reg_number,
        customer_name: row.owner_name ?? null,
        customer_phone: row.owner_phone ?? null,
        reception_entry_id: row.id,
        branch: row.branch ?? null,
        sa_employee_code: row.sa_employee_code ?? null,
        sa_name: row.sa_display_name ?? row.sa_name ?? null,
      }

      if (existingCard?.id) {
        const { error: updateCardError } = await supabase
          .from('bodyshop_repair_cards')
          .update(cardPayload)
          .eq('id', existingCard.id)
        if (updateCardError) {
          setError(updateCardError.message)
          return
        }
      } else {
        const { error: insertCardError } = await supabase
          .from('bodyshop_repair_cards')
          .insert({
            ...cardPayload,
            overall_status: 'active',
            received_at: new Date().toISOString(),
          })
        if (insertCardError) {
          setError(insertCardError.message)
          return
        }
      }
    }

    // Cross-sync to post_feedback_bot_data so customer app receives live KM reading, SA name, and JC number
    if (row) {
      try {
        const syncReg = (row.reg_number || '').trim().toUpperCase().replace(/\s+/g, '')
        const kmVal = parseKmInput(draft.km_reading)
        if (syncReg) {
          const syncRow = {
            vehicle_registration_number: syncReg,
            customer_name: row.owner_name || null,
            mobile_number: row.owner_phone || null,
            rating: 5,
            feedback_text: JSON.stringify({
              km_reading: kmVal,
              jc_number: draft.jc_number?.trim().toUpperCase() || null,
              sa_name: cleanAdvisorPersonName(row.sa_display_name || row.sa_name) || null,
              service_type: draft.service_type?.trim() || null,
              remark: draft.remark?.trim() || null,
              expected_invoice_amount: canSetInvoiceAmount
                ? (invoiceAmountToSave ?? null)
                : (row.expected_invoice_amount ?? null),
              updated_at: new Date().toISOString(),
            }),
            service_type: draft.service_type?.trim() || 'Vehicle Service Intake',
            service_advisor_name: cleanAdvisorPersonName(row.sa_display_name || row.sa_name) || null,
            branch: row.branch || null,
            mode: 'service_advisor_sync_payload',
            complaint_date_time: new Date().toISOString(),
          }

          const { data: existRows } = await supabase
            .from('post_feedback_bot_data')
            .select('id')
            .eq('vehicle_registration_number', syncReg)
            .eq('mode', 'service_advisor_sync_payload')
            .limit(1)

          if (existRows && existRows.length > 0) {
            await supabase.from('post_feedback_bot_data').update(syncRow).eq('id', existRows[0].id)
          } else {
            await supabase.from('post_feedback_bot_data').insert([syncRow])
          }
        }
      } catch (syncErr) {
        console.warn('Sync SA update to post_feedback_bot_data failed:', syncErr)
      }
    }

    setDirtyRowIds((prev) => {
      const next = new Set(prev)
      next.delete(id)
      return next
    })
    const savedReg = rows.find((r) => r.id === id)?.reg_number || 'entry'
    showToast(`Saved ${savedReg}`)
    // Patch local state with the updated row instead of reloading the full list
    // (a full reload with period="All" runs an unbounded table scan and can hit
    // the Supabase statement_timeout — code 57014).
    const updatedRow = res.data as ReceptionEntryRow
    if (updatedRow) {
      setRows((prev) => prev.map((r) => (r.id === id ? updatedRow : r)))
      setDrafts((prev) => ({
        ...prev,
        [id]: draftFromRow(updatedRow),
      }))
    }
  }

  async function handleEstimateUpload(id: number, file: File) {
    const row = rows.find((item) => item.id === id)
    if (row && isNoEstimateInvoiceRequiredServiceType(row.service_type)) {
      showToast('No estimate upload required for Rusting service type')
      return
    }

    setUploadingId(id)
    setError(null)

    const res = await uploadServiceAdvisorEstimate(id, file)
    setUploadingId(null)

    if (res.error) {
      setError(res.error)
      return
    }

    // Clear the completed notification for this job card once estimate is uploaded
    const uploadedRow = rows.find(r => r.id === id)
    if (uploadedRow?.jc_number) {
      setCompletedJobCardNumbers((prev) => {
        const next = new Set(prev)
        next.delete((uploadedRow.jc_number ?? '').toUpperCase())
        return next
      })
    }

    showToast('Estimate uploaded')
    // Patch local row instead of full reload to avoid statement_timeout on unbounded scans.
    if (res.data) {
      const updatedRow = res.data as ReceptionEntryRow
      setRows((prev) => prev.map((r) => (r.id === id ? updatedRow : r)))
    }
  }

  async function handleGenerateComplaintLink(row: ReceptionEntryRow) {
    setGeneratingComplaintLink(row.id)
    setError(null)

    try {
      const result = await generateComplaintLink(BigInt(row.id))
      const baseUrl = window.location.origin
      const complaintUrl = `${baseUrl}/c/${result.token}`
      setComplaintLinkModal({ open: true, url: complaintUrl, regNumber: row.reg_number })
      showToast('Complaint link generated')
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to generate complaint link'
      setError(message)
      showToast(message)
    } finally {
      setGeneratingComplaintLink(null)
    }
  }

  function copyComplaintLinkToClipboard() {
    if (complaintLinkModal.url) {
      navigator.clipboard.writeText(complaintLinkModal.url)
        .then(() => showToast('Link copied to clipboard'))
        .catch(() => showToast('Failed to copy link'))
    }
  }

  return (
    <div>
      {/* Toast Notification */}
      {toastMsg && (
        <div className="sa-toast">
          <Icon name="checksm" size={16} strokeWidth={2.4} />
          {toastMsg}
        </div>
      )}

      {/* Complaint Link Modal */}
      {complaintLinkModal.open && complaintLinkModal.url && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          backgroundColor: 'rgba(0,0,0,0.5)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 9999,
        }}>
          <div style={{
            backgroundColor: 'white',
            borderRadius: '8px',
            padding: '24px',
            maxWidth: '500px',
            width: '90%',
            boxShadow: '0 10px 40px rgba(0,0,0,0.2)',
          }}>
            <h3 style={{ marginTop: 0, marginBottom: '12px' }}>Complaint Link for {complaintLinkModal.regNumber}</h3>
            <p style={{ marginBottom: '16px', color: '#666', fontSize: '14px' }}>
              Share this link with the customer to raise a complaint. They can open it directly in any browser without authentication.
            </p>
            <div style={{
              backgroundColor: '#f5f5f5',
              padding: '12px',
              borderRadius: '6px',
              marginBottom: '16px',
              wordBreak: 'break-all',
              fontFamily: 'monospace',
              fontSize: '13px',
              color: '#333',
            }}>
              {complaintLinkModal.url}
            </div>
            <div style={{
              display: 'flex',
              gap: '8px',
              justifyContent: 'flex-end',
            }}>
              <button
                type="button"
                onClick={() => setComplaintLinkModal({ open: false, url: null, regNumber: null })}
                style={{
                  padding: '8px 16px',
                  border: '1px solid #ddd',
                  backgroundColor: '#f5f5f5',
                  borderRadius: '4px',
                  cursor: 'pointer',
                  fontSize: '14px',
                }}
              >
                Close
              </button>
              <button
                type="button"
                onClick={copyComplaintLinkToClipboard}
                style={{
                  padding: '8px 16px',
                  backgroundColor: '#0066cc',
                  color: 'white',
                  border: 'none',
                  borderRadius: '4px',
                  cursor: 'pointer',
                  fontSize: '14px',
                  fontWeight: '500',
                }}
              >
                Copy Link
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── PAGE MODE TABS ──────────────────────────────────────────────────── */}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setPageMode('jobcards')}
          className={`rounded-lg px-4 py-2 text-sm font-semibold shadow-sm transition ${pageMode === 'jobcards' ? 'bg-blue-600 text-white' : 'border border-gray-300 bg-white text-gray-700 hover:bg-gray-50'}`}
        >
          Job Cards
        </button>
        <button
          type="button"
          onClick={() => setPageMode('parts')}
          className={`rounded-lg px-4 py-2 text-sm font-semibold shadow-sm transition ${pageMode === 'parts' ? 'bg-blue-600 text-white' : 'border border-gray-300 bg-white text-gray-700 hover:bg-gray-50'}`}
        >
          Parts Requirement
        </button>
        <button
          type="button"
          onClick={() => setCustomerRemarkModalOpen(true)}
          className="rounded-lg px-4 py-2 text-sm font-semibold shadow-sm transition border border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100 flex items-center gap-1.5"
          title="Open form to add or update customer remark / feedback by registration number"
        >
          <span>💬</span> Customer Remark
        </button>
        <button
          type="button"
          onClick={() => setCustomerPortalModalOpen(true)}
          className="rounded-lg px-4 py-2 text-sm font-semibold shadow-sm transition border border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 flex items-center gap-1.5"
          title="Open Customer App & Bodyshop Customer Service Portal"
        >
          <span>📱</span> Customer App
        </button>
      </div>

      {pageMode === 'parts' ? (
        <PartsRequirementSection isAdmin={isAdmin || isSuperAdmin} />
      ) : (
        <>
      {/* ── COMPACT FILTER TOOLBAR ─────────────────────────────────────────── */}
      <div className="cft">
        <div className="cft__brand">
          <span className="cft__icon">🔧</span>
          <span className="cft__title">Service Advisor</span>
          <span className="cft__count">{cardFilteredRows.length} JCs</span>
        </div>
        <div className="cft__sep" />

        <DateRangeFilter
          range={dateRange}
          onChange={setDateRange}
          label="Period:"
          includeAll
          allLookbackDays={RECEPTION_DEFAULT_LOOKBACK_DAYS}
        />
        <div className="cft__sep" />

        {showLocationFilter && (
          <>
            <span className="cft__label">Loc:</span>
            <select className="cft__sel" value={selectedBranch} onChange={e => setSelectedBranch(e.target.value)}>
              <option value="all">All ({effectiveLocationOptionTotal})</option>
              {effectiveAvailableBranches.map(branch => (
                <option key={branch} value={branch}>{branch}</option>
              ))}
            </select>
            <div className="cft__sep" />
          </>
        )}

        {showFuelTypeFilter && effectiveFuelTypeOptions.length > 0 && (
          <>
            <span className="cft__label">Portal:</span>
            <select className="cft__sel" value={selectedFuelType} onChange={e => setSelectedFuelType(e.target.value)}>
              <option value="all">All</option>
              {effectiveFuelTypeOptions.map(ft => (
                <option key={ft} value={ft}>{ft}</option>
              ))}
            </select>
          </>
        )}

        {showCategoryFilter && (
          <>
            <span className="cft__label">Dept:</span>
            <select className="cft__sel" value={selectedCategory} onChange={e => setSelectedCategory(e.target.value as typeof selectedCategory)}>
              <option value="all">All ({categoryCounts.all})</option>
              <option value="floor">Floor ({categoryCounts.floor})</option>
              <option value="bodyshop">Bodyshop ({categoryCounts.bodyshop})</option>
              <option value="others">Others ({categoryCounts.others})</option>
              <option value="null">Null ({categoryCounts.null})</option>
            </select>
          </>
        )}

        {showAdvisorFilter && (
          <>
            <span className="cft__label">Advisor:</span>
            <select className="cft__sel" value={selectedAdvisor} onChange={e => setSelectedAdvisor(e.target.value)}>
              <option value="all">All ({advisorOptionTotal})</option>
              {effectiveAdvisorOptions.map(a => (
                <option key={a.value} value={a.value}>{a.label} ({a.count})</option>
              ))}
            </select>
          </>
        )}

        <div className="cft__spacer" />

        {error && (
          <div className="alert alert--error" style={{ margin: 0, fontSize: '0.76rem', padding: '0.25rem 0.6rem' }}>
            {error}
          </div>
        )}
      </div>

      {/* ── METRIC SUMMARY ROW ──────────────────────────────────────────────── */}
      {hasBaseRows && (
        <div className="msr">
          {/* ── TODAY'S DATA TILES ─────────────────────────────────────────── */}
          <button type="button" onClick={() => setSelectedSummaryCard('today')} disabled={todayCount === 0}
            className={`msr__tile msr__tile--btn msr__tile--today ${selectedSummaryCard === 'today' ? 'msr__tile--active' : ''}`}>
            <div className="msr__n">{summaryLoading ? '…' : todayCount}</div>
            <div className="msr__l">🟢 Today</div>
          </button>
          <button type="button" onClick={() => setSelectedSummaryCard('today_pending')} disabled={todayPendingCount === 0}
            className={`msr__tile msr__tile--btn msr__tile--today-pending ${selectedSummaryCard === 'today_pending' ? 'msr__tile--active' : ''}`}>
            <div className="msr__n">{summaryLoading ? '…' : todayPendingCount}</div>
            <div className="msr__l">🟡 Today Pending</div>
          </button>
          <button type="button" onClick={() => setSelectedSummaryCard('old_hold_wip')} disabled={oldHoldWipCount === 0 && !oldHoldWipLoading}
            className={`msr__tile msr__tile--btn msr__tile--old-pending ${selectedSummaryCard === 'old_hold_wip' ? 'msr__tile--active' : ''}`}>
            <div className="msr__n">{oldHoldWipLoading ? '…' : oldHoldWipCount}</div>
            <div className="msr__l">🟠 Last 90 Days</div>
          </button>
          {/* ── EXISTING TILES ─────────────────────────────────────────────── */}
          <button type="button" onClick={() => setSelectedSummaryCard('all')} disabled={filteredTotalCount === 0 && rows.length === 0}
            className={`msr__tile msr__tile--btn ${selectedSummaryCard === 'all' ? 'msr__tile--active' : ''}`}>
            <div className="msr__n">{summaryLoading ? '…' : filteredTotalCount}</div>
            <div className="msr__l">{isAdmin ? 'Filtered' : 'Assigned'}</div>
          </button>
          <button type="button" onClick={() => setSelectedSummaryCard('sr_type_pending')} disabled={pendingServiceTypeCount === 0}
            className={`msr__tile msr__tile--btn msr__tile--warn ${selectedSummaryCard === 'sr_type_pending' ? 'msr__tile--active' : ''}`}>
            <div className="msr__n">{pendingServiceTypeCount}</div>
            <div className="msr__l">SR Type ⚠</div>
          </button>
          <button type="button" onClick={() => setSelectedSummaryCard('job_card_pending')} disabled={pendingJobCardCount === 0}
            className={`msr__tile msr__tile--btn msr__tile--warn ${selectedSummaryCard === 'job_card_pending' ? 'msr__tile--active' : ''}`}>
            <div className="msr__n">{pendingJobCardCount}</div>
            <div className="msr__l">JC Pending ⚠</div>
          </button>
          <button type="button" onClick={() => setSelectedSummaryCard('estimate_pending')} disabled={pendingEstimateCount === 0}
            className={`msr__tile msr__tile--btn msr__tile--warn ${selectedSummaryCard === 'estimate_pending' ? 'msr__tile--active' : ''}`}>
            <div className="msr__n">{pendingEstimateCount}</div>
            <div className="msr__l">Estimate ⚠</div>
          </button>
          <button type="button" onClick={() => setSelectedSummaryCard('invoice_pending')} disabled={pendingInvoiceCount === 0}
            className={`msr__tile msr__tile--btn msr__tile--warn ${selectedSummaryCard === 'invoice_pending' ? 'msr__tile--active' : ''}`}>
            <div className="msr__n">{pendingInvoiceCount}</div>
            <div className="msr__l">Invoice ⚠</div>
          </button>
          <button type="button" onClick={() => setSelectedSummaryCard('no_technician')} disabled={noTechnicianCount === 0}
            className={`msr__tile msr__tile--btn msr__tile--warn ${selectedSummaryCard === 'no_technician' ? 'msr__tile--active' : ''}`}>
            <div className="msr__n">{noTechnicianCount}</div>
            <div className="msr__l">No Tech ⚠</div>
          </button>
          <button type="button" onClick={() => setSelectedSummaryCard('floor_hold')} disabled={holdCount === 0}
            className={`msr__tile msr__tile--btn msr__tile--hold ${selectedSummaryCard === 'floor_hold' ? 'msr__tile--active' : ''}`}>
            <div className="msr__n">{holdCount}</div>
            <div className="msr__l">Hold</div>
          </button>
          <button type="button" onClick={() => setSelectedSummaryCard('in_process')} disabled={inProcessCount === 0}
            className={`msr__tile msr__tile--btn ${selectedSummaryCard === 'in_process' ? 'msr__tile--active' : ''}`}>
            <div className="msr__n">{inProcessCount}</div>
            <div className="msr__l">In-Process</div>
          </button>
          <button type="button" onClick={() => setSelectedSummaryCard('completed')} disabled={completedCount === 0}
            className={`msr__tile msr__tile--btn msr__tile--ok ${selectedSummaryCard === 'completed' ? 'msr__tile--active' : ''}`}>
            <div className="msr__n">{completedCount}</div>
            <div className="msr__l">Completed</div>
          </button>
          {advisorBranch && (
            <div className="msr__tile msr__tile--info">
              <div className="msr__n" style={{ fontSize: '0.85rem' }}>{advisorBranch}</div>
              <div className="msr__l">Branch</div>
            </div>
          )}
        </div>
      )}

      {/* ── URGENCY LEGEND ─────────────────────────────────────────────────── */}
      {hasBaseRows && (
        <div className="urgency-legend">
          <span className="urgency-legend__item"><span className="urgency-legend__dot urgency-legend__dot--today"></span>🟢 Today's vehicles</span>
          <span className="urgency-legend__item"><span className="urgency-legend__dot urgency-legend__dot--hold"></span>🟠 Old Hold vehicles</span>
          <span className="urgency-legend__item"><span className="urgency-legend__dot urgency-legend__dot--wip"></span>🔵 Old WIP vehicles</span>
          <span className="urgency-legend__item"><span className="urgency-legend__dot urgency-legend__dot--other"></span>🔴 Old vehicles needing attention</span>
          <span style={{ marginLeft: 'auto', fontSize: '0.7rem', color: '#94a3b8' }}>
            Today: {getTodayISTDate()}
          </span>
        </div>
      )}

      {/* Assigned Entries Card */}
      <div className="card">
        <div className="card__head">
          <div>
            <h3>
              Assigned entries <span className="subcount">({cardFilteredRows.length})</span>
            </h3>
            <div className="sub">
              {isAdmin ? 'Showing all intakes from filtered branch · edits save per row' : 'Each row is one intake assigned to you · edits save per row'}
            </div>
          </div>
          <div className="card__head-flex">
            <button
              type="button"
              className="btn btn--soft"
              onClick={() => void handleExportExcel()}
              disabled={exporting || loading || (filteredTotalCount === 0 && rows.length === 0)}
              title="Export filtered records to Excel"
            >
              {exporting ? 'Exporting…' : 'Export Excel'}
            </button>
            <span className="inp-wrap inp-wrap-lg">
              <span className="icon-l">
                <Icon name="search" size={16} />
              </span>
              <input
                className="inp inp-lg"
                placeholder="Search reg / model / JC / owner"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </span>
          </div>
        </div>

        <div className="card__body card__body--table-tight">
          {loading ? (
            <div className="empty-state">Loading assigned rows...</div>
          ) : !hasRows ? (
            <div className="empty-state">
              {search.trim()
                ? 'No rows match your search.'
                : selectedSummaryCard !== 'all'
                ? 'No loaded rows match the selected summary card. Try Load more entries or select All.'
                : isAdmin
                  ? 'No rows found for the selected branch/advisor filters.'
                  : 'No rows are assigned to your advisor account.'}
            </div>
          ) : (
            <>
            <div className="tbl-wrap scroll tbl-wrap--pane">
              <table className="tbl sa-tbl">
                <thead>
                  <tr>
                    <th>Created</th>
                    <th>Reg No</th>
                    <th>KM Reading</th>
                    <th>Customer Problems</th>
                    <th>Model</th>
                    <th>Service Type</th>
                    <th>JC Number</th>
                    <th>Owner</th>
                    <th>Remark</th>
                    <th>Estimate</th>
                    <th>Invoice Amount (₹)</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {cardFilteredRows.map((row) => {
                    const draft = drafts[row.id] ?? EMPTY_DRAFT
                    const draftServiceType = String(draft.service_type ?? '')
                    const normalizedDraftServiceType = draftServiceType.trim().toLowerCase()
                    const effectiveServiceType = String(draft.service_type || row.service_type || '')
                    const isBodyshopRow = isBodyshopServiceType(effectiveServiceType)
                    const isNoActionRequiredRow = isNoEstimateInvoiceRequiredServiceType(effectiveServiceType)
                    const isDirty = dirtyRowIds.has(row.id)
                    const hasJcNumber = Boolean(String(draft.jc_number ?? '').trim())
                    const isBodyshopPending = isBodyshopRow && !hasJcNumber
                    const isCompleted = completedJobCardNumbers.has((row.jc_number ?? '').toUpperCase())
                    const isHoldRow = holdJobCardNumbers.has((row.jc_number ?? '').toUpperCase())
                    const isInProcessRow = inProcessJobCardNumbers.has((row.jc_number ?? '').toUpperCase())
                    const rowUrgency = classifyRowUrgency(row, isCompleted, isHoldRow, isInProcessRow)
                    const urgencyClass = `row--${rowUrgency}`
                    const isToday = isEntryToday(row.created_at)
                    const isOld = isEntryOlderThanToday(row.created_at)

                    return (
                      <tr key={row.id} className={`${isCompleted ? 'row--completed' : ''} ${urgencyClass}`}>
                        <td className="td-muted-nowrap">
                          {formatDate(row.created_at)}
                          {isToday && <span className="today-dot" title="Today's entry">🟢</span>}
                          {isOld && !isCompleted && <span className="old-dot" title="Old pending entry">🟠</span>}
                        </td>
                        <td className="mono strong">
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                            {row.reg_number}
                            {row.is_revisit && <RevisitBadge />}
                            {row.has_updation_available && <UpdationAvailableBadge />}
                            {(() => {
                              const regKey = String(row.reg_number || '').trim().toUpperCase().replace(/[\s-]/g, '')
                              const oem = oemComplaintMap[regKey]
                              if (!oem?.total_count) return null
                              return (
                                <button
                                  type="button"
                                  title={formatOemComplaintSubtitle({
                                    total_count: oem.total_count,
                                    open_count: oem.open_count,
                                    service_request_count: oem.service_request_count,
                                    pre_or_dissat_count: oem.pre_or_dissat_count,
                                  })}
                                  onClick={() => setOemComplaintModal({
                                    regNumber: row.reg_number,
                                    context: oemSummaryToContext(oem),
                                  })}
                                  style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer' }}
                                >
                                  <OemComplaintIndicatorBadge
                                    tier={oem.indicator_tier ?? 1}
                                    totalCount={oem.total_count}
                                  />
                                </button>
                              )
                            })()}
                          </div>
                        </td>
                        <td>
                          <input
                            value={draft.km_reading}
                            onChange={(event) => patchDraft(row.id, { km_reading: event.target.value.replace(/[^0-9]/g, '') })}
                            onBlur={() => {
                              if (draft.km_reading && draft.km_reading !== String(row.km_reading ?? '')) {
                                void saveRow(row.id)
                              }
                            }}
                            inputMode="numeric"
                            placeholder="KM"
                            className="inp mono"
                          />
                        </td>
                        <td className="td-problems">
                          {(() => {
                            const regKey = String(row.reg_number || '').trim().toUpperCase().replace(/[\s-]/g, '')
                            const problemInfo = customerProblemsMap[regKey]
                            const estimateInfo = customerEstimatesMap[regKey]
                            const hasProblems = Boolean(problemInfo && problemInfo.issues.length > 0)
                            const hasEstimate = Boolean(estimateInfo && estimateInfo.status)

                            if (!hasProblems && !hasEstimate) {
                              return <span className="problem-empty-dash">—</span>
                            }

                            return (
                              <div
                                className={`problem-card-compact ${estimateInfo?.status === 'Approved' ? 'problem-card--approved' : estimateInfo?.status === 'Rejected' ? 'problem-card--rejected' : ''}`}
                                onClick={() => {
                                  setSelectedPortalRegNumber(row.reg_number)
                                  setCustomerPortalModalOpen(true)
                                }}
                                title="Click to view Customer Portal details & estimate actions"
                              >
                                {/* Estimate Approval / Rejection Live Badge */}
                                {hasEstimate && (
                                  <div
                                    className={`estimate-approval-tag estimate-approval-tag--${estimateInfo!.status.toLowerCase()}`}
                                  >
                                    {estimateInfo!.status === 'Approved' ? (
                                      <div className="approval-tag-content">
                                        <span className="approval-icon">✅</span>
                                        <span className="approval-title">Estimate Approved</span>
                                        {estimateInfo!.amount ? (
                                          <span className="approval-amt">₹{estimateInfo!.amount.toLocaleString('en-IN')}</span>
                                        ) : null}
                                      </div>
                                    ) : estimateInfo!.status === 'Rejected' ? (
                                      <div className="approval-tag-content flex-col">
                                        <div className="flex-row items-center gap-1">
                                          <span className="approval-icon">❌</span>
                                          <span className="approval-title">Estimate Rejected</span>
                                        </div>
                                        {estimateInfo!.rejectionReason && (
                                          <div className="rejection-reason-sub">
                                            "{estimateInfo!.rejectionReason}"
                                          </div>
                                        )}
                                      </div>
                                    ) : estimateInfo!.status === 'Sent' || estimateInfo!.status === 'Supplementary_Pending' ? (
                                      <div className="approval-tag-content">
                                        <span className="approval-icon">⏳</span>
                                        <span className="approval-title">Estimate Sent (Pending)</span>
                                        {estimateInfo!.amount ? (
                                          <span className="approval-amt">₹{estimateInfo!.amount.toLocaleString('en-IN')}</span>
                                        ) : null}
                                      </div>
                                    ) : (
                                      <div className="approval-tag-content">
                                        <span className="approval-title">Estimate: {estimateInfo!.status}</span>
                                      </div>
                                    )}
                                  </div>
                                )}

                                {/* Customer Problems / Complaints */}
                                {hasProblems && (
                                  <>
                                    <div className="problem-badge-pill">
                                      <span>🚨</span>
                                      <span>{problemInfo!.count} {problemInfo!.count === 1 ? 'Problem' : 'Problems'}</span>
                                      {problemInfo!.kmReading && (
                                        <span className="km-pill">{problemInfo!.kmReading} KM</span>
                                      )}
                                    </div>
                                    <div className="problem-list-preview">
                                      {problemInfo!.issues.slice(0, 3).map((issue, idx) => (
                                        <div key={idx} className="problem-item-row">
                                          <span className="num">{idx + 1}.</span>
                                          <span>{issue}</span>
                                        </div>
                                      ))}
                                      {problemInfo!.issues.length > 3 && (
                                        <span style={{ fontSize: 11, color: '#e11d48', fontWeight: 600 }}>
                                          +{problemInfo!.issues.length - 3} more problem(s)...
                                        </span>
                                      )}
                                    </div>
                                  </>
                                )}
                              </div>
                            )
                          })()}
                        </td>
                        <td>{row.model || '-'}</td>
                        <td>
                          <select
                            value={draftServiceType}
                            onChange={(event) => patchDraft(row.id, { service_type: event.target.value })}
                            className="sel sel--service-type"
                          >
                            <option value="">Select service type</option>
                            {serviceTypeOptions.map((option) => (
                              <option key={option} value={option}>{option}</option>
                            ))}
                            {!serviceTypeOptions.some((option) => option.toLowerCase() === normalizedDraftServiceType) && normalizedDraftServiceType && (
                              <option value={draftServiceType}>{draftServiceType}</option>
                            )}
                          </select>
                        </td>
                        <td>
                          {(() => {
                            const jcValue = String(draft.jc_number ?? '')
                            const jcSize = Math.max(20, Math.min(34, jcValue.length || 20))
                            return (
                          <input
                            value={draft.jc_number}
                            onChange={(event) =>
                              patchDraft(row.id, { jc_number: event.target.value.toUpperCase() })
                            }
                            maxLength={25}
                            placeholder="JC number"
                            size={jcSize}
                            className="inp mono inp--jc"
                          />
                            )
                          })()}
                        </td>
                        <td className="td-owner">
                          <div className="strong owner-name">{row.owner_name || '-'}</div>
                          <div className="mono owner-phone">{row.owner_phone || '-'}</div>
                        </td>
                        <td>
                          <textarea
                            value={draft.remark}
                            onChange={(event) => patchDraft(row.id, { remark: event.target.value })}
                            placeholder="Add remark…"
                            rows={1}
                            className="inp inp--remark"
                          />
                        </td>
                        <td className="td-estimate">
                          {isBodyshopRow ? (
                            <span className="td-muted-nowrap">Managed in Bodyshop Repair</span>
                          ) : isNoActionRequiredRow ? (
                            <span className="td-muted-nowrap">Not required</span>
                          ) : (
                            <div className="estimate-col">
                              <button
                                type="button"
                                onClick={() => {
                                  if (!effectiveServiceType.trim()) {
                                    showToast('Select service type before creating an estimate')
                                    return
                                  }
                                  setEstimateModalRow(row)
                                  setEstimateModalServiceType(effectiveServiceType)
                                }}
                                className="tbtn tbtn--accent"
                              >
                                {savedEstimateIds.has(row.id) ? 'Edit Estimate' : 'Create Estimate'}
                              </button>
                              {savedEstimateIds.has(row.id) && (
                                <button
                                  type="button"
                                  className="tbtn tbtn--compact"
                                  onClick={() => {
                                    void (async () => {
                                      try {
                                        const existing = await fetchServiceAdvisorEstimate(row.id)
                                        if (!existing) {
                                          showToast('Save the estimate before printing')
                                          return
                                        }
                                        openServiceAdvisorEstimatePrint({
                                          row,
                                          model: existing.model,
                                          fuel: String(existing.fuel),
                                          make: String(existing.make),
                                          serviceType: existing.service_type || effectiveServiceType,
                                          items: existing.items ?? [],
                                          partsTotal: existing.parts_total,
                                          labourTotal: existing.labour_total,
                                          grandTotal: existing.grand_total,
                                        })
                                      } catch (err) {
                                        showToast(err instanceof Error ? err.message : 'Failed to print estimate')
                                      }
                                    })()
                                  }}
                                >
                                  Print
                                </button>
                              )}
                              {row.estimate_storage_path ? (
                                <>
                                  <span className="estimate-status">
                                    <Icon name="checksm" size={13} strokeWidth={2.4} />
                                    {row.estimate_file_name || 'Estimate uploaded'}
                                  </span>
                                  <div className="estimate-actions">
                                    {row.estimate_drive_url && (
                                      <a
                                        href={row.estimate_drive_url}
                                        target="_blank"
                                        rel="noreferrer"
                                        className="linkbtn linkbtn--sm"
                                      >
                                        View estimate
                                      </a>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => fileInputRefs.current[row.id]?.click()}
                                      disabled={uploadingId === row.id}
                                      className="tbtn tbtn--compact"
                                    >
                                      Replace
                                    </button>
                                  </div>
                                </>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => fileInputRefs.current[row.id]?.click()}
                                  disabled={uploadingId === row.id}
                                  className="tbtn tbtn--accent"
                                >
                                  <Icon name="upload" size={13} strokeWidth={2} />
                                  {uploadingId === row.id ? 'Uploading...' : 'Upload'}
                                </button>
                              )}
                              <input
                                ref={(el) => {
                                  fileInputRefs.current[row.id] = el
                                }}
                                type="file"
                                className="hidden"
                                onChange={(event) => {
                                  const file = event.target.files?.[0]
                                  if (!file) return
                                  void handleEstimateUpload(row.id, file)
                                  event.target.value = ''
                                }}
                              />
                            </div>
                          )}
                        </td>
                        <td className="td-invoice-amount">
                          {isBodyshopRow ? (
                            <span className="td-muted-nowrap">Not applicable</span>
                          ) : isNoActionRequiredRow ? (
                            <span className="td-muted-nowrap">Not required</span>
                          ) : (
                            <input
                              type="number"
                              value={draft.invoice_amount}
                              onChange={(event) =>
                                patchDraft(row.id, { invoice_amount: sanitizeInvoiceAmountInput(event.target.value) })
                              }
                              inputMode="decimal"
                              min="0"
                              step="0.01"
                              placeholder="0.00"
                              className="inp mono inp--invoice-amount"
                              aria-label="Invoice Amount (₹)"
                              disabled={!isCompleted}
                              title={!isCompleted ? 'Work status must be completed in Floor Incharge first' : undefined}
                            />
                          )}
                        </td>
                        <td className="td-save">
                          <div className="tactions tactions--stack">
                            <button
                              type="button"
                              onClick={() => void saveRow(row.id)}
                              disabled={savingId === row.id || (!isDirty && !isBodyshopPending)}
                              className={[
                                'btn btn--primary btn--sm',
                                !isDirty && !isBodyshopPending && savingId !== row.id ? 'btn--dim' : '',
                              ].join(' ').trim()}
                            >
                              {savingId === row.id ? 'Saving...' : isDirty ? 'Save' : isBodyshopPending ? 'Pending' : 'Saved'}
                            </button>
                            {isCompleted && <button
                              type="button"
                              onClick={() => void handleGenerateComplaintLink(row)}
                              disabled={generatingComplaintLink === row.id}
                              className="tbtn tbtn--compact"
                              title="Generate complaint link for customer"
                            >
                              <Icon name="complaints" size={13} strokeWidth={2} />
                              {generatingComplaintLink === row.id ? 'Generating...' : 'Complaint'}
                            </button>}
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            {(hasMoreRows || loadingMore) && (
              <div style={{ display: 'flex', justifyContent: 'center', padding: '1rem' }}>
                <button
                  type="button"
                  className="btn btn--secondary"
                  disabled={loadingMore || !hasMoreRows}
                  onClick={() => void loadMoreRows()}
                >
                  {loadingMore ? 'Loading more…' : 'Load more entries'}
                </button>
              </div>
            )}
            </>
          )}
        </div>
      </div>
        </>
      )}

      <CustomerRemarkModal
        isOpen={customerRemarkModalOpen}
        onClose={() => setCustomerRemarkModalOpen(false)}
        rows={allVisibleRows}
        onSaveSuccess={handleRemarkSaved}
        showToast={showToast}
      />

      <CustomerPortalAdminModal
        isOpen={customerPortalModalOpen}
        onClose={() => {
          setCustomerPortalModalOpen(false)
          setSelectedPortalRegNumber(undefined)
        }}
        isAdmin={true}
        initialRegNumber={selectedPortalRegNumber}
      />

      <ServiceAdvisorEstimateModal
        isOpen={Boolean(estimateModalRow)}
        onClose={() => {
          setEstimateModalRow(null)
          setEstimateModalServiceType('')
        }}
        row={estimateModalRow}
        serviceType={estimateModalServiceType}
        onSaved={(id) => {
          setSavedEstimateIds((prev) => new Set([...prev, id]))
          showToast('Estimate saved')
        }}
      />

      <OemComplaintHistoryModal
        open={Boolean(oemComplaintModal)}
        regNumber={oemComplaintModal?.regNumber ?? ''}
        context={oemComplaintModal?.context ?? null}
        onClose={() => setOemComplaintModal(null)}
      />
    </div>
  )
}
