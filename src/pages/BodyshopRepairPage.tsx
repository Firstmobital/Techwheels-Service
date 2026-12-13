import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import * as XLSX from 'xlsx'
import { createPortal } from 'react-dom'
import { Link, useSearchParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { getDealerContext, getDealerScopeContext } from '../lib/api'
import {
  getReceptionEntryById,
  getReceptionEntriesByIds,
  listAccidentReceptionEntriesByDateRange,
} from '../lib/api/reception'
import { AUTODOC_BUCKET } from '../lib/autodocStorage'
import { isBodyshopDepartment } from '../lib/department'
import {
  isBodyshopFloorInchargeRole,
  isBodyshopManagerRole,
  isBodyshopSaRole,
  isBodyshopSsaRole,
  isBodyshopSurveyRole,
  normalizeAccessToken,
} from '../lib/businessRoles'
import DateRangeFilter, { currentMonthRange, type DateRange } from '../components/DateRangeFilter'
import { fetchVehicleFromRcLookup } from '../lib/api/rcLookup'
import {
  listRepairCards, searchRepairCards, createRepairCard, updateRepairCard, getRepairCard, advanceStage, cancelRepairCard,
  adminWaivePreBillingStages,
  adminRestoreCancelledRepair,
  getGroupForStage, STAGE_LABELS, STAGE_GROUPS,
  cardMatchesRepairLookup, cardInReceivedDateRange,
  REPAIR_LOOKUP_MIN_CHARS, REPAIR_LOOKUP_DEBOUNCE_MS,
  type RepairCard, type CustomerType,
} from '../lib/api/bodyshopRepair'
import { bodyshopFloorAgeSummary, isBodyshopFloorAssigned } from '../lib/bodyshopFloorAge'
import { activeStageStandingLine } from '../lib/bodyshopCurrentStageAge'
import {
  buildTrackerStatusReportRows,
  fetchActiveAssignmentsForReport,
  summarizeTrackerStatusReportByStage,
  trackerStatusReportStageSummaryToAoA,
  trackerStatusReportToAoA,
  type TrackerStatusReportRow,
} from '../lib/bodyshopTrackerStatusReport'
import { formatBodyshopDocumentUploadSource } from '../lib/bodyshopDocumentUploadSource'
import {
  buildTwoSidedMergedPrintHtml,
  type TwoSidedPrintSide,
} from '../lib/print/twoSidedMergedPrintHtml'
import { listBodyshopSurveyors, type BodyshopSurveyor } from '../lib/api/settings'
import { BodyshopSettlementPanel } from '../components/BodyshopSettlementPanel'
import { BodyshopStageHistory } from '../components/BodyshopStageHistory'
import BodyshopDashboardFieldsPanel from '../components/BodyshopDashboardFieldsPanel'
import {
  isBillingQueueActive,
  hasBillingAmountOnCard,
  isBillingRecordedForWaiver,
  isBillingStage15DoneForQueues,
  isBillingStage16Done,
  isPreBillingStagesWaived,
  resolveBodyshopCardDisplayStage,
} from '../lib/bodyshopBillingStage'
import {
  promisedDeliveryOk,
  promisedDeliveryRequired,
  resolveOperationalStage,
} from '../lib/bodyshopOperationalStage'
import {
  isCustomerRemainingPending,
  isInsuranceDuePending,
  isStage17PaymentActive,
  isStage17PaymentDone,
  settlementStatusLabel,
} from '../lib/api/bodyshopSettlement'
import {
  TRACKER_GAP_ACTIONABLE,
  TRACKER_GAP_LABELS,
  countTrackerGapsByChip,
  isTrackerInvoiceGap,
  bootstrapVisitFromDmsGap,
  buildAccidentIntakeReceptionUrl,
  listTrackerGaps,
  TRACKER_GAP_CHIP_LABELS,
  trackerGapMatchesChip,
  type TrackerGapChip,
  type TrackerGapRow,
} from '../lib/api/bodyshopDmsMissing'
import {
  listClaimIntimationMismatches,
  type ClaimIntimationMismatchRow,
} from '../lib/api/bodyshopClaimIntimationImport'
import { listReceptionEmployees, lookupVehicleByRegNumber, type ReceptionEmployeeOption } from '../lib/api/reception'
import { filterAccidentBodyshopAdvisors, formatDmsAdvisorHint, matchModelFromDmsHint, portalToFuel } from '../lib/bodyshopDmsPrefill'
import { getModelNames } from '../lib/api/settings'
import {
  listActiveInsuranceCompanies,
  loadBodyshopInsurerIdentityMap,
  resolveInsuranceDisplayName,
  type InsuranceCompanyOption,
} from '../lib/bodyshopInsurerIdentity'
import { getBodyshopIntegritySummary, type IntegritySummaryRow } from '../lib/api/bodyshopIntegrity'
import {
  isBodyshopSurveyManagerVerified,
  isBodyshopSurveyManagerVerifyPending,
  surveyManagerVerifyChecklist,
  surveyManagerVerifyCheckItems,
} from '../lib/bodyshopSurveyManagerVerify'
import { getCachedSession, getCachedUserResponse } from '../lib/session'

// ── helpers ───────────────────────────────────────────────────────────────────
const CLAIM_MISMATCH_ISSUE_LABELS: Record<string, string> = {
  values_differ: 'Card ≠ import',
  missing_on_card: 'No claim on card',
}

const CLAIM_MISMATCH_RECON_LABELS: Record<string, string> = {
  both_in_recon: 'Both in mail',
  import_only: 'Import in mail',
  card_only: 'Card in mail',
  no_recon: 'No mail signal',
}

function fmt(v: string | null | undefined) {
  if (!v) return '—'
  return new Date(v).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
}

function formatStageRangeLabel(stages: number[]): string {
  const sorted = Array.from(new Set(stages)).sort((a, b) => a - b)
  if (sorted.length === 0) return ''

  const chunks: string[] = []
  let start = sorted[0]
  let prev = sorted[0]

  for (let i = 1; i < sorted.length; i += 1) {
    const stage = sorted[i]
    if (stage === prev + 1) {
      prev = stage
      continue
    }
    chunks.push(start === prev ? `${start}` : `${start}-${prev}`)
    start = stage
    prev = stage
  }

  chunks.push(start === prev ? `${start}` : `${start}-${prev}`)
  return chunks.join(' & ')
}
function inr(v: number | null | undefined) {
  if (v == null) return '—'
  return '₹' + v.toLocaleString('en-IN')
}
const CT_LABELS: Record<string, string> = { individual: 'Individual', firm: 'Firm', foc: 'FOC', cash: 'Cash' }

function isValidCustomerType(value: string | null | undefined): boolean {
  const normalized = String(value ?? '').trim().toLowerCase()
  return normalized === 'individual' || normalized === 'firm' || normalized === 'foc' || normalized === 'cash'
}

function sanitizeFileNamePart(raw: string): string {
  const cleaned = String(raw ?? '')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
  return cleaned || 'upload'
}

async function withTimeout<T>(promise: PromiseLike<T>, timeoutMs: number, label: string): Promise<T> {
  return await new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${timeoutMs}ms`))
    }, timeoutMs)

    promise
      .then((value) => {
        clearTimeout(timer)
        resolve(value)
      }, (error) => {
        clearTimeout(timer)
        reject(error)
      })
  })
}

function parseJwtClaims(token: string | null | undefined): Record<string, unknown> | null {
  if (!token) return null
  const parts = token.split('.')
  if (parts.length < 2) return null

  const payload = parts[1]
  const normalized = payload.replace(/-/g, '+').replace(/_/g, '/')
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=')

  try {
    const decoded = atob(padded)
    const parsed = JSON.parse(decoded) as Record<string, unknown>
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

function normalizeRegForLookup(value: string | null | undefined): string {
  return String(value ?? '').replace(/\s+/g, '').trim().toUpperCase()
}

function parseInsuranceDateForInput(value: unknown): string | null {
  const raw = String(value ?? '').trim()
  if (!raw) return null

  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw

  const dmy = raw.match(/^(\d{2})[/-](\d{2})[/-](\d{4})$/)
  if (dmy) {
    const [, dd, mm, yyyy] = dmy
    return `${yyyy}-${mm}-${dd}`
  }

  const ymd = raw.match(/^(\d{4})[/-](\d{2})[/-](\d{2})$/)
  if (ymd) {
    const [, yyyy, mm, dd] = ymd
    return `${yyyy}-${mm}-${dd}`
  }

  const parsed = new Date(raw)
  if (Number.isNaN(parsed.getTime())) return null
  return parsed.toISOString().slice(0, 10)
}

function extractInsurancePatchFromSource(source: unknown): Pick<RepairCard, 'insurance_policy_no' | 'insurance_company' | 'insurance_valid_date'> {
  const row = (source && typeof source === 'object' && !Array.isArray(source))
    ? source as Record<string, unknown>
    : {}

  const policy = String(row.api_rc_vehicle_insurance_policy_number ?? '').trim() || null
  const company = String(row.api_rc_vehicle_insurance_company_name ?? '').trim() || null
  const validDate = parseInsuranceDateForInput(row.api_rc_vehicle_insurance_upto)

  return {
    insurance_policy_no: policy,
    insurance_company: company,
    insurance_valid_date: validDate,
  }
}

type RtoInsuranceCacheRow = {
  registration_no: string | null
  cached_at: string | null
  api_rc_vehicle_insurance_policy_number: string | null
  api_rc_vehicle_insurance_company_name: string | null
  api_rc_vehicle_insurance_upto: string | null
}

function insurancePatchHasData(
  patch: Pick<RepairCard, 'insurance_policy_no' | 'insurance_company' | 'insurance_valid_date'>,
): boolean {
  return Boolean(patch.insurance_policy_no || patch.insurance_company || patch.insurance_valid_date)
}

function rtoInsuranceRowFromSource(
  regNo: string,
  source: unknown,
  cachedAt: string | null = null,
): RtoInsuranceCacheRow | null {
  const patch = extractInsurancePatchFromSource(source)
  if (!insurancePatchHasData(patch)) return null

  const row = (source && typeof source === 'object' && !Array.isArray(source))
    ? source as Record<string, unknown>
    : {}

  return {
    registration_no: regNo,
    cached_at: cachedAt,
    api_rc_vehicle_insurance_policy_number: patch.insurance_policy_no,
    api_rc_vehicle_insurance_company_name: patch.insurance_company,
    api_rc_vehicle_insurance_upto: String(row.api_rc_vehicle_insurance_upto ?? patch.insurance_valid_date ?? '').trim() || null,
  }
}

const INSURANCE_TYPE_OPTIONS = ['TMI', 'Non-TMI'] as const

/** ISO timestamp → value for <input type="datetime-local"> in IST. */
function isoToIstLocalInput(iso: string | null | undefined): string {
  const t = Date.parse(String(iso ?? ''))
  if (!Number.isFinite(t)) return ''
  return new Date(t + 330 * 60_000).toISOString().slice(0, 16)
}

/** <input type="datetime-local"> value (IST) → ISO timestamp. */
function istLocalInputToIso(v: string): string | null {
  const s = v.trim()
  if (!s) return null
  const t = Date.parse(`${s.length === 16 ? `${s}:00` : s}+05:30`)
  return Number.isFinite(t) ? new Date(t).toISOString() : null
}

/** Set true to allow Employee Master role BODYSHOP_MANAGER on the Verify tab (in addition to Admin). */
const BODYSHOP_SURVEY_VERIFY_ALLOW_MANAGER_ROLE = false
function getIntakeMilestones(card: RepairCard, intakePhotoCount: number, hasKmReading: boolean) {
  const stage1Done = isValidCustomerType(card.customer_type) && hasKmReading && promisedDeliveryOk(card)
  const stage2Done = intakePhotoCount > 0
  const jc = String(card.job_card_no ?? '').trim().toUpperCase()
  const reg = String(card.reg_number ?? '').trim().toUpperCase()
  const stage3Done = Boolean(jc) && (!reg || jc !== reg)
  const stage4Done = Boolean(card.customer_group_wa_sent_at)
    || card.current_stage > 4
    || (stage1Done && stage2Done && stage3Done)

  const activeStage = !stage1Done ? 1 : !stage2Done ? 2 : !stage3Done ? 3 : !stage4Done ? 4 : 5
  return { stage1Done, stage2Done, stage3Done, stage4Done, activeStage }
}

function isQcPassed(card: Pick<RepairCard, 'qc_status'>): boolean {
  return String(card.qc_status ?? '').trim().toLowerCase() === 'pass'
}

function isRiCompleted(card: Pick<RepairCard, 'reinspection_status'>): boolean {
  return String(card.reinspection_status ?? '').trim().toLowerCase() === 'completed'
}

/**
 * Align displayed/current stage with Floor QC → RI flow:
 * - QC not Pass → cannot show past Quality Check (13)
 * - QC Pass and RI not Completed → always show Re-Inspection (14)
 * - RI Completed → allow Billing+ as stored
 */
function clampStageUntilRiComplete(
  card: Pick<RepairCard, 'qc_status' | 'reinspection_status' | 'pre_billing_stages_waived_at'>,
  stage: number,
): number {
  if (!Number.isFinite(stage) || stage < 1) return 1
  // Admin pre-billing waiver: pointer and billing data are authoritative; do not pull back to QC/RI.
  if (isPreBillingStagesWaived(card)) return stage
  if (isQcPassed(card) && !isRiCompleted(card)) return 14
  if (!isQcPassed(card) && stage > 13) return 13
  return stage
}

function isStageConcurrentActive(stage: number, effectiveCurrentStage: number, floorWorkStarted: boolean) {
  if (stage === effectiveCurrentStage) return true
  return effectiveCurrentStage === 10 && floorWorkStarted && stage === 11
}

function getCurrentStageDisplay(effectiveCurrentStage: number, floorWorkStarted: boolean, additionalApprovalPending = false) {
  if (effectiveCurrentStage === 10 && floorWorkStarted && additionalApprovalPending) {
    return 'Stage 10 + 11 + 12 - Assign Floor + Floor Assignment + Additional Approval'
  }
  if (effectiveCurrentStage === 10 && floorWorkStarted) {
    return 'Stage 10 + 11 - Assign Floor + Floor Assignment'
  }
  return `Stage ${effectiveCurrentStage} - ${STAGE_LABELS[effectiveCurrentStage]}`
}

function parseAdditionalApprovalState(raw: string | null | undefined): AdditionalApprovalState {
  const base: AdditionalApprovalState = {
    status: 'none',
    requestParts: [],
    partStates: [],
    pendingCount: 0,
    approvedCount: 0,
    rejectedCount: 0,
    requestPartNo: null,
    requestPartDescription: null,
    requestReason: null,
    requestImageBucket: null,
    requestImagePath: null,
    requestImageFileName: null,
    requestedAt: null,
    requestedBy: null,
    approvalPhotoBucket: null,
    approvalPhotoPath: null,
    approvalPhotoFileName: null,
    decidedAt: null,
    decidedBy: null,
  }

  const text = String(raw ?? '').trim()
  if (!text) return base

  try {
    const parsed = JSON.parse(text) as AdditionalApprovalPayload
    const legacyStatus = parsed?.decision?.status

    const parsedParts = Array.isArray(parsed?.request?.parts)
      ? parsed.request.parts
          .map((part) => ({
            part_no: part?.part_no ?? null,
            part_description: part?.part_description ?? null,
            reason: part?.reason ?? null,
            part_image_bucket: part?.part_image_bucket ?? null,
            part_image_path: part?.part_image_path ?? null,
            part_image_file_name: part?.part_image_file_name ?? null,
          }))
          .filter((part) => Boolean(part.part_no || part.part_description || part.reason || part.part_image_path))
      : []

    const fallbackPart: AdditionalApprovalRequestPart | null = parsedParts.length > 0
      ? null
      : (
        parsed?.request?.part_no
        || parsed?.request?.part_description
        || parsed?.request?.reason
        || parsed?.request?.part_image_path
      )
        ? {
            part_no: parsed?.request?.part_no ?? null,
            part_description: parsed?.request?.part_description ?? null,
            reason: parsed?.request?.reason ?? null,
            part_image_bucket: parsed?.request?.part_image_bucket ?? null,
            part_image_path: parsed?.request?.part_image_path ?? null,
            part_image_file_name: parsed?.request?.part_image_file_name ?? null,
          }
        : null

    const allParts = fallbackPart ? [fallbackPart] : parsedParts
    const first = allParts[0] ?? null

    const parsedDecisionParts = Array.isArray(parsed?.decision?.parts)
      ? parsed.decision.parts
          .map((part) => ({
            part_index: Number(part?.part_index ?? -1),
            status: part?.status,
            decided_at: part?.decided_at ?? null,
            decided_by: part?.decided_by ?? null,
            approval_photo_bucket: part?.approval_photo_bucket ?? null,
            approval_photo_path: part?.approval_photo_path ?? null,
            approval_photo_file_name: part?.approval_photo_file_name ?? null,
          }))
          .filter((part) => Number.isInteger(part.part_index) && part.part_index >= 0)
      : []

    const decisionPartByIndex = new Map<number, {
      status: AdditionalApprovalDecisionStatus | undefined
      decided_at: string | null
      decided_by: string | null
      approval_photo_bucket: string | null
      approval_photo_path: string | null
      approval_photo_file_name: string | null
    }>()

    parsedDecisionParts.forEach((part) => {
      decisionPartByIndex.set(part.part_index, part)
    })

    const legacyDecisionStatus: AdditionalApprovalDecisionStatus = (
      legacyStatus === 'pending' || legacyStatus === 'approved' || legacyStatus === 'rejected'
    ) ? legacyStatus : 'pending'

    const partStates: AdditionalApprovalPartState[] = allParts.map((part, idx) => {
      const explicit = decisionPartByIndex.get(idx)
      const status: AdditionalApprovalDecisionStatus = (
        explicit?.status === 'pending' || explicit?.status === 'approved' || explicit?.status === 'rejected'
      ) ? explicit.status : legacyDecisionStatus

      const approvalPhotoBucket = explicit?.approval_photo_bucket ?? parsed?.decision?.approval_photo_bucket ?? null
      const approvalPhotoPath = explicit?.approval_photo_path ?? parsed?.decision?.approval_photo_path ?? null
      const approvalPhotoFileName = explicit?.approval_photo_file_name ?? parsed?.decision?.approval_photo_file_name ?? null

      return {
        partIndex: idx,
        part_no: part.part_no,
        part_description: part.part_description,
        reason: part.reason,
        part_image_bucket: part.part_image_bucket,
        part_image_path: part.part_image_path,
        part_image_file_name: part.part_image_file_name,
        status,
        decidedAt: explicit?.decided_at ?? parsed?.decision?.decided_at ?? null,
        decidedBy: explicit?.decided_by ?? parsed?.decision?.decided_by ?? null,
        approvalPhotoBucket,
        approvalPhotoPath,
        approvalPhotoFileName,
      }
    })

    const aggregateStatus: AdditionalApprovalAggregateStatus = partStates.length > 0
      ? getAggregateAdditionalApprovalStatus(partStates)
      : (legacyStatus === 'pending' || legacyStatus === 'approved' || legacyStatus === 'rejected' ? legacyStatus : 'pending')

    const pendingCount = partStates.filter((part) => part.status === 'pending').length
    const approvedCount = partStates.filter((part) => part.status === 'approved').length
    const rejectedCount = partStates.filter((part) => part.status === 'rejected').length

    return {
      ...base,
      status: aggregateStatus,
      requestParts: allParts,
      partStates,
      pendingCount,
      approvedCount,
      rejectedCount,
      requestPartNo: first?.part_no ?? null,
      requestPartDescription: first?.part_description ?? null,
      requestReason: first?.reason ?? null,
      requestImageBucket: first?.part_image_bucket ?? null,
      requestImagePath: first?.part_image_path ?? null,
      requestImageFileName: first?.part_image_file_name ?? null,
      requestedAt: parsed?.request?.requested_at ?? null,
      requestedBy: parsed?.request?.requested_by ?? null,
      approvalPhotoBucket: parsed?.decision?.approval_photo_bucket ?? null,
      approvalPhotoPath: parsed?.decision?.approval_photo_path ?? null,
      approvalPhotoFileName: parsed?.decision?.approval_photo_file_name ?? null,
      decidedAt: parsed?.decision?.decided_at ?? null,
      decidedBy: parsed?.decision?.decided_by ?? null,
    }
  } catch {
    return {
      ...base,
      status: 'pending',
      requestParts: [{
        part_no: null,
        part_description: null,
        reason: text,
        part_image_bucket: null,
        part_image_path: null,
        part_image_file_name: null,
      }],
      partStates: [{
        partIndex: 0,
        part_no: null,
        part_description: null,
        reason: text,
        part_image_bucket: null,
        part_image_path: null,
        part_image_file_name: null,
        status: 'pending',
        decidedAt: null,
        decidedBy: null,
        approvalPhotoBucket: null,
        approvalPhotoPath: null,
        approvalPhotoFileName: null,
      }],
      pendingCount: 1,
      approvedCount: 0,
      rejectedCount: 0,
      requestReason: text,
    }
  }
}

function hasFloorWorkStartedInPrimaryRow(row: Partial<BodyshopFloorPrimaryRow> | null | undefined): boolean {
  if (!row) return false

  const rid = Number((row as { repair_card_id?: number | null }).repair_card_id)
  const jc = String((row as { job_card_number?: string | null }).job_card_number ?? '').trim()
  // A row in bodyshop_assignments means the vehicle was sent to floor.
  if ((Number.isFinite(rid) && rid > 0) || Boolean(jc)) return true

  return FLOOR_ROLES.some((role) => {
    const cols = FLOOR_ROLE_COLUMNS[role]
    const employeeCode = String((row[cols.employeeCode] as string | null) ?? '').trim()
    const employeeName = String((row[cols.employeeName] as string | null) ?? '').trim()
    const status = String((row[cols.workStatus] as string | null) ?? '').trim().toLowerCase()
    const inTs = (row[cols.inTs] as string | null) ?? null
    const outTs = (row[cols.outTs] as string | null) ?? null
    return Boolean(employeeCode || employeeName || inTs || outTs || status)
  })
}

function hasFloorStageCompletedInPrimaryRow(row: Partial<BodyshopFloorPrimaryRow> | null | undefined): boolean {
  if (!row) return false
  const completedAt = String((row as { bs_floor_completed_at?: string | null }).bs_floor_completed_at ?? '').trim()
  return Boolean(completedAt)
}

function normalizeCardKey(card: { job_card_no: string | null | undefined; reg_number: string | null | undefined }) {
  const receptionId = Number((card as { reception_entry_id?: number | null }).reception_entry_id)
  if (Number.isFinite(receptionId) && receptionId > 0) return `reception:${receptionId}`
  const jc = String(card.job_card_no ?? '').trim().toUpperCase()
  if (jc) return `jc:${jc}`
  const reg = String(card.reg_number ?? '').trim().toUpperCase()
  if (reg) return `reg:${reg}`
  return ''
}

function cardTimestamp(card: { updated_at?: string | null; created_at?: string | null }) {
  const updatedAt = new Date(String(card.updated_at ?? '')).getTime()
  if (Number.isFinite(updatedAt)) return updatedAt
  const createdAt = new Date(String(card.created_at ?? '')).getTime()
  return Number.isFinite(createdAt) ? createdAt : 0
}

function dedupeCards(cards: RepairCard[]): RepairCard[] {
  const byKey = new Map<string, RepairCard>()
  cards.forEach((card) => {
    const key = normalizeCardKey(card)
    if (!key) return
    const existing = byKey.get(key)
    if (!existing || cardTimestamp(card) >= cardTimestamp(existing)) {
      byKey.set(key, card)
    }
  })
  return Array.from(byKey.values())
}

function getAdvisorFilterKey(card: RepairCard): string {
  const name = String(card.sa_name ?? '').trim()
  if (name) return `name:${name.toLowerCase()}`

  const code = String(card.sa_employee_code ?? '').trim().toUpperCase()
  if (code) return `code:${code}`

  return 'unknown'
}

function getAdvisorFilterLabel(card: RepairCard): string {
  const code = String(card.sa_employee_code ?? '').trim().toUpperCase()
  const name = String(card.sa_name ?? '').trim()

  if (name && code) return `${name} (${code})`
  if (name) return name
  if (code) return code
  return 'Unknown advisor'
}

type DetailTab = 'overview' | 'sa' | 'approval' | 'survey' | 'verify' | 'floor' | 'qc' | 'billing'
type PipelineFilter = 'all' | 'SA Intake' | 'EDP' | 'Survey' | 'Floor Work' | 'QC' | 'RI' | 'Billing' | 'Delivery' | 'Delivered' | 'Insurance due' | 'Customer remaining' | 'Stuck (3+ Days)' | 'Gaps & health' | 'Claim Missmatch'

type BrowseFilterSnapshot = {
  dateRange: DateRange
  branchFilter: string
  advisorFilter: string
  statusFilter: string
  stageFilter: number | 'all'
  pipelineFilter: PipelineFilter
}

type AdditionalApprovalDecisionStatus = 'pending' | 'approved' | 'rejected'
type AdditionalApprovalAggregateStatus = AdditionalApprovalDecisionStatus | 'none' | 'mixed'

type AdditionalApprovalRequestPart = {
  part_no: string | null
  part_description: string | null
  reason: string | null
  part_image_bucket: string | null
  part_image_path: string | null
  part_image_file_name: string | null
}

type AdditionalApprovalDecisionPart = {
  part_index: number
  status: AdditionalApprovalDecisionStatus
  decided_at: string | null
  decided_by: string | null
  approval_photo_bucket: string | null
  approval_photo_path: string | null
  approval_photo_file_name: string | null
}

type AdditionalApprovalPayload = {
  version: 1
  request?: {
    parts?: AdditionalApprovalRequestPart[]
    part_no: string | null
    part_description: string | null
    reason: string | null
    part_image_bucket: string | null
    part_image_path: string | null
    part_image_file_name: string | null
    requested_at: string | null
    requested_by: string | null
  }
  decision?: {
    status: AdditionalApprovalDecisionStatus
    parts?: AdditionalApprovalDecisionPart[]
    decided_at: string | null
    decided_by: string | null
    approval_photo_bucket: string | null
    approval_photo_path: string | null
    approval_photo_file_name: string | null
  }
}

type AdditionalApprovalPartState = {
  partIndex: number
  part_no: string | null
  part_description: string | null
  reason: string | null
  part_image_bucket: string | null
  part_image_path: string | null
  part_image_file_name: string | null
  status: AdditionalApprovalDecisionStatus
  decidedAt: string | null
  decidedBy: string | null
  approvalPhotoBucket: string | null
  approvalPhotoPath: string | null
  approvalPhotoFileName: string | null
}

type AdditionalApprovalState = {
  status: AdditionalApprovalAggregateStatus
  requestParts: AdditionalApprovalRequestPart[]
  partStates: AdditionalApprovalPartState[]
  pendingCount: number
  approvedCount: number
  rejectedCount: number
  requestPartNo: string | null
  requestPartDescription: string | null
  requestReason: string | null
  requestImageBucket: string | null
  requestImagePath: string | null
  requestImageFileName: string | null
  requestedAt: string | null
  requestedBy: string | null
  approvalPhotoBucket: string | null
  approvalPhotoPath: string | null
  approvalPhotoFileName: string | null
  decidedAt: string | null
  decidedBy: string | null
}

function getAggregateAdditionalApprovalStatus(partStates: AdditionalApprovalPartState[]): AdditionalApprovalAggregateStatus {
  if (!partStates.length) return 'none'
  const pendingCount = partStates.filter((part) => part.status === 'pending').length
  if (pendingCount > 0) return 'pending'
  const approvedCount = partStates.filter((part) => part.status === 'approved').length
  const rejectedCount = partStates.filter((part) => part.status === 'rejected').length
  if (approvedCount > 0 && rejectedCount > 0) return 'mixed'
  if (approvedCount === partStates.length) return 'approved'
  if (rejectedCount === partStates.length) return 'rejected'
  return 'pending'
}

function toLegacyDecisionStatus(partStates: AdditionalApprovalPartState[]): AdditionalApprovalDecisionStatus {
  const aggregate = getAggregateAdditionalApprovalStatus(partStates)
  if (aggregate === 'approved') return 'approved'
  if (aggregate === 'rejected') return 'rejected'
  return 'pending'
}

// ── Initial Approved Parts Types ───────────────────────────────────────────
type ApprovedPartInitial = {
  part_index: number
  part_no: string
  part_description: string
  approved_at: string
  approved_by: string
}

type ApprovedPartsPayload = {
  version: 1
  parts?: ApprovedPartInitial[]
  finalized_at: string | null
  finalized_by: string | null
}

type ApprovedPartsState = {
  parts: ApprovedPartInitial[]
  finalized: boolean
  finalizedAt: string | null
  finalizedBy: string | null
}

function parseApprovedPartsState(raw: string | null | undefined): ApprovedPartsState {
  const state: ApprovedPartsState = {
    parts: [],
    finalized: false,
    finalizedAt: null,
    finalizedBy: null,
  }

  if (!raw) return state

  try {
    const payload: ApprovedPartsPayload = JSON.parse(raw)
    if (payload?.parts && Array.isArray(payload.parts)) {
      state.parts = payload.parts
    }
    if (payload?.finalized_at) {
      state.finalized = true
      state.finalizedAt = payload.finalized_at
      state.finalizedBy = payload.finalized_by || null
    }
  } catch {
    // Invalid JSON, return empty state
  }

  return state
}

type FloorRole = 'FLOOR_INCHARGE' | 'DENTOR' | 'DENTOR_HELPER' | 'PAINTER' | 'PAINTER_HELPER' | 'TECHNICIAN' | 'RUBBING' | 'EDP' | 'PARTS_INCHARGE'

type BodyshopFloorPrimaryRow = {
  id: number
  job_card_number: string
  repair_card_id: number
  supervisor_employee_code: string | null
  supervisor_employee_name: string | null
  dentor_employee_code: string | null
  dentor_employee_name: string | null
  dentor_helper_employee_code: string | null
  dentor_helper_employee_name: string | null
  painter_employee_code: string | null
  painter_employee_name: string | null
  painter_helper_employee_code: string | null
  painter_helper_employee_name: string | null
  technician_employee_code: string | null
  technician_employee_name: string | null
  rubbing_employee_code: string | null
  rubbing_employee_name: string | null
  edp_employee_code: string | null
  edp_employee_name: string | null
  parts_incharge_employee_code: string | null
  parts_incharge_employee_name: string | null
  supervisor_work_status: string | null
  dentor_work_status: string | null
  dentor_helper_work_status: string | null
  painter_work_status: string | null
  painter_helper_work_status: string | null
  technician_work_status: string | null
  rubbing_work_status: string | null
  edp_work_status: string | null
  parts_incharge_work_status: string | null
  supervisor_remark: string | null
  dentor_remark: string | null
  dentor_helper_remark: string | null
  painter_remark: string | null
  painter_helper_remark: string | null
  technician_remark: string | null
  rubbing_remark: string | null
  edp_remark: string | null
  parts_incharge_remark: string | null
  supervisor_in_ts: string | null
  dentor_in_ts: string | null
  dentor_helper_in_ts: string | null
  painter_in_ts: string | null
  painter_helper_in_ts: string | null
  technician_in_ts: string | null
  rubbing_in_ts: string | null
  edp_in_ts: string | null
  parts_incharge_in_ts: string | null
  supervisor_out_ts: string | null
  dentor_out_ts: string | null
  dentor_helper_out_ts: string | null
  painter_out_ts: string | null
  painter_helper_out_ts: string | null
  technician_out_ts: string | null
  rubbing_out_ts: string | null
  edp_out_ts: string | null
  parts_incharge_out_ts: string | null
  supervisor_completed_by: string | null
  dentor_completed_by: string | null
  dentor_helper_completed_by: string | null
  painter_completed_by: string | null
  painter_helper_completed_by: string | null
  technician_completed_by: string | null
  rubbing_completed_by: string | null
  edp_completed_by: string | null
  parts_incharge_completed_by: string | null
  bs_floor_completed_at: string | null
  bs_floor_completed_by: string | null
}

type FloorRoleSnapshot = {
  role: FloorRole
  roleLabel: string
  assigned: boolean
  employeeCode: string | null
  employeeName: string | null
  normalizedStatus: 'work_inprocess' | 'hold' | 'completed' | null
  displayStatus: 'Not Required' | 'Work In Process' | 'Hold' | 'Completed'
  inTs: string | null
  outTs: string | null
  reason: string | null
  doneAt: string | null
  doneBy: string | null
}

const FLOOR_ROLES: FloorRole[] = ['FLOOR_INCHARGE', 'DENTOR', 'DENTOR_HELPER', 'PAINTER', 'PAINTER_HELPER', 'TECHNICIAN', 'RUBBING', 'EDP', 'PARTS_INCHARGE']

const FLOOR_ROLE_META: Record<FloorRole, { label: string }> = {
  FLOOR_INCHARGE:  { label: 'Floor Incharge' },
  DENTOR:          { label: 'Dentor' },
  DENTOR_HELPER:   { label: 'Dentor Helper' },
  PAINTER:         { label: 'Painter' },
  PAINTER_HELPER:  { label: 'Painter Helper' },
  TECHNICIAN:      { label: 'Technician' },
  RUBBING:         { label: 'Rubbing' },
  EDP:             { label: 'EDP' },
  PARTS_INCHARGE:  { label: 'Parts Incharge' },
}

const FLOOR_ROLE_COLUMNS: Record<FloorRole, {
  employeeCode: keyof BodyshopFloorPrimaryRow
  employeeName: keyof BodyshopFloorPrimaryRow
  workStatus: keyof BodyshopFloorPrimaryRow
  remark: keyof BodyshopFloorPrimaryRow
  inTs: keyof BodyshopFloorPrimaryRow
  outTs: keyof BodyshopFloorPrimaryRow
  completedBy: keyof BodyshopFloorPrimaryRow
}> = {
  FLOOR_INCHARGE: {
    employeeCode: 'supervisor_employee_code',
    employeeName: 'supervisor_employee_name',
    workStatus: 'supervisor_work_status',
    remark: 'supervisor_remark',
    inTs: 'supervisor_in_ts',
    outTs: 'supervisor_out_ts',
    completedBy: 'supervisor_completed_by',
  },
  DENTOR: {
    employeeCode: 'dentor_employee_code',
    employeeName: 'dentor_employee_name',
    workStatus: 'dentor_work_status',
    remark: 'dentor_remark',
    inTs: 'dentor_in_ts',
    outTs: 'dentor_out_ts',
    completedBy: 'dentor_completed_by',
  },
  DENTOR_HELPER: {
    employeeCode: 'dentor_helper_employee_code',
    employeeName: 'dentor_helper_employee_name',
    workStatus: 'dentor_helper_work_status',
    remark: 'dentor_helper_remark',
    inTs: 'dentor_helper_in_ts',
    outTs: 'dentor_helper_out_ts',
    completedBy: 'dentor_helper_completed_by',
  },
  PAINTER: {
    employeeCode: 'painter_employee_code',
    employeeName: 'painter_employee_name',
    workStatus: 'painter_work_status',
    remark: 'painter_remark',
    inTs: 'painter_in_ts',
    outTs: 'painter_out_ts',
    completedBy: 'painter_completed_by',
  },
  PAINTER_HELPER: {
    employeeCode: 'painter_helper_employee_code',
    employeeName: 'painter_helper_employee_name',
    workStatus: 'painter_helper_work_status',
    remark: 'painter_helper_remark',
    inTs: 'painter_helper_in_ts',
    outTs: 'painter_helper_out_ts',
    completedBy: 'painter_helper_completed_by',
  },
  TECHNICIAN: {
    employeeCode: 'technician_employee_code',
    employeeName: 'technician_employee_name',
    workStatus: 'technician_work_status',
    remark: 'technician_remark',
    inTs: 'technician_in_ts',
    outTs: 'technician_out_ts',
    completedBy: 'technician_completed_by',
  },
  RUBBING: {
    employeeCode: 'rubbing_employee_code',
    employeeName: 'rubbing_employee_name',
    workStatus: 'rubbing_work_status',
    remark: 'rubbing_remark',
    inTs: 'rubbing_in_ts',
    outTs: 'rubbing_out_ts',
    completedBy: 'rubbing_completed_by',
  },
  EDP: {
    employeeCode: 'edp_employee_code',
    employeeName: 'edp_employee_name',
    workStatus: 'edp_work_status',
    remark: 'edp_remark',
    inTs: 'edp_in_ts',
    outTs: 'edp_out_ts',
    completedBy: 'edp_completed_by',
  },
  PARTS_INCHARGE: {
    employeeCode: 'parts_incharge_employee_code',
    employeeName: 'parts_incharge_employee_name',
    workStatus: 'parts_incharge_work_status',
    remark: 'parts_incharge_remark',
    inTs: 'parts_incharge_in_ts',
    outTs: 'parts_incharge_out_ts',
    completedBy: 'parts_incharge_completed_by',
  },
}

type ReceptionVehicleSnapshot = {
  id: number
  jc_number: string | null
  reg_number: string | null
  model: string | null
  km_reading: number | null
  owner_name: string | null
  owner_phone: string | null
  branch: string | null
  created_at: string | null
}

type BodyshopDocKey =
  | 'doc_claim_form'
  | 'doc_rc'
  | 'doc_rc_back'
  | 'doc_insurance'
  | 'doc_dl'
  | 'doc_dl_back'
  | 'doc_aadhaar'
  | 'doc_aadhaar_back'
  | 'doc_pan'
  | 'doc_kyc'
  | 'doc_gst'
  | 'doc_company_pan'
  | 'doc_bank_detail'
  | 'doc_tp_affidavit'
  | 'doc_towing_bill'
  | 'doc_estimate'
  | 'doc_survey_approval'
  | 'doc_job_card'
  | 'job_card'

type BodyshopRepairCardDocumentRow = {
  id: number
  repair_card_id: number
  reception_entry_id: number | null
  reg_number?: string | null
  doc_key: BodyshopDocKey
  storage_bucket: string
  storage_path: string
  file_name: string | null
  content_type: string | null
  file_size_bytes: number | null
  drive_url: string | null
  drive_file_id: string | null
  uploaded_by: string | null
  uploaded_at: string
  created_at: string
  updated_at: string
}

type BodyshopStageWorklistProjectionRow = {
  repair_card_id: number
  stage_no: number
  is_pending: boolean
}

type DocUploadFeedback = {
  tone: 'ok' | 'error' | 'info'
  text: string
}

function advisorVerifiedDoc(card: object | null | undefined, key: string): boolean {
  if (!card) return false
  return Boolean((card as Record<string, unknown>)[key])
}

const DOC_REJECTION_REASON_PRESETS = [
  'Photo Blurred',
  'Wrong Side Uploaded',
  'Upload Original Copy',
  'Expired Document',
  'Name / Details Mismatch',
] as const

const REUSABLE_KYC_DOC_KEYS: Exclude<BodyshopDocKey, 'doc_claim_form' | 'doc_estimate' | 'doc_survey_approval' | 'doc_job_card' | 'job_card'>[] = [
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

function parseRejectedDocReasonMap(raw: string[] | null | undefined): Record<string, string | null> {
  const map: Record<string, string | null> = {}
  for (const item of Array.isArray(raw) ? raw : []) {
    const trimmed = String(item ?? '').trim()
    if (!trimmed) continue
    const idx = trimmed.indexOf('::')
    if (idx > 0) {
      const k = trimmed.slice(0, idx).trim()
      const reason = trimmed.slice(idx + 2).trim()
      if (k) map[k] = reason || null
    } else {
      map[trimmed] = map[trimmed] ?? null
    }
  }
  return map
}

function rejectedDocKeys(card: { doc_rejected_keys?: string[] | null } | null | undefined): string[] {
  return Object.keys(parseRejectedDocReasonMap(card?.doc_rejected_keys))
}

function rejectedDocReason(card: { doc_rejected_keys?: string[] | null } | null | undefined, key: string): string | null {
  return parseRejectedDocReasonMap(card?.doc_rejected_keys)[key] ?? null
}

function stripRejectedDocEntry(raw: string[] | null | undefined, docKey: string): string[] {
  return (Array.isArray(raw) ? raw : []).filter((entry) => {
    const s = String(entry ?? '').trim()
    return s !== docKey && !s.startsWith(`${docKey}::`)
  })
}

function upsertRejectedDocEntry(raw: string[] | null | undefined, docKey: string, reason?: string | null): string[] {
  const rest = stripRejectedDocEntry(raw, docKey)
  const cleanReason = String(reason ?? '').trim()
  return [...rest, cleanReason ? `${docKey}::${cleanReason}` : docKey]
}

function isCardStuck3PlusDays(card: RepairCard): boolean {
  if (card.overall_status !== 'active') return false
  const rawStage = Number(card.current_stage ?? 1)
  if (rawStage >= 16) return false
  const displayStage = resolveBodyshopCardDisplayStage(card, clampStageUntilRiComplete(card, rawStage))
  if (displayStage >= 16) return false
  if (isBillingStage16Done(card)) return false
  const doPay = String(card.do_payment_status ?? '').trim().toLowerCase()
  if (doPay === 'partial' || doPay === 'received') return false
  const refIso = card.updated_at || card.survay_info_updated_at || card.bodyshop_floor_since_at || card.received_at || card.created_at
  if (!refIso) return false
  const ms = new Date(refIso).getTime()
  if (!Number.isFinite(ms)) return false
  return (Date.now() - ms) >= 3 * 24 * 60 * 60 * 1000
}

const VERIFY_PIPELINE_DOCS: { k: BodyshopDocKey; label: string }[] = [
  { k: 'doc_job_card', label: 'Job Card scan' },
  { k: 'doc_estimate', label: 'Estimate document' },
  { k: 'doc_survey_approval', label: 'Survey approval (customer sign-off)' },
]

function getAttachedBodyshopDoc(
  key: BodyshopDocKey,
  map: Partial<Record<BodyshopDocKey, BodyshopRepairCardDocumentRow>>,
): BodyshopRepairCardDocumentRow | undefined {
  return map[key]
    ?? (key === 'doc_job_card' ? map.job_card : undefined)
    ?? (key === 'job_card' ? map.doc_job_card : undefined)
}

function buildVerifyDocumentRows(
  selected: RepairCard,
  bodyshopDocsByKey: Partial<Record<BodyshopDocKey, BodyshopRepairCardDocumentRow>>,
): { key: BodyshopDocKey; label: string; tag?: string; attached?: BodyshopRepairCardDocumentRow }[] {
  const ct = String(selected.customer_type ?? '').trim().toLowerCase()
  const noDocsRequired = ct === 'cash' || ct === 'foc'
  const rows: { key: BodyshopDocKey; label: string; tag?: string; attached?: BodyshopRepairCardDocumentRow }[] = []

  if (!noDocsRequired && isValidCustomerType(ct)) {
    for (const doc of BODYSHOP_DOCS) {
      const mandatory = doc.mandatoryFor.includes(ct as CustomerType)
      const attached = getAttachedBodyshopDoc(doc.k, bodyshopDocsByKey)
      if (mandatory || attached || doc.optionalHint) {
        rows.push({
          key: doc.k,
          label: doc.label,
          tag: mandatory ? 'Mandatory' : doc.optionalHint ? 'Optional' : 'Extra',
          attached,
        })
      }
    }
  }

  for (const extra of VERIFY_PIPELINE_DOCS) {
    rows.push({
      key: extra.k,
      label: extra.label,
      tag: 'Pipeline',
      attached: getAttachedBodyshopDoc(extra.k, bodyshopDocsByKey),
    })
  }

  return rows
}

type VerifyDocPreviewEntry = {
  key: BodyshopDocKey
  label: string
  tag?: string
  loading: boolean
  error: string | null
  displayUrl: string | null
  embedUrl: string | null
  isPdf: boolean
  fileName: string
  source: string | null
}

function bodyshopDocOverviewStatus(
  card: RepairCard,
  docKey: BodyshopDocKey,
  attached: BodyshopRepairCardDocumentRow | undefined,
): { label: string; tone: 'ok' | 'warn' | 'err' | 'muted' } {
  const isFileOnly = docKey === 'doc_estimate'
    || docKey === 'doc_survey_approval'
    || docKey === 'doc_job_card'
    || docKey === 'job_card'
  if (isFileOnly) {
    return attached
      ? { label: 'Uploaded', tone: 'ok' }
      : { label: 'Not uploaded', tone: 'err' }
  }
  if (advisorVerifiedDoc(card, docKey)) return { label: 'Approved by advisor', tone: 'ok' }
  if (attached && rejectedDocKeys(card).includes(docKey)) return { label: 'Rejected', tone: 'err' }
  if (attached) return { label: 'Uploaded · pending advisor verify', tone: 'warn' }
  return { label: 'Missing', tone: 'err' }
}

type DriveUploadResponse = {
  error?: string
  ok?: boolean
  drive_url?: string
  drive_file_id?: string
  link?: string
  fileId?: string
  result?: { fileId?: string; driveUrl?: string }
}

async function postUniversalDriveWithRetry(
  supabaseUrl: string,
  token: string,
  payload: Record<string, unknown>,
  timeoutMs?: number,
) {
  const anonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim() || ''
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token || anonKey}`,
  }
  if (anonKey) {
    headers['apikey'] = anonKey
  }

  const send = () => fetch(`${supabaseUrl}/functions/v1/universal-drive-upload`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal: timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined,
  })
  let res = await send()
  let body: DriveUploadResponse = await res.json().catch(() => ({}) as DriveUploadResponse)
  if (!res.ok || body?.error || body?.ok === false) {
    res = await send()
    body = await res.json().catch(() => ({}) as DriveUploadResponse)
  }
  return { res, body }
}

const BODYSHOP_DOCS: {
  k: Exclude<BodyshopDocKey, 'doc_estimate' | 'doc_survey_approval' | 'doc_job_card' | 'job_card'>
  label: string
  mandatoryFor: CustomerType[]
  optionalHint?: string
}[] = [
  { k: 'doc_claim_form', label: 'Claim Form (PDF)', mandatoryFor: ['individual', 'firm'] },
  { k: 'doc_rc', label: 'RC (Front)', mandatoryFor: ['individual', 'firm'] },
  { k: 'doc_rc_back', label: 'RC (Back)', mandatoryFor: ['individual', 'firm'] },
  { k: 'doc_insurance', label: 'Insurance Copy (PDF)', mandatoryFor: ['individual', 'firm'] },
  { k: 'doc_dl', label: 'Driving Licence (Front)', mandatoryFor: ['individual', 'firm'] },
  { k: 'doc_dl_back', label: 'Driving Licence (Back)', mandatoryFor: ['individual', 'firm'] },
  { k: 'doc_aadhaar', label: 'Aadhaar Card (Front)', mandatoryFor: ['individual', 'firm'] },
  { k: 'doc_aadhaar_back', label: 'Aadhaar Card (Back)', mandatoryFor: ['individual', 'firm'] },
  { k: 'doc_pan', label: 'PAN Card', mandatoryFor: ['individual', 'firm'] },
  { k: 'doc_kyc', label: 'KYC (PDF)', mandatoryFor: [], optionalHint: 'Firm Applicable' },
  { k: 'doc_gst', label: 'GST (PDF)', mandatoryFor: ['firm'] },
  { k: 'doc_company_pan', label: 'Company PAN Card', mandatoryFor: ['firm'] },
  { k: 'doc_bank_detail', label: 'Bank Detail (PDF)', mandatoryFor: ['firm'] },
  { k: 'doc_tp_affidavit', label: 'T/P Affidavit (PDF)', mandatoryFor: [], optionalHint: 'Firm Applicable' },
  { k: 'doc_towing_bill', label: 'Towing Bill (PDF)', mandatoryFor: [], optionalHint: 'Individual & Firm' },
]

const isLegacyBooleanDocKey = (docKey: BodyshopDocKey): docKey is Exclude<BodyshopDocKey, 'doc_estimate' | 'doc_survey_approval' | 'doc_job_card' | 'job_card'> => (
  docKey !== 'doc_estimate' && docKey !== 'doc_survey_approval' && docKey !== 'doc_job_card' && docKey !== 'job_card'
)

// ── component ──────────────────────────────────────────────────────────────────
export default function BodyshopRepairPage() {
  const [searchParams] = useSearchParams()
  const [dateRange, setDateRange] = useState<DateRange>(currentMonthRange())
  const [cards, setCards]         = useState<RepairCard[]>([])
  const [projectionPendingStagesByCard, setProjectionPendingStagesByCard] = useState<Record<number, number[]>>({})
  const [projectionPendingLoaded, setProjectionPendingLoaded] = useState(false)
  const [loading, setLoading]     = useState(true)
  const [branches, setBranches]   = useState<string[]>([])
  const [search, setSearch]       = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [lookupSession, setLookupSession] = useState(false)
  const [branchFilter, setBranchFilter]   = useState('all')
  const [advisorFilter, setAdvisorFilter] = useState('all')
  const [statusFilter, setStatusFilter]   = useState('active')
  const [stageFilter, setStageFilter] = useState<number | 'all'>('all')
  const [pipelineFilter, setPipelineFilter] = useState<PipelineFilter>('all')
  const [trackerGapRows, setTrackerGapRows] = useState<TrackerGapRow[]>([])
  const [trackerGapsLoading, setTrackerGapsLoading] = useState(false)
  const [trackerGapsError, setTrackerGapsError] = useState<string | null>(null)
  const [claimMismatchRows, setClaimMismatchRows] = useState<ClaimIntimationMismatchRow[]>([])
  const [claimMismatchLoading, setClaimMismatchLoading] = useState(false)
  const [claimMismatchError, setClaimMismatchError] = useState<string | null>(null)
  const [showInvoicePendingGaps, setShowInvoicePendingGaps] = useState(false)
  const [exportingBrowseExcel, setExportingBrowseExcel] = useState(false)
  const [generatingStatusReport, setGeneratingStatusReport] = useState(false)
  const [statusReportOpen, setStatusReportOpen] = useState(false)
  const [statusReportRows, setStatusReportRows] = useState<TrackerStatusReportRow[]>([])
  const [exportingStatusReportExcel, setExportingStatusReportExcel] = useState(false)
  const [trackerGapChip, setTrackerGapChip] = useState<TrackerGapChip>('all')
  const [dmsGapBootstrapRow, setDmsGapBootstrapRow] = useState<TrackerGapRow | null>(null)
  const [dmsGapBootstrapSaving, setDmsGapBootstrapSaving] = useState(false)
  const [dmsGapBootstrapEmployees, setDmsGapBootstrapEmployees] = useState<ReceptionEmployeeOption[]>([])
  const [dmsGapBootstrapModels, setDmsGapBootstrapModels] = useState<string[]>([])
  const [dmsGapBootstrapForm, setDmsGapBootstrapForm] = useState({
    model: '',
    fuel_type: '' as 'EV' | 'PV' | '',
    sa_employee_code: '',
    owner_name: '',
    owner_phone: '',
    source: 'Walk-in',
    remark: '',
  })
  const [dataHealthOpen, setDataHealthOpen] = useState(false)
  const [integritySummary, setIntegritySummary] = useState<IntegritySummaryRow[]>([])
  const [integrityLoading, setIntegrityLoading] = useState(false)
  const [integrityError, setIntegrityError] = useState<string | null>(null)
  const [photoCountByReceptionId, setPhotoCountByReceptionId] = useState<Record<number, number>>({})
  const [kmPresentByReceptionId, setKmPresentByReceptionId] = useState<Record<number, boolean>>({})
  const [toast, setToast]         = useState<{ msg: string; ok: boolean } | null>(null)

  // modals
  const [showNew, setShowNew]           = useState(false)
  const [selected, setSelected]         = useState<RepairCard | null>(null)
  const [detailTab, setDetailTab]       = useState<DetailTab>('overview')
  const [saActiveCard, setSaActiveCard] = useState<'receiving' | 'docs' | 'estimate' | 'claim_intimation' | null>(null)
  const [approvalActiveCard, setApprovalActiveCard] = useState<'estimation_approval' | null>(null)
  const [editPatch, setEditPatch]       = useState<Partial<RepairCard>>({})
  const [saving, setSaving]             = useState(false)
  const [selectedReception, setSelectedReception] = useState<ReceptionVehicleSnapshot | null>(null)
  const [loadingSelectedReception, setLoadingSelectedReception] = useState(false)
  const [uploadingIntakePhotos, setUploadingIntakePhotos] = useState(false)
  const [kmDraft, setKmDraft] = useState('')
  const [jcDraft, setJcDraft] = useState('')
  const [savingReceiving, setSavingReceiving] = useState(false)
  const [savingPromise, setSavingPromise] = useState(false)
  const [receivingSaveError, setReceivingSaveError] = useState<string | null>(null)
  const [fetchingInsurance, setFetchingInsurance] = useState(false)
  const [insuranceCatalog, setInsuranceCatalog] = useState<InsuranceCompanyOption[]>([])
  const [bodyshopDocsByKey, setBodyshopDocsByKey] = useState<Partial<Record<BodyshopDocKey, BodyshopRepairCardDocumentRow>>>({})
  const [bodyshopDocsLoadError, setBodyshopDocsLoadError] = useState<string | null>(null)
  const [uploadingDocKey, setUploadingDocKey] = useState<BodyshopDocKey | null>(null)
  const [rejectingDocKey, setRejectingDocKey] = useState<keyof RepairCard | null>(null)
  const [reusingPrevKyc, setReusingPrevKyc] = useState(false)
  const pendingDocActionRef = useRef<{ docKey: BodyshopDocKey; mode: 'upload' | 'replace' } | null>(null)
  const [docUploadFeedbackByKey, setDocUploadFeedbackByKey] = useState<Partial<Record<BodyshopDocKey, DocUploadFeedback>>>({})
  const [bodyshopSurveyors, setBodyshopSurveyors] = useState<BodyshopSurveyor[]>([])
  const [floorWorkStartedLookup, setFloorWorkStartedLookup] = useState<Record<string, boolean>>({})
  const [floorStageCompletedLookup, setFloorStageCompletedLookup] = useState<Record<string, boolean>>({})
  const [floorPrimaryRow, setFloorPrimaryRow] = useState<BodyshopFloorPrimaryRow | null>(null)
  const [initialFloorByCardId, setInitialFloorByCardId] = useState<Record<number, 'Floor 2' | 'Floor 3'>>({})
  const [loadingFloorPrimary, setLoadingFloorPrimary] = useState(false)
  const [pendingFloorScrollRole, setPendingFloorScrollRole] = useState<FloorRole | null>(null)
  const [highlightedFloorRole, setHighlightedFloorRole] = useState<FloorRole | null>(null)
  const [uploadingAdditionalApprovalPhoto, setUploadingAdditionalApprovalPhoto] = useState(false)
  const [additionalApprovalPhotoPartIndex, setAdditionalApprovalPhotoPartIndex] = useState<number | null>(null)
  const [editingApprovedParts, setEditingApprovedParts] = useState(false)
  const [tempApprovedParts, setTempApprovedParts] = useState<ApprovedPartInitial[]>([])
  const [savingApprovedParts, setSavingApprovedParts] = useState(false)
  const [userScopeResolved, setUserScopeResolved] = useState(false)
  const [isAdminLikeUser, setIsAdminLikeUser] = useState(false)
  const [authUserEmail, setAuthUserEmail] = useState('')
  const [preBillingWaiveSaving, setPreBillingWaiveSaving] = useState(false)
  const [hasBodyshopSaAccess, setHasBodyshopSaAccess] = useState(false)
  const [hasBodyshopSsaAccess, setHasBodyshopSsaAccess] = useState(false)
  const [hasBodyshopSurveyAccess, setHasBodyshopSurveyAccess] = useState(false)
  const [hasBodyshopRepairModuleAccess, setHasBodyshopRepairModuleAccess] = useState(false)
  const [hasBodyshopFloorAccess, setHasBodyshopFloorAccess] = useState(false)
  const [hasBodyshopManagerAccess, setHasBodyshopManagerAccess] = useState(false)
  const [hasBodyshopSurveyVerifyModuleAccess, setHasBodyshopSurveyVerifyModuleAccess] = useState(false)
  const [managerVerifyRemarkDraft, setManagerVerifyRemarkDraft] = useState('')
  const [verifyDocPreviewByKey, setVerifyDocPreviewByKey] = useState<Partial<Record<BodyshopDocKey, VerifyDocPreviewEntry>>>({})
  const [expandedVerifyPreviewKey, setExpandedVerifyPreviewKey] = useState<BodyshopDocKey | null>(null)
  const [bodyshopSaCodesForUser, setBodyshopSaCodesForUser] = useState<string[]>([])
  const [bodyshopSsaBranchesForUser, setBodyshopSsaBranchesForUser] = useState<string[]>([])
  const [bodyshopSurveyBranchesForUser, setBodyshopSurveyBranchesForUser] = useState<string[]>([])
  const [currentUserDisplayName, setCurrentUserDisplayName] = useState('')
  const intakePhotoInputRef = useRef<HTMLInputElement | null>(null)
  const bodyshopDocInputRef = useRef<HTMLInputElement | null>(null)
  const additionalApprovalPhotoInputRef = useRef<HTMLInputElement | null>(null)
  const browseSnapshotRef = useRef<BrowseFilterSnapshot | null>(null)
  const browseFiltersRef = useRef<BrowseFilterSnapshot>({
    dateRange: currentMonthRange(),
    branchFilter: 'all',
    advisorFilter: 'all',
    statusFilter: 'active',
    stageFilter: 'all',
    pipelineFilter: 'all',
  })
  const autoAdvanceDocsLockRef = useRef(false)
  const autoAdvanceSurveyCustomerLockRef = useRef(false)
  const autoAdvanceStage11LockRef = useRef<Record<number, boolean>>({})
  const floorRoleRowRefs = useRef<Record<FloorRole, HTMLTableRowElement | null>>({
    FLOOR_INCHARGE: null,
    DENTOR: null,
    DENTOR_HELPER: null,
    PAINTER: null,
    PAINTER_HELPER: null,
    TECHNICIAN: null,
    RUBBING: null,
    EDP: null,
    PARTS_INCHARGE: null,
  })
  const floorRoleHighlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // new form
  const [nf, setNf] = useState<{
    job_card_no: string
    reg_number: string
    customer_name: string
    customer_phone: string
    customer_type: CustomerType | ''
    branch: string
    sa_name: string
  }>({
    job_card_no: '', reg_number: '', customer_name: '', customer_phone: '',
    customer_type: '', branch: '', sa_name: '',
  })

  browseFiltersRef.current = {
    dateRange,
    branchFilter,
    advisorFilter,
    statusFilter,
    stageFilter,
    pipelineFilter,
  }

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(search.trim())
    }, REPAIR_LOOKUP_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [search])

  useEffect(() => {
    const q = (searchParams.get('q') ?? '').trim()
    if (q.length >= REPAIR_LOOKUP_MIN_CHARS) setSearch(q)
  }, [searchParams])

  useEffect(() => {
    const wantLookup = debouncedSearch.length >= REPAIR_LOOKUP_MIN_CHARS
    if (wantLookup && !lookupSession) {
      browseSnapshotRef.current = browseFiltersRef.current
      setLookupSession(true)
      setDateRange({ from: '', to: '' })
      setBranchFilter('all')
      setAdvisorFilter('all')
      setStatusFilter('all')
      setStageFilter('all')
      setPipelineFilter('all')
      return
    }
    if (!wantLookup && lookupSession) {
      const snap = browseSnapshotRef.current
      browseSnapshotRef.current = null
      setLookupSession(false)
      if (snap) {
        setDateRange(snap.dateRange)
        setBranchFilter(snap.branchFilter)
        setAdvisorFilter(snap.advisorFilter)
        setStatusFilter(snap.statusFilter)
        setStageFilter(snap.stageFilter)
        setPipelineFilter(snap.pipelineFilter)
      }
    }
  }, [debouncedSearch, lookupSession])

  useEffect(() => {
    if (!userScopeResolved) return
    if (debouncedSearch.length >= REPAIR_LOOKUP_MIN_CHARS) {
      void load({ searchQuery: debouncedSearch })
      return
    }
    if (lookupSession) return
    void load()
  }, [
    dateRange,
    debouncedSearch,
    lookupSession,
    userScopeResolved,
    isAdminLikeUser,
    bodyshopSaCodesForUser,
    bodyshopSsaBranchesForUser,
    bodyshopSurveyBranchesForUser,
    branchFilter,
    statusFilter,
  ])

  const reloadTrackerGaps = async () => {
    if (!userScopeResolved || lookupSession) return
    setTrackerGapsLoading(true)
    setTrackerGapsError(null)
    try {
      const from = String(dateRange.from ?? '').trim()
      const to = String(dateRange.to ?? '').trim()
      const rows = await listTrackerGaps({
        from: from || undefined,
        to: to || undefined,
        branch: branchFilter,
        includeInvoicePending: true,
      })
      setTrackerGapRows(rows)
    } catch (e) {
      setTrackerGapRows([])
      setTrackerGapsError(e instanceof Error ? e.message : 'Could not load tracker gaps')
    } finally {
      setTrackerGapsLoading(false)
    }
  }

  useEffect(() => {
    let cancelled = false
    void (async () => {
      if (cancelled) return
      await reloadTrackerGaps()
    })()
    return () => { cancelled = true }
  }, [userScopeResolved, lookupSession, dateRange.from, dateRange.to, branchFilter])

  const reloadClaimMismatches = async () => {
    if (!userScopeResolved || lookupSession) return
    setClaimMismatchLoading(true)
    setClaimMismatchError(null)
    try {
      const rows = await listClaimIntimationMismatches({ branch: branchFilter })
      setClaimMismatchRows(rows)
    } catch (e) {
      setClaimMismatchRows([])
      setClaimMismatchError(e instanceof Error ? e.message : 'Could not load claim mismatches')
    } finally {
      setClaimMismatchLoading(false)
    }
  }

  useEffect(() => {
    let cancelled = false
    void (async () => {
      if (cancelled) return
      await reloadClaimMismatches()
    })()
    return () => { cancelled = true }
  }, [userScopeResolved, lookupSession, branchFilter])

  useEffect(() => {
    if (!dataHealthOpen || !isAdminLikeUser) return
    let cancelled = false
    setIntegrityLoading(true)
    setIntegrityError(null)
    ;(async () => {
      try {
        const rows = await getBodyshopIntegritySummary()
        if (!cancelled) setIntegritySummary(rows)
      } catch (e) {
        if (!cancelled) {
          setIntegritySummary([])
          setIntegrityError(e instanceof Error ? e.message : 'Could not load data health')
        }
      } finally {
        if (!cancelled) setIntegrityLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [dataHealthOpen, isAdminLikeUser])

  useEffect(() => {
    let cancelled = false

    ;(async () => {
      const ids = Array.from(new Set(
        cards
          .map((card) => Number(card.id))
          .filter((id) => Number.isFinite(id) && id > 0),
      ))

      if (ids.length === 0) {
        if (!cancelled) {
          setProjectionPendingStagesByCard({})
          setProjectionPendingLoaded(true)
        }
        return
      }

      const nextMap: Record<number, Set<number>> = {}

      try {
        for (let i = 0; i < ids.length; i += 500) {
          const chunk = ids.slice(i, i + 500)
          const { data, error } = await supabase
            .from('bodyshop_stage_worklist_projection')
            .select('repair_card_id, stage_no, is_pending')
            .eq('is_pending', true)
            .in('repair_card_id', chunk)

          if (error) throw error

          ;((data ?? []) as BodyshopStageWorklistProjectionRow[]).forEach((row) => {
            const cardId = Number(row.repair_card_id)
            const stageNo = Number(row.stage_no)
            if (!Number.isFinite(cardId) || cardId <= 0) return
            if (!Number.isFinite(stageNo) || stageNo < 1 || stageNo > 18) return
            if (!nextMap[cardId]) nextMap[cardId] = new Set<number>()
            if (row.is_pending) nextMap[cardId].add(stageNo)
          })
        }

        if (cancelled) return
        const normalized: Record<number, number[]> = {}
        Object.entries(nextMap).forEach(([cardIdText, stagesSet]) => {
          normalized[Number(cardIdText)] = Array.from(stagesSet.values()).sort((a, b) => a - b)
        })
        setProjectionPendingStagesByCard(normalized)
        setProjectionPendingLoaded(true)
      } catch {
        if (cancelled) return
        // Keep legacy stage logic active if projection objects are unavailable.
        setProjectionPendingStagesByCard({})
        setProjectionPendingLoaded(false)
      }
    })()

    return () => {
      cancelled = true
    }
  }, [cards])

  useEffect(() => {
    let cancelled = false

    ;(async () => {
      try {
        const { data: sessionData } = await getCachedSession()
        const userId = sessionData.session?.user?.id ?? null
        const sessionEmail = String(sessionData.session?.user?.email ?? '').trim().toLowerCase()

        if (!userId) {
          setAuthUserEmail('')
          if (cancelled) return
          setIsAdminLikeUser(false)
          setHasBodyshopSaAccess(false)
          setHasBodyshopSsaAccess(false)
          setHasBodyshopSurveyAccess(false)
          setHasBodyshopRepairModuleAccess(false)
          setHasBodyshopFloorAccess(false)
          setHasBodyshopManagerAccess(false)
          setHasBodyshopSurveyVerifyModuleAccess(false)
          setBodyshopSaCodesForUser([])
          setBodyshopSsaBranchesForUser([])
          setBodyshopSurveyBranchesForUser([])
          setCurrentUserDisplayName('')
          setUserScopeResolved(true)
          return
        }

        const [profileRes, scopeRes, repairViewRes, repairModifyRes, surveyVerifyModifyRes] = await Promise.all([
          supabase
            .from('users')
            .select('role, is_active, full_name')
            .eq('id', userId)
            .maybeSingle(),
          supabase.rpc('get_my_bodyshop_employee_scope'),
          supabase.rpc('has_module_view', { p_module: 'bodyshop_repair' }),
          supabase.rpc('has_module_modify', { p_module: 'bodyshop_repair' }),
          supabase.rpc('has_module_modify', { p_module: 'bodyshop_survey_verify' }),
        ])

        if (!cancelled) setAuthUserEmail(sessionEmail)

        const profile = profileRes.data
        const scopeRows = (scopeRes.data ?? []) as Array<{
          employee_code?: string | null
          department?: string | null
          role?: string | null
          location?: string | null
          fuel_type?: string | null
        }>

        const userRole = normalizeAccessToken((profile as { role?: string | null } | null)?.role)
        const userIsActive = (profile as { is_active?: boolean | null } | null)?.is_active === true
        const displayName = String((profile as { full_name?: string | null } | null)?.full_name ?? '').trim()
        const nextIsAdminLike = (userRole === 'ADMIN' || userRole === 'SUPER ADMIN') && userIsActive

        const linkedCodes = scopeRows
          .map((row) => String(row.employee_code ?? '').trim().toUpperCase())
          .filter(Boolean)

        const saCodes = Array.from(new Set(linkedCodes))
        const bodyshopRows = scopeRows.filter((row) => isBodyshopDepartment(row.department))
        const hasSaRoleFromMaster = bodyshopRows.some((row) => isBodyshopSaRole(row.role))
        const hasSsaRoleFromMaster = bodyshopRows.some((row) => isBodyshopSsaRole(row.role))
        const hasSurveyRoleFromMaster = bodyshopRows.some((row) => isBodyshopSurveyRole(row.role))
        const hasFloorRoleFromMaster = bodyshopRows.some((row) => isBodyshopFloorInchargeRole(row.role))
        const hasManagerRoleFromMaster = bodyshopRows.some((row) => isBodyshopManagerRole(row.role))

        // For SSA, extract assigned branches from location field
        const ssaBranches = Array.from(
          new Set(
            bodyshopRows
              .filter((row) => isBodyshopSsaRole(row.role))
              .map((row) => String(row.location ?? '').trim())
              .filter(Boolean),
          ),
        )
        const surveyBranches = Array.from(
          new Set(
            bodyshopRows
              .filter((row) => isBodyshopSurveyRole(row.role))
              .map((row) => String(row.location ?? '').trim())
              .filter(Boolean),
          ),
        )

        const hasSaRole = hasSaRoleFromMaster
        const hasSsaRole = hasSsaRoleFromMaster
        const hasSurveyRole = hasSurveyRoleFromMaster
        const hasFloorRole = hasFloorRoleFromMaster
        const hasRepairModuleAccess =
          repairViewRes.data === true || repairModifyRes.data === true
        const hasSurveyVerifyModuleAccess = surveyVerifyModifyRes.data === true

        if (cancelled) return
        setIsAdminLikeUser(nextIsAdminLike)
        setHasBodyshopSaAccess(hasSaRole)
        setHasBodyshopSsaAccess(hasSsaRole)
        setHasBodyshopSurveyAccess(hasSurveyRole)
        setHasBodyshopRepairModuleAccess(hasRepairModuleAccess)
        setHasBodyshopFloorAccess(hasFloorRole)
        setHasBodyshopManagerAccess(hasManagerRoleFromMaster)
        setHasBodyshopSurveyVerifyModuleAccess(hasSurveyVerifyModuleAccess)
        setBodyshopSaCodesForUser(saCodes)
        setBodyshopSsaBranchesForUser(ssaBranches)
        setBodyshopSurveyBranchesForUser(surveyBranches)
        setCurrentUserDisplayName(displayName)
        setUserScopeResolved(true)
      } catch {
        if (cancelled) return
        setIsAdminLikeUser(false)
        setHasBodyshopSaAccess(false)
        setHasBodyshopSsaAccess(false)
        setHasBodyshopSurveyAccess(false)
        setHasBodyshopRepairModuleAccess(false)
        setHasBodyshopFloorAccess(false)
        setHasBodyshopManagerAccess(false)
        setHasBodyshopSurveyVerifyModuleAccess(false)
        setBodyshopSaCodesForUser([])
        setBodyshopSsaBranchesForUser([])
        setBodyshopSurveyBranchesForUser([])
        setCurrentUserDisplayName('')
        setUserScopeResolved(true)
      }
    })()

    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    setManagerVerifyRemarkDraft(String(selected?.bodyshop_survey_manager_verify_remark ?? ''))
  }, [selected?.id, selected?.bodyshop_survey_manager_verify_remark])

  useEffect(() => {
    if (!userScopeResolved) return

    let cancelled = false

    ;(async () => {
      const shouldHaveSurveyorAccess =
        isAdminLikeUser
        || hasBodyshopSurveyAccess
        || hasBodyshopSaAccess
        || hasBodyshopSsaAccess
        || hasBodyshopRepairModuleAccess
      if (!shouldHaveSurveyorAccess) {
        setBodyshopSurveyors([])
        return
      }

      const maxAttempts = 3
      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        const result = await listBodyshopSurveyors()
        if (cancelled) return

        if (result.error || !result.data) {
          if (attempt === maxAttempts) {
            setBodyshopSurveyors([])
            return
          }
          await new Promise((resolve) => setTimeout(resolve, 350 * attempt))
          continue
        }

        const nextRows = result.data

        if (nextRows.length > 0 || attempt === maxAttempts) {
          setBodyshopSurveyors(nextRows)
          return
        }

        await new Promise((resolve) => setTimeout(resolve, 350 * attempt))
      }
    })()

    return () => {
      cancelled = true
    }
  }, [userScopeResolved, isAdminLikeUser, hasBodyshopSurveyAccess, hasBodyshopSaAccess, hasBodyshopSsaAccess, hasBodyshopRepairModuleAccess])

  useEffect(() => {
    let cancelled = false
    void listActiveInsuranceCompanies()
      .then((rows) => {
        if (!cancelled) setInsuranceCatalog(rows)
      })
      .catch(() => {
        if (!cancelled) setInsuranceCatalog([])
      })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    const receptionEntryId = Number(selected?.reception_entry_id)
    if (!selected || !Number.isFinite(receptionEntryId) || receptionEntryId <= 0) {
      setSelectedReception(null)
      setReceivingSaveError(null)
      return
    }

    let cancelled = false

    ;(async () => {
      setLoadingSelectedReception(true)
      const result = await getReceptionEntryById(receptionEntryId)

      if (cancelled) return

      if (result.error || !result.data) {
        console.warn('[BodyshopSA:KM] reception-load failed', {
          receptionEntryId,
          errorMessage: result.error ?? null,
          hasData: Boolean(result.data),
        })
        setSelectedReception(null)
        setLoadingSelectedReception(false)
        return
      }

      const data = result.data

      console.debug('[BodyshopSA:KM] reception-load success', {
        receptionEntryId,
        km_reading: (data as ReceptionVehicleSnapshot).km_reading ?? null,
        jc_number: (data as ReceptionVehicleSnapshot).jc_number ?? null,
      })

      setSelectedReception(data as ReceptionVehicleSnapshot)
      setKmDraft(data.km_reading == null ? '' : String(data.km_reading))
      setJcDraft(String(data.jc_number ?? '').trim().toUpperCase())
      setReceivingSaveError(null)
      setLoadingSelectedReception(false)
    })()

    return () => {
      cancelled = true
    }
  }, [selected?.id, selected?.reception_entry_id])

  useEffect(() => {
    if (!selected?.id) {
      setBodyshopDocsByKey({})
      setBodyshopDocsLoadError(null)
      return
    }

    void loadBodyshopDocuments(selected.id, selected.reception_entry_id, selected.reg_number)
  }, [selected?.id, selected?.reception_entry_id, selected?.reg_number])

  useEffect(() => {
    if ((detailTab !== 'survey' && detailTab !== 'verify') || !selected?.id) return

    const cardId = selected.id
    let cancelled = false

    const tick = () => {
      if (cancelled) return
      void refreshSelectedSurveyCustomerStatus({ silent: true })
    }

    tick()
    const intervalId = window.setInterval(tick, 5000)

    const onVisible = () => {
      if (document.visibilityState === 'visible') tick()
    }
    window.addEventListener('focus', tick)
    document.addEventListener('visibilitychange', onVisible)

    const channel = supabase
      .channel(`brx-survey-customer-status-${cardId}`)
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'bodyshop_repair_cards',
          filter: `id=eq.${cardId}`,
        },
        (payload) => {
          if (cancelled) return
          const row = payload.new as RepairCard
          const patch: Pick<
            RepairCard,
            'customer_survey_approval_status' | 'customer_survey_rejection_reason' | 'customer_survey_decided_at' | 'doc_survey_approval'
          > = {
            customer_survey_approval_status: row.customer_survey_approval_status ?? null,
            customer_survey_rejection_reason: row.customer_survey_rejection_reason ?? null,
            customer_survey_decided_at: row.customer_survey_decided_at ?? null,
            doc_survey_approval: Boolean(row.doc_survey_approval),
          }
          setSelected((prev) => (prev?.id === cardId ? { ...prev, ...patch } : prev))
          setCards((prev) => prev.map((c) => (c.id === cardId ? { ...c, ...patch } : c)))
        },
      )
      .subscribe()

    return () => {
      cancelled = true
      window.clearInterval(intervalId)
      window.removeEventListener('focus', tick)
      document.removeEventListener('visibilitychange', onVisible)
      void supabase.removeChannel(channel)
    }
  }, [detailTab, selected?.id])

  useEffect(() => {
    if (!selected?.id || selected.current_stage !== 5 || autoAdvanceDocsLockRef.current) return

    const ct = String(selected.customer_type ?? '').trim().toLowerCase()
    const noDocsRequired = ct === 'cash' || ct === 'foc' || ct === 'mechanical' || ct === 'paid'
    if (noDocsRequired) return

    const mandatoryDocs = isValidCustomerType(ct)
      ? BODYSHOP_DOCS.filter((d) => d.mandatoryFor.includes(ct as CustomerType))
      : []
    if (mandatoryDocs.length === 0) return

    const collectedMandatory = mandatoryDocs.filter((d) => advisorVerifiedDoc(selected, d.k)).length
    const allMandatoryDone = collectedMandatory === mandatoryDocs.length
    if (!allMandatoryDone) return

    autoAdvanceDocsLockRef.current = true

    void advanceStage(selected.id, selected)
      .then((updated) => {
        setSelected(updated)
        setCards((prev) => prev.map((c) => c.id === updated.id ? updated : c))
        toast_('Documentation complete. Stage moved to Estimation ✅')
      })
      .catch((e) => {
        toast_(e?.message ?? 'Failed to auto-move to Estimation', false)
      })
      .finally(() => {
        autoAdvanceDocsLockRef.current = false
      })
  }, [bodyshopDocsByKey, selected])

  useEffect(() => {
    if (!selected?.id || autoAdvanceSurveyCustomerLockRef.current) return
    if (Number(selected.current_stage ?? 0) > 9) return

    const customerSurvey = String(selected.customer_survey_approval_status ?? '').trim().toLowerCase()
    if (customerSurvey !== 'approved') return

    const floorAssigned = ['floor 2', 'floor 3'].includes(String(selected.bodyshop_floor ?? '').trim().toLowerCase())
    if (!floorAssigned) return

    const surveyDate = String(selected.survey_date ?? '').trim()
    if (!surveyDate) return

    const surveyStatus = String(selected.survey_status ?? '').trim().toLowerCase()
    if (surveyStatus !== 'hold' && surveyStatus !== 'approved') return

    const holdReason = String(selected.survey_hold_reason ?? '').trim()
    if (surveyStatus === 'hold' && !holdReason) return

    autoAdvanceSurveyCustomerLockRef.current = true

    void updateRepairCard(selected.id, {
      current_stage: 10,
      current_stage_name: STAGE_LABELS[10] ?? 'Assign Floor',
    })
      .then((updated) => {
        setSelected(updated)
        setCards((prev) => prev.map((c) => (c.id === updated.id ? updated : c)))
      })
      .catch(() => {
        // DB trigger/RPC may already have advanced the pointer after customer approval.
      })
      .finally(() => {
        autoAdvanceSurveyCustomerLockRef.current = false
      })
  }, [
    selected?.id,
    selected?.current_stage,
    selected?.customer_survey_approval_status,
    selected?.bodyshop_floor,
    selected?.survey_date,
    selected?.survey_status,
    selected?.survey_hold_reason,
  ])

  useEffect(() => {
    if (!selected) {
      setFloorPrimaryRow(null)
      return
    }

    const jcNumber = String(selected.job_card_no ?? '').trim().toUpperCase()
    if (!jcNumber) {
      setFloorPrimaryRow(null)
      return
    }

    let cancelled = false

    ;(async () => {
      setLoadingFloorPrimary(true)

      const selectColumns = [
        'id',
        'job_card_number',
        'repair_card_id',
        'supervisor_employee_code', 'supervisor_employee_name',
        'dentor_employee_code', 'dentor_employee_name',
        'dentor_helper_employee_code', 'dentor_helper_employee_name',
        'painter_employee_code', 'painter_employee_name',
        'painter_helper_employee_code', 'painter_helper_employee_name',
        'technician_employee_code', 'technician_employee_name',
        'rubbing_employee_code', 'rubbing_employee_name',
        'edp_employee_code', 'edp_employee_name',
        'parts_incharge_employee_code', 'parts_incharge_employee_name',
        'supervisor_work_status', 'dentor_work_status', 'dentor_helper_work_status',
        'painter_work_status', 'painter_helper_work_status', 'technician_work_status',
        'rubbing_work_status', 'edp_work_status', 'parts_incharge_work_status',
        'supervisor_remark', 'dentor_remark', 'dentor_helper_remark',
        'painter_remark', 'painter_helper_remark', 'technician_remark',
        'rubbing_remark', 'edp_remark', 'parts_incharge_remark',
        'supervisor_in_ts', 'dentor_in_ts', 'dentor_helper_in_ts',
        'painter_in_ts', 'painter_helper_in_ts', 'technician_in_ts',
        'rubbing_in_ts', 'edp_in_ts', 'parts_incharge_in_ts',
        'supervisor_out_ts', 'dentor_out_ts', 'dentor_helper_out_ts',
        'painter_out_ts', 'painter_helper_out_ts', 'technician_out_ts',
        'rubbing_out_ts', 'edp_out_ts', 'parts_incharge_out_ts',
        'supervisor_completed_by', 'dentor_completed_by', 'dentor_helper_completed_by',
        'painter_completed_by', 'painter_helper_completed_by', 'technician_completed_by',
        'rubbing_completed_by', 'edp_completed_by', 'parts_incharge_completed_by',
        'bs_floor_completed_at', 'bs_floor_completed_by',
      ].join(', ')

      const byJcRes = await supabase
        .from('bodyshop_assignments')
        .select(selectColumns)
        .eq('is_active', true)
        .eq('job_card_number', jcNumber)
        .order('updated_at', { ascending: false })
        .limit(1)

      const byJcRows = (byJcRes.data ?? []) as unknown as BodyshopFloorPrimaryRow[]
      let row = byJcRows[0] ?? null

      if (!row && selected.id) {
        const byRepairIdRes = await supabase
          .from('bodyshop_assignments')
          .select(selectColumns)
          .eq('is_active', true)
          .eq('repair_card_id', selected.id)
          .order('updated_at', { ascending: false })
          .limit(1)

        const byRepairRows = (byRepairIdRes.data ?? []) as unknown as BodyshopFloorPrimaryRow[]
        row = byRepairRows[0] ?? null
      }

      if (cancelled) return

      setFloorPrimaryRow(row)
      setLoadingFloorPrimary(false)
    })()

    return () => {
      cancelled = true
    }
  }, [selected])

  const floorRoleSnapshots = useMemo<FloorRoleSnapshot[]>(() => {
    return FLOOR_ROLES.map((role) => {
      const cols = FLOOR_ROLE_COLUMNS[role]
      const row = floorPrimaryRow
      const employeeCode = (row?.[cols.employeeCode] as string | null) ?? null
      const employeeName = (row?.[cols.employeeName] as string | null) ?? null
      const assigned = Boolean(employeeCode && employeeName)
      const rawStatus = String((row?.[cols.workStatus] as string | null) ?? '').trim().toLowerCase()
      const isNotRequired =
        String(employeeCode ?? '').trim().toUpperCase() === 'NOT_REQUIRED' ||
        rawStatus === 'not_required'

      if (!assigned || isNotRequired) {
        return {
          role,
          roleLabel: FLOOR_ROLE_META[role].label,
          assigned: false,
          employeeCode: null,
          employeeName: null,
          normalizedStatus: null,
          displayStatus: 'Not Required',
          inTs: null,
          outTs: null,
          reason: null,
          doneAt: null,
          doneBy: null,
        }
      }

      const normalizedStatus: FloorRoleSnapshot['normalizedStatus'] =
        rawStatus === 'hold' || rawStatus === 'completed' ? rawStatus : 'work_inprocess'
      const outTs = (row?.[cols.outTs] as string | null) ?? null
      const remark = String((row?.[cols.remark] as string | null) ?? '').trim() || null

      return {
        role,
        roleLabel: FLOOR_ROLE_META[role].label,
        assigned: true,
        employeeCode,
        employeeName,
        normalizedStatus,
        displayStatus: normalizedStatus === 'hold' ? 'Hold' : normalizedStatus === 'completed' ? 'Completed' : 'Work In Process',
        inTs: (row?.[cols.inTs] as string | null) ?? null,
        outTs,
        reason: normalizedStatus === 'hold' ? remark : null,
        doneAt: null,
        doneBy: null,
      }
    })
  }, [floorPrimaryRow])

  const floorParentStatus = useMemo<'Unassigned' | 'In Process' | 'Hold' | 'Completed'>(() => {
    if (hasFloorStageCompletedInPrimaryRow(floorPrimaryRow)) return 'Completed'
    const assigned = floorRoleSnapshots.filter((r) => r.assigned)
    if (assigned.length === 0) return 'Unassigned'
    if (assigned.some((r) => r.normalizedStatus === 'hold')) return 'Hold'
    if (assigned.every((r) => r.normalizedStatus === 'completed')) return 'Completed'
    return 'In Process'
  }, [floorPrimaryRow, floorRoleSnapshots])

  const floorWorkStarted = useMemo(() => {
    return hasFloorWorkStartedInPrimaryRow(floorPrimaryRow)
  }, [floorPrimaryRow])

  const floorStageCompleted = useMemo(() => {
    return hasFloorStageCompletedInPrimaryRow(floorPrimaryRow)
  }, [floorPrimaryRow])

  const derivedFloorStatusLabel = useMemo<'Unassigned' | 'Work In Process' | 'Hold' | 'Completed'>(() => {
    if (floorStageCompleted) return 'Completed'
    if (floorParentStatus === 'Hold') return 'Hold'
    if (floorWorkStarted) return 'Work In Process'
    return 'Unassigned'
  }, [floorStageCompleted, floorParentStatus, floorWorkStarted])

  const selectedAdditionalApproval = useMemo(() => {
    return parseAdditionalApprovalState(selected?.additional_approval)
  }, [selected?.additional_approval])

  const additionalApprovalRequested = selectedAdditionalApproval.status !== 'none'
  const additionalApprovalPending = selectedAdditionalApproval.status === 'pending'

  const selectedApprovedParts = useMemo(() => {
    return parseApprovedPartsState(selected?.approved_parts)
  }, [selected?.approved_parts])

  useEffect(() => {
    if (!selected) return
    if (selected.current_stage !== 11) return

    const stage12Done = (
      (selectedAdditionalApproval.partStates.length > 0 && selectedAdditionalApproval.pendingCount === 0)
      || (selectedAdditionalApproval.partStates.length === 0 && (selectedAdditionalApproval.status === 'approved' || selectedAdditionalApproval.status === 'rejected'))
      || selected.current_stage > 12
    )

    const canAutoAdvanceStage11 = floorStageCompleted && (!additionalApprovalRequested || stage12Done)
    if (!canAutoAdvanceStage11) return

    const cardId = Number(selected.id)
    if (!Number.isFinite(cardId) || cardId <= 0) return
    if (autoAdvanceStage11LockRef.current[cardId]) return

    autoAdvanceStage11LockRef.current[cardId] = true

    void (async () => {
      try {
        const updated = await updateRepairCard(cardId, {
          current_stage: 13,
          current_stage_name: STAGE_LABELS[13] ?? 'Quality Check',
        })

        setSelected(updated)
        setCards((prev) => prev.map((card) => card.id === updated.id ? updated : card))
        toast_('Stage 11 completed. Auto-moved to Stage 13 ✅')
        void reloadVisibleList()
      } catch (e) {
        // Allow retry if the update fails due to transient network or policy issues.
        delete autoAdvanceStage11LockRef.current[cardId]
        toast_(e?.message ?? 'Unable to auto-advance from Stage 11', false)
      }
    })()
  }, [selected, floorStageCompleted, additionalApprovalRequested, selectedAdditionalApproval])

  useEffect(() => {
    if (!selected) return
    const cardId = Number(selected.id)
    if (!Number.isFinite(cardId) || cardId <= 0) return
    const currentFloor = String(selected.bodyshop_floor ?? '').trim()
    if (currentFloor !== 'Floor 2' && currentFloor !== 'Floor 3') return

    setInitialFloorByCardId((prev) => {
      if (prev[cardId]) return prev
      return { ...prev, [cardId]: currentFloor }
    })
  }, [selected])

  useEffect(() => {
    if (detailTab !== 'floor' || !pendingFloorScrollRole || loadingFloorPrimary) return
    const target = floorRoleRowRefs.current[pendingFloorScrollRole]
    if (!target) return

    target.scrollIntoView({ behavior: 'smooth', block: 'center' })
    setHighlightedFloorRole(pendingFloorScrollRole)
    setPendingFloorScrollRole(null)

    if (floorRoleHighlightTimerRef.current) {
      clearTimeout(floorRoleHighlightTimerRef.current)
    }
    floorRoleHighlightTimerRef.current = setTimeout(() => {
      setHighlightedFloorRole(null)
    }, 1800)
  }, [detailTab, pendingFloorScrollRole, loadingFloorPrimary, floorRoleSnapshots])

  useEffect(() => {
    return () => {
      if (floorRoleHighlightTimerRef.current) {
        clearTimeout(floorRoleHighlightTimerRef.current)
      }
    }
  }, [])

  type AccidentReceptionRow = {
    id: number
    jc_number: string | null
    reg_number: string | null
    owner_name: string | null
    owner_phone: string | null
    sa_employee_code: string | null
    sa_name: string | null
    sa_display_name: string | null
    branch: string | null
    created_at: string | null
  }

  function intakeKey(row: { jc_number: string | null; reg_number: string | null }) {
    const jc = String(row.jc_number ?? '').trim().toUpperCase()
    if (jc) return jc
    const reg = String(row.reg_number ?? '').trim().toUpperCase()
    return reg
  }

  async function fetchAccidentReceptionRows(options: {
    fromDate: string
    toDate: string
    saCodes?: string[] | null
    saNames?: string[] | null
    branches?: string[] | null
    applySaScope: boolean
  }): Promise<{ data: AccidentReceptionRow[] | null; error: unknown | null }> {
    const result = await listAccidentReceptionEntriesByDateRange(
      { from: options.fromDate, to: options.toDate },
      { allTimeWhenEmpty: true },
    )

    if (result.error) return { data: null, error: result.error }

    let rows = (result.data ?? []).map((row) => ({
      id: row.id,
      jc_number: row.jc_number,
      reg_number: row.reg_number,
      owner_name: row.owner_name,
      owner_phone: row.owner_phone,
      sa_employee_code: row.sa_employee_code,
      sa_name: row.sa_name,
      sa_display_name: row.sa_display_name,
      branch: row.branch,
      created_at: row.created_at,
    })) as AccidentReceptionRow[]

    if (options.applySaScope) {
      const scopedSaCodes = new Set((options.saCodes ?? []).map((v) => String(v ?? '').trim().toUpperCase()).filter(Boolean))
      const scopedSaNames = new Set((options.saNames ?? []).map((v) => String(v ?? '').trim().toLowerCase()).filter(Boolean))

      if (scopedSaCodes.size > 0 || scopedSaNames.size > 0) {
        rows = rows.filter((row) => {
          const code = String(row.sa_employee_code ?? '').trim().toUpperCase()
          const name = String(row.sa_name ?? '').trim().toLowerCase()
          const displayName = String(row.sa_display_name ?? '').trim().toLowerCase()
          return (scopedSaCodes.size > 0 && scopedSaCodes.has(code))
            || (scopedSaNames.size > 0 && (scopedSaNames.has(name) || scopedSaNames.has(displayName)))
        })
      }
    }

    if ((options.branches ?? []).length > 0) {
      const branchSet = new Set((options.branches ?? []).map((v) => String(v ?? '').trim()).filter(Boolean))
      rows = rows.filter((row) => branchSet.has(String(row.branch ?? '').trim()))
    }

    return { data: rows, error: null }
  }

  function reloadVisibleList() {
    const q = debouncedSearch.trim()
    if (q.length >= REPAIR_LOOKUP_MIN_CHARS) {
      void load({ searchQuery: q })
      return
    }
    void load()
  }

  async function load(options?: { searchQuery?: string }) {
    setLoading(true)
    try {
      // For SA role: always include SA-code visibility for mapped users.
      // Some users may have mixed SA + SSA/SURVEY mappings; do not disable SA scope in that case.
      const scopedSaCodes = !isAdminLikeUser && hasBodyshopSaAccess
        ? Array.from(new Set(bodyshopSaCodesForUser.map((code) => String(code ?? '').trim().toUpperCase()).filter(Boolean)))
        : null
      const scopedSaNames = !isAdminLikeUser && hasBodyshopSaAccess
        ? Array.from(new Set([String(currentUserDisplayName ?? '').trim()].filter(Boolean)))
        : null

      // For SSA role: use branch filtering
      const scopedSsaBranches = !isAdminLikeUser && hasBodyshopSsaAccess
        ? Array.from(new Set(bodyshopSsaBranchesForUser.map((b) => String(b ?? '').trim()).filter(Boolean)))
        : null
      // For SURVEY role: same branch-based visibility as SSA
      const scopedSurveyBranches = !isAdminLikeUser && hasBodyshopSurveyAccess
        ? Array.from(new Set(bodyshopSurveyBranchesForUser.map((b) => String(b ?? '').trim()).filter(Boolean)))
        : null
      const scopedBranches = Array.from(new Set([
        ...(scopedSsaBranches ?? []),
        ...(scopedSurveyBranches ?? []),
      ]))

      const hasNoDerivedScope =
        !isAdminLikeUser
        && (!scopedSaCodes || scopedSaCodes.length === 0)
        && (!scopedSaNames || scopedSaNames.length === 0)
        && scopedBranches.length === 0

      if (hasNoDerivedScope) {
        // Fallback to server-side RLS visibility instead of hard-empty UI.
        // This prevents false 0-row states when scope RPC data is temporarily incomplete.
        console.warn('[BodyshopRepair] No derived scope from employee links; falling back to RLS-scoped query')
      }

      const lookupQuery = (options?.searchQuery ?? '').trim()
      const isLookupLoad = lookupQuery.length >= REPAIR_LOOKUP_MIN_CHARS
      let mergedData: RepairCard[] = []

      if (isLookupLoad) {
        mergedData = await searchRepairCards({
          query: lookupQuery,
          saCodes: scopedSaCodes ?? undefined,
          saNames: scopedSaNames ?? undefined,
          branches: scopedBranches.length > 0 ? scopedBranches : undefined,
        })
      } else {
      const [data, accidentRes] = await Promise.all([
        listRepairCards({
          from: dateRange.from,
          to: dateRange.to,
          branch: branchFilter !== 'all' ? branchFilter : undefined,
          status: statusFilter !== 'all' ? statusFilter : undefined,
          saCodes: scopedSaCodes ?? undefined,
          saNames: scopedSaNames ?? undefined,
          branches: scopedBranches.length > 0 ? scopedBranches : undefined,
        }),
        fetchAccidentReceptionRows({
          fromDate: dateRange.from,
          toDate: dateRange.to,
          saCodes: scopedSaCodes,
          saNames: scopedSaNames,
          branches: scopedBranches,
          applySaScope: true,
        }),
      ])

      let accidentRows = ((accidentRes.data ?? []) as AccidentReceptionRow[])
        .filter((row) => Boolean(intakeKey(row)))

      if (accidentRows.length === 0 && !isAdminLikeUser && hasBodyshopSaAccess) {
        // Fallback: rely on server-side RLS for SA visibility when local SA filters are too strict.
        const accidentRlsRes = await fetchAccidentReceptionRows({
          fromDate: dateRange.from,
          toDate: dateRange.to,
          branches: scopedBranches,
          applySaScope: false,
        })
        accidentRows = ((accidentRlsRes.data ?? []) as AccidentReceptionRow[])
          .filter((row) => Boolean(intakeKey(row)))
      }

      const accidentByReceptionId = new Map<number, AccidentReceptionRow>()
      accidentRows.forEach((row) => {
        const id = Number(row.id)
        if (Number.isFinite(id) && id > 0) accidentByReceptionId.set(id, row)
      })
      const receptionIds = accidentRows.map((row) => row.id)
      const accidentKeys = Array.from(
        new Set(accidentRows.map((row) => intakeKey(row)).filter(Boolean)),
      )

      const existingKeys = new Set<string>()
      const existingReceptionIds = new Set<number>()
      let existingByReceptionRows: Array<{
        id: number
        reception_entry_id?: number | null
        sa_employee_code?: string | null
        sa_name?: string | null
      }> = []
      if (receptionIds.length > 0 || accidentKeys.length > 0) {
        const [existingByReceptionRes, existingByJcRes] = await Promise.all([
          receptionIds.length > 0
            ? supabase
                .from('bodyshop_repair_cards')
                .select('id, reception_entry_id, sa_employee_code, sa_name')
                .in('reception_entry_id', receptionIds)
            : Promise.resolve({ data: [] as Array<{ id: number; reception_entry_id?: number | null; sa_employee_code?: string | null; sa_name?: string | null }> }),
          supabase
            .from('bodyshop_repair_cards')
            .select('job_card_no, reg_number')
            .in('job_card_no', accidentKeys),
        ])

        existingByReceptionRows = (existingByReceptionRes.data ?? []) as Array<{
          id: number
          reception_entry_id?: number | null
          sa_employee_code?: string | null
          sa_name?: string | null
        }>

        existingByReceptionRows.forEach((row) => {
          const receptionId = Number(row.reception_entry_id)
          if (Number.isFinite(receptionId)) existingReceptionIds.add(receptionId)
        })

        const existingCards =
          ((existingByJcRes.data ?? []) as Array<{ job_card_no?: string | null; reg_number?: string | null }>)

        existingCards.forEach((row) => {
          const jcKey = String(row.job_card_no ?? '').trim().toUpperCase()
          const regKey = String(row.reg_number ?? '').trim().toUpperCase()
          if (jcKey) existingKeys.add(jcKey)
          if (regKey) existingKeys.add(regKey)
        })
      }

      const seenInsert = new Set<string>()
      const toInsert = accidentRows
        .map((row) => {
          if (existingReceptionIds.has(row.id)) return null
          const key = intakeKey(row)
          if (!key || existingKeys.has(key) || seenInsert.has(key)) return null
          seenInsert.add(key)
          return {
            reception_entry_id: row.id,
            job_card_no: key,
            reg_number: row.reg_number,
            customer_name: row.owner_name,
            customer_phone: row.owner_phone,
            branch: row.branch,
            sa_employee_code: row.sa_employee_code,
            sa_name: row.sa_display_name ?? row.sa_name,
            current_stage: 1,
            current_stage_name: 'Vehicle Receiving',
            overall_status: 'active',
            received_at: row.created_at ?? new Date().toISOString(),
          }
        })
        .filter(Boolean) as Array<Record<string, unknown>>

      if (toInsert.length > 0) {
        await supabase.from('bodyshop_repair_cards').insert(toInsert)
      }

      // Heal existing cards that were created with stale/null SA mapping so scoped users can see them.
      const rowsToHeal = existingByReceptionRows
        .map((card) => {
          const receptionId = Number(card.reception_entry_id)
          if (!Number.isFinite(receptionId) || receptionId <= 0) return null
          const source = accidentByReceptionId.get(receptionId)
          if (!source) return null

          const nextSaCode = String(source.sa_employee_code ?? '').trim().toUpperCase() || null
          const nextSaName = String(source.sa_display_name ?? source.sa_name ?? '').trim() || null
          const currentSaCode = String(card.sa_employee_code ?? '').trim().toUpperCase() || null
          const currentSaName = String(card.sa_name ?? '').trim() || null

          const patch: { sa_employee_code?: string | null; sa_name?: string | null } = {}
          if (nextSaCode !== currentSaCode) patch.sa_employee_code = nextSaCode
          if (nextSaName !== currentSaName) patch.sa_name = nextSaName

          if (Object.keys(patch).length === 0) return null
          return { id: card.id, patch }
        })
        .filter(Boolean) as Array<{ id: number; patch: { sa_employee_code?: string | null; sa_name?: string | null } }>

      if (rowsToHeal.length > 0) {
        await Promise.all(rowsToHeal.map(async (row) => {
          await supabase
            .from('bodyshop_repair_cards')
            .update(row.patch)
            .eq('id', row.id)
        }))
      }

      mergedData = (toInsert.length > 0 || rowsToHeal.length > 0)
        ? await listRepairCards({
            from: dateRange.from,
            to: dateRange.to,
            branch: branchFilter !== 'all' ? branchFilter : undefined,
            status: statusFilter !== 'all' ? statusFilter : undefined,
            saCodes: scopedSaCodes ?? undefined,
            saNames: scopedSaNames ?? undefined,
            branches: scopedBranches.length > 0 ? scopedBranches : undefined,
          })
        : data

      if (mergedData.length === 0 && receptionIds.length > 0) {
        // Final fallback: cards can be correctly linked to reception entries but stale in SA name/code fields.
        // Fetch by reception_entry_id to preserve visibility for the same scoped Accident rows.
        const fallbackCardsRes = await supabase
          .from('bodyshop_repair_cards')
          .select('*')
          .in('reception_entry_id', receptionIds)
          .order('created_at', { ascending: false })

        mergedData = ((fallbackCardsRes.data ?? []) as RepairCard[])
      }
      }

      const nextCards = dedupeCards(mergedData)
      setCards(nextCards)

      const jcNumbers = Array.from(new Set(
        nextCards
          .map((card) => String(card.job_card_no ?? '').trim().toUpperCase())
          .filter(Boolean),
      ))
      const cardIds = Array.from(new Set(
        nextCards
          .map((card) => Number(card.id))
          .filter((id) => Number.isFinite(id) && id > 0),
      ))

      const floorLookup: Record<string, boolean> = {}
      const floorCompletedLookup: Record<string, boolean> = {}
      if (jcNumbers.length > 0 || cardIds.length > 0) {
        const floorRowsByJc: BodyshopFloorPrimaryRow[] = []
        const floorRowsById: BodyshopFloorPrimaryRow[] = []

        if (jcNumbers.length > 0) {
          const { data: floorRows } = await supabase
            .from('bodyshop_assignments')
            .select([
              'repair_card_id',
              'job_card_number',
              'bs_floor_completed_at',
              'supervisor_employee_code', 'supervisor_employee_name', 'supervisor_work_status', 'supervisor_in_ts', 'supervisor_out_ts',
              'dentor_employee_code', 'dentor_employee_name', 'dentor_work_status', 'dentor_in_ts', 'dentor_out_ts',
              'dentor_helper_employee_code', 'dentor_helper_employee_name', 'dentor_helper_work_status', 'dentor_helper_in_ts', 'dentor_helper_out_ts',
              'painter_employee_code', 'painter_employee_name', 'painter_work_status', 'painter_in_ts', 'painter_out_ts',
              'painter_helper_employee_code', 'painter_helper_employee_name', 'painter_helper_work_status', 'painter_helper_in_ts', 'painter_helper_out_ts',
              'technician_employee_code', 'technician_employee_name', 'technician_work_status', 'technician_in_ts', 'technician_out_ts',
              'rubbing_employee_code', 'rubbing_employee_name', 'rubbing_work_status', 'rubbing_in_ts', 'rubbing_out_ts',
              'edp_employee_code', 'edp_employee_name', 'edp_work_status', 'edp_in_ts', 'edp_out_ts',
              'parts_incharge_employee_code', 'parts_incharge_employee_name', 'parts_incharge_work_status', 'parts_incharge_in_ts', 'parts_incharge_out_ts',
            ].join(', '))
            .eq('is_active', true)
            .in('job_card_number', jcNumbers)

          floorRowsByJc.push(...(((floorRows ?? []) as unknown) as BodyshopFloorPrimaryRow[]))
        }

        if (cardIds.length > 0) {
          const { data: floorRows } = await supabase
            .from('bodyshop_assignments')
            .select([
              'repair_card_id',
              'job_card_number',
              'bs_floor_completed_at',
              'supervisor_employee_code', 'supervisor_employee_name', 'supervisor_work_status', 'supervisor_in_ts', 'supervisor_out_ts',
              'dentor_employee_code', 'dentor_employee_name', 'dentor_work_status', 'dentor_in_ts', 'dentor_out_ts',
              'dentor_helper_employee_code', 'dentor_helper_employee_name', 'dentor_helper_work_status', 'dentor_helper_in_ts', 'dentor_helper_out_ts',
              'painter_employee_code', 'painter_employee_name', 'painter_work_status', 'painter_in_ts', 'painter_out_ts',
              'painter_helper_employee_code', 'painter_helper_employee_name', 'painter_helper_work_status', 'painter_helper_in_ts', 'painter_helper_out_ts',
              'technician_employee_code', 'technician_employee_name', 'technician_work_status', 'technician_in_ts', 'technician_out_ts',
              'rubbing_employee_code', 'rubbing_employee_name', 'rubbing_work_status', 'rubbing_in_ts', 'rubbing_out_ts',
              'edp_employee_code', 'edp_employee_name', 'edp_work_status', 'edp_in_ts', 'edp_out_ts',
              'parts_incharge_employee_code', 'parts_incharge_employee_name', 'parts_incharge_work_status', 'parts_incharge_in_ts', 'parts_incharge_out_ts',
            ].join(', '))
            .eq('is_active', true)
            .in('repair_card_id', cardIds)

          floorRowsById.push(...(((floorRows ?? []) as unknown) as BodyshopFloorPrimaryRow[]))
        }

        const seenFloorRows = new Set<string>()
        const floorRows = [...floorRowsByJc, ...floorRowsById].filter((row) => {
          const rid = Number((row as { repair_card_id?: number | null }).repair_card_id)
          const jc = String((row as { job_card_number?: string | null }).job_card_number ?? '').trim().toUpperCase()
          const key = `${Number.isFinite(rid) && rid > 0 ? `id:${rid}` : ''}|${jc}`
          if (seenFloorRows.has(key)) return false
          seenFloorRows.add(key)
          return true
        })

        ;(floorRows as BodyshopFloorPrimaryRow[]).forEach((row) => {
          const started = hasFloorWorkStartedInPrimaryRow(row)
          const completed = hasFloorStageCompletedInPrimaryRow(row)
          if (!started && !completed) return

          const rid = Number((row as { repair_card_id?: number | null }).repair_card_id)
          if (Number.isFinite(rid) && rid > 0) {
            if (started) floorLookup[`id:${rid}`] = true
            if (completed) floorCompletedLookup[`id:${rid}`] = true
          }

          const jc = String((row as { job_card_number?: string | null }).job_card_number ?? '').trim().toUpperCase()
          if (jc) {
            if (started) floorLookup[`jc:${jc}`] = true
            if (completed) floorCompletedLookup[`jc:${jc}`] = true
          }
        })
      }

      setFloorWorkStartedLookup(floorLookup)
      setFloorStageCompletedLookup(floorCompletedLookup)

      const photoReceptionIds = nextCards
        .map((card) => Number(card.reception_entry_id))
        .filter((id) => Number.isFinite(id))

      const nextPhotoCounts: Record<number, number> = {}
      const nextKmPresence: Record<number, boolean> = {}
      if (photoReceptionIds.length > 0) {
        const [photoRes, kmRes] = await Promise.all([
          supabase
            .from('bodyshop_intake_vehicle_photos')
            .select('reception_entry_id')
            .in('reception_entry_id', photoReceptionIds),
          getReceptionEntriesByIds(photoReceptionIds),
        ])

        const photoRows = photoRes.data
        ;((photoRows ?? []) as Array<{ reception_entry_id: number | null }>).forEach((row) => {
          const receptionId = Number(row.reception_entry_id)
          if (!Number.isFinite(receptionId)) return
          nextPhotoCounts[receptionId] = (nextPhotoCounts[receptionId] ?? 0) + 1
        })

        const kmRows = kmRes.error ? [] : (kmRes.data ?? [])
        ;(kmRows as Array<{ id: number | null; km_reading: number | null }>).forEach((row) => {
          const receptionId = Number(row.id)
          if (!Number.isFinite(receptionId)) return
          nextKmPresence[receptionId] = row.km_reading != null
        })
      }

      setPhotoCountByReceptionId(nextPhotoCounts)
      setKmPresentByReceptionId(nextKmPresence)
      setBranches(
        Array.from(
          new Set(
            nextCards
              .map((card) => String(card.branch ?? '').trim())
              .filter(Boolean),
          ),
        ).sort((a, b) => a.localeCompare(b)),
      )
    } catch { /* ignore */ }
    setLoading(false)
  }

  function toast_(msg: string, ok = true) {
    setToast({ msg, ok })
    setTimeout(() => setToast(null), ok ? 3000 : 8000)
  }

  async function handleCreate() {
    if (!nf.job_card_no.trim()) { toast_('Job card number required', false); return }
    if (!isValidCustomerType(nf.customer_type)) { toast_('Customer Type is required', false); return }
    const customerType = nf.customer_type as CustomerType
    setSaving(true)
    try {
      await createRepairCard({
        ...nf,
        customer_type: customerType,
      })
      toast_('Repair card created ✅')
      setShowNew(false)
      setNf({ job_card_no: '', reg_number: '', customer_name: '', customer_phone: '', customer_type: '', branch: '', sa_name: '' })
      void reloadVisibleList()
    } catch (e) { toast_(e.message, false) }
    setSaving(false)
  }

  async function handleSendWaForCustomerGroup() {
    if (!selected) return
    setSaving(true)
    try {
      const updated = await updateRepairCard(selected.id, {
        current_stage: 5,
        current_stage_name: STAGE_LABELS[5] ?? 'Documentation',
      })
      setSelected(updated)
      setCards((prev) => prev.map((c) => c.id === updated.id ? updated : c))
      toast_('Customer Group completed via Send WA ✅')
    } catch (e) {
      toast_(e.message, false)
    }
    setSaving(false)
  }

  async function handleSavePatch() {
    if (!selected || !Object.keys(editPatch).length) return
    setSaving(true)
    try {
      const qcKeysTouched = ['qc_status', 'qc_checked_by', 'qc_checked_at', 'qc_fail_reason'].some((key) => key in editPatch)
      let patchToSave: Partial<RepairCard> = editPatch

      if (qcKeysTouched) {
        const authRes = await getCachedUserResponse()
        const actor = authRes.data.user?.email || authRes.data.user?.id || null
        const nowIso = new Date().toISOString()
        const nextStatus = String((editPatch.qc_status ?? selected.qc_status ?? 'pending')).trim().toLowerCase()
        const nextCheckedBy = String((editPatch.qc_checked_by ?? selected.qc_checked_by ?? actor ?? '')).trim()
        const nextCheckedAt = String((editPatch.qc_checked_at ?? selected.qc_checked_at ?? nowIso)).trim()

        if (nextStatus === 'pass') {
          patchToSave = {
            ...editPatch,
            qc_checked_by: nextCheckedBy || actor,
            qc_checked_at: nextCheckedAt || nowIso,
            qc_passed_by: nextCheckedBy || actor,
            qc_passed_at: nextCheckedAt || nowIso,
            current_stage: 14,
            current_stage_name: STAGE_LABELS[14] ?? 'Re-Inspection',
          }
        } else {
          patchToSave = {
            ...editPatch,
            qc_passed_by: null,
            qc_passed_at: null,
            current_stage: 13,
            current_stage_name: STAGE_LABELS[13] ?? 'Quality Check',
          }
        }
      }

      const riKeysTouched = ['reinspection_status', 'reinspection_type', 'reinspection_by', 'reinspection_at'].some((key) => key in editPatch)
      if (riKeysTouched) {
        const nowIso = new Date().toISOString()
        patchToSave = {
          ...patchToSave,
          reinspection_at: String((patchToSave.reinspection_at ?? selected.reinspection_at ?? nowIso)).trim() || nowIso,
          current_stage: 14,
          current_stage_name: STAGE_LABELS[14] ?? 'Re-Inspection',
        }
      }

      const updated = await updateRepairCard(selected.id, patchToSave)
      setSelected(updated)
      setCards((prev) => prev.map((c) => c.id === updated.id ? updated : c))
      setEditPatch({})
      toast_('Saved ✅')
    } catch (e) { toast_(e.message, false) }
    setSaving(false)
  }

  const PRE_BILLING_WAIVE_ADMIN_EMAIL = 'admin@firstmobital.com'

  const isPreBillingWaiveAdmin = authUserEmail === PRE_BILLING_WAIVE_ADMIN_EMAIL

  const canWaivePreBillingStages = useMemo(() => {
    if (!selected || !isPreBillingWaiveAdmin) return false
    if (selected.overall_status !== 'active') return false
    if (!isBillingRecordedForWaiver(selected) && !hasBillingAmountOnCard(selected)) return false
    if (selected.pre_billing_stages_waived_at) return false
    if (!projectionPendingLoaded) return false
    const pending = projectionPendingStagesByCard[selected.id] ?? []
    return pending.some((stageNo) => stageNo >= 1 && stageNo <= 14)
  }, [selected, isPreBillingWaiveAdmin, projectionPendingStagesByCard, projectionPendingLoaded])

  const preBillingWaiveHint = useMemo(() => {
    if (!selected || !isPreBillingWaiveAdmin || selected.pre_billing_stages_waived_at) return null
    if (!isBillingRecordedForWaiver(selected) && !hasBillingAmountOnCard(selected)) {
      return 'Admin waiver needs billing recorded on this card (amount may be ₹0).'
    }
    if (!projectionPendingLoaded) return 'Loading stage queue…'
    const pending = projectionPendingStagesByCard[selected.id] ?? []
    if (!pending.some((s) => s >= 1 && s <= 14)) return 'Stages 1–14 are already clear on the worklist.'
    return null
  }, [selected, isPreBillingWaiveAdmin, projectionPendingLoaded, projectionPendingStagesByCard])

  async function handleWaivePreBillingStages() {
    if (!selected || !canWaivePreBillingStages) return
    const ok = window.confirm(
      `Close stages 1–14 on the worklist for ${selected.job_card_no}?\n\n`
      + 'Billing and documents are unchanged. This is for cards billed before intake/survey steps were completed (e.g. DMS import).\n\n'
      + 'Proceed?',
    )
    if (!ok) return
    setPreBillingWaiveSaving(true)
    try {
      const result = await adminWaivePreBillingStages(selected.id)
      const fresh = await getRepairCard(selected.id)
      setSelected(fresh)
      setCards((prev) => prev.map((c) => (c.id === fresh.id ? fresh : c)))
      setProjectionPendingLoaded(false)
      setProjectionPendingStagesByCard((prev) => {
        const next = { ...prev }
        delete next[fresh.id]
        return next
      })
      toast_(result.already_waived ? 'Pre-billing waiver already applied — projection refreshed' : 'Stages 1–14 closed on worklist ✅')
    } catch (e) {
      toast_(e instanceof Error ? e.message : 'Waiver failed', false)
    } finally {
      setPreBillingWaiveSaving(false)
    }
  }

  async function handleCancelRepair() {
    if (!selected || selected.overall_status !== 'active') return
    const ok = window.confirm(
      `Cancel repair ${selected.job_card_no}?\n\nIt leaves the Active queue. Then delete the matching Reception entry if this JC was created by mistake.`,
    )
    if (!ok) return
    setSaving(true)
    try {
      const updated = await cancelRepairCard(selected.id)
      setSelected(updated)
      setCards((prev) => prev.map((c) => (c.id === updated.id ? updated : c)))
      toast_('Repair cancelled')
    } catch (e) {
      toast_(e.message ?? 'Cancel failed', false)
    }
    setSaving(false)
  }

  async function handleRestoreCancelledRepair() {
    if (!selected || !isAdminLikeUser || selected.overall_status !== 'cancelled') return
    const ok = window.confirm(
      `Restore ${selected.job_card_no} to the tracker?\n\n`
      + 'This reverses cancel (status → active). DMS “job card not on tracker” gaps should clear after refresh.',
    )
    if (!ok) return
    setSaving(true)
    try {
      const updated = await adminRestoreCancelledRepair(selected.id)
      setSelected(updated)
      setCards((prev) => prev.map((c) => (c.id === updated.id ? updated : c)))
      setTrackerGapRows((prev) =>
        prev.filter((row) => !row.tracker_card_ids.includes(updated.id) && row.job_card_number !== updated.job_card_no),
      )
      toast_('Repair restored — back on tracker')
    } catch (e) {
      toast_(e instanceof Error ? e.message : 'Restore failed', false)
    }
    setSaving(false)
  }

  async function handleSaveSurveyInfo() {
    if (!selected || !Object.keys(editPatch).length) return

    const claimNo = String(selected.claim_intimation_no ?? '').trim()
    if (!claimNo) {
      toast_('Claim Intimation No. is required', false)
      return
    }

    const surveyDate = String(selected.survey_date ?? '').trim()
    if (!surveyDate) {
      toast_('Survey Date is required', false)
      return
    }

    const surveyorName = String(selected.surveyor_name ?? '').trim()
    if (!surveyorName) {
      toast_('Surveyor Name is required', false)
      return
    }

    const surveyStatus = String(selected.survey_status ?? '').trim().toLowerCase()
    if (surveyStatus !== 'hold' && surveyStatus !== 'approved') {
      toast_('Survey Status must be Hold or Approved', false)
      return
    }

    if (surveyStatus === 'approved' && !bodyshopDocsByKey.doc_survey_approval) {
      toast_('Upload Survey Approval photo before saving Approved status', false)
      return
    }

    const holdReason = String(selected.survey_hold_reason ?? '').trim()
    if (surveyStatus === 'hold' && !holdReason) {
      toast_('Hold Remark is required when Survey Status is Hold', false)
      return
    }

    setSaving(true)
    try {
      const authRes = await getCachedUserResponse()
      const actor = authRes.data.user?.email || authRes.data.user?.id || null
      const now = new Date().toISOString()

      const patch: Partial<RepairCard> = {
        ...editPatch,
        survey_date: surveyDate,
        survey_status: surveyStatus,
        survey_hold_reason: surveyStatus === 'hold' ? holdReason : null,
        survay_info_updated_by: actor,
        survay_info_updated_at: now,
      }

      if (!selected.survay_info_by) patch.survay_info_by = actor
      if (!selected.survay_info_at) patch.survay_info_at = now

      const updated = await updateRepairCard(selected.id, patch)
      setSelected(updated)
      setCards((prev) => prev.map((c) => c.id === updated.id ? updated : c))
      setEditPatch({})
      toast_('Survey info saved ✅')
    } catch (e) {
      toast_(e.message ?? 'Unable to save survey info', false)
    } finally {
      setSaving(false)
    }
  }

  async function refreshSelectedSurveyCustomerStatus(options?: { silent?: boolean }) {
    const cardId = selected?.id
    if (!cardId) return
    try {
      const { data, error } = await supabase
        .from('bodyshop_repair_cards')
        .select('customer_survey_approval_status, customer_survey_rejection_reason, customer_survey_decided_at, doc_survey_approval')
        .eq('id', cardId)
        .maybeSingle()
      if (error) throw error
      if (!data) return
      const patch = data as Pick<
        RepairCard,
        'customer_survey_approval_status' | 'customer_survey_rejection_reason' | 'customer_survey_decided_at' | 'doc_survey_approval'
      >
      setSelected((prev) => (prev?.id === cardId ? { ...prev, ...patch } : prev))
      setCards((prev) => prev.map((c) => (c.id === cardId ? { ...c, ...patch } : c)))
    } catch (e) {
      if (!options?.silent) {
        toast_(e instanceof Error ? e.message : 'Could not refresh customer status', false)
      }
    }
  }

  async function handleResendSurveyApprovalToCustomer() {
    if (!selected) return
    if (!bodyshopDocsByKey.doc_survey_approval) {
      toast_('Upload a survey approval document first', false)
      return
    }
    setSaving(true)
    try {
      const updated = await updateRepairCard(selected.id, {
        customer_survey_approval_status: 'pending',
        customer_survey_rejection_reason: null,
        customer_survey_decided_at: null,
        doc_survey_approval: false,
        bodyshop_survey_manager_verify_status: null,
        bodyshop_survey_manager_verified_by: null,
        bodyshop_survey_manager_verified_at: null,
        bodyshop_survey_manager_verify_remark: null,
      })
      setSelected(updated)
      setCards((prev) => prev.map((c) => (c.id === updated.id ? updated : c)))
      toast_('Document sent again to the customer app for approval ✅')
    } catch (e) {
      toast_(e instanceof Error ? e.message : 'Resend failed', false)
    } finally {
      setSaving(false)
    }
  }

  async function handleSendToBodyshopFloor(floorValue: 'Floor 2' | 'Floor 3') {
    if (!selected) return

    const currentFloor = String(selected.bodyshop_floor ?? '').trim()
    if (currentFloor === floorValue) {
      toast_(`Vehicle is already on ${floorValue}`)
      return
    }

    const floorChangeLocked = false
    if (floorChangeLocked && (currentFloor === 'Floor 2' || currentFloor === 'Floor 3')) {
      toast_('Floor cannot be changed once technician/support assignment starts in Bodyshop Floor', false)
      return
    }

    if (!bodyshopDocsByKey.doc_survey_approval) {
      toast_('Upload Survey Approval Photo first', false)
      return
    }

    const customerSurvey = String(selected.customer_survey_approval_status ?? '').trim().toLowerCase()
    if (customerSurvey !== 'approved') {
      toast_('Customer must approve the survey document in the customer app before sending to floor', false)
      return
    }

    const surveyDate = String(selected.survey_date ?? '').trim()
    if (!surveyDate) {
      toast_('Survey Date is required before sending to floor', false)
      return
    }

    const surveyStatus = String(selected.survey_status ?? '').trim().toLowerCase()
    if (surveyStatus !== 'hold' && surveyStatus !== 'approved') {
      toast_('Survey Status must be Hold or Approved before sending to floor', false)
      return
    }

    const holdReason = String(selected.survey_hold_reason ?? '').trim()
    if (surveyStatus === 'hold' && !holdReason) {
      toast_('Hold Remark is required when Survey Status is Hold', false)
      return
    }

    setSaving(true)
    try {
      const authRes = await getCachedUserResponse()
      const actor = authRes.data.user?.email || authRes.data.user?.id || null
      const now = new Date().toISOString()

      const patch: Partial<RepairCard> = {
        bodyshop_floor: floorValue,
        survey_date: surveyDate,
        survey_status: surveyStatus,
        survey_hold_reason: surveyStatus === 'hold' ? holdReason : null,
        surveyor_name: String(selected.surveyor_name ?? '').trim() || null,
        surveyor_contact: String(selected.surveyor_contact ?? '').trim() || null,
        approved_parts: String(selected.approved_parts ?? '').trim() || null,
        survay_info_updated_by: actor,
        survay_info_updated_at: now,
      }

      if (!selected.survay_info_by) patch.survay_info_by = actor
      if (!selected.survay_info_at) patch.survay_info_at = now

      const wasOnFloor = isBodyshopFloorAssigned(selected.bodyshop_floor)
      if (!wasOnFloor && !String(selected.bodyshop_floor_since_at ?? '').trim()) {
        patch.bodyshop_floor_since_at = now
      }

      if (Object.keys(editPatch).length > 0) {
        Object.assign(patch, editPatch)
      }

      if (selected.current_stage === 9) {
        patch.current_stage = 10
        patch.current_stage_name = STAGE_LABELS[10] ?? 'Assign Floor'
      }

      const updated = await updateRepairCard(selected.id, patch)
      setSelected(updated)
      setCards((prev) => prev.map((c) => c.id === updated.id ? updated : c))
      setInitialFloorByCardId((prev) => {
        if (prev[updated.id]) return prev
        return { ...prev, [updated.id]: floorValue }
      })
      setEditPatch({})
      toast_(selected.current_stage === 9
        ? `Sent to ${floorValue}. Assign Floor (Stage 10) complete ✅`
        : `Sent to ${floorValue} ✅`)
    } catch (e) {
      toast_(e.message ?? 'Unable to send to floor', false)
    } finally {
      setSaving(false)
    }
  }

  async function handleBodyshopSurveyManagerVerify() {
    if (!selected) return
    if (!canBodyshopSurveyVerify) {
      toast_('You do not have Survey Verify permission. Ask Admin to grant module Bodyshop Survey Verify.', false)
      return
    }

    const checklist = surveyManagerVerifyChecklist(selected, {
      hasSurveyApprovalDoc: Boolean(bodyshopDocsByKey.doc_survey_approval),
    })
    if (!checklist.ready) {
      toast_(checklist.missing[0] ?? 'Complete survey requirements first', false)
      return
    }

    if (isBodyshopSurveyManagerVerified(selected)) {
      toast_('Survey already verified for floor release')
      return
    }

    setSaving(true)
    try {
      const authRes = await getCachedUserResponse()
      const actor = authRes.data.user?.email || authRes.data.user?.id || null
      const now = new Date().toISOString()
      const remark = String(managerVerifyRemarkDraft ?? '').trim() || null

      const updated = await updateRepairCard(selected.id, {
        bodyshop_survey_manager_verify_status: 'verified',
        bodyshop_survey_manager_verified_by: actor,
        bodyshop_survey_manager_verified_at: now,
        bodyshop_survey_manager_verify_remark: remark,
      })
      setSelected(updated)
      setCards((prev) => prev.map((c) => (c.id === updated.id ? updated : c)))
      toast_('Survey verified. Floor 2 / Floor 3 can now be assigned ✅')
    } catch (e) {
      toast_(e instanceof Error ? e.message : 'Verify failed', false)
    } finally {
      setSaving(false)
    }
  }

  async function handleSaveEstimateStage() {
    console.info('[EstimateSave] click', {
      hasSelected: Boolean(selected),
      stage: selected?.current_stage,
      amount: selected?.estimated_amount,
      hasDoc: Boolean(bodyshopDocsByKey.doc_estimate),
    })
    if (!selected) return

    // Use the effective stage (what the header shows), not the raw pointer: Cash/FOC cards need no
    // documents, so their pointer can still sit at 5 while Documentation is already complete.
    if (getWorkflowStageForCard(selected) < 6) {
      toast_('Complete Documentation stage first before saving Estimate', false)
      return
    }

    const estimateAmount = Number(selected.estimated_amount ?? 0)
    const estimateDoc = bodyshopDocsByKey.doc_estimate

    if (!(estimateAmount > 0)) {
      toast_('Estimate Amount is required', false)
      return
    }
    if (!estimateDoc) {
      toast_('Estimate document upload is required', false)
      return
    }

    setSaving(true)
    try {
      const authRes = await getCachedUserResponse()
      const actor = authRes.data.user?.email || authRes.data.user?.id || selected.estimation_by || null
      const now = new Date().toISOString()

      const patch: Partial<RepairCard> = {
        estimated_amount: estimateAmount,
        estimation_at: now,
        estimation_by: actor,
      }

      // Pointer 5 or 6 with Documentation complete (see guard above) moves on to Estimation Approval.
      const movesToApproval = selected.current_stage === 6 || selected.current_stage === 5
      if (movesToApproval) {
        patch.current_stage = 7
        patch.current_stage_name = STAGE_LABELS[7] ?? 'Estimation Approval'
      }

      const updated = await updateRepairCard(selected.id, patch)
      setSelected(updated)
      setCards((prev) => prev.map((c) => c.id === updated.id ? updated : c))
      setEditPatch((prev) => {
        const next = { ...prev }
        delete (next as Partial<Record<keyof RepairCard, unknown>>).estimated_amount
        return next
      })

      toast_(movesToApproval ? 'Estimate saved. Stage moved to Estimation Approval ✅' : 'Estimate saved ✅')
    } catch (e) {
      console.error('[EstimateSave] failed', e)
      toast_(e.message ?? 'Unable to save estimate', false)
    } finally {
      setSaving(false)
    }
  }

  async function handleApproveEstimationStage() {
    if (!selected) return

    setSaving(true)
    try {
      const authRes = await getCachedUserResponse()
      const actor = authRes.data.user?.email || authRes.data.user?.id || selected.estimation_approved_by || null

      const patch: Partial<RepairCard> = {
        estimation_approved_by: actor,
      }

      if (selected.current_stage === 7) {
        patch.current_stage = 8
        patch.current_stage_name = STAGE_LABELS[8] ?? 'Claim Intimation'
      }

      const updated = await updateRepairCard(selected.id, patch)
      setSelected(updated)
      setCards((prev) => prev.map((c) => c.id === updated.id ? updated : c))
      toast_(selected.current_stage === 7 ? 'Estimation approved. Stage moved to Claim Intimation ✅' : 'Estimation approval saved ✅')
    } catch (e) {
      toast_(e.message ?? 'Unable to approve estimation', false)
    } finally {
      setSaving(false)
    }
  }

  async function handleSaveClaimIntimationStage() {
    if (!selected) return

    const estimationApproved = Boolean(String(selected.estimation_approved_by ?? '').trim())
    if (selected.current_stage < 8 && !estimationApproved) {
      toast_('Estimation must be approved on the Approval tab before saving Claim Intimation', false)
      return
    }

    const claimNo = String(selected.claim_intimation_no ?? '').trim()
    if (!claimNo) {
      toast_('Claim Intimation No is required', false)
      return
    }

    setSaving(true)
    try {
      const authRes = await getCachedUserResponse()
      const actorId = authRes.data.user?.id ?? null
      if (!actorId) {
        throw new Error('No active user found for claim intimation capture')
      }

      const patch: Partial<RepairCard> = {
        claim_intimation_no: claimNo,
      }

      if (selected.current_stage <= 8) {
        patch.current_stage = 9
        patch.current_stage_name = STAGE_LABELS[9] ?? 'Survey'
      }

      const updated = await updateRepairCard(selected.id, patch)
      setSelected(updated)
      setCards((prev) => prev.map((c) => c.id === updated.id ? updated : c))

      const stageTo = selected.current_stage <= 8 ? 9 : updated.current_stage
      await supabase.from('audit_logs').insert({
        actor_id: actorId,
        action: 'bodyshop_claim_intimation_saved',
        resource_type: 'bodyshop_repair_card',
        resource_id: String(updated.id),
        details: {
          claim_intimation_no: claimNo,
          stage_from: selected.current_stage,
          stage_to: stageTo,
        },
      })

      setEditPatch((prev) => {
        const next = { ...prev }
        delete next.claim_intimation_no
        return next
      })

      toast_(selected.current_stage <= 8 ? 'Claim Intimation saved. Stage moved to Survey ✅' : 'Claim Intimation saved ✅')
    } catch (e) {
      toast_(e.message ?? 'Unable to save claim intimation', false)
    } finally {
      setSaving(false)
    }
  }

  async function handleIntakePhotoUpload(files: FileList | null) {
    if (!selected || !files || files.length === 0) return

    const receptionEntryId = Number(selected.reception_entry_id)
    if (!Number.isFinite(receptionEntryId) || receptionEntryId <= 0) {
      toast_('Cannot upload photos without linked reception entry', false)
      return
    }

    const selectedFiles = Array.from(files)
    if (selectedFiles.some((file) => !String(file.type ?? '').startsWith('image/'))) {
      toast_('Only image files are allowed for intake photos', false)
      return
    }

    const customerType = String(selected.customer_type ?? '').trim().toLowerCase()
    if (!isValidCustomerType(customerType)) {
      toast_('Set Customer Type before attaching car photos', false)
      return
    }

    const existingCount = photoCountByReceptionId[receptionEntryId] ?? 0
    const remaining = 20 - existingCount
    if (remaining <= 0) {
      toast_('Maximum 20 car photos already uploaded for this intake', false)
      return
    }
    if (selectedFiles.length > remaining) {
      toast_(`You can upload only ${remaining} more photo${remaining === 1 ? '' : 's'} (max 20)`, false)
      return
    }

    const jobCardNo = String(selected.job_card_no ?? selectedReception?.jc_number ?? '').trim().toUpperCase()
    if (!jobCardNo) {
      toast_('Job Card number is required before attaching car photos', false)
      return
    }

    const repairCardId = Number(selected.id)
    if (!Number.isFinite(repairCardId) || repairCardId <= 0) {
      toast_('Invalid repair card context; reopen this job card and try again', false)
      return
    }

    const uploadDebugId = `intake-${receptionEntryId}-${Date.now()}`

    console.log('[BodyshopIntakeUpload] start', {
      uploadDebugId,
      repairCardId,
      receptionEntryId,
      selectedFileCount: selectedFiles.length,
      existingCount,
      remaining,
      jobCardNo,
      customerType,
    })

    setUploadingIntakePhotos(true)
    try {
      console.log('[BodyshopIntakeUpload] fetching dealer scope context', { uploadDebugId })
      const dealerScopeCtx = await getDealerScopeContext()
      const dealerCodeFromScope = dealerScopeCtx.data?.dealerCode?.trim().toUpperCase() || 'unknown'

      const supabaseUrl = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.replace(/\/$/, '')
      console.log('[BodyshopIntakeUpload] fetching auth session', { uploadDebugId })
      const sessionRes = await getCachedSession()
      const token = sessionRes.data.session?.access_token
      if (!supabaseUrl || !token) {
        console.warn('[BodyshopIntakeUpload] missing supabase url or token', { uploadDebugId, hasSupabaseUrl: Boolean(supabaseUrl), hasToken: Boolean(token) })
        toast_('No active session for Drive offload request', false)
        return
      }

      console.log('[BodyshopIntakeUpload] session ready', { uploadDebugId, hasToken: Boolean(token) })

      const claims = parseJwtClaims(token)
      const userMetadata = (claims?.user_metadata ?? null) as Record<string, unknown> | null
      const appMetadata = (claims?.app_metadata ?? null) as Record<string, unknown> | null
      const jwtDealerUserMeta = String(userMetadata?.dealer_code ?? '').trim().toUpperCase()
      const jwtDealerAppMeta = String(appMetadata?.dealer_code ?? '').trim().toUpperCase()
      const sessionUserId = sessionRes.data.session?.user?.id ?? null

      let mappingPrimaryDealerCode: string | null = null
      let mappingLookupError: string | null = null
      if (sessionUserId) {
        const mappingRes = await supabase
          .from('user_employee_links')
          .select('dealer_code, is_primary, is_active, updated_at')
          .eq('user_id', sessionUserId)
          .eq('is_active', true)
          .order('is_primary', { ascending: false })
          .order('updated_at', { ascending: false })
          .limit(1)

        mappingPrimaryDealerCode = String((mappingRes.data ?? [])[0]?.dealer_code ?? '').trim().toUpperCase() || null
        mappingLookupError = mappingRes.error?.message ?? null
      }

      const myDealerCodeRpc = await supabase.rpc('my_dealer_code')
      const myDealerCodeValue = String(myDealerCodeRpc.data ?? '').trim().toUpperCase()
      const effectiveDealerCode = myDealerCodeValue || dealerCodeFromScope
      const folder = `${effectiveDealerCode}/service-advisor-bodyshop-intake/${receptionEntryId}`

      let metadataDealerCode = effectiveDealerCode
      let receptionDealerLookupError: string | null = null
      if (Number.isFinite(receptionEntryId)) {
        const receptionDealerRes = await getReceptionEntryById(receptionEntryId)

        const receptionDealerCode = String(receptionDealerRes.data?.dealer_code ?? '').trim().toUpperCase()
        if (receptionDealerCode) {
          metadataDealerCode = receptionDealerCode
        }
        receptionDealerLookupError = receptionDealerRes.error ?? null
      }

      const [canModifyServiceAdvisorRes, canModifyReceptionRes, canModifyBodyshopRepairRes] = await Promise.all([
        supabase.rpc('has_module_modify', { p_module: 'service_advisor' }),
        supabase.rpc('has_module_modify', { p_module: 'reception' }),
        supabase.rpc('has_module_modify', { p_module: 'bodyshop_repair' }),
      ])

      console.log('[BodyshopIntakeUpload] dealer context ready', {
        uploadDebugId,
        dealerCodeFromScope,
        effectiveDealerCode,
        metadataDealerCode,
        folder,
        effectiveDealerSource: myDealerCodeValue ? 'rpc:my_dealer_code' : 'scope-context',
        dealerSource: dealerScopeCtx.data?.source ?? null,
        dealerCodes: dealerScopeCtx.data?.dealerCodes ?? [],
        dealerScopeError: dealerScopeCtx.error ?? null,
        receptionDealerLookupError,
      })

      console.log('[BodyshopIntakeUpload] rls preflight', {
        uploadDebugId,
        sessionUserId,
        storageBucket: AUTODOC_BUCKET,
        storagePathPrefix: effectiveDealerCode,
        dealerCodeFromScope,
        effectiveDealerCode,
        dealerScopeSource: dealerScopeCtx.data?.source ?? null,
        dealerCodesFromScope: dealerScopeCtx.data?.dealerCodes ?? [],
        jwtDealerUserMeta,
        jwtDealerAppMeta,
        mappingPrimaryDealerCode,
        myDealerCodeRpc: myDealerCodeValue || null,
        myDealerCodeRpcError: myDealerCodeRpc.error?.message ?? null,
        mappingLookupError,
        receptionDealerLookupError,
        metadataDealerCode,
        canModifyServiceAdvisor: canModifyServiceAdvisorRes.data ?? null,
        canModifyServiceAdvisorError: canModifyServiceAdvisorRes.error?.message ?? null,
        canModifyReception: canModifyReceptionRes.data ?? null,
        canModifyReceptionError: canModifyReceptionRes.error?.message ?? null,
        canModifyBodyshopRepair: canModifyBodyshopRepairRes.data ?? null,
        canModifyBodyshopRepairError: canModifyBodyshopRepairRes.error?.message ?? null,
        prefixMatchesJwtUserMeta: Boolean(jwtDealerUserMeta) && effectiveDealerCode === jwtDealerUserMeta,
        prefixMatchesJwtAppMeta: Boolean(jwtDealerAppMeta) && effectiveDealerCode === jwtDealerAppMeta,
        prefixMatchesMyDealerCodeRpc: Boolean(myDealerCodeValue) && effectiveDealerCode === myDealerCodeValue,
      })

      for (let index = 0; index < selectedFiles.length; index += 1) {
        const file = selectedFiles[index]
        const ext = file.name.includes('.') ? file.name.split('.').pop() : 'jpg'
        const safeName = sanitizeFileNamePart(file.name || `photo.${ext}`)
        const storagePath = `${folder}/${Date.now()}_${Math.random().toString(36).slice(2, 7)}_${safeName}`

        console.log('[BodyshopIntakeUpload] uploading file to storage', {
          uploadDebugId,
          index: index + 1,
          total: selectedFiles.length,
          fileName: file.name,
          fileSize: file.size,
          fileType: file.type,
          storagePath,
        })

        const uploadRes = await withTimeout(
          supabase.storage
            .from(AUTODOC_BUCKET)
            .upload(storagePath, file, { upsert: false, contentType: file.type || 'application/octet-stream' }),
          45000,
          'Supabase storage upload',
        )

        if (uploadRes.error) {
          console.error('[BodyshopIntakeUpload] storage upload failed', {
            uploadDebugId,
            index: index + 1,
            fileName: file.name,
            message: uploadRes.error.message,
            error: uploadRes.error,
            storageBucket: AUTODOC_BUCKET,
            storagePath,
            storagePrefix: effectiveDealerCode,
          })
          toast_(uploadRes.error.message, false)
          return
        }

        console.log('[BodyshopIntakeUpload] storage upload success', {
          uploadDebugId,
          index: index + 1,
          fileName: file.name,
        })

        console.log('[BodyshopIntakeUpload] saving metadata row', {
          uploadDebugId,
          index: index + 1,
          fileName: file.name,
        })

        const { data: photoMeta, error: photoMetaErr } = await withTimeout(
          supabase
            .from('bodyshop_intake_vehicle_photos')
            .insert({
              dealer_code: metadataDealerCode,
              repair_card_id: repairCardId,
              reception_entry_id: receptionEntryId,
              job_card_no: jobCardNo,
              reg_number: selected.reg_number ?? selectedReception?.reg_number ?? null,
              customer_type: customerType,
              storage_bucket: AUTODOC_BUCKET,
              storage_path: storagePath,
              file_name: file.name,
              content_type: file.type || null,
              file_size_bytes: file.size,
            })
            .select('id')
            .single(),
          20000,
          'Metadata insert',
        )

        if (photoMetaErr || !photoMeta?.id) {
          console.error('[BodyshopIntakeUpload] metadata save failed', {
            uploadDebugId,
            index: index + 1,
            fileName: file.name,
            message: photoMetaErr?.message,
          })
          toast_(photoMetaErr?.message ?? 'Failed to persist intake photo metadata', false)
          return
        }

        console.log('[BodyshopIntakeUpload] metadata save success', {
          uploadDebugId,
          index: index + 1,
          fileName: file.name,
          photoMetaId: photoMeta.id,
        })

        console.log('[BodyshopIntakeUpload] syncing to drive', {
          uploadDebugId,
          index: index + 1,
          fileName: file.name,
          photoMetaId: photoMeta.id,
        })
        const { res: driveRes, body: drivePayload } = await postUniversalDriveWithRetry(supabaseUrl, token, {
          resource_type: 'bodyshop_intake_photo',
          resource_id: photoMeta.id,
          bucket_id: AUTODOC_BUCKET,
          object_name: storagePath,
          file_type: 'intake_photo',
          file_size_mb: Number((file.size / (1024 * 1024)).toFixed(3)),
          registration_no: String(selected.reg_number ?? selectedReception?.reg_number ?? '').trim().toUpperCase(),
        }, 25000)
        if (!driveRes.ok || drivePayload?.error) {
          console.warn('[BodyshopIntakeUpload] drive sync failed (photo still uploaded)', {
            uploadDebugId,
            index: index + 1,
            fileName: file.name,
            status: driveRes.status,
            error: drivePayload?.error,
          })
          // Keep the photo upload successful even if Drive offload fails.
          toast_(drivePayload?.error || `Drive sync failed (${driveRes.status}); photo is still saved`, false)
        } else {
          console.log('[BodyshopIntakeUpload] drive sync success', {
            uploadDebugId,
            index: index + 1,
            fileName: file.name,
            status: driveRes.status,
          })
        }
      }

      const uploadedCount = selectedFiles.length
      const nextCount = existingCount + uploadedCount
      setPhotoCountByReceptionId((prev) => ({ ...prev, [receptionEntryId]: nextCount }))
      console.log('[BodyshopIntakeUpload] completed', {
        uploadDebugId,
        uploadedCount,
        nextCount,
      })
      toast_(`Uploaded ${uploadedCount} photo${uploadedCount === 1 ? '' : 's'} (${nextCount}/20)`)
    } catch (e) {
      console.error('[BodyshopIntakeUpload] unexpected failure', {
        uploadDebugId,
        name: e?.name,
        message: e?.message,
      })
      const message = e?.name === 'TimeoutError'
        ? 'Upload timed out while syncing with Drive. Try again in a moment.'
        : (e?.message ?? 'Failed to upload intake photos')
      toast_(message, false)
    } finally {
      setUploadingIntakePhotos(false)
    }
  }

  async function loadBodyshopDocuments(repairCardId: number, receptionEntryId?: number | null, regNumberHint?: string | null) {
    const { data, error } = await supabase
      .from('bodyshop_repair_card_documents')
      .select('id, repair_card_id, reception_entry_id, reg_number, doc_key, storage_bucket, storage_path, file_name, content_type, file_size_bytes, drive_url, drive_file_id, uploaded_by, uploaded_at, created_at, updated_at')
      .eq('repair_card_id', repairCardId)

    if (error) {
      setBodyshopDocsLoadError(error.message ?? 'Unable to load uploaded documents')
      return
    }

    const nextMap: Partial<Record<BodyshopDocKey, BodyshopRepairCardDocumentRow>> = {}
    ;((data ?? []) as BodyshopRepairCardDocumentRow[]).forEach((row) => {
      nextMap[row.doc_key] = row
    })

    const normalizedReceptionId = Number(receptionEntryId)
    if (Number.isFinite(normalizedReceptionId) && normalizedReceptionId > 0) {
      const byReception = await supabase
        .from('bodyshop_repair_card_documents')
        .select('id, repair_card_id, reception_entry_id, reg_number, doc_key, storage_bucket, storage_path, file_name, content_type, file_size_bytes, drive_url, drive_file_id, uploaded_by, uploaded_at, created_at, updated_at')
        .eq('reception_entry_id', normalizedReceptionId)

      if (!byReception.error) {
        ;((byReception.data ?? []) as BodyshopRepairCardDocumentRow[]).forEach((row) => {
          if (!nextMap[row.doc_key]) nextMap[row.doc_key] = row
        })
      }
    }

    if (nextMap['job_card'] && !nextMap['doc_job_card']) {
      nextMap['doc_job_card'] = nextMap['job_card']
    } else if (nextMap['doc_job_card'] && !nextMap['job_card']) {
      nextMap['job_card'] = nextMap['doc_job_card']
    }

    setBodyshopDocsLoadError(null)
    setBodyshopDocsByKey(nextMap)

    const loadedDocs = Object.values(nextMap).filter((d): d is BodyshopRepairCardDocumentRow => Boolean(d && d.id && d.storage_path && !d.drive_url))
    if (loadedDocs.length > 0) {
      const regHint = String(regNumberHint || selected?.reg_number || selectedReception?.reg_number || '').trim().toUpperCase()
      triggerDirectDriveSync(loadedDocs, regHint)
    }
  }

  function startBodyshopDocUpload(docKey: BodyshopDocKey, mode: 'upload' | 'replace') {
    const action = { docKey, mode }
    pendingDocActionRef.current = action
    const input = bodyshopDocInputRef.current
    if (!input) {
      pendingDocActionRef.current = null
      toast_('Upload control is not ready. Open SA → Docs and try again.', false)
      return
    }
    input.click()
  }

  async function handleBodyshopDocFilePicked(files: FileList | null) {
    const action = pendingDocActionRef.current
    pendingDocActionRef.current = null

    if (!action || !selected || !files || files.length === 0) return

    const wasAdvisorApproved = isLegacyBooleanDocKey(action.docKey)
      && advisorVerifiedDoc(selected, action.docKey)

    const file = files[0]
    const docKey = action.docKey
    const existing = bodyshopDocsByKey[docKey]
    setUploadingDocKey(docKey)
    setDocUploadFeedbackByKey((prev) => ({
      ...prev,
      [docKey]: { tone: 'info', text: action.mode === 'replace' ? 'Replacing file...' : 'Uploading file...' },
    }))

    try {
      const dealerScopeCtx = await getDealerScopeContext()
      const dealerCodeFromScope = dealerScopeCtx.data?.dealerCode?.trim().toUpperCase() || 'unknown'
      const myDealerCodeRpc = await supabase.rpc('my_dealer_code')
      const myDealerCodeValue = String(myDealerCodeRpc.data ?? '').trim().toUpperCase()
      const effectiveDealerCode = myDealerCodeValue || dealerCodeFromScope || 'TATA_DEFAULT'

      const receptionEntryId = Number(selected.reception_entry_id)
      let metadataDealerCode = effectiveDealerCode
      if (Number.isFinite(receptionEntryId) && receptionEntryId > 0) {
        const receptionDealerRes = await getReceptionEntryById(receptionEntryId)
        const receptionDealerCode = String(receptionDealerRes.data?.dealer_code ?? '').trim().toUpperCase()
        if (receptionDealerCode) {
          metadataDealerCode = receptionDealerCode
        }
      }

      const regNo = String(selected.reg_number ?? selectedReception?.reg_number ?? '').trim().toUpperCase()
      const folder = `${effectiveDealerCode}/service-advisor-bodyshop-docs/${selected.id}/${docKey}`
      const ext = file.name.includes('.') ? file.name.split('.').pop() : (file.type?.includes('pdf') ? 'pdf' : 'jpg')
      const safeName = sanitizeFileNamePart(file.name || `${docKey}.${ext}`)
      const storagePath = `${folder}/${Date.now()}_${Math.random().toString(36).slice(2, 7)}_${safeName}`

      console.log('[BodyshopDocUpload] uploading to storage', {
        docKey,
        storagePath,
        fileSize: file.size,
        fileType: file.type,
      })

      const uploadRes = await withTimeout(
        supabase.storage
        .from(AUTODOC_BUCKET)
        .upload(storagePath, file, {
          upsert: false,
          contentType: file.type || 'application/octet-stream',
          }),
        45000,
        'Supabase storage upload',
      )

      if (uploadRes.error) {
        console.error('[BodyshopDocUpload] storage upload failed', uploadRes.error)
        setDocUploadFeedbackByKey((prev) => ({
          ...prev,
          [docKey]: { tone: 'error', text: `Upload failed: ${uploadRes.error.message}` },
        }))
        toast_(uploadRes.error.message, false)
        return
      }

      const authRes = await getCachedUserResponse()
      const uploadedBy = authRes.data.user?.email || authRes.data.user?.id || null

      const { data: upsertedRows, error: upsertErr } = await withTimeout(
        supabase
        .from('bodyshop_repair_card_documents')
        .upsert({
            dealer_code: metadataDealerCode,
          repair_card_id: selected.id,
            reception_entry_id: Number.isFinite(receptionEntryId) && receptionEntryId > 0 ? receptionEntryId : null,
          reg_number: regNo || null,
          doc_key: docKey,
          storage_bucket: AUTODOC_BUCKET,
          storage_path: storagePath,
          file_name: file.name,
          content_type: file.type || null,
          file_size_bytes: file.size,
          uploaded_by: uploadedBy,
          uploaded_at: new Date().toISOString(),
            ...(action.mode === 'replace'
              ? { drive_url: null, drive_file_id: null }
              : {}),
        }, {
          onConflict: 'repair_card_id,doc_key',
        })
          .select('id, repair_card_id, reception_entry_id, reg_number, doc_key, storage_bucket, storage_path, file_name, content_type, file_size_bytes, drive_url, drive_file_id, uploaded_by, uploaded_at, created_at, updated_at'),
        20000,
        'Metadata save',
      )

      if (upsertErr || !upsertedRows?.length) {
        const rawErr = upsertErr?.message ?? 'Failed to save document metadata'
        const prettyErr = /doc_key|doc_survey_approval|bodyshop_repair_card_documents_doc_key_check/i.test(rawErr)
          ? 'Upload reached storage, but DB metadata save failed for Survey Approval Photo. Apply latest migration and try again.'
          : rawErr
        setDocUploadFeedbackByKey((prev) => ({
          ...prev,
          [docKey]: { tone: 'error', text: prettyErr },
        }))
        toast_(prettyErr, false)
        return
      }

      const row = upsertedRows[0] as BodyshopRepairCardDocumentRow
      // Optimistically reflect the uploaded doc so View/Replace appears without a hard refresh.
      setBodyshopDocsByKey((prev) => ({
        ...prev,
        [docKey]: row,
      }))

      // Auto-save survey details once Survey Approval photo is uploaded.
      if (docKey === 'doc_survey_approval') {
        const surveyDate = String(selected.survey_date ?? '').trim()
        const surveyStatus = String(selected.survey_status ?? '').trim().toLowerCase()
        const holdReason = String(selected.survey_hold_reason ?? '').trim()

        const missing: string[] = []
        if (!surveyDate) missing.push('Survey Date')
        if (surveyStatus !== 'hold' && surveyStatus !== 'approved') missing.push('Survey Status (Hold/Approved)')
        if (surveyStatus === 'hold' && !holdReason) missing.push('Hold Remark')

        if (missing.length === 0) {
          const surveyAuth = await getCachedUserResponse()
          const surveyActor = surveyAuth.data.user?.email || surveyAuth.data.user?.id || null
          const surveyNow = new Date().toISOString()

          const hasDraftChanges = Object.keys(editPatch).length > 0
          const surveyPatch: Partial<RepairCard> = {
            ...(hasDraftChanges ? editPatch : {}),
            survey_date: surveyDate,
            survey_status: surveyStatus,
            survey_hold_reason: surveyStatus === 'hold' ? holdReason : null,
            surveyor_name: String(selected.surveyor_name ?? '').trim() || null,
            surveyor_contact: String(selected.surveyor_contact ?? '').trim() || null,
            approved_parts: String(selected.approved_parts ?? '').trim() || null,
            survay_info_updated_by: surveyActor,
            survay_info_updated_at: surveyNow,
          }
          if (!selected.survay_info_by) surveyPatch.survay_info_by = surveyActor
          if (!selected.survay_info_at) surveyPatch.survay_info_at = surveyNow

          surveyPatch.customer_survey_approval_status = 'pending'
          surveyPatch.customer_survey_rejection_reason = null
          surveyPatch.customer_survey_decided_at = null
          surveyPatch.doc_survey_approval = false

          const updatedSurvey = await updateRepairCard(selected.id, surveyPatch)
          setSelected(updatedSurvey)
          setCards((prev) => prev.map((card) => card.id === updatedSurvey.id ? updatedSurvey : card))
          if (hasDraftChanges) setEditPatch({})

          setDocUploadFeedbackByKey((prev) => ({
            ...prev,
            [docKey]: {
              tone: 'ok',
              text: action.mode === 'replace'
                ? 'Document replaced. Sent to customer app for approval.'
                : 'Document uploaded. Customer will approve or reject in the app.',
            },
          }))
        } else {
          const pendingOnly = await updateRepairCard(selected.id, {
            customer_survey_approval_status: 'pending',
            customer_survey_rejection_reason: null,
            customer_survey_decided_at: null,
            doc_survey_approval: false,
          })
          setSelected(pendingOnly)
          setCards((prev) => prev.map((card) => card.id === pendingOnly.id ? pendingOnly : card))
          setDocUploadFeedbackByKey((prev) => ({
            ...prev,
            [docKey]: {
              tone: 'info',
              text: `Document sent to customer app. Complete ${missing.join(', ')} and Save Survey when ready.`,
            },
          }))
        }
      }

      if (isLegacyBooleanDocKey(docKey) && !(action.mode === 'replace' && wasAdvisorApproved)) {
        // Optimistically tick legacy boolean docs after upload (not when replacing an approved file).
        setSelected((prev) => prev ? ({ ...prev, [docKey]: true } as RepairCard) : prev)
        setCards((prev) => prev.map((card) => (
          card.id === selected.id ? ({ ...card, [docKey]: true } as RepairCard) : card
        )))
      }

      const supabaseUrl = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.replace(/\/$/, '')
      const sessionRes = await getCachedSession()
      const token = sessionRes.data.session?.access_token

      if (!supabaseUrl || !token) {
        setDocUploadFeedbackByKey((prev) => ({
          ...prev,
          [docKey]: { tone: 'info', text: 'Uploaded. Drive sync skipped due missing session; View/Replace is available.' },
        }))
        toast_('No active session for Drive offload request', false)
        return
      }

      console.log('[BodyshopDocUpload] triggering universal drive sync', {
        docKey,
        resourceId: row.id,
        storagePath,
        regNo,
      })

      const { res: driveRes, body: drivePayload } = await postUniversalDriveWithRetry(supabaseUrl, token, {
        resource_type: 'bodyshop_document',
        resource_id: row.id,
        bucket_id: AUTODOC_BUCKET,
        object_name: storagePath,
        file_type: (docKey === 'doc_job_card' || docKey === 'job_card') ? 'doc_estimate' : docKey,
        file_size_mb: Number((file.size / (1024 * 1024)).toFixed(3)),
        registration_no: regNo,
      }, 35000)

      const driveUrl = drivePayload?.drive_url || drivePayload?.link || drivePayload?.result?.driveUrl || (drivePayload?.fileId ? `https://drive.google.com/file/d/${drivePayload.fileId}/view` : null)
      const driveFileId = drivePayload?.drive_file_id || drivePayload?.result?.fileId || drivePayload?.fileId || null

      if (driveUrl) {
        console.log('[BodyshopDocUpload] universal drive sync success', {
          docKey,
          driveUrl,
          driveFileId,
        })
        setBodyshopDocsByKey((prev) => ({
          ...prev,
          [docKey]: {
            ...row,
            reg_number: regNo,
            drive_url: driveUrl,
            drive_file_id: driveFileId,
          },
          ...(docKey === 'doc_job_card' ? {
            job_card: {
              ...row,
              reg_number: regNo,
              drive_url: driveUrl,
              drive_file_id: driveFileId,
            }
          } : {}),
          ...(docKey === 'job_card' ? {
            doc_job_card: {
              ...row,
              reg_number: regNo,
              drive_url: driveUrl,
              drive_file_id: driveFileId,
            }
          } : {}),
        }))
        await supabase
          .from('bodyshop_repair_card_documents')
          .update({
            drive_url: driveUrl,
            drive_file_id: driveFileId,
            reg_number: regNo,
            updated_at: new Date().toISOString(),
          })
          .eq('id', row.id)
      } else {
        console.warn('[BodyshopDocUpload] drive sync pending/retry required', {
          status: driveRes?.status,
          error: drivePayload?.error,
        })
        // Direct background auto-sync retry
        void autoSyncBodyshopDocToDriveDirect(row, regNo)
      }

      if (isLegacyBooleanDocKey(docKey)) {
        const hasDraftChanges = Object.keys(editPatch).length > 0
        const nextRejected = stripRejectedDocEntry(selected.doc_rejected_keys, docKey)
        const nextApproved =
          action.mode === 'replace'
            ? wasAdvisorApproved
              ? false
              : advisorVerifiedDoc(selected, docKey)
            : true
        const updated = await updateRepairCard(selected.id, {
          [docKey]: nextApproved,
          doc_rejected_keys: nextRejected,
          ...(hasDraftChanges ? editPatch : {}),
        } as Partial<RepairCard>)
        setSelected(updated)
        setCards((prev) => prev.map((card) => card.id === updated.id ? updated : card))
        if (hasDraftChanges) {
          setEditPatch({})
        }
      }

      if (existing?.storage_path && existing.storage_path !== storagePath) {
        await supabase.storage.from(AUTODOC_BUCKET).remove([existing.storage_path])
      }

      const replaceAfterApproval = action.mode === 'replace' && wasAdvisorApproved && isLegacyBooleanDocKey(docKey)
      setDocUploadFeedbackByKey((prev) => ({
        ...prev,
        [docKey]: {
          tone: 'ok',
          text: replaceAfterApproval
            ? 'File replaced. Status reset to uploaded — approve again after verifying.'
            : action.mode === 'replace'
              ? 'Document replaced successfully.'
              : 'Document uploaded successfully.',
        },
      }))

      toast_(
        replaceAfterApproval
          ? 'Document replaced — please approve again after verifying ✅'
          : action.mode === 'replace'
            ? 'Document replaced ✅'
            : 'Document uploaded ✅',
      )
    } catch (e) {
      console.error('[BodyshopDocUpload] upload failed', e)
      setDocUploadFeedbackByKey((prev) => ({
        ...prev,
        [docKey]: { tone: 'error', text: e.message ?? 'Upload failed' },
      }))
      toast_(e.message ?? 'Upload failed', false)
    } finally {
      setUploadingDocKey(null)
    }
  }

  const autoSyncingDocKeysRef = useRef<Set<string>>(new Set())

  async function autoSyncBodyshopDocToDriveDirect(docRow: BodyshopRepairCardDocumentRow, regNoHint?: string): Promise<string | null> {
    const docKey = docRow.doc_key
    if (docRow.drive_url) return docRow.drive_url
    if (!docRow.id || !docRow.storage_path) return null
    const syncKey = `${docRow.id}_${docKey}`
    if (autoSyncingDocKeysRef.current.has(syncKey)) return null

    autoSyncingDocKeysRef.current.add(syncKey)
    try {
      const supabaseUrl = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.replace(/\/$/, '')
      const sessionRes = await getCachedSession()
      const token = sessionRes.data.session?.access_token
      if (!supabaseUrl) return null

      const regNo = String(docRow.reg_number || regNoHint || selected?.reg_number || selectedReception?.reg_number || '').trim().toUpperCase()

      const { res, body } = await postUniversalDriveWithRetry(supabaseUrl, token || '', {
        resource_type: 'bodyshop_document',
        resource_id: docRow.id,
        bucket_id: docRow.storage_bucket || AUTODOC_BUCKET,
        object_name: docRow.storage_path,
        file_type: (docKey === 'doc_job_card' || docKey === 'job_card') ? 'doc_estimate' : docKey,
        file_size_mb: docRow.file_size_bytes ? Number((docRow.file_size_bytes / (1024 * 1024)).toFixed(3)) : undefined,
        registration_no: regNo,
      }, 35000)

      if (!res.ok || body?.error || body?.ok === false) {
        console.warn(`[BodyshopDocs] Auto-sync to Drive failed for ${docKey}:`, body?.error || `HTTP ${res.status}`)
        return null
      }

      const driveUrl = body.drive_url || body.link || body.result?.driveUrl || (body?.fileId ? `https://drive.google.com/file/d/${body.fileId}/view` : null)
      const driveFileId = body.drive_file_id || body.result?.fileId || body?.fileId || null

      if (driveUrl) {
        setBodyshopDocsByKey((prev) => ({
          ...prev,
          [docKey]: {
            ...docRow,
            reg_number: regNo || docRow.reg_number,
            drive_url: driveUrl,
            drive_file_id: driveFileId,
          },
          ...(docKey === 'doc_job_card' ? {
            job_card: {
              ...docRow,
              reg_number: regNo || docRow.reg_number,
              drive_url: driveUrl,
              drive_file_id: driveFileId,
            }
          } : {}),
          ...(docKey === 'job_card' ? {
            doc_job_card: {
              ...docRow,
              reg_number: regNo || docRow.reg_number,
              drive_url: driveUrl,
              drive_file_id: driveFileId,
            }
          } : {})
        }))

        await supabase
          .from('bodyshop_repair_card_documents')
          .update({
            drive_url: driveUrl,
            drive_file_id: driveFileId,
            reg_number: regNo || docRow.reg_number,
            updated_at: new Date().toISOString(),
          })
          .eq('id', docRow.id)

        return driveUrl
      }
      return null
    } catch (e) {
      console.warn(`[BodyshopDocs] Auto-sync to Drive error for ${docKey}:`, (e as Error)?.message)
      return null
    } finally {
      autoSyncingDocKeysRef.current.delete(syncKey)
    }
  }

  function triggerDirectDriveSync(docs: BodyshopRepairCardDocumentRow[], regNoHint?: string) {
    const unsynced = docs.filter((d) => d && d.storage_path && !d.drive_url)
    for (const doc of unsynced) {
      void autoSyncBodyshopDocToDriveDirect(doc, regNoHint)
    }
  }

  // Automatically sync all previously uploaded job cards from Supabase to Google Drive in the background
  useEffect(() => {
    if (!userScopeResolved) return
    let cancelled = false

    const backfillJobCardsToDrive = async () => {
      try {
        let hasMore = true
        while (hasMore && !cancelled) {
          const { data: unsyncedJobDocs, error: queryErr } = await supabase
            .from('bodyshop_repair_card_documents')
            .select('id, repair_card_id, reception_entry_id, reg_number, doc_key, storage_bucket, storage_path, file_name, content_type, file_size_bytes, drive_url, drive_file_id, uploaded_by, uploaded_at, created_at, updated_at')
            .in('doc_key', ['doc_job_card', 'job_card'])
            .is('drive_url', null)
            .not('storage_path', 'is', null)
            .limit(50)

          if (cancelled || queryErr || !unsyncedJobDocs || unsyncedJobDocs.length === 0) {
            hasMore = false
            break
          }

          console.log(`[BodyshopSA] Auto-syncing ${unsyncedJobDocs.length} unsynced job cards to Google Drive in background...`)

          for (const doc of unsyncedJobDocs as BodyshopRepairCardDocumentRow[]) {
            if (cancelled) break
            let regNo = String(doc.reg_number ?? '').trim().toUpperCase()
            if (!regNo && doc.repair_card_id) {
              const { data: card } = await supabase
                .from('bodyshop_repair_cards')
                .select('reg_number')
                .eq('id', doc.repair_card_id)
                .maybeSingle()
              regNo = String(card?.reg_number ?? '').trim().toUpperCase()
            }
            if (!regNo && doc.reception_entry_id) {
              const { data: rec } = await supabase
                .from('service_reception_entries')
                .select('reg_number')
                .eq('id', doc.reception_entry_id)
                .maybeSingle()
              regNo = String(rec?.reg_number ?? '').trim().toUpperCase()
            }
            await autoSyncBodyshopDocToDriveDirect(doc, regNo)
          }

          if (unsyncedJobDocs.length < 50) {
            hasMore = false
          }
        }
      } catch (err) {
        console.warn('[BodyshopSA] Backfill job cards to Drive error:', err)
      }
    }

    void backfillJobCardsToDrive()
    const intervalId = setInterval(() => {
      void backfillJobCardsToDrive()
    }, 45000)

    return () => {
      cancelled = true
      clearInterval(intervalId)
    }
  }, [userScopeResolved])

  const PAIR_DOC_NAMES: Record<string, { frontKey: BodyshopDocKey; backKey: BodyshopDocKey; name: string }> = {
    doc_aadhaar: { frontKey: 'doc_aadhaar', backKey: 'doc_aadhaar_back', name: 'Aadhaar Card' },
    doc_aadhaar_back: { frontKey: 'doc_aadhaar', backKey: 'doc_aadhaar_back', name: 'Aadhaar Card' },
    doc_dl: { frontKey: 'doc_dl', backKey: 'doc_dl_back', name: 'Driving Licence' },
    doc_dl_back: { frontKey: 'doc_dl', backKey: 'doc_dl_back', name: 'Driving Licence' },
    doc_rc: { frontKey: 'doc_rc', backKey: 'doc_rc_back', name: 'Registration Certificate (RC)' },
    doc_rc_back: { frontKey: 'doc_rc', backKey: 'doc_rc_back', name: 'Registration Certificate (RC)' },
  }

  function extractDriveFileId(urlOrId: string | null | undefined): string | null {
    if (!urlOrId) return null
    const trimmed = String(urlOrId).trim()
    const match = trimmed.match(/\/file\/d\/([a-zA-Z0-9_-]+)/)
    if (match?.[1]) return match[1]
    const idMatch = trimmed.match(/[?&]id=([a-zA-Z0-9_-]+)/)
    if (idMatch?.[1]) return idMatch[1]
    if (/^[a-zA-Z0-9_-]{20,}$/.test(trimmed)) return trimmed
    return null
  }

  async function getDirectDocViewInfo(row: BodyshopRepairCardDocumentRow): Promise<{
    displayUrl: string
    driveUrl: string | null
    isPdf: boolean
    fileName: string
  }> {
    const fileName = row.file_name || 'document'
    const isPdf = Boolean(
      row.content_type?.toLowerCase().includes('pdf') ||
      fileName.toLowerCase().endsWith('.pdf')
    )
    const driveUrl = String(row.drive_url || '').trim() || null

    // 1. Try Supabase Storage first - returns direct binary image URL with valid CORS headers
    if (row.storage_path) {
      try {
      const { data, error } = await supabase.storage
        .from(row.storage_bucket || AUTODOC_BUCKET)
          .createSignedUrl(row.storage_path, 3600)
        if (!error && data?.signedUrl) {
          return { displayUrl: data.signedUrl, driveUrl, isPdf, fileName }
        }
      } catch (err) {
        console.warn('[BodyshopDocs] Storage signed URL failed, falling back to Drive:', err)
      }
    }

    // 2. If storage signed URL failed or object is in Drive, handle Drive URL
    if (driveUrl) {
      const fileId = extractDriveFileId(row.drive_file_id || driveUrl)
      if (fileId && !isPdf) {
        return {
          displayUrl: `https://drive.google.com/thumbnail?id=${fileId}&sz=w1600`,
          driveUrl,
          isPdf,
          fileName,
        }
      }
      return { displayUrl: driveUrl, driveUrl, isPdf, fileName }
    }

    return { displayUrl: '', driveUrl: null, isPdf, fileName }
  }

  function bodyshopDocEmbedPreviewUrl(info: {
    displayUrl: string
    driveUrl: string | null
    isPdf: boolean
  }, row: BodyshopRepairCardDocumentRow): string {
    if (info.isPdf) {
      const fileId = extractDriveFileId(row.drive_file_id || info.driveUrl || info.displayUrl)
      if (fileId) return `https://drive.google.com/file/d/${fileId}/preview`
      if (info.displayUrl) return info.displayUrl
    }
    return info.displayUrl
  }

  useEffect(() => {
    setVerifyDocPreviewByKey({})
    setExpandedVerifyPreviewKey(null)
  }, [selected?.id])

  async function toggleVerifyDocPreview(docKey: BodyshopDocKey) {
    if (expandedVerifyPreviewKey === docKey) {
      setExpandedVerifyPreviewKey(null)
      return
    }

    setExpandedVerifyPreviewKey(docKey)

    const cached = verifyDocPreviewByKey[docKey]
    if (cached?.embedUrl || cached?.loading) return

    setVerifyDocPreviewByKey((prev) => ({
      ...prev,
      [docKey]: {
        key: docKey,
        label: '',
        loading: true,
        error: null,
        displayUrl: null,
        embedUrl: null,
        isPdf: false,
        fileName: 'document',
        source: null,
      },
    }))

    const attached = getAttachedBodyshopDoc(docKey, bodyshopDocsByKey)
    if (!attached) {
      setVerifyDocPreviewByKey((prev) => ({
        ...prev,
        [docKey]: {
          ...(prev[docKey] ?? { key: docKey, label: '', displayUrl: null, embedUrl: null, isPdf: false, fileName: 'document', source: null }),
          loading: false,
          error: 'No uploaded file',
        },
      }))
      return
    }

    try {
      const info = await getDirectDocViewInfo(attached)
      if (!info.displayUrl) {
        setVerifyDocPreviewByKey((prev) => ({
          ...prev,
          [docKey]: {
            ...(prev[docKey] ?? { key: docKey, label: '', displayUrl: null, embedUrl: null, isPdf: false, fileName: info.fileName, source: null }),
            loading: false,
            error: 'Use View for full file',
            source: formatBodyshopDocumentUploadSource(attached),
          },
        }))
        return
      }
      const embedUrl = bodyshopDocEmbedPreviewUrl(info, attached)
      setVerifyDocPreviewByKey((prev) => ({
        ...prev,
        [docKey]: {
          key: docKey,
          label: '',
          loading: false,
          error: null,
          displayUrl: info.displayUrl,
          embedUrl,
          isPdf: info.isPdf,
          fileName: info.fileName,
          source: formatBodyshopDocumentUploadSource(attached),
        },
      }))
    } catch (e) {
      setVerifyDocPreviewByKey((prev) => ({
        ...prev,
        [docKey]: {
          ...(prev[docKey] ?? { key: docKey, label: '', displayUrl: null, embedUrl: null, isPdf: false, fileName: 'document', source: null }),
          loading: false,
          error: e instanceof Error ? e.message : 'Preview failed',
        },
      }))
    }
  }

  async function handleViewBodyshopDoc(docKey: BodyshopDocKey) {
    const pair = PAIR_DOC_NAMES[docKey]
    const frontRow = pair ? bodyshopDocsByKey[pair.frontKey] : null
    const backRow = pair ? bodyshopDocsByKey[pair.backKey] : null

    // If both Front and Back exist, open 1-page merged printable layout!
    if (pair && frontRow && backRow) {
      const frontInfo = await getDirectDocViewInfo(frontRow)
      const backInfo = await getDirectDocViewInfo(backRow)

      if (frontInfo.displayUrl && backInfo.displayUrl) {
        const previewTab = window.open('', '_blank')
        if (previewTab) {
          const regNo = selected?.reg_number || selectedReception?.reg_number || 'Vehicle'
          const frontDriveId = extractDriveFileId(frontInfo.driveUrl)
          const backDriveId = extractDriveFileId(backInfo.driveUrl)

          const toPrintSide = (
            title: string,
            info: typeof frontInfo,
            driveId: string | null,
          ): TwoSidedPrintSide => {
            if (info.isPdf) {
              return { kind: 'pdf', src: info.displayUrl, alt: title }
            }
            return {
              kind: 'image',
              src: info.displayUrl,
              alt: title,
              driveThumbnailFallback: driveId ? `https://drive.google.com/thumbnail?id=${driveId}&sz=w1600` : '',
              driveUrl: info.driveUrl,
            }
          }

          previewTab.document.write(
            buildTwoSidedMergedPrintHtml({
              title: `Merged 1-Page Print · ${pair.name} - ${regNo}`,
              docName: pair.name,
              regNo,
              front: toPrintSide('Front', frontInfo, frontDriveId),
              back: toPrintSide('Back', backInfo, backDriveId),
              driveLinks: { front: frontInfo.driveUrl, back: backInfo.driveUrl },
            }),
          )
          previewTab.document.close()
      return
        }
      }
    }


    const row = bodyshopDocsByKey[docKey] || (docKey === 'doc_job_card' ? bodyshopDocsByKey['job_card'] : null) || (docKey === 'job_card' ? bodyshopDocsByKey['doc_job_card'] : null)
    if (!row) {
      toast_('No uploaded file found for this document', false)
      return
    }

    const regNo = String(row.reg_number || selected?.reg_number || selectedReception?.reg_number || '').trim().toUpperCase()

    // 1. If Google Drive link is already available, open Google Drive directly!
    if (row.drive_url) {
      window.open(row.drive_url, '_blank', 'noopener,noreferrer')
      return
    }

    // 2. If not yet on Drive, sync to Google Drive immediately and open the Drive link!
    if (row.storage_path) {
      toast_('Opening Google Drive... Syncing document to Drive...', true)
      const syncedDriveUrl = await autoSyncBodyshopDocToDriveDirect(row, regNo)
      if (syncedDriveUrl) {
        window.open(syncedDriveUrl, '_blank', 'noopener,noreferrer')
        return
      }

      if (row.id) {
        const { data: dbRow } = await supabase
          .from('bodyshop_repair_card_documents')
          .select('drive_url')
          .eq('id', row.id)
          .maybeSingle()
        if (dbRow?.drive_url) {
          window.open(dbRow.drive_url, '_blank', 'noopener,noreferrer')
      return
        }
      }
    }

    // 3. Fallback to storage URL only if Google Drive sync completely failed
    const info = await getDirectDocViewInfo(row)
    const targetUrl = info.driveUrl || info.displayUrl
    if (targetUrl) {
      window.open(targetUrl, '_blank', 'noopener,noreferrer')
      return
    }

    toast_('Unable to load file URL', false)
  }

  async function getLatestRtoInsuranceRow(regNumber: string): Promise<RtoInsuranceCacheRow | null> {
    const normalizedReg = normalizeRegForLookup(regNumber)
    if (!normalizedReg) return null

    const { data, error } = await supabase
      .from('rto_cache')
      .select('registration_no, cached_at, api_rc_vehicle_insurance_policy_number, api_rc_vehicle_insurance_company_name, api_rc_vehicle_insurance_upto')
      .eq('registration_no', normalizedReg)
      .order('cached_at', { ascending: false })
      .limit(1)
      .maybeSingle()

    if (error) throw error
    return (data as RtoInsuranceCacheRow | null) ?? null
  }

  async function handleFetchInsuranceDetails() {
    if (!selected) return

    const regNo = normalizeRegForLookup(selected.reg_number ?? selectedReception?.reg_number)
    if (!regNo) {
      toast_('Registration number is required to fetch insurance details', false)
      return
    }

    setFetchingInsurance(true)
    try {
      const staleAfterMs = 30 * 24 * 60 * 60 * 1000
      let cacheRow: RtoInsuranceCacheRow | null = null

      try {
        cacheRow = await getLatestRtoInsuranceRow(regNo)
      } catch {
        cacheRow = null
      }

      const cachedAtMs = cacheRow?.cached_at ? new Date(cacheRow.cached_at).getTime() : Number.NaN
      const cacheIsFresh = Number.isFinite(cachedAtMs) && (Date.now() - cachedAtMs) <= staleAfterMs
      let usedFreshCache = Boolean(cacheRow && cacheIsFresh)
      const cacheHasInsuranceData = cacheRow
        ? insurancePatchHasData(extractInsurancePatchFromSource(cacheRow))
        : false

      if (!cacheRow || !cacheIsFresh || !cacheHasInsuranceData) {
        const rcLookupRes = await fetchVehicleFromRcLookup(regNo)
        if (rcLookupRes.error && !cacheHasInsuranceData) {
          toast_(rcLookupRes.error, false)
          return
        }

        try {
          const refreshed = await getLatestRtoInsuranceRow(regNo)
          if (refreshed) {
            cacheRow = refreshed
            const refreshedMs = refreshed.cached_at ? new Date(refreshed.cached_at).getTime() : Number.NaN
            usedFreshCache = Number.isFinite(refreshedMs) && (Date.now() - refreshedMs) <= staleAfterMs
          }
        } catch {
          // If read-back fails, fall through to payload/stale cache fallback.
        }

        const rowHasInsurance = cacheRow
          ? insurancePatchHasData(extractInsurancePatchFromSource(cacheRow))
          : false
        if (!rowHasInsurance && rcLookupRes.data) {
          const fromPayload = rtoInsuranceRowFromSource(regNo, rcLookupRes.data, cacheRow?.cached_at ?? null)
          if (fromPayload) cacheRow = fromPayload
        }
      }

      if (!cacheRow) {
        toast_('No insurance data available in RC cache/API for this registration', false)
        return
      }

      let insurancePatch = extractInsurancePatchFromSource(cacheRow)
      if (insurancePatch.insurance_company) {
        const resolved = await resolveInsuranceDisplayName(insurancePatch.insurance_company)
        if (resolved) insurancePatch = { ...insurancePatch, insurance_company: resolved }
      }
      const hasInsuranceData = insurancePatchHasData(insurancePatch)

      if (!hasInsuranceData) {
        toast_('Insurance data is not present in RC lookup response', false)
        return
      }

      const { error: updateError } = await supabase
        .from('bodyshop_repair_cards')
        .update(insurancePatch)
        .eq('id', selected.id)

      if (updateError) {
        toast_(updateError.message, false)
        return
      }

      setSelected((prev) => prev ? { ...prev, ...insurancePatch } : prev)
      setCards((prev) => prev.map((card) => card.id === selected.id ? { ...card, ...insurancePatch } : card))
      setEditPatch((prev) => {
        const next = { ...prev }
        delete next.insurance_policy_no
        delete next.insurance_company
        delete next.insurance_valid_date
        return next
      })

      toast_(usedFreshCache ? 'Insurance details fetched from cache ✅' : 'Insurance details refreshed from RC API ✅')
    } catch (e) {
      toast_(e.message ?? 'Unable to fetch insurance details', false)
    } finally {
      setFetchingInsurance(false)
    }
  }

  function parseKmDraftValue(raw: string): number | null | 'invalid' {
    const trimmed = String(raw ?? '').trim()
    if (!trimmed) return null
    const parsed = Number.parseInt(trimmed, 10)
    if (!Number.isFinite(parsed) || parsed < 0) return 'invalid'
    return parsed
  }

  function parseJcDraftValue(raw: string): string | null | 'invalid' {
    const value = String(raw ?? '').trim().toUpperCase()
    if (!value) return null
    // Mirrors DB check on service_reception_entries.jc_number minimum length.
    if (value.length < 25) return 'invalid'
    return value
  }

  function isKmDirty(): boolean {
    if (!selectedReception) return false
    const parsedDraft = parseKmDraftValue(kmDraft)
    if (parsedDraft === 'invalid') return true
    return parsedDraft !== (selectedReception.km_reading ?? null)
  }

  function isJcDirty(): boolean {
    if (!selectedReception) return false
    const parsedDraft = parseJcDraftValue(jcDraft)
    if (parsedDraft === 'invalid') return true
    const current = String(selectedReception.jc_number ?? '').trim().toUpperCase()
    return (parsedDraft ?? '') !== current
  }

  async function handleSaveKmDraftOnBlur() {
    if (!selected || !selectedReception?.id || savingReceiving) return

    const kmDirty = isKmDirty()
    if (!kmDirty) return

    const parsedKm = parseKmDraftValue(kmDraft)
    console.debug('[BodyshopSA:KM] blur-save start', {
      receptionEntryId: selectedReception.id,
      rawDraft: kmDraft,
      parsedKm,
      previousKm: selectedReception.km_reading ?? null,
    })

    if (parsedKm === 'invalid') {
      const message = 'KM Reading must be a non-negative number'
      console.warn('[BodyshopSA:KM] blur-save validation failed', {
        receptionEntryId: selectedReception.id,
        rawDraft: kmDraft,
      })
      setReceivingSaveError(message)
      toast_(message, false)
      return
    }

    setSavingReceiving(true)
    try {
      const { data: rpcRows, error } = await supabase.rpc('bodyshop_save_reception_jc_km', {
        p_reception_entry_id: selectedReception.id,
        p_km_reading: parsedKm,
      })

      if (error) {
        console.error('[BodyshopSA:KM] blur-save db update failed', {
          receptionEntryId: selectedReception.id,
          payloadKm: parsedKm,
          errorMessage: error.message,
          errorCode: (error as { code?: string })?.code ?? null,
          errorDetails: (error as { details?: string })?.details ?? null,
          errorHint: (error as { hint?: string })?.hint ?? null,
        })
        setReceivingSaveError(error.message)
        toast_(error.message, false)
        return
      }

      const updatedReceptionRow = Array.isArray(rpcRows) ? rpcRows[0] : null
      if (!updatedReceptionRow) {
        const message = 'KM save skipped: no matching reception row updated (scope/RLS).'
        console.error('[BodyshopSA:KM] blur-save no rows updated', {
          receptionEntryId: selectedReception.id,
          payloadKm: parsedKm,
        })
        setReceivingSaveError(message)
        toast_(message, false)
        return
      }

      console.debug('[BodyshopSA:KM] blur-save db update success', {
        receptionEntryId: selectedReception.id,
        payloadKm: parsedKm,
        persistedKm: updatedReceptionRow.km_reading,
      })

      setSelectedReception((prev) => prev
        ? { ...prev, km_reading: parsedKm }
        : prev)
      setKmPresentByReceptionId((prev) => ({
        ...prev,
        [selectedReception.id]: parsedKm != null,
      }))
      setReceivingSaveError(null)
    } catch (e) {
      console.error('[BodyshopSA:KM] blur-save exception', {
        receptionEntryId: selectedReception.id,
        errorMessage: e?.message ?? 'Unknown error',
      })
      setReceivingSaveError(e.message ?? 'Unable to save KM Reading')
      toast_(e.message, false)
    } finally {
      setSavingReceiving(false)
    }
  }

  async function handleSavePromisedDelivery(raw: string) {
    if (!selected) return
    const iso = istLocalInputToIso(raw)
    if (!iso) {
      if (promisedDeliveryRequired(selected)) toast_('Promised delivery date is required', false)
      return
    }
    if (Date.parse(iso) < Date.parse(String(selected.received_at ?? selected.created_at ?? '')) ) {
      toast_('Promised delivery cannot be before the received time', false)
      return
    }
    if (selected.promised_delivery_at && Date.parse(selected.promised_delivery_at) === Date.parse(iso)) return
    setSavingPromise(true)
    try {
      const updated = await updateRepairCard(selected.id, { promised_delivery_at: iso })
      setSelected(updated)
      setCards((prev) => prev.map((c) => (c.id === updated.id ? updated : c)))
      toast_('Promised delivery date saved ✅')
    } catch (e) {
      toast_(e instanceof Error ? e.message : 'Could not save promised delivery date', false)
    } finally {
      setSavingPromise(false)
    }
  }

  async function handleSaveReceivingDraft() {
    if (!selected) return

    setReceivingSaveError(null)

    const patchDirty = Object.keys(editPatch).length > 0
    const kmDirty = isKmDirty()
    const jcDirty = isJcDirty()
    if (!patchDirty && !kmDirty && !jcDirty) return

    const failReceivingSave = (message: string) => {
      setReceivingSaveError(message)
      toast_(message, false)
    }

    if ((kmDirty || jcDirty) && !selectedReception?.id) {
      failReceivingSave('Reception entry not loaded')
      return
    }

    const parsedKm = parseKmDraftValue(kmDraft)
    console.debug('[BodyshopSA:KM] manual-save start', {
      receptionEntryId: selectedReception?.id ?? null,
      rawKmDraft: kmDraft,
      parsedKm,
      kmDirty,
      jcDirty,
      patchDirty,
    })

    if (kmDirty && parsedKm === 'invalid') {
      failReceivingSave('KM Reading must be a non-negative number')
      return
    }
    const kmValue: number | null = parsedKm === 'invalid' ? null : parsedKm

    const parsedJc = parseJcDraftValue(jcDraft)
    if (jcDirty && parsedJc === 'invalid') {
      failReceivingSave('Job Card must be at least 25 characters')
      return
    }
    const jcValue: string | null = parsedJc === 'invalid' ? null : parsedJc
    if (jcDirty && !jcValue) {
      failReceivingSave('Job Card is required')
      return
    }

    setSavingReceiving(true)
    try {
      if ((kmDirty || jcDirty) && selectedReception?.id) {
        // Use SECURITY DEFINER RPC to bypass expensive authenticated-role RLS
        // policies on service_reception_entries (which were causing 57014
        // statement_timeout). The RPC enforces the same auth rules as the
        // service_reception_update_sa policy but runs as postgres (~5 ms).
        const { data: rpcRows, error: kmError } = await supabase
          .rpc('bodyshop_save_reception_jc_km', {
            p_reception_entry_id: selectedReception.id,
            ...(jcDirty ? { p_jc_number: jcValue } : {}),
            ...(kmDirty ? { p_km_reading: kmValue } : {}),
          })

        if (kmError) {
          console.error('[BodyshopSA:KM] manual-save db update failed', {
            receptionEntryId: selectedReception.id,
            jcDirty,
            kmDirty,
            errorMessage: kmError.message,
            errorCode: (kmError as { code?: string })?.code ?? null,
            errorDetails: (kmError as { details?: string })?.details ?? null,
            errorHint: (kmError as { hint?: string })?.hint ?? null,
          })
          failReceivingSave(kmError.message)
          return
        }

        const updatedReceptionRow = Array.isArray(rpcRows) ? rpcRows[0] : null
        if (!updatedReceptionRow) {
          const message = 'Save skipped: no matching reception row updated (scope/RLS).'
          console.error('[BodyshopSA:KM] manual-save no rows updated', {
            receptionEntryId: selectedReception.id,
          })
          failReceivingSave(message)
          return
        }

        console.debug('[BodyshopSA:KM] manual-save db update success', {
          receptionEntryId: selectedReception.id,
          persisted: {
            km_reading: updatedReceptionRow.km_reading,
            jc_number: updatedReceptionRow.jc_number,
          },
        })

        setSelectedReception((prev) => prev
          ? {
              ...prev,
              km_reading: kmDirty ? kmValue : prev.km_reading,
              jc_number: jcDirty ? jcValue : prev.jc_number,
            }
          : prev)

        if (kmDirty) {
          setKmPresentByReceptionId((prev) => ({
            ...prev,
            [selectedReception.id]: kmValue != null,
          }))
        }

        if (jcDirty && jcValue) {
          // trg_sync_bodyshop_card_from_reception already synced job_card_no to
          // bodyshop_repair_cards when we updated service_reception_entries above.
          // Calling updateRepairCard here is redundant and causes a second expensive
          // authenticated RLS evaluation on service_reception_entries (via the
          // bodyshop_repair_cards UPDATE policy), which is the primary cause of the
          // statement_timeout (error 57014). Just refetch the card to get fresh state.
          const updated = await getRepairCard(selected.id)
          setSelected(updated)
          setCards((prev) => prev.map((c) => c.id === updated.id ? updated : c))
        }
      }

      if (patchDirty) {
        const updated = await updateRepairCard(selected.id, editPatch)
        setSelected(updated)
        setCards((prev) => prev.map((c) => c.id === updated.id ? updated : c))
        setEditPatch({})
      }

      const saveParts = [
        kmDirty ? 'KM Reading' : '',
        jcDirty ? 'Job Card' : '',
        patchDirty ? 'Receiving details' : '',
      ].filter(Boolean)
      setReceivingSaveError(null)
      toast_(`Saved ${saveParts.join(' + ')} ✅`)
    } catch (e) {
      setReceivingSaveError(e.message ?? 'Unable to save receiving details')
      toast_(e.message, false)
    } finally {
      setSavingReceiving(false)
    }
  }

  async function saveDocDecision(key: keyof RepairCard, approved: boolean, reason?: string | null) {
    if (!selected) return
    const isCurrentlyApproved = advisorVerifiedDoc(selected, String(key))
    const isCurrentlyRejected = rejectedDocKeys(selected).includes(String(key))
    if (!approved && isCurrentlyApproved) {
      toast_('Once approved, a document cannot be rejected. You can re-upload if needed.', false)
      return
    }
    if (approved && isCurrentlyApproved && !isCurrentlyRejected) return
    const nextRejected = approved
      ? stripRejectedDocEntry(selected.doc_rejected_keys, String(key))
      : upsertRejectedDocEntry(selected.doc_rejected_keys, String(key), reason)
    const payload = {
      [key]: approved,
      doc_rejected_keys: nextRejected,
    } as Partial<RepairCard>
    setSelected((current) => (current ? { ...current, ...payload } : current))
    setRejectingDocKey(null)
    setSaving(true)
    try {
      const updated = await updateRepairCard(selected.id, payload)
      setSelected(updated)
      setCards((prev) => prev.map((card) => (card.id === updated.id ? updated : card)))
      setEditPatch((current) => {
        const next = { ...current }
        delete next[key]
        delete next.doc_rejected_keys
        return next
      })
      toast_(
        approved
          ? 'Approved. Customer can see this status.'
          : `Rejected${reason ? ` (${reason})` : ''}. Customer can upload again.`,
      )
    } catch (error) {
      toast_(error?.message ?? 'Unable to save document decision', false)
    } finally {
      setSaving(false)
    }
  }

  function approveDoc(key: keyof RepairCard) {
    void saveDocDecision(key, true)
  }

  function rejectDoc(key: keyof RepairCard, reason?: string) {
    if (reason) {
      void saveDocDecision(key, false, reason)
      return
    }
    setRejectingDocKey((prev) => (prev === key ? null : key))
  }

  async function handleReusePreviousKycDocuments() {
    if (!selected) return
    const regNo = String(selected.reg_number ?? selectedReception?.reg_number ?? '').trim().toUpperCase()
    if (!regNo) {
      toast_('Registration number is required to reuse KYC documents from a previous visit.', false)
      return
    }

    setReusingPrevKyc(true)
    try {
      const { data: prevDocs, error: prevErr } = await supabase
        .from('bodyshop_repair_card_documents')
        .select('id, dealer_code, repair_card_id, reception_entry_id, reg_number, doc_key, storage_bucket, storage_path, file_name, content_type, file_size_bytes, drive_url, drive_file_id, uploaded_by, uploaded_at')
        .ilike('reg_number', regNo)
        .neq('repair_card_id', selected.id)
        .in('doc_key', REUSABLE_KYC_DOC_KEYS)
        .order('uploaded_at', { ascending: false })

      if (prevErr) throw prevErr

      const latestByDocKey = new Map<string, Record<string, unknown>>()
      for (const row of (prevDocs ?? []) as Array<Record<string, unknown>>) {
        const dk = String(row.doc_key ?? '')
        if (!dk || dk === 'doc_claim_form' || dk === 'doc_insurance') continue
        if (bodyshopDocsByKey[dk as BodyshopDocKey]) continue
        if (!latestByDocKey.has(dk)) {
          latestByDocKey.set(dk, row)
        }
      }

      if (latestByDocKey.size === 0) {
        toast_('No previous KYC documents (RC, DL, Aadhaar, PAN) found for this vehicle (or already attached).', false)
        return
      }

      const authRes = await getCachedUserResponse()
      const actor = authRes.data.user?.email || authRes.data.user?.id || 'reused-kyc'
      const nowIso = new Date().toISOString()
      const receptionEntryId = Number(selected.reception_entry_id)

      const rowsToUpsert = Array.from(latestByDocKey.values()).map((src) => ({
        dealer_code: String(src.dealer_code ?? 'TATA_DEFAULT'),
        repair_card_id: selected.id,
        reception_entry_id: Number.isFinite(receptionEntryId) && receptionEntryId > 0 ? receptionEntryId : null,
        reg_number: regNo,
        doc_key: String(src.doc_key),
        storage_bucket: String(src.storage_bucket ?? AUTODOC_BUCKET),
        storage_path: String(src.storage_path ?? ''),
        file_name: (src.file_name as string | null) ?? null,
        content_type: (src.content_type as string | null) ?? null,
        file_size_bytes: (src.file_size_bytes as number | null) ?? null,
        drive_url: (src.drive_url as string | null) ?? null,
        drive_file_id: (src.drive_file_id as string | null) ?? null,
        uploaded_by: actor,
        uploaded_at: nowIso,
      }))

      const { data: upserted, error: upsertErr } = await supabase
        .from('bodyshop_repair_card_documents')
        .upsert(rowsToUpsert, { onConflict: 'repair_card_id,doc_key' })
        .select('id, repair_card_id, reception_entry_id, reg_number, doc_key, storage_bucket, storage_path, file_name, content_type, file_size_bytes, drive_url, drive_file_id, uploaded_by, uploaded_at, created_at, updated_at')

      if (upsertErr) throw upsertErr

      const nextDocMap = { ...bodyshopDocsByKey }
      const flagPatch: Record<string, unknown> = {}
      let nextRejected = Array.isArray(selected.doc_rejected_keys) ? [...selected.doc_rejected_keys] : []

      for (const row of (upserted ?? []) as BodyshopRepairCardDocumentRow[]) {
        nextDocMap[row.doc_key] = row
        if (isLegacyBooleanDocKey(row.doc_key)) {
          flagPatch[row.doc_key] = true
          nextRejected = stripRejectedDocEntry(nextRejected, row.doc_key)
        }
      }
      flagPatch.doc_rejected_keys = nextRejected

      setBodyshopDocsByKey(nextDocMap)
      const updated = await updateRepairCard(selected.id, flagPatch as Partial<RepairCard>)
      setSelected(updated)
      setCards((prev) => prev.map((c) => (c.id === updated.id ? updated : c)))
      toast_(`Reused ${rowsToUpsert.length} KYC document(s) from previous visit (Claim Form excluded).`)
    } catch (e) {
      toast_(e instanceof Error ? e.message : 'Unable to reuse previous KYC documents', false)
    } finally {
      setReusingPrevKyc(false)
    }
  }

  function patch(key: keyof RepairCard, val: RepairCard[keyof RepairCard]) {
    setEditPatch((p) => ({ ...p, [key]: val }))
    setSelected((s) => s ? { ...s, [key]: val } : s)
  }

  function handleSurveyorNameInputChange(nextSurveyorName: string) {
    patch('surveyor_name', nextSurveyorName)

    const normalized = nextSurveyorName.trim().toLowerCase()
    if (!normalized) return

    const picked = bodyshopSurveyors.find(
      (surveyor) => surveyor.surveyor_name.trim().toLowerCase() === normalized,
    )
    if (!picked) return

    patch('surveyor_contact', picked.surveyor_contact_number)
  }

  function getFloorStageCompletedForCard(card: RepairCard): boolean {
    const rid = Number(card.id)
    if (Number.isFinite(rid) && rid > 0 && floorStageCompletedLookup[`id:${rid}`]) return true

    const jc = String(card.job_card_no ?? '').trim().toUpperCase()
    if (jc && floorStageCompletedLookup[`jc:${jc}`]) return true

    return false
  }

  function operationalStageContextForCard(card: RepairCard) {
    const receptionId = Number(card.reception_entry_id)
    const customerType = String(card.customer_type ?? '').trim().toLowerCase()
    const noDocsRequired = customerType === 'cash' || customerType === 'foc'
    const mandatoryDocKeys = noDocsRequired || !isValidCustomerType(customerType as CustomerType)
      ? []
      : BODYSHOP_DOCS.filter((d) => d.mandatoryFor.includes(customerType as CustomerType)).map((d) => d.k)
    return {
      intakePhotoCount: photoCountByReceptionId[receptionId] ?? 0,
      hasKmReading: kmPresentByReceptionId[receptionId] ?? false,
      floorCompleted: getFloorStageCompletedForCard(card),
      mandatoryDocKeys,
    }
  }

  /** BODYSHOP-QUEUE-RULES-v2 — single earliest incomplete operational stage (may be below pointer). */
  function getOperationalStageForCard(card: RepairCard): number {
    const op = Number(card.operational_stage)
    if (Number.isFinite(op) && op >= 1 && op <= 18) {
      return clampStageUntilRiComplete(card, op)
    }
    const resolved = resolveOperationalStage(card, operationalStageContextForCard(card))
    return clampStageUntilRiComplete(card, resolved)
  }

  /** Workflow display uses operational stage (pointer follows after sync). */
  function getWorkflowStageForCard(card: RepairCard): number {
    return getOperationalStageForCard(card)
  }

  /** Queue tiles / list labels — billing overlay only after admin waiver or pointer 15+. */
  function getEffectiveStageForCard(card: RepairCard): number {
    const workflow = getWorkflowStageForCard(card)
    return resolveBodyshopCardDisplayStage(card, workflow)
  }

  /** Card detail UI: workflow stage unless pre-billing was waived by admin. */
  function getDetailCardStage(card: RepairCard): number {
    if (isPreBillingStagesWaived(card)) return getEffectiveStageForCard(card)
    return getWorkflowStageForCard(card)
  }

  function cardDoneStageCount(card: RepairCard): number {
    const operational = getOperationalStageForCard(card)
    return Math.max(0, Math.min(17, operational - 1))
  }

  function isCardInStageQueue(card: RepairCard, stage: number): boolean {
    if (card.overall_status !== 'active') return false
    return getOperationalStageForCard(card) === stage
  }

  async function openAdditionalApprovalImage(path: string | null, bucket?: string | null) {
    if (!path) {
      toast_('No image found for additional approval', false)
      return
    }
    const resolvedBucket = (bucket && String(bucket).trim()) || AUTODOC_BUCKET
    const signedRes = await supabase.storage
      .from(resolvedBucket)
      .createSignedUrl(path, 300)
    if (!signedRes.error && signedRes.data?.signedUrl) {
      window.open(signedRes.data.signedUrl, '_blank', 'noopener,noreferrer')
      return
    }

    // Source object may be deleted post universal-drive-upload; fallback to Drive URL.
    const driveRes = await supabase
      .from('bodyshop_intake_vehicle_photos')
      .select('drive_url, uploaded_at')
      .eq('storage_path', path)
      .not('drive_url', 'is', null)
      .order('uploaded_at', { ascending: false })
      .limit(1)

    const driveUrl = String(driveRes.data?.[0]?.drive_url ?? '').trim()
    if (driveUrl) {
      window.open(driveUrl, '_blank', 'noopener,noreferrer')
      return
    }

    toast_('Unable to open additional approval image (file may be moved to Drive)', false)
  }

  async function handleAdditionalApprovalPhotoPicked(files: FileList | null, partIndex: number) {
    if (!selected || !files || files.length === 0) return
    const file = files[0]
    if (!String(file.type ?? '').startsWith('image/')) {
      toast_('Approval photo must be an image', false)
      return
    }

    const parsed = parseAdditionalApprovalState(selected.additional_approval)
    if (parsed.status === 'none') {
      toast_('Additional approval request not found', false)
      return
    }
    const targetPart = parsed.partStates[partIndex]
    if (!targetPart) {
      toast_('Invalid additional approval part', false)
      return
    }

    setUploadingAdditionalApprovalPhoto(true)
    try {
      const objectPath = `bodyshop-additional-approval/${selected.id}/decision/${Date.now()}_${sanitizeFileNamePart(file.name)}`
      const uploadRes = await supabase.storage
        .from(AUTODOC_BUCKET)
        .upload(objectPath, file, {
          upsert: false,
          contentType: file.type || 'application/octet-stream',
        })
      if (uploadRes.error) throw uploadRes.error

      const receptionEntryId = Number(selected.reception_entry_id)
      if (!Number.isFinite(receptionEntryId) || receptionEntryId <= 0) {
        throw new Error('Missing reception entry id required for Drive sync metadata')
      }
      const jobCardNo = String(selected.job_card_no ?? '').trim()
      const regNo = String(selected.reg_number ?? '').trim().toUpperCase()
      const rawCustomerType = String(selected.customer_type ?? '').trim().toLowerCase()
      const customerType = (rawCustomerType === 'individual' || rawCustomerType === 'firm' || rawCustomerType === 'foc' || rawCustomerType === 'cash')
        ? rawCustomerType
        : 'individual'
      if (!jobCardNo || !regNo) {
        throw new Error('Missing job card/reg number required for Drive sync metadata')
      }

      const dealerCtx = await getDealerContext()
      const dealerCode = dealerCtx.data?.dealerCode?.trim() || 'unknown'

      const authRes = await getCachedUserResponse()
      const actor = authRes.data.user?.email || authRes.data.user?.id || null

      const photoMetaRes = await supabase
        .from('bodyshop_intake_vehicle_photos')
        .insert({
          dealer_code: dealerCode,
          reception_entry_id: receptionEntryId,
          job_card_no: jobCardNo,
          reg_number: regNo,
          customer_type: customerType,
          storage_bucket: AUTODOC_BUCKET,
          storage_path: objectPath,
          file_name: file.name,
          content_type: file.type || null,
          file_size_bytes: file.size,
          uploaded_by: actor || 'system',
          uploaded_at: new Date().toISOString(),
          repair_card_id: selected.id,
        })
        .select('id')
        .single()
      if (photoMetaRes.error || !photoMetaRes.data?.id) {
        throw new Error(photoMetaRes.error?.message ?? 'Failed to save upload metadata for Drive sync')
      }

      const supabaseUrl = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.replace(/\/$/, '')
      const sessionRes = await getCachedSession()
      const token = sessionRes.data.session?.access_token
      if (supabaseUrl && token) {
        const { res: driveRes, body: drivePayload } = await postUniversalDriveWithRetry(supabaseUrl, token, {
          resource_type: 'bodyshop_intake_photo',
          resource_id: photoMetaRes.data.id,
          bucket_id: AUTODOC_BUCKET,
          object_name: objectPath,
          file_type: 'additional_approval_approval_photo',
          file_size_mb: Number((file.size / (1024 * 1024)).toFixed(3)),
          registration_no: String(selected.reg_number ?? selectedReception?.reg_number ?? '').trim().toUpperCase(),
        })
        if (!driveRes.ok || drivePayload?.error) {
          toast_(`Upload saved, but Drive sync failed: ${drivePayload?.error || `HTTP ${driveRes.status}`}`, false)
        }
      }

      const nextPayload: AdditionalApprovalPayload = {
        version: 1,
        request: {
          parts: parsed.requestParts,
          part_no: parsed.requestPartNo,
          part_description: parsed.requestPartDescription,
          reason: parsed.requestReason,
          part_image_bucket: parsed.requestImageBucket,
          part_image_path: parsed.requestImagePath,
          part_image_file_name: parsed.requestImageFileName,
          requested_at: parsed.requestedAt,
          requested_by: parsed.requestedBy,
        },
        decision: {
          status: toLegacyDecisionStatus(parsed.partStates),
          parts: parsed.partStates.map((part) => part.partIndex === partIndex
            ? {
                part_index: part.partIndex,
                status: part.status,
                decided_at: part.decidedAt,
                decided_by: part.decidedBy,
                approval_photo_bucket: AUTODOC_BUCKET,
                approval_photo_path: objectPath,
                approval_photo_file_name: file.name,
              }
            : {
                part_index: part.partIndex,
                status: part.status,
                decided_at: part.decidedAt,
                decided_by: part.decidedBy,
                approval_photo_bucket: part.approvalPhotoBucket,
                approval_photo_path: part.approvalPhotoPath,
                approval_photo_file_name: part.approvalPhotoFileName,
              }),
          decided_at: parsed.decidedAt,
          decided_by: parsed.decidedBy,
          approval_photo_bucket: parsed.approvalPhotoBucket,
          approval_photo_path: parsed.approvalPhotoPath,
          approval_photo_file_name: parsed.approvalPhotoFileName,
        },
      }

      const updated = await updateRepairCard(selected.id, {
        additional_approval: JSON.stringify(nextPayload),
      })
      setSelected(updated)
      setCards((prev) => prev.map((c) => c.id === updated.id ? updated : c))
      toast_(`Approval photo uploaded for Part ${partIndex + 1} ✅`)
    } catch (e) {
      toast_(e?.message ?? 'Failed to upload approval photo', false)
    } finally {
      setUploadingAdditionalApprovalPhoto(false)
      setAdditionalApprovalPhotoPartIndex(null)
    }
  }

  async function handleAdditionalApprovalDecision(partIndex: number, nextStatus: 'approved' | 'rejected') {
    if (!selected) return
    const parsed = parseAdditionalApprovalState(selected.additional_approval)
    if (parsed.status === 'none') {
      toast_('Additional approval request not found', false)
      return
    }
    const targetPart = parsed.partStates[partIndex]
    if (!targetPart) {
      toast_('Invalid additional approval part', false)
      return
    }
    if (nextStatus === 'approved' && !targetPart.approvalPhotoPath) {
      toast_('Approval photo is required before approving', false)
      return
    }

    setSaving(true)
    try {
      const authRes = await getCachedUserResponse()
      const actor = authRes.data.user?.email || authRes.data.user?.id || null
      const now = new Date().toISOString()

      const nextPayload: AdditionalApprovalPayload = {
        version: 1,
        request: {
          parts: parsed.requestParts,
          part_no: parsed.requestPartNo,
          part_description: parsed.requestPartDescription,
          reason: parsed.requestReason,
          part_image_bucket: parsed.requestImageBucket,
          part_image_path: parsed.requestImagePath,
          part_image_file_name: parsed.requestImageFileName,
          requested_at: parsed.requestedAt,
          requested_by: parsed.requestedBy,
        },
        decision: {
          status: toLegacyDecisionStatus(parsed.partStates.map((part) => part.partIndex === partIndex
            ? {
                ...part,
                status: nextStatus,
                decidedAt: now,
                decidedBy: actor,
              }
            : part)),
          parts: parsed.partStates.map((part) => part.partIndex === partIndex
            ? {
                part_index: part.partIndex,
                status: nextStatus,
                decided_at: now,
                decided_by: actor,
                approval_photo_bucket: part.approvalPhotoBucket,
                approval_photo_path: part.approvalPhotoPath,
                approval_photo_file_name: part.approvalPhotoFileName,
              }
            : {
                part_index: part.partIndex,
                status: part.status,
                decided_at: part.decidedAt,
                decided_by: part.decidedBy,
                approval_photo_bucket: part.approvalPhotoBucket,
                approval_photo_path: part.approvalPhotoPath,
                approval_photo_file_name: part.approvalPhotoFileName,
              }),
          decided_at: now,
          decided_by: actor,
          approval_photo_bucket: parsed.approvalPhotoBucket,
          approval_photo_path: parsed.approvalPhotoPath,
          approval_photo_file_name: parsed.approvalPhotoFileName,
        },
      }

      const updated = await updateRepairCard(selected.id, {
        additional_approval: JSON.stringify(nextPayload),
      })
      setSelected(updated)
      setCards((prev) => prev.map((c) => c.id === updated.id ? updated : c))
      toast_(nextStatus === 'approved' ? `Part ${partIndex + 1} marked Approved ✅` : `Part ${partIndex + 1} marked Rejected ✅`)
    } catch (e) {
      toast_(e?.message ?? 'Failed to save additional approval decision', false)
    } finally {
      setSaving(false)
    }
  }

  // ── Initial Approved Parts Handlers ────────────────────────────────────────
  function handleStartEditingApprovedParts() {
    setTempApprovedParts(selectedApprovedParts.parts)
    setEditingApprovedParts(true)
  }

  function handleCancelEditingApprovedParts() {
    setEditingApprovedParts(false)
    setTempApprovedParts([])
  }

  function handleAddApprovedPart() {
    const newPart: ApprovedPartInitial = {
      part_index: tempApprovedParts.length,
      part_no: '',
      part_description: '',
      approved_at: new Date().toISOString(),
      approved_by: '',
    }
    setTempApprovedParts([...tempApprovedParts, newPart])
  }

  function handleRemoveApprovedPart(index: number) {
    setTempApprovedParts(tempApprovedParts.filter((_, i) => i !== index))
  }

  function handleUpdateApprovedPart(index: number, field: 'part_no' | 'part_description', value: string) {
    setTempApprovedParts(
      tempApprovedParts.map((part, i) => i === index ? { ...part, [field]: value } : part)
    )
  }

  async function handleSaveApprovedParts() {
    if (!selected) return

    // Validation
    if (tempApprovedParts.length === 0) {
      toast_('Please add at least one approved part', false)
      return
    }

    const hasEmptyFields = tempApprovedParts.some((part) => !part.part_no.trim() || !part.part_description.trim())
    if (hasEmptyFields) {
      toast_('All approved parts must have Part No and Part Description', false)
      return
    }

    setSavingApprovedParts(true)
    try {
      const authRes = await getCachedUserResponse()
      const actor = authRes.data.user?.email || authRes.data.user?.id || null
      const now = new Date().toISOString()

      const payload: ApprovedPartsPayload = {
        version: 1,
        parts: tempApprovedParts,
        finalized_at: now,
        finalized_by: actor,
      }

      const updated = await updateRepairCard(selected.id, {
        approved_parts: JSON.stringify(payload),
      })
      setSelected(updated)
      setCards((prev) => prev.map((c) => c.id === updated.id ? updated : c))
      setEditingApprovedParts(false)
      setTempApprovedParts([])
      toast_(`${tempApprovedParts.length} approved part(s) saved successfully ✅`)
    } catch (e) {
      toast_(e?.message ?? 'Failed to save approved parts', false)
    } finally {
      setSavingApprovedParts(false)
    }
  }

  const bodyshopSaCodeSetForUser = useMemo(() => {
    return new Set(bodyshopSaCodesForUser.map((code) => code.trim().toUpperCase()).filter(Boolean))
  }, [bodyshopSaCodesForUser])

  const bodyshopSsaBranchSetForUser = useMemo(() => {
    return new Set(bodyshopSsaBranchesForUser.map((branch) => branch.trim().toUpperCase()).filter(Boolean))
  }, [bodyshopSsaBranchesForUser])

  const bodyshopSurveyBranchSetForUser = useMemo(() => {
    return new Set(bodyshopSurveyBranchesForUser.map((branch) => branch.trim().toUpperCase()).filter(Boolean))
  }, [bodyshopSurveyBranchesForUser])

  const supervisoryBranchSetForUser = useMemo(() => {
    return new Set([
      ...Array.from(bodyshopSsaBranchSetForUser),
      ...Array.from(bodyshopSurveyBranchSetForUser),
    ])
  }, [bodyshopSsaBranchSetForUser, bodyshopSurveyBranchSetForUser])

  const roleScopedCards = useMemo(() => {
    // Dashboard and stage queue are global for any user who has route access.
    // Role-based visibility is applied to tabs/actions, not to card list scope.
    return cards
  }, [cards])

  const scopeSearchQuery = lookupSession ? debouncedSearch : search

  const scopeFilteredCards = useMemo(() => roleScopedCards.filter((c) => {
    // Period always applies (browse + lookup) so grid and Excel match toolbar Period.
    if (dateRange.from || dateRange.to) {
      if (!cardInReceivedDateRange(c, dateRange.from, dateRange.to)) return false
    }
    if (branchFilter !== 'all' && c.branch !== branchFilter) return false
    if (statusFilter !== 'all' && c.overall_status !== statusFilter) return false
    const q = scopeSearchQuery.trim()
    if (q) return cardMatchesRepairLookup(c, q)
    return true
  }), [
    roleScopedCards,
    branchFilter,
    statusFilter,
    scopeSearchQuery,
    dateRange.from,
    dateRange.to,
  ])

  const stageScopedCards = useMemo(() => {
    if (stageFilter === 'all') return scopeFilteredCards
    return scopeFilteredCards.filter((card) => isCardInStageQueue(card, stageFilter))
  }, [scopeFilteredCards, stageFilter, projectionPendingStagesByCard, projectionPendingLoaded, photoCountByReceptionId, kmPresentByReceptionId, floorWorkStartedLookup, floorStageCompletedLookup])

  const advisorScopedCards = useMemo(() => {
    if (advisorFilter === 'all') return scopeFilteredCards
    return scopeFilteredCards.filter((card) => getAdvisorFilterKey(card) === advisorFilter)
  }, [scopeFilteredCards, advisorFilter])

  const advisorOptions = useMemo(() => {
    const optionMap = new Map<string, { label: string; count: number }>()

    stageScopedCards.forEach((card) => {
      const key = getAdvisorFilterKey(card)
      const existing = optionMap.get(key)

      if (existing) {
        existing.count += 1
      } else {
        optionMap.set(key, {
          label: getAdvisorFilterLabel(card),
          count: 1,
        })
      }
    })

    return Array.from(optionMap.entries())
      .map(([value, meta]) => ({ value, label: meta.label, count: meta.count }))
      .sort((a, b) => a.label.localeCompare(b.label))
  }, [stageScopedCards])

  const baseFiltered = useMemo(() => {
    if (stageFilter === 'all') return advisorScopedCards
    return advisorScopedCards.filter((card) => isCardInStageQueue(card, stageFilter))
  }, [advisorScopedCards, stageFilter, projectionPendingStagesByCard, projectionPendingLoaded, photoCountByReceptionId, kmPresentByReceptionId, floorWorkStartedLookup, floorStageCompletedLookup])

  useEffect(() => {
    if (advisorFilter === 'all') return
    if (advisorOptions.some((option) => option.value === advisorFilter)) return
    setAdvisorFilter('all')
  }, [advisorFilter, advisorOptions])

  const pipelineFiltered = useMemo(() => {
    if (pipelineFilter === 'all') return baseFiltered

    if (pipelineFilter === 'Delivered') {
      return baseFiltered.filter((card) => card.overall_status === 'delivered')
    }

    if (pipelineFilter === 'Insurance due') {
      return baseFiltered.filter((card) => isInsuranceDuePending(card))
    }
    if (pipelineFilter === 'Customer remaining') {
      return baseFiltered.filter((card) => isCustomerRemainingPending(card))
    }
    if (pipelineFilter === 'Stuck (3+ Days)') {
      return baseFiltered.filter((card) => isCardStuck3PlusDays(card))
    }

    const selectedGroup = STAGE_GROUPS.find((g) => g.label === pipelineFilter)
    if (!selectedGroup) return baseFiltered
    const filterStages = selectedGroup.stages

    return baseFiltered.filter((card) => {
      if (card.overall_status !== 'active') return false
      return filterStages.some((stage) => isCardInStageQueue(card, stage))
    })
  }, [baseFiltered, pipelineFilter, projectionPendingStagesByCard, projectionPendingLoaded, photoCountByReceptionId, kmPresentByReceptionId, floorWorkStartedLookup, floorStageCompletedLookup])

  /** Grid + Export Excel share this list (period, branch, status, search, advisor, stage queue, pipeline). */
  const filtered = useMemo(() => pipelineFiltered, [pipelineFiltered])

  const stageCounts = useMemo(() => {
    const counts: Record<number, number> = {}
    for (let i = 1; i <= 18; i += 1) counts[i] = 0
    advisorScopedCards.forEach((card) => {
      for (let stage = 1; stage <= 18; stage += 1) {
        if (isCardInStageQueue(card, stage)) {
          counts[stage] = (counts[stage] ?? 0) + 1
        }
      }
    })
    return counts
  }, [advisorScopedCards, projectionPendingStagesByCard, projectionPendingLoaded, photoCountByReceptionId, kmPresentByReceptionId, floorWorkStartedLookup, floorStageCompletedLookup])

  // Pipeline counts should follow the same toolbar/advisor scope as Stage Queue.
  const pipeline = useMemo(() =>
    STAGE_GROUPS.map((g) => {
      const filterStages = g.stages
      const count = advisorScopedCards.reduce((acc, card) => {
        if (card.overall_status !== 'active') return acc
        return filterStages.some((stage) => isCardInStageQueue(card, stage)) ? acc + 1 : acc
      }, 0)

      return {
        ...g,
        filterStages,
        minStage: Math.min(...filterStages),
        maxStage: Math.max(...filterStages),
        count,
      }
    }),
  [advisorScopedCards, projectionPendingStagesByCard, projectionPendingLoaded, photoCountByReceptionId, kmPresentByReceptionId, floorWorkStartedLookup, floorStageCompletedLookup])

  const deliveredCount = useMemo(
    () => advisorScopedCards.filter((c) => c.overall_status === 'delivered').length,
    [advisorScopedCards],
  )

  const insuranceDueCount = useMemo(
    () => advisorScopedCards.filter((c) => isInsuranceDuePending(c)).length,
    [advisorScopedCards],
  )

  const customerRemainingCount = useMemo(
    () => advisorScopedCards.filter((c) => isCustomerRemainingPending(c)).length,
    [advisorScopedCards],
  )

  const stuckCardsCount = useMemo(
    () => advisorScopedCards.filter((c) => isCardStuck3PlusDays(c)).length,
    [advisorScopedCards],
  )

  const visibleTrackerGaps = useMemo(() => {
    let rows = showInvoicePendingGaps ? trackerGapRows : trackerGapRows.filter((r) => !isTrackerInvoiceGap(r.gap_type))
    if (trackerGapChip !== 'all') {
      rows = rows.filter((r) => trackerGapMatchesChip(r.gap_type, trackerGapChip))
    }
    return rows
  }, [trackerGapRows, showInvoicePendingGaps, trackerGapChip])

  const trackerGapChipCounts = useMemo(() => ({
    all: trackerGapRows.length,
    reception: countTrackerGapsByChip(trackerGapRows, 'reception', showInvoicePendingGaps),
    jc_missing: countTrackerGapsByChip(trackerGapRows, 'jc_missing', showInvoicePendingGaps),
    jc_missing_extra_visit: countTrackerGapsByChip(trackerGapRows, 'jc_missing_extra_visit', showInvoicePendingGaps),
    jc_missing_same_reg: countTrackerGapsByChip(trackerGapRows, 'jc_missing_same_reg', showInvoicePendingGaps),
    placeholder: countTrackerGapsByChip(trackerGapRows, 'placeholder', showInvoicePendingGaps),
    invoice_missing: countTrackerGapsByChip(trackerGapRows, 'invoice_missing', true),
    invoice_mismatch: countTrackerGapsByChip(trackerGapRows, 'invoice_mismatch', true),
    insurance_do_zero: countTrackerGapsByChip(trackerGapRows, 'insurance_do_zero', true),
    insurance_do_zero_unmapped: countTrackerGapsByChip(trackerGapRows, 'insurance_do_zero_unmapped', true),
  }), [trackerGapRows, showInvoicePendingGaps])

  const trackerGapChips = useMemo(
    (): TrackerGapChip[] => [
      'all',
      'reception',
      'jc_missing',
      'jc_missing_extra_visit',
      'jc_missing_same_reg',
      'placeholder',
      'invoice_missing',
      'invoice_mismatch',
      'insurance_do_zero',
      'insurance_do_zero_unmapped',
    ],
    [],
  )

  const missingOnTrackerCount = useMemo(() => trackerGapRows.length, [trackerGapRows])

  const trackerGapActionableCount = useMemo(
    () => trackerGapRows.filter((r) => TRACKER_GAP_ACTIONABLE.includes(r.gap_type)).length,
    [trackerGapRows],
  )

  const showDmsMissingTable = pipelineFilter === 'Gaps & health'
  const showClaimMismatchTable = pipelineFilter === 'Claim Missmatch'
  const showSpecialTrackerTable = showDmsMissingTable || showClaimMismatchTable

  const visibleClaimMismatches = useMemo(() => {
    let rows = claimMismatchRows
    if (advisorFilter !== 'all') {
      const cardIds = new Set(advisorScopedCards.map((c) => c.id))
      rows = rows.filter((r) => cardIds.has(r.repair_card_id))
    }
    const q = scopeSearchQuery.trim().toLowerCase()
    if (q) {
      rows = rows.filter((r) =>
        (r.job_card_no ?? '').toLowerCase().includes(q)
        || (r.reg_number ?? '').toLowerCase().includes(q)
        || (r.customer_name ?? '').toLowerCase().includes(q)
        || (r.card_claim ?? '').toLowerCase().includes(q)
        || (r.import_claim ?? '').toLowerCase().includes(q)
        || (CLAIM_MISMATCH_ISSUE_LABELS[r.issue_type ?? ''] ?? r.issue_type ?? '').toLowerCase().includes(q)
        || (CLAIM_MISMATCH_RECON_LABELS[r.recon_flag ?? ''] ?? r.recon_flag ?? '').toLowerCase().includes(q),
      )
    }
    return rows
  }, [claimMismatchRows, advisorFilter, advisorScopedCards, scopeSearchQuery])

  const claimMismatchCount = visibleClaimMismatches.length

  const integrityOpenCount = useMemo(
    () => integritySummary.reduce((acc, r) => acc + (r.issue_count > 0 ? r.issue_count : 0), 0),
    [integritySummary],
  )

  const dmsGapBootstrapSaOptions = useMemo(() => {
    const branch = dmsGapBootstrapRow?.dms_branch ?? null
    return filterAccidentBodyshopAdvisors(dmsGapBootstrapEmployees, { location: branch })
  }, [dmsGapBootstrapEmployees, dmsGapBootstrapRow?.dms_branch])

  const dmsGapBootstrapDmsSaHint = useMemo(() => {
    const code = dmsGapBootstrapRow?.dms_sa_employee_code
    if (!code) return ''
    return formatDmsAdvisorHint(code, dmsGapBootstrapEmployees)
  }, [dmsGapBootstrapRow?.dms_sa_employee_code, dmsGapBootstrapEmployees])

  const openDmsGapBootstrap = async (row: TrackerGapRow) => {
    setDmsGapBootstrapRow(row)
    let employees = dmsGapBootstrapEmployees
    let models = dmsGapBootstrapModels
    if (employees.length === 0) {
      const empRes = await listReceptionEmployees()
      if (empRes.data) {
        employees = empRes.data
        setDmsGapBootstrapEmployees(empRes.data)
      }
    }
    if (models.length === 0) {
      const modelRes = await getModelNames()
      if (modelRes.data?.length) {
        models = modelRes.data
        setDmsGapBootstrapModels(modelRes.data)
      }
    }

    let model = matchModelFromDmsHint(row.dms_model_hint, models)
    let fuel_type = portalToFuel(row.dms_portal)
    let sa_employee_code = String(row.dms_sa_employee_code ?? '').trim().toUpperCase()
    let owner_phone = String(row.dms_owner_phone ?? '').replace(/\D/g, '').slice(-10)
    let owner_name = row.customer_name?.trim() || ''

    const accidentSaOptions = filterAccidentBodyshopAdvisors(employees, { location: row.dms_branch })
    const bodyshopSaCodes = new Set(
      accidentSaOptions.map((e) => String(e.employee_code ?? '').trim().toUpperCase()),
    )
    // Keep DMS code only if it is a valid Bodyshop SA in the pick list; otherwise show hint only.
    if (sa_employee_code && !bodyshopSaCodes.has(sa_employee_code)) {
      sa_employee_code = ''
    }

    if (row.reg_number?.trim()) {
      const lookup = await lookupVehicleByRegNumber(row.reg_number)
      const info = lookup.data
      if (info?.found) {
        if (!model && info.model) model = info.model
        if (info.vehicle_type) fuel_type = info.vehicle_type
        if (!owner_phone && info.owner_phone) owner_phone = info.owner_phone.replace(/\D/g, '').slice(-10)
        if (!owner_name && info.owner_name) owner_name = info.owner_name.trim()
        const lookupSa = String(info.sa_employee_code ?? '').trim().toUpperCase()
        if (!sa_employee_code && lookupSa && bodyshopSaCodes.has(lookupSa)) {
          sa_employee_code = lookupSa
        }
      }
    }
    if (!fuel_type && model) {
      fuel_type = model.toUpperCase().includes('EV') ? 'EV' : 'PV'
    }

    setDmsGapBootstrapForm({
      model,
      fuel_type,
      sa_employee_code,
      owner_name,
      owner_phone,
      source: 'Walk-in',
      remark: '',
    })
  }

  const closeDmsGapBootstrap = () => {
    setDmsGapBootstrapRow(null)
    setDmsGapBootstrapSaving(false)
  }

  const submitDmsGapBootstrap = async () => {
    const row = dmsGapBootstrapRow
    if (!row?.reg_number?.trim() || !row.job_card_number?.trim()) {
      toast_('Reg and job card are required', false)
      return
    }
    if (!dmsGapBootstrapForm.model.trim()) {
      toast_('Model is required', false)
      return
    }
    if (!dmsGapBootstrapForm.sa_employee_code.trim()) {
      toast_('Bodyshop SA is required', false)
      return
    }
    if (!dmsGapBootstrapForm.owner_name.trim()) {
      toast_('Owner name is required', false)
      return
    }
    if (dmsGapBootstrapForm.owner_phone.replace(/\D/g, '').length !== 10) {
      toast_('Owner phone must be 10 digits', false)
      return
    }
    if (dmsGapBootstrapForm.remark.trim().length < 3) {
      toast_('Remark required (why creating from DMS)', false)
      return
    }

    const summary = [
      `Reg ${row.reg_number}`,
      `JC ${row.job_card_number}`,
      row.event_date ? `Received ${row.event_date}` : null,
      row.invoice_number ? `Invoice ${row.invoice_number}` : null,
    ].filter(Boolean).join(' · ')
    if (!window.confirm(`Create Accident reception + repair card?\n\n${summary}`)) return

    setDmsGapBootstrapSaving(true)
    try {
      const result = await bootstrapVisitFromDmsGap({
        reg_number: row.reg_number,
        job_card_number: row.job_card_number,
        model: dmsGapBootstrapForm.model,
        sa_employee_code: dmsGapBootstrapForm.sa_employee_code,
        owner_name: dmsGapBootstrapForm.owner_name,
        owner_phone: dmsGapBootstrapForm.owner_phone,
        source: dmsGapBootstrapForm.source,
        branch: row.dms_branch,
        received_date: row.event_date,
        dms_invoice_number: row.invoice_number,
        remark: dmsGapBootstrapForm.remark,
        portal: dmsGapBootstrapForm.fuel_type || null,
      })
      closeDmsGapBootstrap()
      await reloadTrackerGaps()
      toast_(`Card created for JC ${result.job_card_no} — opening…`)
      await openRepairCardById(result.repair_card_id)
    } catch (e) {
      const msg = e && typeof e === 'object' && 'message' in e && typeof (e as { message: unknown }).message === 'string'
        ? (e as { message: string }).message
        : e instanceof Error ? e.message : 'Could not create from DMS'
      toast_(msg, false)
      setDmsGapBootstrapSaving(false)
    }
  }

  function browseExportFilterSummary(): { label: string; value: string }[] {
    const period = dateRange.from || dateRange.to
      ? [dateRange.from, dateRange.to].filter(Boolean).join(' → ')
      : 'All dates'
  const advisorLabel = advisorFilter === 'all'
    ? 'All advisors'
    : (advisorOptions.find((a) => a.value === advisorFilter)?.label ?? advisorFilter)
    return [
      { label: 'Period (received)', value: period },
      { label: 'Branch', value: branchFilter === 'all' ? 'All branches' : branchFilter },
      { label: 'Status', value: statusFilter === 'all' ? 'All status' : statusFilter },
      { label: 'Advisor', value: advisorLabel },
      { label: 'Stage queue', value: stageFilter === 'all' ? 'All stages' : `Stage ${stageFilter}` },
      { label: 'Pipeline pill', value: pipelineFilter === 'all' ? 'All' : pipelineFilter },
      { label: 'Search', value: scopeSearchQuery.trim() || '—' },
      { label: 'Lookup mode', value: lookupSession ? 'Yes (org-wide search)' : 'No' },
    ]
  }

  async function handleExportBrowseExcel() {
    const gapView = pipelineFilter === 'Gaps & health'
    const claimMismatchView = pipelineFilter === 'Claim Missmatch'
    const exportCards = gapView || claimMismatchView ? [] : filtered
    const exportCount = gapView
      ? visibleTrackerGaps.length
      : claimMismatchView
        ? visibleClaimMismatches.length
        : exportCards.length
    if (exportCount === 0) {
      toast_('No rows to export for the current filters', false)
      return
    }
    setExportingBrowseExcel(true)
    try {
      const dateStr = dateRange.from === dateRange.to
        ? (dateRange.from || 'all')
        : [dateRange.from, dateRange.to].filter(Boolean).join('_to_') || 'all'
      const filterParts = [
        gapView ? 'gaps_health' : null,
        claimMismatchView ? 'claim_mismatch' : null,
        gapView ? TRACKER_GAP_CHIP_LABELS[trackerGapChip] : null,
        gapView && showInvoicePendingGaps ? 'incl_invoice_pending' : null,
        !gapView && !claimMismatchView && pipelineFilter !== 'all' ? pipelineFilter.replace(/\s+/g, '_') : null,
        !gapView && stageFilter !== 'all' ? `stage_${stageFilter}` : null,
        branchFilter !== 'all' ? branchFilter : null,
        statusFilter !== 'all' ? statusFilter : 'active',
        advisorFilter !== 'all'
          ? (advisorOptions.find((a) => a.value === advisorFilter)?.label ?? advisorFilter)
          : null,
        scopeSearchQuery.trim() ? `search_${scopeSearchQuery.trim().slice(0, 24)}` : null,
      ].filter(Boolean).map((s) => String(s).replace(/[^\w.-]+/g, '_'))
      const suffix = filterParts.length ? `_${filterParts.join('_')}` : ''

      let headers: string[]
      let rows: (string | number)[][]

      if (gapView) {
        headers = [
          'Event date',
          'Period basis',
          'Branch',
          'Gap type',
          'Gap label',
          'Reg no.',
          'Customer',
          'Job card',
          'Invoice',
          'Amount (INR)',
          'Tracker note',
          'Tracker card id',
          'Reception entry id',
          'DMS SA code',
          'DMS model hint',
          'DMS portal',
          'Owner phone',
        ]
        rows = visibleTrackerGaps.map((row) => [
          row.event_date ? fmt(row.event_date) : '',
          row.period_basis === 'reception' ? 'Reception' : 'DMS invoice',
          row.dms_branch ?? '',
          row.gap_type,
          TRACKER_GAP_LABELS[row.gap_type] ?? row.gap_type,
          row.reg_number ?? '',
          row.customer_name ?? '',
          row.job_card_number ?? '',
          row.invoice_number ?? '',
          row.total_invoice_amount != null ? Number(row.total_invoice_amount) : '',
          row.tracker_note ?? '',
          row.tracker_card_ids[0] ?? '',
          row.reception_entry_id ?? '',
          row.dms_sa_employee_code ?? '',
          row.dms_model_hint ?? '',
          row.dms_portal ?? '',
          row.dms_owner_phone ?? '',
        ])
      } else if (claimMismatchView) {
        headers = [
          'Issue',
          'Recon',
          'Job card',
          'Reg no.',
          'Customer',
          'Branch',
          'SA',
          'Claim on repair card',
          'Claim in VISOF import',
          'Import batch',
          'Import result',
          'Repair card id',
        ]
        rows = visibleClaimMismatches.map((row) => [
          CLAIM_MISMATCH_ISSUE_LABELS[row.issue_type ?? ''] ?? row.issue_type ?? '',
          CLAIM_MISMATCH_RECON_LABELS[row.recon_flag ?? ''] ?? row.recon_flag ?? '',
          row.job_card_no ?? '',
          row.reg_number ?? '',
          row.customer_name ?? '',
          row.branch ?? '',
          row.sa_name ?? '',
          row.card_claim ?? '',
          row.import_claim ?? '',
          row.batch_label ?? '',
          row.import_result_status ?? '',
          row.repair_card_id,
        ])
      } else {
        headers = [
          'Job card',
          'Reg no.',
          'Customer',
          'Branch',
          'Customer type',
          'SA',
          'Overall status',
          'Effective stage',
          'Stage label',
          'Stages complete',
          'Pre-billing 1–14 waived',
          'Billed amount (INR)',
          'Current stage (DB)',
          'Bodyshop floor',
          'Received at',
        ]
        rows = exportCards.map((card) => {
          const stage = getEffectiveStageForCard(card)
          const doneStages = cardDoneStageCount(card)
          return [
            card.job_card_no ?? '',
            card.reg_number ?? '',
            card.customer_name ?? '',
            card.branch ?? '',
            CT_LABELS[String(card.customer_type ?? '')] ?? card.customer_type ?? '',
            card.sa_name ?? '',
            card.overall_status ?? '',
            stage,
            STAGE_LABELS[stage] ?? '',
            `${doneStages}/18`,
            isPreBillingStagesWaived(card) ? 'Y' : '',
            card.billed_amount != null ? Number(card.billed_amount) : '',
            Number(card.current_stage ?? ''),
            card.bodyshop_floor ?? '',
            card.received_at ? fmt(card.received_at) : '',
          ]
        })
      }

      const wb = XLSX.utils.book_new()
      const ws = XLSX.utils.aoa_to_sheet([headers, ...rows])
      ws['!cols'] = headers.map((h) => ({ wch: Math.min(Math.max(h.length + 2, 12), 36) }))
      XLSX.utils.book_append_sheet(
        wb,
        ws,
        gapView ? 'Gaps health' : claimMismatchView ? 'Claim mismatch' : 'Repair cards',
      )

      if (!gapView && !claimMismatchView) {
        const summary = browseExportFilterSummary()
        summary.push({ label: 'Rows exported', value: String(rows.length) })
        summary.push({ label: 'Cards loaded in UI', value: String(cards.length) })
        const filterSheet = XLSX.utils.aoa_to_sheet([
          ['Filter', 'Value'],
          ...summary.map((row) => [row.label, row.value]),
        ])
        filterSheet['!cols'] = [{ wch: 22 }, { wch: 48 }]
        XLSX.utils.book_append_sheet(wb, filterSheet, 'Export filters')
      }

      XLSX.writeFile(
        wb,
        `Bodyshop_${gapView ? 'Gaps_health' : claimMismatchView ? 'Claim_mismatch' : 'Tracker'}_${dateStr}${suffix}.xlsx`,
      )
      toast_(
        gapView
          ? `Exported ${rows.length} gap row${rows.length === 1 ? '' : 's'}`
          : claimMismatchView
            ? `Exported ${rows.length} claim mismatch row${rows.length === 1 ? '' : 's'}`
            : `Exported ${rows.length} row${rows.length === 1 ? '' : 's'} (same as on-screen grid)`,
        true,
      )
    } catch (e) {
      toast_(e instanceof Error ? e.message : 'Export failed', false)
    } finally {
      setExportingBrowseExcel(false)
    }
  }

  async function handleGenerateStatusReport() {
    if (pipelineFilter === 'Gaps & health' || pipelineFilter === 'Claim Missmatch') {
      toast_('Switch out of the special KPI view to generate the vehicle status report', false)
      return
    }
    if (filtered.length === 0) {
      toast_('No repair cards match the current filters', false)
      return
    }
    setGeneratingStatusReport(true)
    try {
      const maps = await fetchActiveAssignmentsForReport(filtered)
      const identityMap = await loadBodyshopInsurerIdentityMap().catch(() => new Map())
      const rows = buildTrackerStatusReportRows(
        filtered,
        maps,
        getEffectiveStageForCard,
        cardDoneStageCount,
        identityMap,
      )
      rows.sort((a, b) => (b.shop_aging_days ?? -1) - (a.shop_aging_days ?? -1))
      setStatusReportRows(rows)
      setStatusReportOpen(true)
    } catch (e) {
      toast_(e instanceof Error ? e.message : 'Could not generate report', false)
    } finally {
      setGeneratingStatusReport(false)
    }
  }

  async function handleExportStatusReportExcel() {
    if (statusReportRows.length === 0) return
    setExportingStatusReportExcel(true)
    try {
      const dateStr = dateRange.from === dateRange.to
        ? (dateRange.from || 'all')
        : [dateRange.from, dateRange.to].filter(Boolean).join('_to_') || 'all'
      const wb = XLSX.utils.book_new()
      const exportFilters = browseExportFilterSummary()
      exportFilters.push({ label: 'Rows', value: String(statusReportRows.length) })
      const stageSummary = summarizeTrackerStatusReportByStage(statusReportRows)
      const stageAoa = trackerStatusReportStageSummaryToAoA(
        stageSummary,
        exportFilters,
        statusReportRows.length,
      )
      const stageWs = XLSX.utils.aoa_to_sheet(stageAoa)
      stageWs['!cols'] = [{ wch: 14 }, { wch: 28 }, { wch: 18 }, { wch: 14 }]
      XLSX.utils.book_append_sheet(wb, stageWs, 'Stage summary')

      const aoa = trackerStatusReportToAoA(statusReportRows)
      const ws = XLSX.utils.aoa_to_sheet(aoa)
      const headers = aoa[0] ?? []
      ws['!cols'] = headers.map((h) => ({
        wch: Math.min(Math.max(String(h).length + 2, 10), 40),
      }))
      XLSX.utils.book_append_sheet(wb, ws, 'Vehicle detail')
      XLSX.writeFile(wb, `Bodyshop_Tracker_Status_${dateStr}.xlsx`)
      toast_(`Downloaded status report (${statusReportRows.length} vehicles)`, true)
    } catch (e) {
      toast_(e instanceof Error ? e.message : 'Export failed', false)
    } finally {
      setExportingStatusReportExcel(false)
    }
  }

  const openRepairCardById = async (cardId: number) => {
    const local = cards.find((c) => c.id === cardId)
    if (local) {
      setSelected(local)
      setDetailTab('overview')
      setSaActiveCard(null)
      setApprovalActiveCard(null)
      setEditPatch({})
      return
    }
    try {
      const full = await getRepairCard(cardId)
      setSelected(full)
      setDetailTab('overview')
      setSaActiveCard(null)
      setApprovalActiveCard(null)
      setEditPatch({})
    } catch (e) {
      setToast({ ok: false, msg: e instanceof Error ? e.message : 'Could not open repair card' })
    }
  }

  // Deep links from the 9-step board (/bodyshop-repair/board): ?card=<id> opens a car, ?new=1 opens the receive form.
  const openRepairCardByIdRef = useRef(openRepairCardById)
  openRepairCardByIdRef.current = openRepairCardById
  const handledDeepLinkRef = useRef<string | null>(null)
  useEffect(() => {
    const cardParam = searchParams.get('card')
    const wantNew = searchParams.get('new') === '1'
    const key = `${cardParam ?? ''}|${wantNew ? 1 : 0}`
    if (handledDeepLinkRef.current === key) return
    handledDeepLinkRef.current = key
    if (wantNew) setShowNew(true)
    const id = cardParam ? Number(cardParam) : NaN
    if (Number.isFinite(id) && id > 0) void openRepairCardByIdRef.current(id)
  }, [searchParams])

  const pipelineSelected = pipelineFilter !== 'all'

  const statusReportStageSummary = useMemo(
    () => summarizeTrackerStatusReportByStage(statusReportRows),
    [statusReportRows],
  )

  const canBodyshopSurveyVerify = isAdminLikeUser
    || hasBodyshopSurveyVerifyModuleAccess
    || (BODYSHOP_SURVEY_VERIFY_ALLOW_MANAGER_ROLE && hasBodyshopManagerAccess)

  const tabs = useMemo<DetailTab[]>(() => {
    const isSurveyOnlyRole = !isAdminLikeUser
      && hasBodyshopSurveyAccess
      && !hasBodyshopSaAccess
      && !hasBodyshopSsaAccess
      && !hasBodyshopFloorAccess

    if (isSurveyOnlyRole) {
      return ['overview', 'survey']
    }

    const nextTabs: DetailTab[] = ['overview']

    if (isAdminLikeUser || hasBodyshopSaAccess) {
      nextTabs.push('sa')
    }
    if (isAdminLikeUser || hasBodyshopSsaAccess) {
      nextTabs.push('approval')
    }
    if (isAdminLikeUser || hasBodyshopSurveyAccess || hasBodyshopRepairModuleAccess) {
      nextTabs.push('survey')
    }
    if (isAdminLikeUser || hasBodyshopFloorAccess) {
      nextTabs.push('floor')
    }
    if (isAdminLikeUser) {
      nextTabs.push('qc')
    }
    if (isAdminLikeUser || hasBodyshopSsaAccess) {
      nextTabs.push('billing')
    }

    return nextTabs
  }, [isAdminLikeUser, canBodyshopSurveyVerify, hasBodyshopSaAccess, hasBodyshopSsaAccess, hasBodyshopSurveyAccess, hasBodyshopRepairModuleAccess, hasBodyshopFloorAccess])

  useEffect(() => {
    if (!tabs.includes(detailTab)) {
      setDetailTab('overview')
    }
  }, [tabs, detailTab])

  return (
    <div className="page">
      {toast && (
        <div className={`brx-toast ${toast.ok ? 'is-ok' : 'is-err'}`}>{toast.msg}</div>
      )}

      <div className="pagehead">
        <div>
          <div className="greet">Bodyshop · End-to-end repair pipeline</div>
          <h1>Repair Tracker</h1>
          <p>
            {lookupSession
              ? `${filtered.length} match${filtered.length === 1 ? '' : 'es'} for “${debouncedSearch}” (grid + Export use these filters).`
              : filtered.length === cards.length
                ? `${filtered.length} repair cards · grid and Export Excel use the same filters.`
                : `${filtered.length} shown of ${cards.length} loaded · Export Excel exports only the ${filtered.length} shown.`}
          </p>
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <Link className="btn" to="/bodyshop-repair/board">Try the new 9-step tracker</Link>
          <button className="btn btn--primary" onClick={() => setShowNew(true)}>
            + New Intake
          </button>
        </div>
      </div>

      {/* ── PIPELINE PILLS ──────────────────────────────────────────────── */}
      <div className="brx-pipeline">
        {pipeline.map((g) => (
          <button
            key={g.label}
            type="button"
            className={`brx-pipe-pill ${pipelineFilter === g.label ? 'is-active' : ''}`}
            style={{ '--pc': g.color } as React.CSSProperties}
            onClick={() => {
              const label = g.label as Exclude<PipelineFilter, 'all' | 'Delivered'>
              setPipelineFilter((prev) => prev === label ? 'all' : label)
              setStageFilter('all')
            }}
          >
            <span className="brx-pipe-pill__n">{g.count}</span>
            <span className="brx-pipe-pill__l">
              {g.label}
              <small>
                stage {formatStageRangeLabel(g.filterStages)}
              </small>
            </span>
          </button>
        ))}
        <button
          type="button"
          className={`brx-pipe-pill brx-pipe-pill--delivered ${pipelineFilter === 'Delivered' ? 'is-active' : ''}`}
          onClick={() => {
            setPipelineFilter((prev) => prev === 'Delivered' ? 'all' : 'Delivered')
            setStageFilter('all')
            setStatusFilter('all')
          }}
        >
          <span className="brx-pipe-pill__n">{deliveredCount}</span>
          <span className="brx-pipe-pill__l">Delivered<small>completed</small></span>
        </button>
        <button
          type="button"
          className={`brx-pipe-pill brx-pipe-pill--accounts ${pipelineFilter === 'Insurance due' ? 'is-active' : ''}`}
          onClick={() => {
            setPipelineFilter((prev) => prev === 'Insurance due' ? 'all' : 'Insurance due')
            setStageFilter('all')
          }}
        >
          <span className="brx-pipe-pill__n">{insuranceDueCount}</span>
          <span className="brx-pipe-pill__l">Insurance due<small>DO payment open</small></span>
        </button>
        <button
          type="button"
          className={`brx-pipe-pill brx-pipe-pill--accounts ${pipelineFilter === 'Customer remaining' ? 'is-active' : ''}`}
          onClick={() => {
            setPipelineFilter((prev) => prev === 'Customer remaining' ? 'all' : 'Customer remaining')
            setStageFilter('all')
          }}
        >
          <span className="brx-pipe-pill__n">{customerRemainingCount}</span>
          <span className="brx-pipe-pill__l">Customer remaining<small>due or refund</small></span>
        </button>
        <button
          type="button"
          className={`brx-pipe-pill brx-pipe-pill--accounts ${pipelineFilter === 'Stuck (3+ Days)' ? 'is-active' : ''}`}
          onClick={() => {
            setPipelineFilter((prev) => prev === 'Stuck (3+ Days)' ? 'all' : 'Stuck (3+ Days)')
            setStageFilter('all')
          }}
        >
          <span className="brx-pipe-pill__n">{stuckCardsCount}</span>
          <span className="brx-pipe-pill__l">Stuck / Delayed<small>3+ days no update</small></span>
        </button>
        <button
          type="button"
          className={`brx-pipe-pill brx-pipe-pill--dms ${pipelineFilter === 'Gaps & health' ? 'is-active' : ''}`}
          onClick={() => {
            setPipelineFilter((prev) => prev === 'Gaps & health' ? 'all' : 'Gaps & health')
            setStageFilter('all')
            setTrackerGapChip('all')
          }}
          title={`Period-scoped tracker gaps (${trackerGapActionableCount} intake/JC/placeholder${trackerGapRows.length > trackerGapActionableCount ? ` · ${trackerGapRows.length - trackerGapActionableCount} invoice/billing` : ''}). Toggle “Also show invoice gaps” in the table. Admin: full data health below.`}
        >
          <span className="brx-pipe-pill__n">{trackerGapsLoading ? '…' : missingOnTrackerCount}</span>
          <span className="brx-pipe-pill__l">
            Gaps & health
            <small>Reception · JC · placeholder · invoice</small>
          </span>
        </button>
        <button
          type="button"
          className={`brx-pipe-pill brx-pipe-pill--dms ${pipelineFilter === 'Claim Missmatch' ? 'is-active' : ''}`}
          onClick={() => {
            setPipelineFilter((prev) => prev === 'Claim Missmatch' ? 'all' : 'Claim Missmatch')
            setStageFilter('all')
          }}
          title="Job cards where Claim Intimation on the repair card differs from the latest VISOF import row for the same job card (normalized compare)."
        >
          <span className="brx-pipe-pill__n">{claimMismatchLoading ? '…' : claimMismatchCount}</span>
          <span className="brx-pipe-pill__l">
            Claim Missmatch
            <small>Card vs VISOF import</small>
          </span>
        </button>
      </div>

      {/* ── TOP CONTROL BAR ─────────────────────────────────────────────── */}
      <div className="brx-toolbar-stack">
      <div className="brx-toolbar">
        <DateRangeFilter range={dateRange} onChange={setDateRange} label="Period:" includeAll allLabel="All" />

        <span className="brx-sep" />

        <input
          className="inp brx-search"
          type="search"
          placeholder="Search JC / reg / customer…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          aria-label="Search all repair cards by job card, registration, or customer"
        />

        <select className="sel brx-sel brx-sel--branch" value={branchFilter} onChange={(e) => setBranchFilter(e.target.value)}>
          <option value="all">All Branches</option>
          {branches.map((b) => <option key={b} value={b}>{b}</option>)}
        </select>

        <span className="brx-advisor-label">Advisor</span>
        <select className="sel brx-sel brx-sel--advisor" value={advisorFilter} onChange={(e) => setAdvisorFilter(e.target.value)} aria-label="Filter by advisor">
          <option value="all">All Advisors ({stageScopedCards.length})</option>
          {advisorOptions.map((advisor) => (
            <option key={advisor.value} value={advisor.value}>
              {advisor.label} ({advisor.count})
            </option>
          ))}
        </select>

        <select className="sel brx-sel brx-sel--status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
          <option value="all">All Status</option>
          <option value="active">Active</option>
          <option value="delivered">Delivered</option>
          <option value="cancelled">Cancelled</option>
        </select>

        <button
          type="button"
          className="btn btn--soft brx-export-excel"
          disabled={
            exportingBrowseExcel
            || loading
            || (pipelineFilter === 'Gaps & health'
              ? visibleTrackerGaps.length === 0
              : pipelineFilter === 'Claim Missmatch'
                ? visibleClaimMismatches.length === 0
                : filtered.length === 0)
          }
          title={
            pipelineFilter === 'Gaps & health'
              ? 'Download Excel for the Gaps & health table (period, branch, gap chips, invoice pending toggle)'
              : pipelineFilter === 'Claim Missmatch'
                ? 'Download Excel for Claim Missmatch rows (branch, advisor, search)'
                : 'Download Excel for repair cards matching Period, search, branch, advisor, status, pipeline and stage filters'
          }
          onClick={() => void handleExportBrowseExcel()}
        >
          {exportingBrowseExcel ? 'Exporting…' : 'Export Excel'}
        </button>

        <button
          type="button"
          className="btn btn--soft"
          disabled={
            generatingStatusReport
            || loading
            || pipelineFilter === 'Gaps & health'
            || pipelineFilter === 'Claim Missmatch'
            || filtered.length === 0
          }
          title="Operational snapshot: reg, advisor, aging, floor, denting/painting process, floor team — same filters as the grid"
          onClick={() => void handleGenerateStatusReport()}
        >
          {generatingStatusReport ? 'Building…' : 'Generate report'}
        </button>
      </div>
      {lookupSession && (
        <div className="brx-lookup-hint" role="status">
          <span>
            Searching all records for “{debouncedSearch}”
            {dateRange.from || dateRange.to ? ' · Period applied on results' : ' · Period not applied'}
          </span>
          <button type="button" className="brx-lookup-hint__clear" onClick={() => setSearch('')}>
            Clear search
          </button>
        </div>
      )}
      </div>

      {/* ── Card Grid ─────────────────────────────────────────────────────── */}
      <div className="page__body">
        {!showSpecialTrackerTable && (
        <div className="brx-queue">
          <div className="brx-queue-title">Stage Queue</div>
          <div className="brx-queue-grid">
            <button
              type="button"
              disabled={advisorScopedCards.length === 0}
              onClick={() => {
                setStageFilter('all')
                setPipelineFilter('all')
              }}
              className={`brx-qbtn ${!pipelineSelected && stageFilter === 'all' ? 'is-active' : ''}`}
            >
              <div className="brx-qbtn__stage">ALL</div>
              <div className="brx-qbtn__label">All Stages</div>
              <div className="brx-qbtn__count">{advisorScopedCards.length} vehicles</div>
            </button>

            {Object.entries(STAGE_LABELS).map(([stageStr, label]) => {
              const stageNum = Number(stageStr)
              const count = stageCounts[stageNum] ?? 0
              const selectedStage = !pipelineSelected && stageFilter === stageNum
              return (
                <button
                  key={stageNum}
                  type="button"
                  disabled={count === 0}
                  onClick={() => {
                    setStageFilter(stageNum)
                    setPipelineFilter('all')
                  }}
                  className={`brx-qbtn ${selectedStage ? 'is-active' : ''}`}
                >
                  <div className="brx-qbtn__stage">Stage {stageNum}</div>
                  <div className="brx-qbtn__label">{label}</div>
                  <div className="brx-qbtn__count">{count} vehicles</div>
                </button>
              )
            })}
          </div>
        </div>
        )}

        {showDmsMissingTable ? (
          <div className="brx-panel brx-tracker-gaps-panel">
            <div className="brx-panel-h">Gaps &amp; health</div>
            <p className="brx-dms-missing-hint">
              Period-scoped gaps for this tracker. DMS rows use <strong>invoice date</strong>; reception rows use <strong>reception date</strong>
              {dateRange.from || dateRange.to ? ` (${dateRange.from || '…'} to ${dateRange.to || '…'})` : ''}
              {branchFilter !== 'all' ? ` · Branch ${branchFilter}` : ''}.
              Money and pipeline stages use the other KPI pills above.
            </p>
            <div className="brx-gap-chips" role="tablist" aria-label="Filter gap type">
              {trackerGapChips.map((chip) => (
                <button
                  key={chip}
                  type="button"
                  role="tab"
                  aria-selected={trackerGapChip === chip}
                  className={`brx-gap-chip ${chip === 'jc_missing' || chip === 'jc_missing_extra_visit' ? 'brx-gap-chip--jc-missing' : ''} ${chip === 'jc_missing_same_reg' ? 'brx-gap-chip--jc-same-reg' : ''} ${chip === 'invoice_mismatch' ? 'brx-gap-chip--jc-same-reg' : ''} ${trackerGapChip === chip ? 'is-active' : ''}`}
                  onClick={() => {
                    setTrackerGapChip(chip)
                    if (chip === 'invoice_missing' || chip === 'invoice_mismatch') setShowInvoicePendingGaps(true)
                  }}
                >
                  {TRACKER_GAP_CHIP_LABELS[chip]}
                  <span className="brx-gap-chip__n">{trackerGapChipCounts[chip]}</span>
                </button>
              ))}
            </div>
            <label className="brx-dms-missing-toggle">
              <input
                type="checkbox"
                checked={showInvoicePendingGaps}
                onChange={(e) => setShowInvoicePendingGaps(e.target.checked)}
              />
              Also show invoice gaps (blank or wrong invoice on card vs DMS)
            </label>
            {trackerGapsError && <div className="brx-settle-error">{trackerGapsError}</div>}
            {trackerGapsLoading && visibleTrackerGaps.length === 0 ? (
              <div className="brx-settle-status">Loading tracker gaps…</div>
            ) : visibleTrackerGaps.length === 0 ? (
              <div className="brx-settle-status">No rows for this filter in the period.</div>
            ) : (
              <div className="brx-tracker-gaps-table-wrap tbl-wrap">
                <table className="brx-settle-table">
                  <thead>
                    <tr>
                      <th>Date</th>
                      <th>Gap</th>
                      <th>Reg no.</th>
                      <th>Customer</th>
                      <th>Job card</th>
                      <th>Invoice</th>
                      <th>Amount</th>
                      <th>Note</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleTrackerGaps.map((row) => {
                      const cardId = row.tracker_card_ids[0] ?? null
                      const gapLabel = TRACKER_GAP_LABELS[row.gap_type] ?? row.gap_type
                      return (
                        <tr key={row.row_key}>
                          <td>
                            <div>{row.event_date ? fmt(row.event_date) : '—'}</div>
                            <div style={{ color: 'var(--muted)', fontSize: 12 }}>
                              {row.period_basis === 'reception' ? 'Reception' : 'DMS invoice'}
                              {row.dms_branch ? ` · ${row.dms_branch}` : ''}
                            </div>
                          </td>
                          <td>
                            <span className={`brx-settle-pill is-gap-${row.gap_type}`}>{gapLabel}</span>
                          </td>
                          <td>{row.reg_number || '—'}</td>
                          <td>{row.customer_name || '—'}</td>
                          <td className="mono">{row.job_card_number || '—'}</td>
                          <td className="mono">{row.invoice_number || '—'}</td>
                          <td>{inr(row.total_invoice_amount)}</td>
                          <td style={{ fontSize: 12, maxWidth: 280 }}>{row.tracker_note || '—'}</td>
                          <td>
                            <div className="brx-gap-actions">
                              {(row.gap_type === 'jc_missing' || row.gap_type === 'jc_missing_extra_visit')
                              && !row.row_key.startsWith('inv-') ? (
                                <>
                                  <Link
                                    className="btn btn--soft btn--sm"
                                    to={buildAccidentIntakeReceptionUrl(row)}
                                    title="Open Reception with DMS fields prefilled"
                                  >
                                    Start intake
                                  </Link>
                                  <button
                                    type="button"
                                    className="btn btn--primary btn--sm"
                                    onClick={() => void openDmsGapBootstrap(row)}
                                    title="Create reception + card in one step (card backdated to DMS date)"
                                  >
                                    Create from DMS
                                  </button>
                                </>
                              ) : null}
                              {row.gap_type === 'reception_no_card' && row.reception_entry_id != null ? (
                                <a className="btn btn--ghost btn--sm" href="/reception" title={`Reception entry ${row.reception_entry_id}`}>
                                  Reception #{row.reception_entry_id}
                                </a>
                              ) : null}
                              {cardId != null
                              && row.gap_type !== 'reception_no_card'
                              && (row.row_key.startsWith('inv-')
                                || isTrackerInvoiceGap(row.gap_type)
                                || (row.gap_type !== 'jc_missing' && row.gap_type !== 'jc_missing_extra_visit')) ? (
                                <button type="button" className="btn btn--ghost btn--sm" onClick={() => void openRepairCardById(cardId)}>
                                  Open card
                                </button>
                              ) : null}
                            </div>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
            {isAdminLikeUser && (
              <div className="brx-data-health">
                <button
                  type="button"
                  className="brx-data-health__toggle"
                  onClick={() => setDataHealthOpen((v) => !v)}
                  aria-expanded={dataHealthOpen}
                >
                  {dataHealthOpen ? '▼' : '▶'} Data health (all live cards)
                  {integritySummary.length > 0 && !dataHealthOpen ? (
                    <span className="brx-data-health__badge">{integrityOpenCount} flagged</span>
                  ) : null}
                </button>
                <p className="brx-dms-missing-hint" style={{ marginTop: 8 }}>
                  Full-system integrity counts (not limited by Period). Fixes follow <code>docs/BODYSHOP_INTEGRITY_FIX_PLAN.md</code> batches.
                </p>
                {dataHealthOpen && (
                  <>
                    {integrityError && <div className="brx-settle-error">{integrityError}</div>}
                    {integrityLoading && integritySummary.length === 0 ? (
                      <div className="brx-settle-status">Loading integrity summary…</div>
                    ) : (
                      <div className="brx-data-health-grid">
                        {integritySummary.map((row) => (
                          <div
                            key={row.issue_code}
                            className={`brx-data-health-row ${row.issue_count > 0 ? 'has-issues' : ''}`}
                          >
                            <span className="brx-data-health-row__code">{row.issue_code}</span>
                            <span className="brx-data-health-row__label" title={row.issue_label}>
                              {row.issue_label.replace(/^\S+\s+/, '')}
                            </span>
                            <span className="brx-data-health-row__n">{row.issue_count}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>
            )}
          </div>
        ) : showClaimMismatchTable ? (
          <div className="brx-panel brx-tracker-gaps-panel">
            <div className="brx-panel-h">Claim Missmatch</div>
            <p className="brx-dms-missing-hint">
              One <strong>job card</strong> → one claim on the repair card. Comparisons use <strong>job card number</strong> only
              (latest VISOF import <code>IC_CLAIM_NUMBER</code> per JC vs card <code>claim_intimation_no</code>). Includes{' '}
              <strong>card ≠ import</strong> and repair cards with <strong>no claim</strong> (blank or zero placeholder).
              <strong> Cash and FOC</strong> job cards are excluded (no insurer claim intimation).{' '}
              <strong>Recon</strong> = whether each claim appears in insurance mailbox sync (<code>insurance_recon_events</code>).
              Use for manual cleanup; confident auto-fix only runs when mail supports the import claim. Period does not apply.
              {branchFilter !== 'all' ? ` · Branch ${branchFilter}` : ''}
              {advisorFilter !== 'all' ? ' · Advisor filter applied' : ''}.
            </p>
            {claimMismatchError && <div className="brx-settle-error">{claimMismatchError}</div>}
            {claimMismatchLoading && visibleClaimMismatches.length === 0 ? (
              <div className="brx-settle-status">Loading claim mismatches…</div>
            ) : visibleClaimMismatches.length === 0 ? (
              <div className="brx-settle-status">No claim mismatches for the current filters.</div>
            ) : (
              <div className="brx-tracker-gaps-table-wrap tbl-wrap">
                <table className="brx-settle-table">
                  <thead>
                    <tr>
                      <th>Issue</th>
                      <th>Recon</th>
                      <th>Job card</th>
                      <th>Reg no.</th>
                      <th>Customer</th>
                      <th>Branch</th>
                      <th>SA</th>
                      <th>Claim on card</th>
                      <th>Claim in import</th>
                      <th>Import batch</th>
                      <th>Import status</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleClaimMismatches.map((row) => (
                      <tr key={`${row.repair_card_id}-${row.issue_type ?? 'x'}-${row.import_row_id ?? 0}`}>
                        <td>
                          <span className="brx-settle-pill">
                            {CLAIM_MISMATCH_ISSUE_LABELS[row.issue_type ?? ''] ?? row.issue_type ?? '—'}
                          </span>
                        </td>
                        <td>
                          <span
                            className="brx-settle-pill"
                            title={
                              row.recon_on_import || row.recon_on_card
                                ? `Import: ${row.recon_on_import ? 'yes' : 'no'} · Card: ${row.recon_on_card ? 'yes' : 'no'}`
                                : undefined
                            }
                          >
                            {CLAIM_MISMATCH_RECON_LABELS[row.recon_flag ?? ''] ?? row.recon_flag ?? '—'}
                          </span>
                        </td>
                        <td className="mono">{row.job_card_no ?? '—'}</td>
                        <td>{row.reg_number ?? '—'}</td>
                        <td>{row.customer_name ?? '—'}</td>
                        <td>{row.branch ?? '—'}</td>
                        <td>{row.sa_name ?? '—'}</td>
                        <td className="mono">{row.card_claim ?? '—'}</td>
                        <td className="mono">{row.import_claim ?? '—'}</td>
                        <td style={{ fontSize: 12 }}>{row.batch_label ?? '—'}</td>
                        <td>
                          <span className="brx-settle-pill">{row.import_result_status ?? '—'}</span>
                        </td>
                        <td>
                          <button
                            type="button"
                            className="btn btn--ghost btn--sm"
                            onClick={() => void openRepairCardById(row.repair_card_id)}
                          >
                            Open card
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ) : !userScopeResolved ? (
          <div className="empty-state">Resolving role access…</div>
        ) : loading ? (
          <div className="empty-state">Loading…</div>
        ) : !isAdminLikeUser && (hasBodyshopSsaAccess || hasBodyshopSurveyAccess) && supervisoryBranchSetForUser.size === 0 ? (
          <div className="empty-state">No BODY SHOP branch scope is linked to this login. Please map EDP/SURVEY role with location in Employee Master and User-Employee Links.</div>
        ) : !isAdminLikeUser && hasBodyshopSaAccess && !hasBodyshopSsaAccess && !hasBodyshopSurveyAccess && bodyshopSaCodeSetForUser.size === 0 ? (
          <div className="empty-state">No BODY SHOP SA code is linked to this login. Please map this user in Employee Master and User-Employee Links.</div>
        ) : filtered.length === 0 ? (
          <div className="empty-state">
            {lookupSession
              ? `No repair cards match “${debouncedSearch}”`
              : 'No repair cards found'}
          </div>
        ) : (
          <div className="brx-cardgrid">
            {filtered.map((card) => {
              const effectiveStage = getEffectiveStageForCard(card)
              const grp = getGroupForStage(effectiveStage)
              const statusClass = card.overall_status === 'delivered'
                ? 'is-delivered'
                : card.overall_status === 'cancelled'
                  ? 'is-cancelled'
                  : 'is-active'
              const doneStages = cardDoneStageCount(card)
              const stageStanding = activeStageStandingLine(card, effectiveStage)
              return (
                <div key={card.id} onClick={() => { setSelected(card); setDetailTab('overview'); setSaActiveCard(null); setApprovalActiveCard(null); setEditPatch({}) }}
                  className="brx-card" style={{ '--sc': grp.color } as React.CSSProperties}>
                  <div className="brx-card__head">
                    <span className="brx-card__jc">{card.job_card_no}</span>
                    <div className="brx-card__statuscol">
                      <span className={`brx-statusbadge ${statusClass}`}>{card.overall_status}</span>
                      {stageStanding ? (
                        <span
                          className="brx-card__meta brx-statusbadge-age"
                          title={`On stage ${effectiveStage} (${STAGE_LABELS[effectiveStage] ?? ''}) for ${stageStanding}`}
                        >
                          {stageStanding}
                        </span>
                      ) : null}
                    </div>
                  </div>
                  <div className="brx-card__in">
                    <div className="brx-card__who">
                      {card.reg_number ?? '—'} · {card.customer_name ?? '—'}
                    </div>
                    <div className="brx-card__meta">
                      {card.branch ?? '—'} · {CT_LABELS[card.customer_type ?? ''] ?? '—'} · SA: {card.sa_name ?? '—'}
                    </div>
                    <div className="brx-card__stage" style={{ '--sc': grp.color } as React.CSSProperties}>
                      Stage {effectiveStage} — {STAGE_LABELS[effectiveStage]}
                    </div>
                    <div className="brx-card__progress">
                      <div className="brx-card__bar" style={{ width: `${(doneStages / 18) * 100}%` }} />
                    </div>
                    <div className="brx-card__foot">
                      <span>In: {fmt(card.received_at)}</span>
                      <span className="mono">{doneStages}/18</span>
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* ── DMS gap: create reception + card ───────────────────────────────── */}
      {dmsGapBootstrapRow && (
        <div className="modal-overlay" onClick={() => !dmsGapBootstrapSaving && closeDmsGapBootstrap()}>
          <div className="modal modal--md" onClick={(e) => e.stopPropagation()}>
            <div className="modal__header">
              <h2 className="modal__title">Create from DMS gap</h2>
              <button type="button" className="modal__close" disabled={dmsGapBootstrapSaving} onClick={closeDmsGapBootstrap}>✕</button>
            </div>
            <div className="modal__body">
              <p className="brx-dms-missing-hint" style={{ marginTop: 0 }}>
                Creates <strong>Accident</strong> reception (today) and repair card with DMS job card.
                Card <strong>received_at</strong> uses DMS invoice date ({dmsGapBootstrapRow.event_date || 'today'}).
                Model, phone, and portal are prefilled from <strong>psf_revenue_dms</strong> / JC closed data when available — always confirm <strong>Bodyshop SA</strong> (DMS <code>employee_code</code> is often workshop, not bodyshop).
              </p>
              <div className="brx-gap-bootstrap-summary">
                <div><span>Reg</span> <strong className="mono">{dmsGapBootstrapRow.reg_number}</strong></div>
                <div><span>Job card</span> <strong className="mono">{dmsGapBootstrapRow.job_card_number}</strong></div>
                {dmsGapBootstrapRow.invoice_number ? (
                  <div><span>Invoice</span> <strong className="mono">{dmsGapBootstrapRow.invoice_number}</strong></div>
                ) : null}
              </div>
              <div className="brx-new-grid" style={{ marginTop: 16 }}>
                <label className="brx-new-field">
                  <span className="brx-new-label">Model *</span>
                  <select
                    className="sel"
                    value={dmsGapBootstrapForm.model}
                    onChange={(e) => {
                      const model = e.target.value
                      const fuel = model.toUpperCase().includes('EV') ? 'EV' : 'PV'
                      setDmsGapBootstrapForm((f) => ({ ...f, model, fuel_type: fuel as 'EV' | 'PV', sa_employee_code: '' }))
                    }}
                  >
                    <option value="">Select model</option>
                    {dmsGapBootstrapModels.map((m) => (
                      <option key={m} value={m}>{m}</option>
                    ))}
                  </select>
                </label>
                <label className="brx-new-field">
                  <span className="brx-new-label">Portal</span>
                  <select
                    className="sel"
                    value={dmsGapBootstrapForm.fuel_type}
                    onChange={(e) => setDmsGapBootstrapForm((f) => ({
                      ...f,
                      fuel_type: e.target.value as 'EV' | 'PV' | '',
                      sa_employee_code: '',
                    }))}
                  >
                    <option value="EV">EV</option>
                    <option value="PV">PV</option>
                  </select>
                </label>
                <label className="brx-new-field">
                  <span className="brx-new-label">Bodyshop SA *</span>
                  {dmsGapBootstrapDmsSaHint ? (
                    <div className="brx-dms-sa-hint" title="From DMS invoice (sr_assigned_to / employee_code) — verify against Bodyshop SA below">
                      DMS invoice SA: <strong>{dmsGapBootstrapDmsSaHint}</strong>
                    </div>
                  ) : null}
                  <select
                    className="sel"
                    value={dmsGapBootstrapForm.sa_employee_code}
                    onChange={(e) => setDmsGapBootstrapForm((f) => ({ ...f, sa_employee_code: e.target.value }))}
                  >
                    <option value="">Select SA</option>
                    {dmsGapBootstrapForm.sa_employee_code
                      && !dmsGapBootstrapSaOptions.some((e) => e.employee_code === dmsGapBootstrapForm.sa_employee_code) ? (
                        <option value={dmsGapBootstrapForm.sa_employee_code}>{dmsGapBootstrapForm.sa_employee_code}</option>
                      ) : null}
                    {dmsGapBootstrapSaOptions.map((emp) => (
                      <option key={emp.employee_code} value={emp.employee_code}>
                        {emp.employee_name} ({emp.employee_code})
                      </option>
                    ))}
                  </select>
                  {dmsGapBootstrapSaOptions.length === 0 ? (
                    <span style={{ fontSize: 12, color: 'var(--warn)', marginTop: 4, display: 'block' }}>
                      No Bodyshop SAs for this branch in Employee Master — check location vs DMS branch ({dmsGapBootstrapRow.dms_branch || '—'}).
                    </span>
                  ) : (
                    <span style={{ fontSize: 12, color: 'var(--muted)', marginTop: 4, display: 'block' }}>
                      Same list as Reception → Accident (Body Shop; EV/PV not filtered).
                    </span>
                  )}
                </label>
                <label className="brx-new-field">
                  <span className="brx-new-label">Owner name *</span>
                  <input
                    className="inp"
                    value={dmsGapBootstrapForm.owner_name}
                    onChange={(e) => setDmsGapBootstrapForm((f) => ({ ...f, owner_name: e.target.value }))}
                  />
                </label>
                <label className="brx-new-field">
                  <span className="brx-new-label">Owner phone *</span>
                  <input
                    className="inp"
                    inputMode="numeric"
                    value={dmsGapBootstrapForm.owner_phone}
                    onChange={(e) => setDmsGapBootstrapForm((f) => ({ ...f, owner_phone: e.target.value }))}
                  />
                </label>
                <label className="brx-new-field">
                  <span className="brx-new-label">Source *</span>
                  <select
                    className="sel"
                    value={dmsGapBootstrapForm.source}
                    onChange={(e) => setDmsGapBootstrapForm((f) => ({ ...f, source: e.target.value }))}
                  >
                    {['Walk-in', 'Self', 'Driver Pickup', 'RSA'].map((opt) => (
                      <option key={opt} value={opt}>{opt}</option>
                    ))}
                  </select>
                </label>
                <label className="brx-new-field brx-new-field--full">
                  <span className="brx-new-label">Remark * (audit)</span>
                  <input
                    className="inp"
                    placeholder="e.g. DMS invoiced Jul; tracker card missing"
                    value={dmsGapBootstrapForm.remark}
                    onChange={(e) => setDmsGapBootstrapForm((f) => ({ ...f, remark: e.target.value }))}
                  />
                </label>
              </div>
            </div>
            <div className="modal__footer">
              <button type="button" className="btn btn--ghost" disabled={dmsGapBootstrapSaving} onClick={closeDmsGapBootstrap}>Cancel</button>
              <button type="button" className="btn btn--primary" disabled={dmsGapBootstrapSaving} onClick={() => void submitDmsGapBootstrap()}>
                {dmsGapBootstrapSaving ? 'Creating…' : 'Create reception + card'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Tracker status report ─────────────────────────────────────────── */}
      {statusReportOpen && (
        <div className="modal-overlay" onClick={() => setStatusReportOpen(false)}>
          <div
            className="modal modal--xl brx-status-report-modal"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal__header">
              <h2 className="modal__title">Vehicle status report</h2>
              <button type="button" className="modal__close" onClick={() => setStatusReportOpen(false)}>✕</button>
            </div>
            <div className="modal__body">
              <p className="brx-status-report-intro">
                {statusReportRows.length} vehicle{statusReportRows.length === 1 ? '' : 's'} — same filters as the Repair Tracker grid.
              </p>
              <section className="brx-status-report-filters" aria-label="Report filters">
                <span className="brx-status-report-filters__title">Active filters</span>
                <ul className="brx-status-report-filters__list">
                  {browseExportFilterSummary().map((row) => (
                    <li key={row.label}>
                      <span className="brx-status-report-filters__k">{row.label}</span>
                      <span className="brx-status-report-filters__v">{row.value}</span>
                    </li>
                  ))}
                </ul>
              </section>
              <section className="brx-status-report-stage-summary" aria-label="Stage breakdown">
                <h3 className="brx-status-report-stage-summary__title">
                  Stage breakdown <span>({statusReportRows.length} vehicles)</span>
                </h3>
                <div className="brx-status-report-stage-grid">
                  {statusReportStageSummary.map((item) => (
                    <div key={item.stage} className="brx-status-report-stage-card">
                      <span className="brx-status-report-stage-card__n">{item.count}</span>
                      <span className="brx-status-report-stage-card__stage">
                        {item.stage} · {item.stage_label}
                      </span>
                      <span className="brx-status-report-stage-card__pipe">{item.pipeline_group}</span>
                    </div>
                  ))}
                </div>
              </section>
              <section className="brx-status-report-detail">
                <h3 className="brx-status-report-stage-summary__title">Vehicle list</h3>
              </section>
              <div className="brx-status-report-scroll">
                <table className="brx-status-report-table">
                  <thead>
                    <tr>
                      <th>Reg</th>
                      <th>Job card</th>
                      <th>Customer</th>
                      <th>Advisor (SA)</th>
                      <th>Days in shop</th>
                      <th>Stage</th>
                      <th>Bodyshop floor</th>
                      <th>Process now</th>
                      <th>With (now)</th>
                      <th>Denting</th>
                      <th>Painting</th>
                    </tr>
                  </thead>
                  <tbody>
                    {statusReportRows.map((row) => (
                      <tr key={`${row.job_card_no}-${row.reg_number}`}>
                        <td>{row.reg_number || '—'}</td>
                        <td className="brx-status-report-jc">{row.job_card_no || '—'}</td>
                        <td>{row.customer_name || '—'}</td>
                        <td>{row.sa_advisor || '—'}</td>
                        <td>{row.shop_aging_days != null ? row.shop_aging_days : '—'}</td>
                        <td title={row.stage_label}>
                          {row.effective_stage}
                          <span className="brx-status-report-stage-label"> {row.stage_label}</span>
                        </td>
                        <td>{row.bodyshop_floor || '—'}</td>
                        <td title={row.floor_process_detail}>{row.floor_process || '—'}</td>
                        <td>{row.with_now || '—'}</td>
                        <td>{row.denting || '—'}</td>
                        <td>{row.painting || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
            <div className="modal__footer">
              <button type="button" className="btn btn--ghost" onClick={() => setStatusReportOpen(false)}>Close</button>
              <button
                type="button"
                className="btn btn--primary"
                disabled={exportingStatusReportExcel || statusReportRows.length === 0}
                onClick={() => void handleExportStatusReportExcel()}
              >
                {exportingStatusReportExcel ? 'Exporting…' : 'Download full Excel'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── New Intake Modal ───────────────────────────────────────────────── */}
      {showNew && (
        <div className="modal-overlay" onClick={() => setShowNew(false)}>
          <div className="modal modal--md" onClick={(e) => e.stopPropagation()}>
            <div className="modal__header">
              <h2 className="modal__title">New Car Intake</h2>
              <button className="modal__close" onClick={() => setShowNew(false)}>✕</button>
            </div>
            <div className="modal__body">
              <div className="brx-new-grid">
                {[
                  { k: 'job_card_no', label: 'Job Card No. *' },
                  { k: 'reg_number',  label: 'Reg. Number' },
                  { k: 'customer_name', label: 'Customer Name' },
                  { k: 'customer_phone', label: 'Customer Phone' },
                  { k: 'sa_name', label: 'SA Name' },
                ].map(({ k, label }) => (
                  <label key={k} className="brx-new-field">
                    <span className="brx-new-label">{label}</span>
                    <input className="inp" value={nf[k as keyof typeof nf]}
                      onChange={(e) => setNf((f) => ({ ...f, [k]: e.target.value }))} />
                  </label>
                ))}
                <label className="brx-new-field">
                  <span className="brx-new-label">Customer Type</span>
                  <select className="sel" value={nf.customer_type}
                    onChange={(e) => setNf((f) => ({ ...f, customer_type: e.target.value as CustomerType | '' }))}>
                    <option value="">Select customer type</option>
                    <option value="individual">Individual</option>
                    <option value="firm">Firm</option>
                    <option value="foc">FOC</option>
                    <option value="cash">Cash</option>
                  </select>
                </label>
                <label className="brx-new-field">
                  <span className="brx-new-label">Branch</span>
                  <select className="sel" value={nf.branch}
                    onChange={(e) => setNf((f) => ({ ...f, branch: e.target.value }))}>
                    <option value="">Select branch</option>
                    {branches.map((b) => <option key={b} value={b}>{b}</option>)}
                  </select>
                </label>
              </div>
            </div>
            <div className="modal__footer">
              <button className="btn btn--ghost" onClick={() => setShowNew(false)}>Cancel</button>
              <button className="btn btn--primary" onClick={() => void handleCreate()} disabled={saving}>
                {saving ? 'Creating…' : 'Create Repair Card'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Detail Full-Screen (Portal — escapes stacking context of .main) ── */}
      {selected && createPortal((
        <div className="brx-detail">

          {/* ── Top Bar ── */}
          <div className="brx-dtop">
            <button onClick={() => { setSelected(null); setSaActiveCard(null); setApprovalActiveCard(null) }} className="brx-dback">
              ← Back
            </button>
            <div className="brx-dsep" />
            <div className="brx-dtitle">
              <div className="brx-dtitle-main">
                🔧 {selected.job_card_no} — {selected.reg_number ?? '—'}
              </div>
              <div className="brx-dtitle-sub">
                {selected.customer_name} · {selected.branch} · {CT_LABELS[selected.customer_type ?? ''] ?? '—'} · SA: {selected.sa_name ?? '—'}
              </div>
            </div>
            {/* Stage group pills */}
            <div className="brx-dgroupbar">
              {STAGE_GROUPS.map((g) => {
                const workflowStage = getWorkflowStageForCard(selected)
                const detailStage = getDetailCardStage(selected)
                const ct = String(selected.customer_type ?? '').trim().toLowerCase()
                const noDocsRequired = ct === 'cash' || ct === 'foc'
                const visibleDocs = noDocsRequired ? [] : BODYSHOP_DOCS
                const mandatoryDocs = isValidCustomerType(ct)
                  ? visibleDocs.filter(d => d.mandatoryFor.includes(ct as CustomerType))
                  : []
                const collectedMandatory = mandatoryDocs.filter(d => advisorVerifiedDoc(selected, d.k)).length
                const docsDone = mandatoryDocs.length > 0 && collectedMandatory === mandatoryDocs.length
                const billingOpen =
                  isBillingQueueActive(selected, clampStageUntilRiComplete(selected, workflowStage))
                  || (isBillingStage15DoneForQueues(selected) && !isBillingStage16Done(selected))
                const inGroup = g.label === 'Billing'
                  ? billingOpen
                  : g.stages.includes(detailStage)
                  || (workflowStage === 10 && floorWorkStarted && !floorStageCompleted && g.stages.includes(11))
                  || (additionalApprovalPending && floorWorkStarted && !floorStageCompleted && g.stages.includes(12))
                const done = isPreBillingStagesWaived(selected) && Math.max(...g.stages) <= 14
                  ? true
                  : g.label === 'Billing'
                    ? isBillingStage16Done(selected)
                    : g.label === 'QC'
                      ? isQcPassed(selected)
                      : g.label === 'RI'
                        ? isRiCompleted(selected)
                        : g.label === 'Survey'
                          ? workflowStage > 9
                          : g.stages[g.stages.length - 1] < workflowStage
                          || (g.stages.includes(5) && docsDone)
                return (
                  <div
                    key={g.label}
                    className={`brx-dgchip ${done ? 'is-done' : inGroup ? 'is-cur' : ''}`}
                    style={{ '--gc': g.color, '--gc-soft': `${g.color}20` } as React.CSSProperties}
                  >
                    {done ? '✓ ' : inGroup ? '● ' : ''}{g.label}
                  </div>
                )
              })}
            </div>
            <span className={`brx-dstatus ${selected.overall_status === 'delivered' ? 'is-delivered' : selected.overall_status === 'cancelled' ? 'is-cancelled' : 'is-active'}`}>
              {selected.overall_status}
            </span>
            {selected.pre_billing_stages_waived_at ? (
              <span
                className="brx-settle-pill"
                title={`Pre-billing stages waived by ${selected.pre_billing_stages_waived_by ?? 'admin'} · ${fmt(selected.pre_billing_stages_waived_at)}`}
              >
                Stages 1–14 waived
              </span>
            ) : null}
            {isPreBillingWaiveAdmin && preBillingWaiveHint ? (
              <span className="brx-dms-missing-hint" style={{ margin: 0, fontSize: 12 }}>{preBillingWaiveHint}</span>
            ) : null}
            {canWaivePreBillingStages ? (
              <button
                type="button"
                className="btn btn--soft"
                onClick={() => void handleWaivePreBillingStages()}
                disabled={preBillingWaiveSaving || saving}
                title="Queue display only: mark stages 1–14 complete when billing is already done"
              >
                {preBillingWaiveSaving ? 'Waiving…' : 'Close stages 1–14 (admin)'}
              </button>
            ) : null}
            {selected.overall_status === 'active' && (
              <button type="button" className="btn" onClick={() => void handleCancelRepair()} disabled={saving}>
                Cancel repair
              </button>
            )}
            {isAdminLikeUser && selected.overall_status === 'cancelled' && (
              <button
                type="button"
                className="btn btn--soft"
                onClick={() => void handleRestoreCancelledRepair()}
                disabled={saving}
                title="Admin only: undo cancel so this JC counts on the tracker again"
              >
                {saving ? 'Restoring…' : 'Restore repair (admin)'}
              </button>
            )}
          </div>

          {/* ── Body: Left sidebar + Right content ── */}
          <div className="brx-dbody">

            {/* ── Left: Stage Panel ── */}
            <div className="brx-stepper">
              <div className="brx-stp-head">
                <div className="brx-stp-head-k">Current Stage</div>
                {(() => {
                  const detailStage = getDetailCardStage(selected)
                  return (
                <div className="brx-stp-head-v" style={{ '--sc': getGroupForStage(detailStage).color } as React.CSSProperties}>
                  {getCurrentStageDisplay(detailStage, floorWorkStarted && !floorStageCompleted, additionalApprovalPending)}
                </div>
                  )
                })()}
              </div>
              <div className="brx-stp-list">
                {Object.entries(STAGE_LABELS).flatMap(([numStr, label]) => {
                  const intakePhotoCount = photoCountByReceptionId[Number(selected.reception_entry_id)] ?? 0
                  const hasKmReading = kmPresentByReceptionId[Number(selected.reception_entry_id)] ?? false
                  const milestones = getIntakeMilestones(selected, intakePhotoCount, hasKmReading)
                  const workflowStage = getWorkflowStageForCard(selected)
                  const detailStage = getDetailCardStage(selected)
                  const ct = String(selected.customer_type ?? '').trim().toLowerCase()
                  const noDocsRequired = ct === 'cash' || ct === 'foc'
                  const visibleDocs = noDocsRequired ? [] : BODYSHOP_DOCS
                  const mandatoryDocs = isValidCustomerType(ct)
                    ? visibleDocs.filter(d => d.mandatoryFor.includes(ct as CustomerType))
                    : []
                  const collectedMandatory = mandatoryDocs.filter(d => advisorVerifiedDoc(selected, d.k)).length
                  const docsDone = mandatoryDocs.length > 0 && collectedMandatory === mandatoryDocs.length
                  const surveyStatusNormalized = String(selected.survey_status ?? '').trim().toLowerCase()
                  const surveyHoldReason = String(selected.survey_hold_reason ?? '').trim()
                  const floorAssigned = ['floor 2', 'floor 3'].includes(String(selected.bodyshop_floor ?? '').trim().toLowerCase())
                  const stage10Done = floorAssigned || workflowStage > 10
                  const additionalApprovalRequested = selectedAdditionalApproval.status !== 'none'
                  const stage9Done = (Boolean(String(selected.survey_date ?? '').trim())
                    && (surveyStatusNormalized === 'hold' || surveyStatusNormalized === 'approved')
                    && (surveyStatusNormalized !== 'hold' || Boolean(surveyHoldReason)))
                    || workflowStage > 9
                  const stage12Done = (
                    (selectedAdditionalApproval.partStates.length > 0 && selectedAdditionalApproval.pendingCount === 0)
                    || (selectedAdditionalApproval.partStates.length === 0 && (selectedAdditionalApproval.status === 'approved' || selectedAdditionalApproval.status === 'rejected'))
                    || workflowStage > 12
                  )
                  const stage11Done = floorStageCompleted && (!additionalApprovalRequested || stage12Done)
                  // Trust persisted progression for early intake milestones on advanced cards.
                  const stage1Done = milestones.stage1Done || workflowStage > 1
                  const stage2Done = milestones.stage2Done || workflowStage > 2
                  const stage3Done = milestones.stage3Done || workflowStage > 3
                  const stage4Done = milestones.stage4Done || workflowStage > 4
                  const stage10Ready = stage9Done
                  const stage11Ready = stage10Done

                  const preBillingWaived = isPreBillingStagesWaived(selected)
                  const stage15Done = isBillingStage15DoneForQueues(selected)
                  const stage16Done = isBillingStage16Done(selected)
                  const stage17PaymentDone = isStage17PaymentDone(selected)
                  const stage18DeliveryDone =
                    String(selected.delivery_status ?? '').trim().toLowerCase() === 'done'
                  const stage15Active = isBillingQueueActive(selected, clampStageUntilRiComplete(selected, workflowStage))
                  const stage16Active = stage15Done && !stage16Done
                  const stage17PaymentActive = isStage17PaymentActive(selected)
                  const stage18DeliveryActive = stage17PaymentDone && !stage18DeliveryDone

                  const num    = Number(numStr)
                  const isDone = preBillingWaived && num <= 14
                    ? true
                    : num <= 4
                    ? num === 1
                      ? stage1Done
                      : num === 2
                        ? stage2Done
                        : num === 3
                          ? stage3Done
                          : stage4Done
                    : num === 5
                      ? docsDone || workflowStage > num
                      : num === 10
                        ? stage10Done
                        : num === 11
                          ? stage11Done
                          : num === 12
                            ? stage12Done
                          : num === 13
                            ? isQcPassed(selected)
                          : num === 14
                            ? isRiCompleted(selected)
                          : num === 15
                            ? stage15Done
                          : num === 16
                            ? stage16Done
                          : num === 17
                            ? stage17PaymentDone
                          : num === 18
                            ? stage18DeliveryDone
                        : workflowStage > num
                  const stage10Active = preBillingWaived ? false : stage10Ready && !stage10Done
                  const stage11Active = preBillingWaived ? false : !stage11Done /* stage11 forced active immediately, bypassing readiness gate per business request */
                  const stage12Active = preBillingWaived ? false : stage11Ready && additionalApprovalRequested && !stage12Done
                  const stage13Active = preBillingWaived ? false : floorStageCompleted && !isQcPassed(selected)
                  const stage14Active = preBillingWaived ? false : floorStageCompleted && isQcPassed(selected) && !isRiCompleted(selected)

                  const isCur = preBillingWaived
                    ? num === detailStage
                    : num === 10
                      ? stage10Active
                      : num === 11
                        ? stage11Active
                        : num === 12
                          ? stage12Active
                          : num === 13
                            ? stage13Active
                            : num === 14
                              ? stage14Active
                              : num === 15
                                ? stage15Active
                                : num === 16
                                  ? stage16Active
                                : num === 17
                                  ? stage17PaymentActive
                                : num === 18
                                  ? stage18DeliveryActive
                          : isStageConcurrentActive(num, workflowStage, floorWorkStarted && !floorStageCompleted)
                  const grp    = getGroupForStage(num)
                  const rows = [
                    <div
                      key={`stage-${num}`}
                      className={`brx-stp ${isCur ? 'is-cur' : ''} ${isDone ? 'is-done' : ''}`}
                      style={{ '--sg': grp.color } as React.CSSProperties}
                    >
                      <div className="brx-stp-num">
                        {isDone ? '✓' : num}
                      </div>
                      <span className="brx-stp-lab">
                        {label}
                      </span>
                      {isCur && <span className="brx-stp-dot">●</span>}
                    </div>
                  ]

                  if (num === 11 && !preBillingWaived) {
                    if (loadingFloorPrimary) {
                      rows.push(
                        <div key="stage-11-sub-loading" className="brx-sub-loading">
                          Loading floor substages...
                        </div>,
                      )
                    } else {
                      floorRoleSnapshots.forEach((sub) => {
                        const subDone = sub.displayStatus === 'Completed'
                        const subHold = sub.displayStatus === 'Hold'
                        const subWip = sub.displayStatus === 'Work In Process'
                        const subNotRequired = sub.displayStatus === 'Not Required'

                        rows.push(
                          <button
                            key={`stage-11-sub-${sub.role}`}
                            type="button"
                            onClick={() => {
                              setDetailTab('floor')
                              setPendingFloorScrollRole(sub.role)
                            }}
                            className="brx-substp"
                            style={{
                              '--ss-border': subDone ? '#86efac' : subHold ? '#fcd34d' : subWip ? '#93c5fd' : '#cbd5e1',
                              '--ss-bg': subDone ? '#f0fdf4' : subHold ? '#fffbeb' : subWip ? '#eff6ff' : '#f8fafc',
                              '--ss-tone': subDone ? '#166534' : subHold ? '#92400e' : subWip ? '#1d4ed8' : '#475569',
                              '--ss-dot': subDone ? '#16a34a' : subHold ? '#d97706' : subWip ? '#2563eb' : '#94a3b8',
                            } as React.CSSProperties}>
                            <span className="brx-substp-dot" />
                            <span className="brx-substp-lab">
                              {sub.roleLabel}
                            </span>
                            <span className="brx-substp-stat">
                              {subNotRequired ? 'Not Required' : subDone ? 'Done' : subHold ? 'Hold' : 'In Process'}
                            </span>
                          </button>,
                        )
                      })

                      if (additionalApprovalRequested) {
                        const status = selectedAdditionalApproval.status
                        const tone = status === 'approved' ? '#86efac' : status === 'rejected' ? '#fecaca' : status === 'mixed' ? '#bfdbfe' : '#fcd34d'
                        const bg = status === 'approved' ? '#f0fdf4' : status === 'rejected' ? '#fef2f2' : status === 'mixed' ? '#eff6ff' : '#fffbeb'
                        const fg = status === 'approved' ? '#166534' : status === 'rejected' ? '#991b1b' : status === 'mixed' ? '#1d4ed8' : '#92400e'

                        rows.push(
                          <button
                            key="stage-11-sub-additional-approval"
                            type="button"
                            onClick={() => setDetailTab('survey')}
                            className="brx-substp"
                            style={{
                              '--ss-border': tone,
                              '--ss-bg': bg,
                              '--ss-tone': fg,
                              '--ss-dot': fg,
                            } as React.CSSProperties}
                          >
                            <span className="brx-substp-stage">12</span>
                            <span className="brx-substp-lab">Additional Approval</span>
                            <span className="brx-substp-stat">
                              {status === 'approved' ? 'Done' : status === 'rejected' ? 'Rejected' : status === 'mixed' ? 'Completed' : 'Pending'}
                            </span>
                          </button>,
                        )
                      }
                    }
                  }

                  return rows
                })}
              </div>
            </div>

            {/* ── Right: Tab content ── */}
            <div className="brx-dmain">

              {/* Tab bar */}
              <div className="brx-tabbar">
                {tabs.map((t) => (
                  <button key={t} onClick={() => setDetailTab(t)} className={`brx-tab ${detailTab === t ? 'is-active' : ''}`}>
                    {t === 'sa' ? 'SA' : t === 'qc' ? 'QC/RI' : t === 'verify' ? 'Verify' : t.charAt(0).toUpperCase() + t.slice(1)}
                  </button>
                ))}
              </div>

              {/* Tab content scroll area */}
              <div className="brx-tabcontent">

              {/* ── Overview ── */}
              {detailTab === 'overview' && (
                <div className="brx-overview">
                  <div className="brx-overview-kv">
                    {[
                      ['Job Card', selected.job_card_no || '—'],
                      ['Reg No.', selected.reg_number ?? '—'],
                      ['Customer', selected.customer_name ?? '—'],
                      ['Phone', selected.customer_phone ?? '—'],
                      ['Branch', selected.branch ?? '—'],
                      ['SA', selected.sa_name ?? '—'],
                      ['Received', fmt(selected.received_at)],
                      ['Status', selected.overall_status],
                    ].map(([l, v], idx) => (
                      <div key={idx} className="brx-overview-kv-item">
                        <div className="brx-overview-k">{l}</div>
                        <div className="brx-overview-v">{v}</div>
                      </div>
                    ))}
                  </div>

                  {isAdminLikeUser && <BodyshopStageHistory repairCardId={selected.id} />}

                  <BodyshopDashboardFieldsPanel
                    card={selected}
                    notify={toast_}
                    onSaved={(updated) => {
                      setSelected({ ...updated, ...editPatch } as RepairCard)
                      setCards((prev) => prev.map((c) => c.id === updated.id ? updated : c))
                    }}
                  />

                  {selected.do_amount != null && (
                  <div className="brx-settle-pills">
                    <div className="brx-settle-pill-row">
                      <span className="brx-settle-pill-k">DO Payment</span>
                      <span className={`brx-settle-pill is-${String(selected.do_payment_status ?? 'pending').toLowerCase()}`}>
                        {settlementStatusLabel(selected.do_payment_status)}
                      </span>
                    </div>
                    <div className="brx-settle-pill-row">
                      <span className="brx-settle-pill-k">Customer Diff Payment</span>
                      <span className={`brx-settle-pill is-${String(selected.customer_payment_status ?? 'pending').toLowerCase()}`}>
                        {settlementStatusLabel(selected.customer_payment_status)}
                      </span>
                    </div>
                  </div>
                  )}

                  {/* current stage */}
                  <div className="brx-overview-stagebox">
                    <div className="brx-overview-stagebox-k">Current Stage</div>
                      {(() => {
                        const detailStage = getDetailCardStage(selected)
                        return (
                          <div className="brx-overview-stagebox-v" style={{ '--sc': getGroupForStage(detailStage).color } as React.CSSProperties}>
                            {getCurrentStageDisplay(detailStage, floorWorkStarted && !floorStageCompleted, additionalApprovalPending)}
                          </div>
                        )
                      })()}
                  </div>

                  {/* stage stepper */}
                  <div className="brx-overview-steps">
                    {Object.entries(STAGE_LABELS).map(([numStr, label]) => {
                      const intakePhotoCount = photoCountByReceptionId[Number(selected.reception_entry_id)] ?? 0
                      const hasKmReading = kmPresentByReceptionId[Number(selected.reception_entry_id)] ?? false
                      const milestones = getIntakeMilestones(selected, intakePhotoCount, hasKmReading)
                      const workflowStage = getWorkflowStageForCard(selected)
                      const detailStage = getDetailCardStage(selected)
                      const surveyStatusNormalized = String(selected.survey_status ?? '').trim().toLowerCase()
                      const surveyHoldReason = String(selected.survey_hold_reason ?? '').trim()
                      const floorAssigned = ['floor 2', 'floor 3'].includes(String(selected.bodyshop_floor ?? '').trim().toLowerCase())
                      const stage10Done = floorAssigned || workflowStage > 10
                      const additionalApprovalRequested = selectedAdditionalApproval.status !== 'none'
                      const stage9Done = (Boolean(String(selected.survey_date ?? '').trim())
                        && (surveyStatusNormalized === 'hold' || surveyStatusNormalized === 'approved')
                        && (surveyStatusNormalized !== 'hold' || Boolean(surveyHoldReason)))
                        || workflowStage > 9
                      const stage12Done = (
                        (selectedAdditionalApproval.partStates.length > 0 && selectedAdditionalApproval.pendingCount === 0)
                        || (selectedAdditionalApproval.partStates.length === 0 && (selectedAdditionalApproval.status === 'approved' || selectedAdditionalApproval.status === 'rejected'))
                        || workflowStage > 12
                      )
                      const stage11Done = floorStageCompleted && (!additionalApprovalRequested || stage12Done)
                      // Trust persisted progression for early intake milestones on advanced cards.
                      const stage1Done = milestones.stage1Done || workflowStage > 1
                      const stage2Done = milestones.stage2Done || workflowStage > 2
                      const stage3Done = milestones.stage3Done || workflowStage > 3
                      const stage4Done = milestones.stage4Done || workflowStage > 4
                      const stage10Ready = stage9Done
                      const stage11Ready = stage10Done
                      const preBillingWaived = isPreBillingStagesWaived(selected)
                      const stage17PaymentDone = isStage17PaymentDone(selected)
                      const stage18DeliveryDone =
                        String(selected.delivery_status ?? '').trim().toLowerCase() === 'done'
                      const stage17PaymentActive = isStage17PaymentActive(selected)
                      const stage18DeliveryActive = stage17PaymentDone && !stage18DeliveryDone
                      const num     = Number(numStr)
                      const isDone  = preBillingWaived && num <= 14
                        ? true
                        : num <= 4
                        ? num === 1
                          ? stage1Done
                          : num === 2
                            ? stage2Done
                            : num === 3
                              ? stage3Done
                              : stage4Done
                        : num === 10
                          ? stage10Done
                          : num === 11
                            ? stage11Done
                            : num === 12
                              ? stage12Done
                          : num === 13
                            ? isQcPassed(selected)
                          : num === 14
                            ? isRiCompleted(selected)
                          : num === 15
                            ? isBillingStage15DoneForQueues(selected)
                          : num === 16
                            ? isBillingStage16Done(selected)
                          : num === 17
                            ? stage17PaymentDone
                          : num === 18
                            ? stage18DeliveryDone
                          : workflowStage > num
                      const stage10Active = preBillingWaived ? false : stage10Ready && !stage10Done
                      const stage11Active = preBillingWaived ? false : !stage11Done /* stage11 forced active immediately, bypassing readiness gate per business request */
                      const stage12Active = preBillingWaived ? false : stage11Ready && additionalApprovalRequested && !stage12Done
                      const stage13Active = preBillingWaived ? false : floorStageCompleted && !isQcPassed(selected)
                      const stage14Active = preBillingWaived ? false : floorStageCompleted && isQcPassed(selected) && !isRiCompleted(selected)
                      const isCur   = preBillingWaived
                        ? num === detailStage
                        : num === 10
                          ? stage10Active
                          : num === 11
                            ? stage11Active
                            : num === 12
                              ? stage12Active
                              : num === 13
                                ? stage13Active
                                : num === 14
                                  ? stage14Active
                                : num === 15
                                  ? isBillingQueueActive(selected, clampStageUntilRiComplete(selected, workflowStage))
                                : num === 16
                                  ? (isBillingStage15DoneForQueues(selected) && !isBillingStage16Done(selected))
                                : num === 17
                                  ? stage17PaymentActive
                                : num === 18
                                  ? stage18DeliveryActive
                              : isStageConcurrentActive(num, workflowStage, floorWorkStarted && !floorStageCompleted)
                      const grp     = getGroupForStage(num)
                      const handleStepClick = (sNum: number) => {
                        if (sNum <= 4) {
                          setDetailTab('sa')
                          setSaActiveCard('receiving')
                        } else if (sNum === 5) {
                          setDetailTab('sa')
                          setSaActiveCard('docs')
                        } else if (sNum === 6) {
                          setDetailTab('sa')
                          setSaActiveCard('estimate')
                        } else if (sNum === 7) {
                          setDetailTab('approval')
                        } else if (sNum === 8) {
                          setDetailTab('sa')
                          setSaActiveCard('claim_intimation')
                        } else if (sNum === 9 || sNum === 10) {
                          setDetailTab('survey')
                        } else if (sNum === 11 || sNum === 12) {
                          setDetailTab('floor')
                        } else if (sNum === 13 || sNum === 14) {
                          setDetailTab('qc')
                        } else if (sNum >= 15) {
                          setDetailTab('billing')
                        }
                      }

                      return (
                        <div
                          key={num}
                          onClick={() => handleStepClick(num)}
                          className={`brx-overview-step ${isCur ? 'is-cur' : ''} ${isDone ? 'is-done' : ''}`}
                          style={{ '--sg': grp.color, cursor: 'pointer' } as React.CSSProperties}
                          title={`Click to open Stage ${num} details`}
                        >
                          <div className="brx-overview-step-dot" />
                          <span className="brx-overview-step-label">
                            {num}. {label}
                          </span>
                          {isCur && <span className="brx-overview-step-tail is-cur">←</span>}
                          {isDone && <span className="brx-overview-step-tail is-done">✓</span>}
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}

              {/* ── SA ── */}
              {detailTab === 'sa' && (() => {
                const intakePhotoCount = photoCountByReceptionId[Number(selected.reception_entry_id)] ?? 0
                const hasKmReading = kmPresentByReceptionId[Number(selected.reception_entry_id)] ?? false
                const milestones = getIntakeMilestones(selected, intakePhotoCount, hasKmReading)
                const workflowStage = getWorkflowStageForCard(selected)

                // Calculate docs completion status for stage 5
                const ct = String(selected.customer_type ?? '').trim().toLowerCase()
                const noDocsRequired = ct === 'cash' || ct === 'foc'
                const visibleDocs = noDocsRequired ? [] : BODYSHOP_DOCS
                const mandatoryDocs = isValidCustomerType(ct)
                  ? visibleDocs.filter(d => d.mandatoryFor.includes(ct as CustomerType))
                  : visibleDocs.filter(d => d.mandatoryFor.includes('individual'))
                const collectedMandatory = mandatoryDocs.filter(d => advisorVerifiedDoc(selected, d.k)).length
                const allMandatoryDone = mandatoryDocs.length > 0 && collectedMandatory === mandatoryDocs.length

                const stageDone = (stage: number): boolean => {
                  if (stage === 1) return milestones.stage1Done
                  if (stage === 2) return milestones.stage2Done
                  if (stage === 3) return milestones.stage3Done
                  if (stage === 4) return milestones.stage4Done
                  if (stage === 5) return allMandatoryDone || workflowStage > stage
                  if (stage === 8) return (workflowStage >= 8 && Boolean(String(selected.claim_intimation_no ?? '').trim())) || workflowStage > stage
                  return workflowStage > stage
                }

                const groups = [
                  {
                    key: 'receiving' as const,
                    name: 'Receiving',
                    color: '#2563eb',
                    stages: [1, 2, 3, 4],
                  },
                  {
                    key: 'docs' as const,
                    name: 'Docs',
                    color: '#7c3aed',
                    stages: [5],
                  },
                  {
                    key: 'estimate' as const,
                    name: 'Estimate',
                    color: '#0ea5e9',
                    stages: [6],
                  },
                  {
                    key: 'claim_intimation' as const,
                    name: 'Claim Intimation',
                    color: '#f97316',
                    stages: [8],
                  },
                ] as const

                const STAGE_ABBR: Record<number, string> = {
                  1: 'VR',
                  2: 'RP',
                  3: 'JC',
                  4: 'CG',
                  5: 'DOC',
                  6: 'EST',
                  8: 'CLM',
                }

                const vehicleSnapshot = selectedReception
                const photoLimit = 20

                return (
                  <div className="brx-sa-wrap">
                    <div className="brx-sa-cards">
                      {groups.map((group) => {
                        const selectedCard = saActiveCard === group.key
                        return (
                          <div
                            key={group.name}
                            onClick={() => setSaActiveCard(group.key)}
                            className={`brx-sa-card ${selectedCard ? 'is-active' : ''}`}
                            style={{ '--sa': group.color, '--sa-soft': `${group.color}22`, '--sa-border': selectedCard ? group.color : `${group.color}33`, cursor: 'pointer' } as React.CSSProperties}
                            role="button"
                            tabIndex={0}
                          >
                            <div className="brx-sa-card-title">
                              {group.name}
                            </div>

                            <div className="brx-sa-card-stages">
                              {group.stages.map((stage) => {
                                const done = stageDone(stage)
                                const current = workflowStage === stage
                                const notStarted = !done && !current

                                const borderColor = done ? '#86efac' : current ? group.color : '#d1d5db'
                                const bgColor = done ? '#f0fdf4' : current ? `${group.color}12` : '#f8fafc'
                                const textColor = done ? '#166534' : current ? group.color : '#6b7280'

                                return (
                                  <div key={stage} className="brx-sa-pill" style={{ '--pill-border': borderColor, '--pill-bg': bgColor } as React.CSSProperties}>
                                    <span className="brx-sa-pill-b" style={{ '--pill-b-bg': done ? '#16a34a' : current ? group.color : '#d1d5db' } as React.CSSProperties}>
                                      {done ? '✓' : STAGE_ABBR[stage] ?? `S${stage}`}
                                    </span>
                                    <span className="brx-sa-pill-l" style={{ '--pill-l': textColor } as React.CSSProperties}>
                                      {done ? 'Done' : current ? 'Pending' : notStarted ? 'Not Started' : ''}
                                    </span>
                                  </div>
                                )
                              })}
                            </div>
                          </div>
                        )
                      })}
                    </div>

                    {saActiveCard === 'receiving' && (
                      <div className="brx-sa-panel is-receiving">
                        <div className="brx-sa-panel-title">
                          Receiving Intake Form
                        </div>

                        {loadingSelectedReception ? (
                          <div className="brx-sa-muted">Loading reception details...</div>
                        ) : (
                          <>
                            <div className="brx-sa-subtitle">
                              Initial Vehicle Details (from Reception)
                            </div>
                            <div className="brx-sa-grid-3">
                              <div className="brx-sa-box">
                                <div className="brx-sa-box-k">Job Card</div>
                                <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                                <input
                                  className="inp"
                                  type="text"
                                  value={jcDraft}
                                  onChange={(event) => {
                                    setJcDraft(event.target.value.toUpperCase())
                                    setReceivingSaveError(null)
                                  }}
                                  placeholder="Enter Job Card"
                                  autoComplete="off"
                                    style={{ flex: 1, minWidth: '130px' }}
                                  />
                                  {(() => {
                                    const jcDoc = bodyshopDocsByKey['doc_job_card'] || bodyshopDocsByKey['job_card']
                                    if (jcDoc) {
                                      return (
                                        <div style={{ display: 'flex', gap: '4px', alignItems: 'center' }}>
                                          <button
                                            type="button"
                                            className="btn brx-doc-btn"
                                            style={{ backgroundColor: '#eff6ff', color: '#1d4ed8', borderColor: '#bfdbfe', padding: '6px 10px', fontSize: '12px', fontWeight: '700', whiteSpace: 'nowrap' }}
                                            onClick={() => void handleViewBodyshopDoc('doc_job_card')}
                                            title="View uploaded Job Card"
                                          >
                                            👁️ View
                                          </button>

                                          <button
                                            type="button"
                                            className="btn brx-doc-btn"
                                            style={{ backgroundColor: '#f1f5f9', color: '#334155', borderColor: '#cbd5e1', padding: '6px 10px', fontSize: '12px', fontWeight: '700', whiteSpace: 'nowrap' }}
                                            onClick={() => startBodyshopDocUpload('doc_job_card', 'replace')}
                                            disabled={uploadingDocKey === 'doc_job_card' || uploadingDocKey === 'job_card'}
                                            title="Reupload or replace Job Card file"
                                          >
                                            {uploadingDocKey === 'doc_job_card' || uploadingDocKey === 'job_card' ? 'Uploading…' : '🔄 Reupload'}
                                          </button>
                                        </div>
                                      )
                                    }
                                    return (
                                      <button
                                        type="button"
                                        className="btn btn--primary brx-doc-btn"
                                        style={{ padding: '6px 12px', fontSize: '12px', fontWeight: '700', whiteSpace: 'nowrap' }}
                                        onClick={() => startBodyshopDocUpload('doc_job_card', 'upload')}
                                        disabled={uploadingDocKey === 'doc_job_card' || uploadingDocKey === 'job_card'}
                                        title="Upload Job Card PDF or photo"
                                      >
                                        {uploadingDocKey === 'doc_job_card' || uploadingDocKey === 'job_card' ? 'Uploading…' : '📤 Upload'}
                                      </button>
                                    )
                                  })()}
                                </div>
                              </div>
                              {[
                                ['Registration No', vehicleSnapshot?.reg_number ?? selected.reg_number ?? '—'],
                                ['Model', vehicleSnapshot?.model ?? '—'],
                                ['Owner Name', vehicleSnapshot?.owner_name ?? selected.customer_name ?? '—'],
                                ['Owner Phone', vehicleSnapshot?.owner_phone ?? selected.customer_phone ?? '—'],
                                ['Branch', vehicleSnapshot?.branch ?? selected.branch ?? '—'],
                                ['Received At', fmt(vehicleSnapshot?.created_at ?? selected.received_at)],
                              ].map(([label, value]) => (
                                <div key={label} className="brx-sa-box">
                                  <div className="brx-sa-box-k">{label}</div>
                                  <div className="brx-sa-box-v">{String(value)}</div>
                                </div>
                              ))}
                              <div className="brx-sa-box">
                                <div className="brx-sa-box-k">KM Reading</div>
                                <input
                                  type="number"
                                  min={0}
                                  step={1}
                                  value={kmDraft}
                                  onChange={(event) => {
                                    setKmDraft(event.target.value)
                                    setReceivingSaveError(null)
                                  }}
                                  onBlur={() => {
                                    void handleSaveKmDraftOnBlur()
                                  }}
                                  onKeyDown={(event) => {
                                    if (event.key === 'Enter') {
                                      event.currentTarget.blur()
                                    }
                                  }}
                                  placeholder="Enter KM"
                                  className="inp brx-sa-km"
                                />
                              </div>
                              {(() => {
                                const required = promisedDeliveryRequired(selected)
                                const missing = !selected.promised_delivery_at
                                return (
                                  <div className="brx-sa-box" style={missing ? { borderColor: '#FCA5A5', background: '#FEF2F2' } : undefined}>
                                    <label className="brx-sa-box-k" htmlFor="brx-promised-delivery">
                                      Promised Delivery Date <span style={{ color: '#DC2626' }}>*</span>
                                    </label>
                                    <input
                                      id="brx-promised-delivery"
                                      key={`${selected.id}-${selected.promised_delivery_at ?? ''}`}
                                      type="datetime-local"
                                      required={required}
                                      aria-required={required}
                                      aria-invalid={required && missing}
                                      defaultValue={isoToIstLocalInput(selected.promised_delivery_at)}
                                      min={isoToIstLocalInput(selected.received_at ?? selected.created_at)}
                                      disabled={savingPromise}
                                      onBlur={(event) => { void handleSavePromisedDelivery(event.currentTarget.value) }}
                                      onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur() }}
                                      className="inp brx-sa-km"
                                    />
                                    {missing ? (
                                      <div style={{ fontSize: 12, marginTop: 4, color: '#B91C1C' }}>
                                        {required ? 'Required — Receiving is not complete until this is set. Tell the customer this date.' : 'Required — set the date told to the customer.'}
                                      </div>
                                    ) : null}
                                  </div>
                                )
                              })()}
                            </div>

                            <div className="brx-sa-section">
                              <div className="brx-sa-section-title">
                                Customer Type
                              </div>
                              <div className="brx-sa-type-row">
                                {(['individual', 'firm', 'foc', 'cash'] as CustomerType[]).map((t) => (
                                  <button
                                    key={t}
                                    onClick={() => patch('customer_type', t)}
                                    className={`brx-sa-type-btn ${selected.customer_type === t ? 'is-active' : ''}`}
                                  >
                                    {t.charAt(0).toUpperCase() + t.slice(1)}
                                  </button>
                                ))}
                              </div>
                            </div>

                            <div className="brx-sa-section">
                              <div className="brx-sa-head-row">
                                <div>
                                  <div className="brx-sa-section-title">Customer Group</div>
                                  <div className="brx-sa-note">
                                    {milestones.stage4Done
                                      ? (
                                        selected.customer_group_wa_sent_at
                                          ? 'WhatsApp sent. Stage 4 completed.'
                                          : 'Customer Group deferred — auto-completed after Stages 1–3. Vehicle advances to Documentation.'
                                      )
                                      : milestones.stage1Done && milestones.stage2Done && milestones.stage3Done
                                        ? 'Stages 1–3 complete. Customer Group will auto-complete (WA optional for now).'
                                        : 'Complete Stage 1, 2 and 3 first.'}
                                  </div>
                                  {selected.customer_group_wa_sent_at && (
                                      <div className="brx-sa-meta-line">
                                      {`Sent at: ${fmt(selected.customer_group_wa_sent_at)}`}
                                      {' · '}
                                      {selected.customer_group_wa_sent_by
                                        ? `By: ${selected.customer_group_wa_sent_by}`
                                        : 'By: —'}
                                    </div>
                                  )}
                                </div>
                                <button
                                  className="btn btn--primary brx-sa-nowrap"
                                  onClick={() => void handleSendWaForCustomerGroup()}
                                  disabled={
                                    saving ||
                                    Boolean(selected.customer_group_wa_sent_at) ||
                                    !(milestones.stage1Done && milestones.stage2Done && milestones.stage3Done)
                                  }
                                >
                                  {selected.customer_group_wa_sent_at ? 'WA Sent' : 'Send WA (optional)'}
                                </button>
                              </div>
                            </div>

                            <div className="brx-sa-section">
                              <div className="brx-sa-head-row brx-sa-head-row--mb">
                                <div>
                                  <div className="brx-sa-section-title">Car Photos</div>
                                  <div className="brx-sa-note">
                                    {intakePhotoCount}/{photoLimit} uploaded (max {photoLimit})
                                  </div>
                                </div>
                                <button className="btn btn--primary" onClick={() => intakePhotoInputRef.current?.click()} disabled={uploadingIntakePhotos}>
                                  {uploadingIntakePhotos ? 'Uploading...' : 'Attach photos (max 20)'}
                                </button>
                                <input
                                  ref={intakePhotoInputRef}
                                  type="file"
                                  accept="image/*"
                                  multiple
                                  className="hidden"
                                  onChange={(event) => {
                                    void handleIntakePhotoUpload(event.target.files)
                                    event.target.value = ''
                                  }}
                                />
                              </div>
                            </div>

                            {(Object.keys(editPatch).length > 0 || isKmDirty() || isJcDirty()) && (
                              <>
                                <button className="btn btn--primary brx-sa-save" onClick={() => void handleSaveReceivingDraft()} disabled={savingReceiving}>
                                  {savingReceiving ? 'Saving…' : 'Save Receiving'}
                                </button>
                                {receivingSaveError && (
                                  <div className="brx-sa-note" style={{ color: '#b42318', marginTop: 8 }}>
                                    {receivingSaveError}
                                  </div>
                                )}
                              </>
                            )}
                          </>
                        )}
                      </div>
                    )}

                    {saActiveCard === 'docs' && (() => {
                      const insuranceRegNo = normalizeRegForLookup(selected.reg_number ?? selectedReception?.reg_number)
                      const optionalDocs  = visibleDocs.filter(d => d.mandatoryFor.length === 0)

                      return (
                        <div className="brx-docs-wrap">
                          <div className="brx-docs-ctype-box" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px 16px', background: '#f8fafc', borderRadius: '12px', marginBottom: '14px', border: '1px solid #e2e8f0', flexWrap: 'wrap', gap: '8px' }}>
                            <div>
                              <span className="brx-docs-ctype-text" style={{ fontWeight: '800', fontSize: '13px', color: '#0f172a' }}>
                                📋 Customer / Claim Case Type:
                              </span>
                              <div style={{ fontSize: '11px', color: '#64748b', marginTop: '2px' }}>
                                Switch between Individual, Firm (GST) or Cash
                              </div>
                            </div>
                            <select
                              className="inp"
                              style={{ width: 'auto', minWidth: '220px', fontWeight: 'bold', backgroundColor: '#ffffff', borderColor: '#cbd5e1' }}
                              value={selected.customer_type ?? 'individual'}
                              onChange={(e) => patch('customer_type', (e.target.value || null) as CustomerType | null)}
                            >
                              <option value="individual">👤 Individual (Personal Insurance)</option>
                              <option value="firm">🏢 Firm / Company (Commercial/GST)</option>
                              <option value="cash">💵 Cash (No Insurance Claim)</option>
                              <option value="foc">🎁 FOC (Free of Cost)</option>
                            </select>
                          </div>

                          {!noDocsRequired && (
                            <div className="brx-docs-insurance-grid">
                              <div className="brx-docs-insurance-head">
                                <div className="brx-docs-insurance-title">
                                  🛡️ Insurance Details
                                </div>
                                <button
                                  className={`btn btn--primary brx-docs-fetch ${fetchingInsurance ? 'is-fetching' : ''}`}
                                  type="button"
                                  onClick={() => void handleFetchInsuranceDetails()}
                                  disabled={fetchingInsurance}
                                  title={insuranceRegNo ? 'Fetch policy details from RC cache/API using registration number' : 'Registration number required (from Receiving / reception)'}
                                >
                                  {fetchingInsurance ? 'Fetching...' : 'Fetch'}
                                </button>
                              </div>
                              <label className="brx-docs-field">
                                <span className="brx-docs-label">Policy No.</span>
                                <input className="inp" value={selected.insurance_policy_no ?? ''}
                                  onChange={(e) => patch('insurance_policy_no', e.target.value || null)}
                                  placeholder="e.g. POL-2024-001234" />
                              </label>
                              <label className="brx-docs-field">
                                <span className="brx-docs-label">Insurance Company</span>
                                <select
                                  className="inp"
                                  value={selected.insurance_company ?? ''}
                                  onChange={(e) => patch('insurance_company', e.target.value || null)}
                                >
                                  <option value="">Select insurance company</option>
                                  {selected.insurance_company &&
                                    !insuranceCatalog.some((c) => c.display_name === selected.insurance_company) && (
                                    <option value={selected.insurance_company}>{selected.insurance_company} (legacy)</option>
                                  )}
                                  {insuranceCatalog.map((c) => (
                                    <option key={c.id} value={c.display_name}>{c.display_name}</option>
                                  ))}
                                </select>
                              </label>
                              <label className="brx-docs-field">
                                <span className="brx-docs-label">Valid Until</span>
                                <input className="inp" type="date" value={selected.insurance_valid_date ?? ''}
                                  onChange={(e) => patch('insurance_valid_date', e.target.value || null)} />
                              </label>
                              <label className="brx-docs-field">
                                <span className="brx-docs-label">Insurance Type</span>
                                <select
                                  className="inp"
                                  value={selected.insurance_type ?? ''}
                                  onChange={(e) => patch('insurance_type', e.target.value || null)}
                                >
                                  <option value="">Select Insurance Type</option>
                                  {INSURANCE_TYPE_OPTIONS.map((option) => (
                                    <option key={option} value={option}>{option}</option>
                                  ))}
                                </select>
                              </label>

                            </div>
                          )}

                          {noDocsRequired ? (
                            <div className="brx-docs-none">
                              <div className="brx-docs-none-icon">✅</div>
                              <div className="brx-docs-none-title">No Documents Required</div>
                              <div className="brx-docs-none-sub">
                                {ct === 'cash' ? 'Cash customers' : 'FOC customers'} do not require any documentation.
                              </div>
                            </div>
                          ) : (
                            <>
                              <div className="brx-docs-progress-wrap">
                                <div className="brx-docs-progress-head" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                                  <span className="brx-docs-progress-title">
                                    Mandatory Documents
                                  </span>
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                    <button
                                      type="button"
                                      className="btn btn--soft"
                                      style={{ padding: '4px 10px', fontSize: '11.5px', fontWeight: 700 }}
                                      disabled={reusingPrevKyc}
                                      onClick={() => void handleReusePreviousKycDocuments()}
                                      title="Copy approved RC, DL, Aadhaar, PAN, GST from a previous visit of this vehicle (Claim Form excluded)"
                                    >
                                      {reusingPrevKyc ? 'Checking previous visit...' : 'Reuse Previous KYC (Excl. Claim Form)'}
                                    </button>
                                    <span className={`brx-docs-progress-stat ${allMandatoryDone ? 'is-done' : 'is-pending'}`}>
                                      {collectedMandatory} / {mandatoryDocs.length} {allMandatoryDone ? 'Complete' : 'Pending'}
                                    </span>
                                  </div>
                                </div>
                                <div className="brx-docs-progress-bar">
                                  <div
                                    className={`brx-docs-progress-fill ${allMandatoryDone ? 'is-done' : 'is-pending'}`}
                                    style={{ '--w': mandatoryDocs.length ? `${(collectedMandatory / mandatoryDocs.length) * 100}%` : '0%' } as React.CSSProperties}
                                  />
                                </div>
                              </div>

                              <div className="brx-docs-grid brx-docs-grid--mb">
                                {mandatoryDocs.map(({ k, label }) => {
                                  const attachedDoc = bodyshopDocsByKey[k]
                                  const uploadSourceLabel = formatBodyshopDocumentUploadSource(attachedDoc)
                                  const checked = advisorVerifiedDoc(selected, k)
                                  const rejected = !checked && rejectedDocKeys(selected).includes(k)
                                  const rejectReasonText = rejected ? rejectedDocReason(selected, k) : null
                                  const busy = uploadingDocKey === k
                                  return (
                                    <div key={k} className={`brx-doc-item ${checked ? 'is-checked' : 'is-required'}`}>
                                      <button
                                        type="button"
                                        onClick={() => { if (!checked) { approveDoc(k) } }}
                                        className={`brx-doc-check ${checked ? 'is-checked' : 'is-required'}`}
                                        title={checked ? 'Approved (verified)' : 'Approve this document'}
                                        disabled={busy || checked}
                                      >
                                        {checked ? <span className="brx-doc-check-mark">✓</span> : <span style={{ color: '#94a3b8', fontSize: '11px' }}>○</span>}
                                      </button>
                                      <div className="brx-doc-meta" style={{ flex: 1 }}>
                                        <div className="brx-doc-name" style={{ fontWeight: '700' }}>{label}</div>
                                        <div className={`brx-doc-state ${checked ? 'is-checked' : 'is-required'}`}>
                                          {checked
                                            ? 'Approved'
                                            : rejected
                                              ? (rejectReasonText ? `Rejected (${rejectReasonText})` : 'Rejected')
                                              : attachedDoc
                                                ? 'Uploaded — not verified'
                                                : 'Pending / Required'}
                                        </div>
                                        {uploadSourceLabel ? (
                                          <div className="brx-doc-sub" title="Upload channel">
                                            Source: {uploadSourceLabel}
                                          </div>
                                        ) : null}
                                        {rejectingDocKey === k ? (
                                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 6 }}>
                                            {DOC_REJECTION_REASON_PRESETS.map((preset) => (
                                              <button
                                                key={preset}
                                                type="button"
                                                className="btn brx-doc-btn"
                                                style={{ backgroundColor: '#fef2f2', color: '#991b1b', borderColor: '#fecaca', padding: '2px 7px', fontSize: '10.5px', fontWeight: 600 }}
                                                onClick={() => rejectDoc(k, preset)}
                                              >
                                                {preset}
                                              </button>
                                            ))}
                                          </div>
                                        ) : null}
                                      </div>
                                       <div className="brx-doc-actions">
                                        {checked ? (
                                          <div style={{ display: 'flex', gap: '4px', alignItems: 'center' }}>
                                            {attachedDoc && (
                                            <button
                                              type="button"
                                              className="btn brx-doc-btn"
                                                style={{ backgroundColor: '#eff6ff', color: '#1d4ed8', borderColor: '#bfdbfe', padding: '4px 8px', fontSize: '11px', fontWeight: '600' }}
                                              onClick={() => void handleViewBodyshopDoc(k)}
                                            >
                                              👁️ View
                                            </button>
                                            )}
                                            <button
                                              type="button"
                                              className="btn brx-doc-btn"
                                              style={{ backgroundColor: '#f1f5f9', color: '#334155', borderColor: '#cbd5e1', padding: '4px 8px', fontSize: '11px', fontWeight: '600' }}
                                              onClick={() => startBodyshopDocUpload(k, attachedDoc ? 'replace' : 'upload')}
                                              disabled={busy}
                                              title="Reupload or replace this document"
                                            >
                                              {busy ? 'Uploading…' : (attachedDoc ? '🔄 Reupload' : '📤 Upload')}
                                            </button>
                                          </div>
                                        ) : attachedDoc ? (
                                          <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', alignItems: 'flex-end' }}>
                                            <div style={{ display: 'flex', gap: '4px', alignItems: 'center' }}>
                                            <button
                                              type="button"
                                              className="btn brx-doc-btn"
                                                style={{ backgroundColor: '#eff6ff', color: '#1d4ed8', borderColor: '#bfdbfe', padding: '3px 8px', fontSize: '11px', fontWeight: '600' }}
                                                onClick={() => void handleViewBodyshopDoc(k)}
                                            >
                                                👁️ View
                                            </button>
                                            <button
                                              type="button"
                                              className="btn brx-doc-btn"
                                                style={{ backgroundColor: '#f1f5f9', color: '#334155', borderColor: '#cbd5e1', padding: '3px 8px', fontSize: '11px', fontWeight: '600' }}
                                              onClick={() => startBodyshopDocUpload(k, 'replace')}
                                              disabled={busy}
                                                title="Reupload or replace this document"
                                            >
                                                {busy ? 'Uploading…' : '🔄 Reupload'}
                                            </button>
                                            </div>
                                            <div style={{ display: 'flex', gap: '4px', alignItems: 'center' }}>
                                            <button
                                              type="button"
                                                className="btn brx-doc-btn"
                                                style={{ backgroundColor: '#ecfdf5', color: '#047857', borderColor: '#a7f3d0', padding: '3px 8px', fontSize: '11px', fontWeight: '600' }}
                                                onClick={() => approveDoc(k)}
                                                title="Approve this document"
                                              disabled={busy}
                                            >
                                                ✓ Approve
                                            </button>
                                            <button
                                              type="button"
                                              className="btn brx-doc-btn"
                                                style={{ backgroundColor: '#fef2f2', color: '#b91c1c', borderColor: '#fecaca', padding: '3px 8px', fontSize: '11px', fontWeight: '600' }}
                                                onClick={() => rejectDoc(k)}
                                                title="Reject this document"
                                                disabled={busy}
                                              >
                                                ✕ Reject
                                            </button>
                                            </div>
                                          </div>
                                        ) : (
                                          <button
                                            type="button"
                                            className="btn btn--primary brx-doc-btn"
                                            onClick={() => startBodyshopDocUpload(k, 'upload')}
                                            disabled={busy}
                                          >
                                            {busy ? 'Uploading…' : '📤 Upload'}
                                          </button>
                                        )}
                                      </div>
                                    </div>
                                  )
                                })}
                              </div>

                              {optionalDocs.length > 0 && (
                                <>
                                  <div className="brx-docs-opt-title">
                                    Optional Documents
                                  </div>
                                  <div className="brx-docs-grid">
                                    {optionalDocs.map(({ k, label, optionalHint }) => {
                                      const attachedDoc = bodyshopDocsByKey[k]
                                      const checked = advisorVerifiedDoc(selected, k)
                                      const busy = uploadingDocKey === k
                                      return (
                                        <div key={k} className={`brx-doc-item ${checked ? 'is-checked' : 'is-optional'}`}>
                                          <button onClick={() => patch(k, !checked)} className={`brx-doc-check ${checked ? 'is-checked' : 'is-optional'}`}>
                                            {checked && <span className="brx-doc-check-mark">✓</span>}
                                          </button>
                                          <div className="brx-doc-meta">
                                            <div className="brx-doc-name is-optional">{label}</div>
                                            <div className="brx-doc-sub">{optionalHint || 'Optional'}</div>
                                          </div>
                                          <div className="brx-doc-actions" style={{ display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' }}>
                                            {attachedDoc ? (
                                              <>
                                                <button
                                                  type="button"
                                                  className="btn brx-doc-btn"
                                                  style={{ backgroundColor: '#eff6ff', color: '#1d4ed8', borderColor: '#bfdbfe' }}
                                                  onClick={() => void handleViewBodyshopDoc(k)}
                                                >
                                                  👁️ View
                                                </button>
                                                <button
                                                  type="button"
                                                  className="btn brx-doc-btn"
                                                  style={{ backgroundColor: '#f1f5f9', color: '#334155', borderColor: '#cbd5e1' }}
                                                  onClick={() => startBodyshopDocUpload(k, 'replace')}
                                                  disabled={busy}
                                                  title="Reupload or replace this document"
                                                >
                                                  {busy ? 'Uploading…' : '🔄 Reupload'}
                                                </button>
                                              </>
                                            ) : (
                                              <button
                                                type="button"
                                                className="btn btn--primary brx-doc-btn"
                                                onClick={() => startBodyshopDocUpload(k, 'upload')}
                                                disabled={busy}
                                              >
                                                {busy ? 'Uploading…' : '📤 Upload'}
                                              </button>
                                            )}
                                          </div>
                                        </div>
                                      )
                                    })}
                                  </div>
                                </>
                              )}
                            </>
                          )}

                          {Object.keys(editPatch).length > 0 && (
                            <button className="btn btn--primary brx-docs-save" onClick={() => void handleSavePatch()} disabled={saving}>
                              {saving ? 'Saving…' : 'Save Documents'}
                            </button>
                          )}
                        </div>
                      )
                    })()}

                    {saActiveCard === 'estimate' && (
                      <div className="brx-sa-panel is-estimate">
                        <div className="brx-sa-panel-title is-estimate">
                          Estimation Stage
                        </div>
                        {(() => {
                          const estimateDoc = bodyshopDocsByKey.doc_estimate
                          const estimateAmount = Number(selected.estimated_amount ?? 0)
                          const isEstimateLocked = workflowStage < 6
                          const canSaveEstimate = !isEstimateLocked && estimateAmount > 0 && Boolean(estimateDoc)
                          const estimateDocBusy = uploadingDocKey === 'doc_estimate'

                          return (
                        <div className="brx-estimate-grid">
                          <label className="brx-docs-field">
                            <span className="brx-docs-label">Estimate Amount (required)</span>
                            <input
                              className="inp"
                              type="number"
                              min={0}
                              value={selected.estimated_amount ?? ''}
                              onChange={(e) => patch('estimated_amount', e.target.value ? Number(e.target.value) : null)}
                              placeholder="Enter estimate amount"
                              disabled={isEstimateLocked}
                            />
                          </label>
                          <div className="brx-estimate-upload-box">
                            <div className="brx-docs-label brx-estimate-upload-label">
                              Estimate Upload (required)
                            </div>
                            {!estimateDoc ? (
                              <button
                                type="button"
                                className="btn btn--primary brx-estimate-upload-btn"
                                onClick={() => startBodyshopDocUpload('doc_estimate', 'upload')}
                                disabled={estimateDocBusy || isEstimateLocked}
                              >
                                {estimateDocBusy ? 'Uploading...' : 'Upload Estimate'}
                              </button>
                            ) : (
                              <div className="brx-estimate-upload-actions" style={{ display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' }}>
                                <button type="button" className="btn btn--ghost" onClick={() => void handleViewBodyshopDoc('doc_estimate')}>
                                  View
                                </button>
                                <button
                                  type="button"
                                  className="btn btn--primary"
                                  onClick={() => startBodyshopDocUpload('doc_estimate', 'replace')}
                                  disabled={estimateDocBusy || isEstimateLocked}
                                >
                                  {estimateDocBusy ? 'Uploading...' : 'Replace'}
                                </button>
                                <span className="brx-estimate-upload-ok">Uploaded</span>
                              </div>
                            )}
                          </div>
                          <div className="brx-grid-full">
                            <button
                              type="button"
                              className="btn btn--primary brx-estimate-save"
                              onClick={() => void handleSaveEstimateStage()}
                              disabled={saving || !canSaveEstimate}
                              title={
                                isEstimateLocked
                                  ? 'Complete Documentation stage first'
                                  : !canSaveEstimate
                                    ? 'Estimate Amount and Estimate Upload are required'
                                    : undefined
                              }
                            >
                              {saving ? 'Saving…' : workflowStage === 6 ? 'Save Estimate & Complete Stage 6' : 'Update Estimate'}
                            </button>
                          </div>
                        </div>
                          )
                        })()}
                      </div>
                    )}

                    {saActiveCard === 'claim_intimation' && (
                      <div className="brx-sa-panel is-claim">
                        <div className="brx-sa-panel-title is-claim">
                          Claim Intimation Stage
                        </div>
                        <div className="brx-claim-grid">
                          {(() => {
                            const estimationApproved = Boolean(String(selected.estimation_approved_by ?? '').trim())
                            const claimNoDraft = String(selected.claim_intimation_no ?? '').trim()
                            const isClaimInputLocked = workflowStage < 7
                            const isClaimSaveLocked = !estimationApproved || workflowStage < 7
                            return (
                              <>
                          <label className="brx-docs-field">
                            <span className="brx-docs-label">Claim Intimation No (required)</span>
                            <input
                              className="inp"
                              value={selected.claim_intimation_no ?? ''}
                              onChange={(e) => patch('claim_intimation_no', e.target.value)}
                              placeholder="Enter claim intimation no"
                              disabled={isClaimInputLocked}
                            />
                          </label>
                          {workflowStage === 7 && !estimationApproved ? (
                            <p className="brx-survey-approval-sub" style={{ margin: '0 0 8px', color: '#b45309' }}>
                              You can enter the claim number now. Save unlocks after EDP approves the estimate on the <strong>Approval</strong> tab (Stage 7).
                            </p>
                          ) : null}
                          <button
                            type="button"
                            className="btn btn--primary brx-claim-save"
                            onClick={() => void handleSaveClaimIntimationStage()}
                            disabled={saving || isClaimSaveLocked || !claimNoDraft}
                            title={
                              isClaimInputLocked
                                ? 'Complete the Estimate stage first'
                                : isClaimSaveLocked
                                  ? 'Waiting for estimation approval on the Approval tab'
                                  : !claimNoDraft
                                    ? 'Claim Intimation No is required'
                                    : undefined
                            }
                          >
                            {saving ? 'Saving…' : workflowStage <= 8 ? 'Save Claim Intimation & Complete Stage 8' : 'Update Claim Intimation'}
                          </button>
                              </>
                            )
                          })()}
                        </div>
                      </div>
                    )}

                    <input
                      ref={bodyshopDocInputRef}
                      type="file"
                      accept="image/*,application/pdf"
                      className="hidden"
                      onChange={(event) => {
                        void handleBodyshopDocFilePicked(event.target.files)
                        event.target.value = ''
                      }}
                    />
                  </div>
                )
              })()}

              {/* ── Approval ── */}
              {detailTab === 'approval' && (() => {
                const workflowStage = getWorkflowStageForCard(selected)
                const isApprovedStageDone = workflowStage > 7
                const estimateDoc = bodyshopDocsByKey.doc_estimate
                const hasEstimateAmount = Number(selected.estimated_amount ?? 0) > 0

                return (
                  <div className="brx-approval-wrap">
                    <button
                      type="button"
                      onClick={() => setApprovalActiveCard((prev) => prev === 'estimation_approval' ? null : 'estimation_approval')}
                      className={`brx-approval-card ${approvalActiveCard === 'estimation_approval' ? 'is-active' : ''}`}
                    >
                      <div className="brx-approval-card-title">
                        Estimation Approval
                      </div>
                      <div className={`brx-approval-pill ${isApprovedStageDone ? 'is-done' : 'is-pending'}`}>
                        <span className="brx-approval-pill-b">
                          {isApprovedStageDone ? '✓' : 'APV'}
                        </span>
                        <span className="brx-approval-pill-l">
                          {isApprovedStageDone ? 'Done' : 'Pending'}
                        </span>
                      </div>
                    </button>

                    {approvalActiveCard === 'estimation_approval' && (
                      <div className="brx-approval-panel">
                        <div className="brx-approval-grid">
                          <div className="brx-approval-box">
                            <div className="brx-approval-k">Estimate Amount</div>
                            <div className="brx-approval-v">
                              {hasEstimateAmount ? inr(selected.estimated_amount ?? null) : 'Not entered'}
                            </div>
                          </div>
                          <div className="brx-approval-box brx-approval-box--row">
                            <div>
                              <div className="brx-approval-k">Estimate Document</div>
                              <div className="brx-approval-v">
                                {estimateDoc ? 'Uploaded' : 'Not uploaded'}
                              </div>
                            </div>
                            <button
                              type="button"
                              className="btn brx-approval-view-btn"
                              onClick={() => void handleViewBodyshopDoc('doc_estimate')}
                              disabled={!estimateDoc}
                            >
                              View Estimate
                            </button>
                          </div>
                        </div>
                        <button
                          type="button"
                          className="btn btn--primary brx-approval-save"
                          onClick={() => void handleApproveEstimationStage()}
                          disabled={saving || workflowStage < 7 || isApprovedStageDone}
                          title={workflowStage < 7 ? 'Move to Estimation Approval stage first' : undefined}
                        >
                          {saving ? 'Saving…' : 'Approved'}
                        </button>
                      </div>
                    )}
                  </div>
                )
              })()}

              {/* ── Survey ── */}
              {detailTab === 'survey' && (() => {
                const surveyStatus = String(selected.survey_status ?? '').trim().toLowerCase()
                const isSurveyHold = surveyStatus === 'hold'
                const isSurveyApproved = surveyStatus === 'approved'
                const surveyApprovalDoc = bodyshopDocsByKey.doc_survey_approval
                const surveyApprovalDocBusy = uploadingDocKey === 'doc_survey_approval'
                const surveyApprovalFeedback = docUploadFeedbackByKey.doc_survey_approval
                const hasClaimNo = Boolean(String(selected.claim_intimation_no ?? '').trim())
                const hasSurveyDate = Boolean(String(selected.survey_date ?? '').trim())
                const hasSurveyorName = Boolean(String(selected.surveyor_name ?? '').trim())
                const canSaveSurveyRequiredFields = hasClaimNo && hasSurveyDate && hasSurveyorName
                const customerSurveyStatusRaw = String(selected.customer_survey_approval_status ?? '').trim().toLowerCase()
                const customerSurveyStatus = surveyApprovalDoc
                  ? (customerSurveyStatusRaw || 'pending')
                  : customerSurveyStatusRaw
                const customerRejectRemark = String(selected.customer_survey_rejection_reason ?? '').trim()
                const customerDecidedAt = String(selected.customer_survey_decided_at ?? '').trim()
                const customerStatusPill =
                  customerSurveyStatus === 'approved'
                    ? { label: 'Approved by customer', tone: 'is-approved' as const }
                    : customerSurveyStatus === 'rejected'
                      ? { label: 'Rejected by customer', tone: 'is-rejected' as const }
                      : customerSurveyStatus === 'pending'
                        ? { label: 'Pending in customer app', tone: 'is-pending' as const }
                  : null

                return (
                  <div className="brx-survey-wrap">
                    <div className="brx-panel">
                      <div className="brx-panel-h">Survey & Parts</div>
                      <div className="brx-survey-grid">
                    <label className="brx-survey-field">
                      <span className="brx-survey-label">Claim Intimation No.</span>
                      <input
                        className="inp"
                        value={selected.claim_intimation_no ?? ''}
                        onChange={(e) => patch('claim_intimation_no', e.target.value)}
                      />
                    </label>
                    <label className="brx-survey-field">
                      <span className="brx-survey-label">Survey Date</span>
                      <input
                        className="inp"
                        type="date"
                        value={selected.survey_date ?? ''}
                        onChange={(e) => patch('survey_date', e.target.value || null)}
                      />
                    </label>
                    <label className="brx-survey-field">
                      <span className="brx-survey-label">Surveyor Name</span>
                      <input
                        className="inp"
                        list="bodyshop-surveyor-options"
                        value={String(selected.surveyor_name ?? '')}
                        onChange={(e) => handleSurveyorNameInputChange(e.target.value)}
                        placeholder="Type to search surveyor"
                      />
                      <datalist id="bodyshop-surveyor-options">
                        {bodyshopSurveyors.map((surveyor) => (
                          <option
                            key={surveyor.id}
                            value={surveyor.surveyor_name}
                            label={surveyor.surveyor_contact_number}
                          />
                        ))}
                      </datalist>
                    </label>
                    <label className="brx-survey-field">
                      <span className="brx-survey-label">Surveyor Contact</span>
                      <input
                        className="inp"
                        value={selected.surveyor_contact ?? ''}
                        onChange={(e) => patch('surveyor_contact', e.target.value)}
                      />
                    </label>
                    <label className="brx-survey-field">
                      <span className="brx-survey-label">Survey Status</span>
                      <select
                        className="sel"
                        value={isSurveyHold || isSurveyApproved ? surveyStatus : ''}
                        onChange={(e) => patch('survey_status', e.target.value)}
                      >
                        <option value="">Select Survey Status</option>
                        <option value="hold">Hold</option>
                        <option value="approved">Approved</option>
                      </select>
                    </label>

                    {isSurveyHold && (
                      <label className="brx-survey-field brx-grid-full">
                        <span className="brx-survey-label">Hold Remark</span>
                        <input
                          className="inp"
                          value={selected.survey_hold_reason ?? ''}
                          onChange={(e) => patch('survey_hold_reason', e.target.value)}
                          placeholder="Enter hold remark"
                        />
                      </label>
                    )}

                    {isSurveyApproved && (
                      <div className="brx-grid-full">
                        <div className="brx-approval-panel">
                          <div className="brx-approval-grid" style={{ gridTemplateColumns: '1fr' }}>
                            <div className="brx-approval-box brx-approval-box--row">
                          <div>
                                <div className="brx-approval-k">Survey approval document</div>
                                <div className="brx-approval-v">
                                  {surveyApprovalDoc
                                    ? (surveyApprovalDoc.file_name || 'Uploaded')
                                    : 'Upload insurer / surveyor approval (photo or PDF)'}
                            </div>
                            {bodyshopDocsLoadError && (
                              <div className="brx-survey-feedback is-error">
                                Cannot read uploaded document metadata: {bodyshopDocsLoadError}
                              </div>
                            )}
                            {surveyApprovalFeedback?.text && (
                              <div className={`brx-survey-feedback ${surveyApprovalFeedback.tone === 'error' ? 'is-error' : surveyApprovalFeedback.tone === 'ok' ? 'is-ok' : 'is-info'}`}>
                                {surveyApprovalFeedback.text}
                              </div>
                            )}
                          </div>
                          {!surveyApprovalDoc ? (
                            <button
                              type="button"
                                  className="btn btn--primary brx-approval-view-btn"
                              disabled={surveyApprovalDocBusy}
                              onClick={() => startBodyshopDocUpload('doc_survey_approval', 'upload')}
                            >
                                  {surveyApprovalDocBusy ? 'Uploading…' : 'Upload document'}
                            </button>
                          ) : (
                                <div className="brx-survey-actions" style={{ display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' }}>
                                  <button
                                    type="button"
                                    className="btn btn--ghost brx-approval-view-btn"
                                    onClick={() => void handleViewBodyshopDoc('doc_survey_approval')}
                                  >
                                View
                              </button>
                              <button
                                type="button"
                                    className="btn brx-approval-view-btn"
                                disabled={surveyApprovalDocBusy}
                                onClick={() => startBodyshopDocUpload('doc_survey_approval', 'replace')}
                              >
                                {surveyApprovalDocBusy ? 'Uploading…' : 'Replace'}
                              </button>
                            </div>
                          )}
                        </div>
                          </div>
                          {!surveyApprovalDoc && (
                            <p className="brx-survey-approval-sub" style={{ margin: 0 }}>
                              After upload, the customer approves or rejects this document in the customer app.
                            </p>
                          )}

                          {surveyApprovalDoc ? (
                            <div
                              className="brx-approval-box brx-approval-box--row"
                              style={{ marginTop: 10, gridColumn: '1 / -1', alignItems: 'flex-start' }}
                            >
                              <div style={{ flex: 1 }}>
                                <div className="brx-approval-k">Customer app status</div>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginTop: 4 }}>
                                  {customerStatusPill ? (
                                    <span className={`brx-survey-approval-status ${customerStatusPill.tone}`}>
                                      {customerStatusPill.label}
                                    </span>
                                  ) : (
                                    <span className="brx-survey-approval-status is-pending">Not sent yet</span>
                                  )}
                                  {customerDecidedAt ? (
                                    <span className="brx-survey-approval-sub" style={{ margin: 0 }}>
                                      {fmt(customerDecidedAt)}
                                    </span>
                                  ) : null}
                                </div>
                                {customerSurveyStatus === 'rejected' && customerRejectRemark ? (
                                  <div className="brx-survey-feedback is-error" style={{ marginTop: 8 }}>
                                    <strong>Customer remark:</strong> {customerRejectRemark}
                                  </div>
                                ) : null}
                                {customerSurveyStatus === 'pending' ? (
                                  <p className="brx-survey-approval-sub" style={{ margin: '8px 0 0' }}>
                                    Customer must approve in the mobile app. Floor assignment unlocks on the Floor tab after approval.
                                  </p>
                                ) : null}
                                {customerSurveyStatus === 'approved' ? (
                                  <p className="brx-survey-approval-sub" style={{ margin: '8px 0 0', color: '#047857' }}>
                                    {isBodyshopSurveyManagerVerified(selected)
                                      ? 'Manager verified — assign Floor 2 or Floor 3 on the Floor tab.'
                                      : 'Admin / bodyshop manager must verify on the Verify tab before floor assignment.'}
                                  </p>
                                ) : null}
                                {customerSurveyStatus === 'rejected' ? (
                                  <p className="brx-survey-approval-sub" style={{ margin: '8px 0 0' }}>
                                    Upload a corrected document (Replace) or resend the same file for customer review.
                                  </p>
                                ) : null}
                              </div>
                              <div className="brx-survey-actions" style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'stretch' }}>
                            <button
                              type="button"
                                  className="btn btn--ghost btn--xs"
                                  onClick={() => void refreshSelectedSurveyCustomerStatus({ silent: false })}
                            >
                                  Refresh status
                            </button>
                                {customerSurveyStatus === 'rejected' ? (
                            <button
                              type="button"
                                    className="btn btn--primary btn--xs"
                                    disabled={saving}
                                    onClick={() => void handleResendSurveyApprovalToCustomer()}
                                  >
                                    {saving ? 'Sending…' : 'Resend to customer app'}
                            </button>
                                ) : null}
                          </div>
                            </div>
                          ) : null}
                        </div>
                      </div>
                    )}
                      </div>
                    </div>

                    {isSurveyApproved && surveyApprovalDoc && (
                      <div className="brx-survey-parts brx-grid-full">
                        <div className="brx-survey-parts-head">
                          <div>
                            <div className="brx-survey-parts-title">Initial Approved Parts</div>
                            <div className="brx-survey-parts-sub">
                              {selectedApprovedParts.finalized
                                ? `${selectedApprovedParts.parts.length} part(s) finalized`
                                : 'Capture parts that are definitely needed'}
                            </div>
                          </div>
                          {!selectedApprovedParts.finalized && !editingApprovedParts && (
                            <button
                              type="button"
                              className="btn btn--primary btn--sm"
                              onClick={() => handleStartEditingApprovedParts()}
                            >
                              Add Parts
                            </button>
                          )}
                        </div>

                        {editingApprovedParts ? (
                          <div className="brx-survey-parts-list">
                            {tempApprovedParts.map((part, idx) => (
                              <div key={idx} className="brx-survey-part-card is-editing">
                                <div className="brx-survey-part-head">
                                  <div className="brx-survey-part-n">Part {idx + 1}</div>
                                  {tempApprovedParts.length > 1 && (
                                    <button
                                      type="button"
                                      className="btn btn--ghost btn--xs"
                                      onClick={() => handleRemoveApprovedPart(idx)}
                                    >
                                      Remove
                                    </button>
                                  )}
                                </div>
                                <input
                                  type="text"
                                  placeholder="Part No"
                                  value={part.part_no}
                                  onChange={(e) => handleUpdateApprovedPart(idx, 'part_no', e.target.value)}
                                  className="inp brx-survey-part-inp"
                                />
                                <input
                                  type="text"
                                  className="inp brx-survey-part-inp"
                                  placeholder="Part Description"
                                  value={part.part_description}
                                  onChange={(e) => handleUpdateApprovedPart(idx, 'part_description', e.target.value)}
                                />
                              </div>
                            ))}
                            <div className="brx-survey-actions">
                              <button
                                type="button"
                                className="btn btn--primary"
                                onClick={() => handleAddApprovedPart()}
                              >
                                + Add Part
                              </button>
                              <button
                                type="button"
                                className="btn"
                                onClick={() => handleCancelEditingApprovedParts()}
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                className="btn btn--primary"
                                disabled={savingApprovedParts}
                                onClick={() => void handleSaveApprovedParts()}
                              >
                                {savingApprovedParts ? 'Saving…' : 'Submit'}
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div className="brx-survey-parts-list is-view">
                            {selectedApprovedParts.parts.length > 0 ? (
                              <>
                                {selectedApprovedParts.parts.map((part, idx) => (
                                  <div key={idx} className="brx-survey-part-card">
                                    <div>
                                      <div className="brx-survey-part-k">Part No</div>
                                      <div className="brx-survey-part-v">{part.part_no || '—'}</div>
                                    </div>
                                    <div>
                                      <div className="brx-survey-part-k">Part Description</div>
                                      <div className="brx-survey-part-v">{part.part_description || '—'}</div>
                                    </div>
                                  </div>
                                ))}
                                {selectedApprovedParts.finalizedAt && (
                                  <div className="brx-survey-finalized">
                                    Finalized at {fmt(selectedApprovedParts.finalizedAt)} by {selectedApprovedParts.finalizedBy || 'unknown'}
                                  </div>
                                )}
                              </>
                            ) : (
                              <div className="brx-survey-empty">No approved parts added yet</div>
                            )}
                          </div>
                        )}
                      </div>
                    )}

                    {additionalApprovalRequested && (
                      <div className="brx-survey-approval-req brx-grid-full">
                        <div className="brx-survey-approval-req-head">
                          <div>
                            <div className="brx-survey-approval-req-title">Additional Approval Requested</div>
                            <div className="brx-survey-approval-req-sub">
                              Status: {selectedAdditionalApproval.status === 'approved'
                                ? 'All Approved'
                                : selectedAdditionalApproval.status === 'rejected'
                                  ? 'All Rejected'
                                  : selectedAdditionalApproval.status === 'mixed'
                                    ? 'Completed (Mixed)'
                                    : 'Pending'}
                              {' · '}
                              {selectedAdditionalApproval.partStates.length} Parts Requested
                              {' · '}
                              {selectedAdditionalApproval.approvedCount} Approved / {selectedAdditionalApproval.rejectedCount} Rejected / {selectedAdditionalApproval.pendingCount} Pending
                            </div>
                          </div>
                        </div>

                        <div className="brx-survey-approval-req-list">
                          {(selectedAdditionalApproval.partStates.length > 0
                            ? selectedAdditionalApproval.partStates
                            : [{
                                partIndex: 0,
                                part_no: selectedAdditionalApproval.requestPartNo,
                                part_description: selectedAdditionalApproval.requestPartDescription,
                                reason: selectedAdditionalApproval.requestReason,
                                part_image_bucket: selectedAdditionalApproval.requestImageBucket,
                                part_image_path: selectedAdditionalApproval.requestImagePath,
                                part_image_file_name: selectedAdditionalApproval.requestImageFileName,
                                status: 'pending' as AdditionalApprovalDecisionStatus,
                                decidedAt: null,
                                decidedBy: null,
                                approvalPhotoBucket: selectedAdditionalApproval.approvalPhotoBucket,
                                approvalPhotoPath: selectedAdditionalApproval.approvalPhotoPath,
                                approvalPhotoFileName: selectedAdditionalApproval.approvalPhotoFileName,
                              }]).map((part, idx) => (
                            <div key={`${part.part_image_path || 'part'}-${idx}`} className="brx-survey-approval-part">
                              <div className="brx-survey-approval-part-top">
                                <div className="brx-survey-approval-part-n">Part {idx + 1}</div>
                                <div className="brx-survey-approval-part-tools">
                                  <span className={`brx-survey-approval-status ${part.status === 'approved' ? 'is-approved' : part.status === 'rejected' ? 'is-rejected' : 'is-pending'}`}>
                                    {part.status === 'approved' ? 'Approved' : part.status === 'rejected' ? 'Rejected' : 'Pending'}
                                  </span>
                                  {part.part_image_path && (
                                    <button
                                      type="button"
                                      className="btn btn--ghost btn--xs"
                                      onClick={() => void openAdditionalApprovalImage(part.part_image_path, part.part_image_bucket)}
                                    >
                                      View Part Image
                                    </button>
                                  )}
                                  {part.approvalPhotoPath && (
                                    <button
                                      type="button"
                                      className="btn btn--ghost btn--xs"
                                      onClick={() => void openAdditionalApprovalImage(part.approvalPhotoPath, part.approvalPhotoBucket)}
                                    >
                                      View Approval Photo
                                    </button>
                                  )}
                                </div>
                              </div>
                              <div>
                                <div className="brx-survey-approval-k">Part No</div>
                                <div className="brx-survey-approval-v brx-survey-approval-v--strong">{part.part_no || '—'}</div>
                              </div>
                              <div>
                                <div className="brx-survey-approval-k">Part Description</div>
                                <div className="brx-survey-approval-v brx-survey-approval-v--strong">{part.part_description || '—'}</div>
                              </div>
                              <div className="brx-grid-full">
                                <div className="brx-survey-approval-k">Reason</div>
                                <div className="brx-survey-approval-v">{part.reason || '—'}</div>
                              </div>
                              <div className="brx-survey-approval-actions-wrap brx-grid-full">
                                <div className="brx-survey-approval-note">Approval photo is mandatory before approving this part.</div>
                                <div className="brx-survey-actions">
                                  <button
                                    type="button"
                                    className="btn btn--xs"
                                    disabled={uploadingAdditionalApprovalPhoto}
                                    onClick={() => {
                                      setAdditionalApprovalPhotoPartIndex(idx)
                                      additionalApprovalPhotoInputRef.current?.click()
                                    }}
                                  >
                                    {uploadingAdditionalApprovalPhoto && additionalApprovalPhotoPartIndex === idx
                                      ? 'Uploading…'
                                      : part.approvalPhotoPath
                                        ? 'Replace Approval Photo'
                                        : 'Upload Approval Photo'}
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn--primary btn--xs"
                                    disabled={saving || part.status !== 'pending'}
                                    onClick={() => void handleAdditionalApprovalDecision(idx, 'approved')}
                                  >
                                    Approve
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn--xs"
                                    disabled={saving || part.status !== 'pending'}
                                    onClick={() => void handleAdditionalApprovalDecision(idx, 'rejected')}
                                  >
                                    Reject
                                  </button>
                                </div>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {Object.keys(editPatch).length > 0 && (
                      <div className="brx-grid-full">
                        <button
                          className="btn btn--primary"
                          onClick={() => void handleSaveSurveyInfo()}
                          disabled={saving || !canSaveSurveyRequiredFields}
                          title={!canSaveSurveyRequiredFields ? 'Claim Intimation No., Survey Date, and Surveyor Name are required' : undefined}
                        >
                          {saving ? 'Saving…' : 'Save Survey'}
                        </button>
                      </div>
                    )}

                    <input
                      ref={bodyshopDocInputRef}
                      type="file"
                      accept="image/*,application/pdf"
                      className="hidden"
                      onChange={(event) => {
                        void handleBodyshopDocFilePicked(event.target.files)
                        event.target.value = ''
                      }}
                    />
                    <input
                      ref={additionalApprovalPhotoInputRef}
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={(event) => {
                        const partIndex = additionalApprovalPhotoPartIndex
                        if (partIndex == null) {
                          toast_('Select a part before uploading approval photo', false)
                        } else {
                          void handleAdditionalApprovalPhotoPicked(event.target.files, partIndex)
                        }
                        event.target.value = ''
                      }}
                    />
                  </div>
                )
              })()}

              {/* ── Manager Verify (Survey → Floor gate) ── */}
              {detailTab === 'verify' && selected && (() => {
                const hasSurveyDocUploaded = Boolean(getAttachedBodyshopDoc('doc_survey_approval', bodyshopDocsByKey))
                const checklist = surveyManagerVerifyChecklist(selected, {
                  hasSurveyApprovalDoc: hasSurveyDocUploaded,
                })
                const verified = isBodyshopSurveyManagerVerified(selected)
                const verifyStatus = String(selected.bodyshop_survey_manager_verify_status ?? '').trim().toLowerCase()
                const pending = isBodyshopSurveyManagerVerifyPending(selected)
                const ct = String(selected.customer_type ?? '').trim().toLowerCase()
                const noDocsRequired = ct === 'cash' || ct === 'foc'
                const customerTypeLabel = CT_LABELS[ct] ?? (ct || '—')
                const customerSurveyRaw = String(selected.customer_survey_approval_status ?? '').trim().toLowerCase()
                const customerSurveyLabel =
                  customerSurveyRaw === 'approved'
                    ? 'Approved in customer app'
                    : customerSurveyRaw === 'rejected'
                      ? 'Rejected in customer app'
                      : customerSurveyRaw === 'pending'
                        ? 'Pending in customer app'
                        : 'Not sent / no status'
                const surveyStatusLabel = String(selected.survey_status ?? '').trim() || '—'
                const docRowsForVerify = buildVerifyDocumentRows(selected, bodyshopDocsByKey)
                const verifyCheckItems = surveyManagerVerifyCheckItems(selected, { hasSurveyApprovalDoc: hasSurveyDocUploaded })

                return (
                  <div className="brx-survey-wrap">
                    <div className="brx-panel" style={{ marginBottom: 14 }}>
                      <div className="brx-panel-h">Verify overview</div>
                      <p className="brx-survey-approval-sub" style={{ margin: '0 0 12px' }}>
                        Review customer / advisor uploads and survey pipeline details before releasing this vehicle to the floor.
                      </p>
                      <div className="brx-overview-kv" style={{ marginBottom: 0 }}>
                        {[
                          ['Job card', selected.job_card_no || '—'],
                          ['Reg / customer', `${selected.reg_number ?? '—'} · ${selected.customer_name ?? '—'}`],
                          ['Customer type', customerTypeLabel],
                          ['Branch / SA', `${selected.branch ?? '—'} · ${selected.sa_name ?? '—'}`],
                          ['Insurance', `${selected.insurance_company ?? '—'} · ${selected.insurance_policy_no ?? '—'}`],
                          ['Estimate', inr(selected.estimated_amount)],
                          ['Estimation approved by', selected.estimation_approved_by ?? '—'],
                          ['Claim intimation', selected.claim_intimation_no ?? '—'],
                          ['Survey', `${selected.survey_date ?? '—'} · ${surveyStatusLabel}${selected.survey_hold_reason ? ` (${selected.survey_hold_reason})` : ''}`],
                          ['Surveyor', `${selected.surveyor_name ?? '—'} · ${selected.surveyor_contact ?? '—'}`],
                          ['Customer survey doc', customerSurveyLabel],
                          ['Approved parts', selectedApprovedParts.finalized
                            ? `${selectedApprovedParts.parts.length} part(s) finalized`
                            : selectedApprovedParts.parts.length > 0
                              ? `${selectedApprovedParts.parts.length} part(s) draft`
                              : 'None recorded'],
                        ].map(([k, v]) => (
                          <div key={k} className="brx-overview-kv-item">
                            <div className="brx-overview-k">{k}</div>
                            <div className="brx-overview-v">{v}</div>
                          </div>
                        ))}
                      </div>
                      {customerSurveyRaw === 'rejected' && String(selected.customer_survey_rejection_reason ?? '').trim() ? (
                        <div className="brx-survey-feedback is-error" style={{ marginTop: 10 }}>
                          <strong>Customer remark:</strong> {selected.customer_survey_rejection_reason}
                        </div>
                      ) : null}
                    </div>

                    <div className="brx-panel" style={{ marginBottom: 14 }}>
                      <div className="brx-panel-h">Documents (customer app vs workshop)</div>
                      {bodyshopDocsLoadError ? (
                        <div className="brx-survey-feedback is-error" style={{ marginBottom: 10 }}>
                          Cannot load document list: {bodyshopDocsLoadError}
                        </div>
                      ) : null}
                      {noDocsRequired ? (
                        <p className="brx-survey-approval-sub" style={{ margin: 0 }}>
                          {ct === 'cash' ? 'Cash' : 'FOC'} customer — KYC documents not required. Pipeline files (estimate, survey approval) still listed below.
                        </p>
                      ) : null}
                      <div className="tbl-wrap scroll" style={{ marginTop: 10 }}>
                        <table className="tbl">
                          <thead>
                            <tr>
                              <th>Document</th>
                              <th>Status</th>
                              <th>Uploaded by</th>
                              <th>When</th>
                              <th />
                            </tr>
                          </thead>
                          <tbody>
                            {docRowsForVerify.map(({ key, label, tag, attached }) => {
                              const attachedDoc = attached ?? getAttachedBodyshopDoc(key, bodyshopDocsByKey)
                              const status = bodyshopDocOverviewStatus(selected, key, attachedDoc)
                              const source = formatBodyshopDocumentUploadSource(attachedDoc)
                              const toneColor = status.tone === 'ok'
                                ? '#166534'
                                : status.tone === 'warn'
                                  ? '#92400e'
                                  : status.tone === 'err'
                                    ? '#b91c1c'
                                    : '#64748b'
                              const previewOpen = expandedVerifyPreviewKey === key
                              const preview = verifyDocPreviewByKey[key]
                              return (
                                <Fragment key={key}>
                                  <tr>
                                    <td>
                                      <div style={{ fontWeight: 600 }}>{label}</div>
                                      {tag ? (
                                        <div className="brx-survey-approval-sub" style={{ margin: 0, fontSize: 11 }}>{tag}</div>
                                      ) : null}
                                    </td>
                                    <td style={{ color: toneColor, fontWeight: 600, fontSize: 12 }}>{status.label}</td>
                                    <td style={{ fontSize: 12 }}>{source ?? '—'}</td>
                                    <td style={{ fontSize: 12 }}>{attachedDoc?.uploaded_at ? fmt(attachedDoc.uploaded_at) : '—'}</td>
                                    <td>
                                      {attachedDoc ? (
                                        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                                          <button
                                            type="button"
                                            className="btn btn--ghost btn--xs"
                                            onClick={() => void handleViewBodyshopDoc(key)}
                                          >
                                            View
                                          </button>
                                          <button
                                            type="button"
                                            className={`btn btn--xs ${previewOpen ? 'btn--primary' : ''}`}
                                            onClick={() => void toggleVerifyDocPreview(key)}
                                          >
                                            {previewOpen ? 'Hide' : 'Preview'}
                                          </button>
                                        </div>
                                      ) : null}
                                    </td>
                                  </tr>
                                  {previewOpen ? (
                                    <tr>
                                      <td colSpan={5} style={{ background: '#f8fafc', padding: '8px 10px' }}>
                                        {preview?.loading ? (
                                          <span className="brx-survey-approval-sub" style={{ margin: 0 }}>Loading preview…</span>
                                        ) : preview?.error ? (
                                          <span className="brx-survey-feedback is-error" style={{ margin: 0, display: 'inline-block', fontSize: 12 }}>
                                            {preview.error}
                                          </span>
                                        ) : preview?.embedUrl ? (
                                          preview.isPdf ? (
                                            <iframe
                                              title={preview.fileName}
                                              src={preview.embedUrl}
                                              style={{
                                                width: 'min(100%, 320px)',
                                                height: 160,
                                                border: '1px solid #cbd5e1',
                                                borderRadius: 6,
                                                background: '#fff',
                                              }}
                                            />
                                          ) : (
                                            <img
                                              src={preview.embedUrl}
                                              alt={preview.fileName}
                                              style={{
                                                maxWidth: 220,
                                                maxHeight: 140,
                                                objectFit: 'contain',
                                                border: '1px solid #cbd5e1',
                                                borderRadius: 6,
                                                background: '#fff',
                                              }}
                                            />
                                          )
                                        ) : null}
                                      </td>
                                    </tr>
                                  ) : null}
                                </Fragment>
                              )
                            })}
                          </tbody>
                        </table>
                      </div>
                      <p className="brx-survey-approval-sub" style={{ margin: '10px 0 0' }}>
                        <strong>Customer app</strong> uploads show as “Customer app · phone”. <strong>Workshop</strong> uploads show advisor email or workshop upload.
                      </p>
                    </div>

                    {selectedApprovedParts.parts.length > 0 ? (
                      <div className="brx-panel" style={{ marginBottom: 14 }}>
                        <div className="brx-panel-h">Initial approved parts</div>
                        <div className="tbl-wrap scroll">
                          <table className="tbl">
                            <thead>
                              <tr>
                                <th>#</th>
                                <th>Part no.</th>
                                <th>Description</th>
                              </tr>
                            </thead>
                            <tbody>
                              {selectedApprovedParts.parts.map((part, idx) => (
                                <tr key={`${part.part_no}-${idx}`}>
                                  <td>{idx + 1}</td>
                                  <td>{part.part_no || '—'}</td>
                                  <td>{part.part_description || '—'}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                        {selectedApprovedParts.finalizedAt ? (
                          <p className="brx-survey-approval-sub" style={{ marginTop: 8 }}>
                            Finalized {fmt(selectedApprovedParts.finalizedAt)}
                            {selectedApprovedParts.finalizedBy ? ` · ${selectedApprovedParts.finalizedBy}` : ''}
                          </p>
                        ) : null}
                      </div>
                    ) : null}

                    <div className="brx-panel brx-verify-action-panel">
                      <div className="brx-panel-h">Manager verify action</div>
                      <p className="brx-survey-approval-sub" style={{ margin: '0 0 10px' }}>
                        Green ticks update from Survey tab data (document upload, customer app, survey fields).
                      </p>
                      <div
                        style={{
                          display: 'grid',
                          gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))',
                          gap: 8,
                          marginBottom: 12,
                        }}
                      >
                        {verifyCheckItems.map((item) => (
                          <div
                            key={item.id}
                            style={{
                              display: 'flex',
                              alignItems: 'flex-start',
                              gap: 8,
                              padding: '8px 10px',
                              borderRadius: 8,
                              border: `1px solid ${item.ok ? '#86efac' : '#e2e8f0'}`,
                              background: item.ok ? '#f0fdf4' : '#fff',
                              fontSize: 12,
                              lineHeight: 1.35,
                            }}
                          >
                            <span
                              aria-hidden
                              style={{
                                flexShrink: 0,
                                width: 20,
                                height: 20,
                                borderRadius: '50%',
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                fontWeight: 700,
                                fontSize: 11,
                                background: item.ok ? '#16a34a' : '#f1f5f9',
                                color: item.ok ? '#fff' : '#94a3b8',
                              }}
                            >
                              {item.ok ? '✓' : '○'}
                            </span>
                            <span style={{ color: item.ok ? '#166534' : '#475569', fontWeight: item.ok ? 600 : 500 }}>
                              {item.label}
                            </span>
                          </div>
                        ))}
                      </div>

                      {!checklist.ready ? (
                        <div className="brx-survey-feedback is-error" style={{ marginBottom: 12, fontSize: 13 }}>
                          <strong>Still pending:</strong> {checklist.missing.join(' · ')}
                        </div>
                      ) : (
                        <div className="brx-survey-feedback is-ok" style={{ marginBottom: 12, fontSize: 13 }}>
                          All survey gates complete — you can verify and release to floor.
                        </div>
                      )}

                      <div
                        className="brx-approval-box brx-approval-box--row"
                        style={{ marginBottom: 12, alignItems: 'center', flexWrap: 'wrap', gap: 10 }}
                      >
                        <div style={{ flex: 1, minWidth: 200 }}>
                          <div className="brx-approval-k">Verify status</div>
                          <div className="brx-approval-v">
                            {verified ? (
                              <span className="brx-survey-approval-status is-approved">Verified — floor release allowed</span>
                            ) : pending || verifyStatus === 'pending' ? (
                              <span className="brx-survey-approval-status is-pending">Ready for manager verify</span>
                            ) : checklist.ready ? (
                              <span className="brx-survey-approval-status is-pending">Ready for manager verify</span>
                            ) : (
                              <span className="brx-survey-approval-status is-pending">Waiting on Survey tab</span>
                            )}
                          </div>
                          {selected.bodyshop_survey_manager_verified_at ? (
                            <div className="brx-survey-approval-sub" style={{ marginTop: 6 }}>
                              {fmt(selected.bodyshop_survey_manager_verified_at)}
                              {selected.bodyshop_survey_manager_verified_by
                                ? ` · ${selected.bodyshop_survey_manager_verified_by}`
                                : ''}
                            </div>
                          ) : null}
                        </div>
                        <button
                          type="button"
                          className="btn btn--ghost btn--xs"
                          onClick={() => void refreshSelectedSurveyCustomerStatus({ silent: false })}
                        >
                          Refresh customer status
                        </button>
                      </div>

                      <label className="brx-survey-field brx-grid-full">
                        <span className="brx-survey-label">Manager remark (optional)</span>
                        <textarea
                          className="inp"
                          rows={2}
                          value={managerVerifyRemarkDraft}
                          onChange={(e) => setManagerVerifyRemarkDraft(e.target.value)}
                          placeholder="Internal note for this verification"
                          disabled={verified || saving}
                        />
                      </label>

                      {selected.bodyshop_survey_manager_verify_remark && verified ? (
                        <p className="brx-survey-approval-sub" style={{ marginTop: 8 }}>
                          <strong>Remark:</strong> {selected.bodyshop_survey_manager_verify_remark}
                        </p>
                      ) : null}

                      <div className="brx-survey-actions" style={{ marginTop: 12 }}>
                        <button
                          type="button"
                          className="btn btn--primary"
                          disabled={saving || verified || !checklist.ready}
                          onClick={() => void handleBodyshopSurveyManagerVerify()}
                        >
                          {saving ? 'Saving…' : verified ? 'Verified' : 'Verify & release to floor'}
                        </button>
                      </div>
                    </div>
                  </div>
                )
              })()}

              {/* ── Floor ── */}
              {detailTab === 'floor' && (
                <div className="brx-floor-wrap">
                  {(() => {
                    const surveyApprovalDoc = bodyshopDocsByKey.doc_survey_approval
                    const customerSurvey = String(selected.customer_survey_approval_status ?? '').trim().toLowerCase()
                    const customerOk = customerSurvey === 'approved'
                    const managerOk = isBodyshopSurveyManagerVerified(selected)
                    const customerRemark = String(selected.customer_survey_rejection_reason ?? '').trim()
                    const currentFloor = String(selected.bodyshop_floor ?? '').trim()
                    const hasFloorSelection = currentFloor === 'Floor 2' || currentFloor === 'Floor 3'
                    const selectedCardId = Number(selected.id)
                    const initialFloor = Number.isFinite(selectedCardId) && selectedCardId > 0
                      ? (initialFloorByCardId[selectedCardId] ?? null)
                      : null
                    const floorChanged = Boolean(initialFloor && hasFloorSelection && initialFloor !== currentFloor)
                    const floorChangeLocked = false
                    const lockMessage = !surveyApprovalDoc
                      ? 'Upload the survey approval document on the Survey tab and wait for the customer to approve it. This vehicle cannot go to the floor before that.'
                      : customerSurvey === 'rejected'
                        ? 'Customer rejected the survey document. The vehicle stays off the floor until they approve a revised upload.'
                        : customerSurvey === 'approved' && !managerOk
                          ? 'Bodyshop manager must verify on the Verify tab before this vehicle can go to the floor.'
                        : customerSurvey === 'approved'
                          ? ''
                          : 'Waiting for customer approval in the app. Floor 2 and Floor 3 stay locked until the customer approves.'
                    const floorActionsUnlocked = customerOk && managerOk
                    return (
                      <div className="brx-survey-approval brx-grid-full" style={{ marginBottom: 14 }}>
                        <div className="brx-survey-approval-title">Physical floor</div>
                        {!floorActionsUnlocked ? (
                          <div className="brx-survey-feedback is-error" style={{ marginTop: 8 }}>
                            {lockMessage}
                            {customerSurvey === 'rejected' && customerRemark ? (
                              <div style={{ marginTop: 6 }}><strong>Customer remark:</strong> {customerRemark}</div>
                            ) : null}
                          </div>
                        ) : (
                          <div className="brx-survey-actions brx-survey-floor-actions">
                            <button
                              type="button"
                              className={`btn brx-floor-send-btn ${currentFloor === 'Floor 2' ? 'is-selected' : ''}`}
                              disabled={saving || floorChangeLocked || !managerOk}
                              onClick={() => void handleSendToBodyshopFloor('Floor 2')}
                            >
                              {currentFloor === 'Floor 2' ? 'Selected: Floor 2' : 'Send To Floor 2'}
                            </button>
                            <button
                              type="button"
                              className={`btn brx-floor-send-btn ${currentFloor === 'Floor 3' ? 'is-selected' : ''}`}
                              disabled={saving || floorChangeLocked || !managerOk}
                              onClick={() => void handleSendToBodyshopFloor('Floor 3')}
                            >
                              {currentFloor === 'Floor 3' ? 'Selected: Floor 3' : 'Send To Floor 3'}
                            </button>
                            {!hasFloorSelection ? (
                              <span className="brx-survey-current-floor is-empty">Not sent to floor yet</span>
                            ) : (
                              <>
                                <span className="brx-survey-current-floor is-initial">Initial: {initialFloor ?? currentFloor}</span>
                                <span className="brx-survey-current-floor is-current">Current: {currentFloor}</span>
                                {floorChanged ? <span className="brx-survey-current-floor is-changed">Changed</span> : null}
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    )
                  })()}
                  <div className="brx-floor-head">
                    <div>
                      <div className="brx-floor-head-k">Stage 11 Parent Status</div>
                      <div className="brx-floor-head-v">{floorParentStatus === 'Hold' ? 'On Hold' : floorParentStatus}</div>
                    </div>
                    <div className="brx-floor-head-meta">
                      {(() => {
                        const age = bodyshopFloorAgeSummary(selected ?? {})
                        return age.label ? (
                          <span className="brx-floor-head-age" style={{ color: age.color ?? undefined }}>
                            {age.label}
                          </span>
                        ) : null
                      })()}
                      <span>
                      Assigned roles: {floorRoleSnapshots.filter((r) => r.assigned).length} / {FLOOR_ROLES.length}
                      </span>
                    </div>
                  </div>

                  {loadingFloorPrimary ? (
                    <div className="empty-state">Loading Floor Assignment substages…</div>
                  ) : (
                    <div className="tbl-wrap scroll">
                      <table className="tbl">
                        <thead>
                          <tr>
                            <th>Role</th>
                            <th>Assigned To</th>
                            <th>Status</th>
                            <th>IN TS</th>
                            <th>OUT TS</th>
                            <th>Reason</th>
                          </tr>
                        </thead>
                        <tbody>
                          {floorRoleSnapshots.map((role) => (
                            (() => {
                              const statusClass = role.displayStatus === 'Completed'
                                ? 'is-completed'
                                : role.displayStatus === 'Hold'
                                  ? 'is-hold'
                                  : role.displayStatus === 'Work In Process'
                                    ? 'is-wip'
                                    : 'is-neutral'
                              return (
                            <tr
                              key={role.role}
                              className={highlightedFloorRole === role.role ? 'brx-floor-row is-highlighted' : 'brx-floor-row'}
                              ref={(node) => {
                                floorRoleRowRefs.current[role.role] = node
                              }}
                            >
                              <td className="brx-floor-role">{role.roleLabel}</td>
                              <td>
                                {role.assigned
                                  ? `${role.employeeName ?? '—'}${role.employeeCode ? ` (${role.employeeCode})` : ''}`
                                  : '—'}
                              </td>
                              <td>
                                <span className={`brx-floor-status ${statusClass}`}>
                                  {role.displayStatus}
                                </span>
                              </td>
                              <td>{fmt(role.inTs)}</td>
                              <td>{fmt(role.outTs)}</td>
                              <td>{role.reason ?? '—'}</td>
                            </tr>
                              )
                            })()
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  <div className="brx-floor-meta-grid">
                    <div className="brx-floor-additional">
                      <div className="brx-floor-additional-k">Additional Approval</div>
                      <div className={`brx-floor-additional-v ${additionalApprovalPending ? 'is-pending' : selectedAdditionalApproval.status === 'approved' ? 'is-approved' : selectedAdditionalApproval.status === 'rejected' ? 'is-rejected' : selectedAdditionalApproval.status === 'mixed' ? 'is-mixed' : 'is-none'}`}>
                        {selectedAdditionalApproval.status === 'approved'
                          ? 'All Approved'
                          : selectedAdditionalApproval.status === 'rejected'
                            ? 'All Rejected'
                            : selectedAdditionalApproval.status === 'mixed'
                              ? 'Completed (Mixed)'
                            : selectedAdditionalApproval.status === 'pending'
                              ? 'Pending'
                              : 'None'}
                      </div>
                      {selectedAdditionalApproval.status !== 'none' && (
                        <div className="brx-floor-additional-meta">
                          {selectedAdditionalApproval.approvedCount} Approved / {selectedAdditionalApproval.rejectedCount} Rejected / {selectedAdditionalApproval.pendingCount} Pending
                        </div>
                      )}
                      <div className="brx-floor-additional-note">
                        Decisions are managed from Survey tab under Additional Approval Requested.
                      </div>
                    </div>
                    <div className="brx-floor-additional brx-floor-additional--status">
                      <div className="brx-floor-additional-k">Floor Status</div>
                      <div className={`brx-floor-additional-v ${derivedFloorStatusLabel === 'Completed' ? 'is-approved' : derivedFloorStatusLabel === 'Hold' ? 'is-pending' : derivedFloorStatusLabel === 'Work In Process' ? 'is-mixed' : 'is-none'}`}>
                        {derivedFloorStatusLabel}
                      </div>
                      <div className="brx-floor-additional-note">
                        Derived from role-wise floor status and BS Floor Completed action in bodyshop-floor.
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* ── QC/RI (read-only mirror of bodyshop-floor) ── */}
              {detailTab === 'qc' && (
                <div className="brx-panel">
                  <div className="brx-panel-h">Quality Check & Re-Inspection</div>
                  <div className="brx-floor-additional-note" style={{ marginBottom: 12 }}>
                    Read-only. Values are set on Bodyshop Floor (QC / RI) and shown here.
                  </div>
                  <div className="brx-form-grid-2">
                    <div className="brx-field">
                      <span className="brx-field-label">QC Status</span>
                      <div className="inp" style={{ display: 'flex', alignItems: 'center', background: 'var(--bg)', color: 'var(--text)' }}>
                        {String(selected.qc_status ?? 'pending').trim()
                          ? String(selected.qc_status).charAt(0).toUpperCase() + String(selected.qc_status).slice(1).toLowerCase()
                          : 'Pending'}
                      </div>
                    </div>
                    <div className="brx-field">
                      <span className="brx-field-label">QC Checked By</span>
                      <div className="inp" style={{ display: 'flex', alignItems: 'center', background: 'var(--bg)' }}>
                        {selected.qc_checked_by?.trim() || '—'}
                      </div>
                    </div>
                    <div className="brx-field">
                      <span className="brx-field-label">QC Checked At</span>
                      <div className="inp" style={{ display: 'flex', alignItems: 'center', background: 'var(--bg)' }}>
                        {fmt(selected.qc_checked_at)}
                      </div>
                    </div>
                    <div className="brx-field">
                      <span className="brx-field-label">Fail Reason</span>
                      <div className="inp" style={{ display: 'flex', alignItems: 'center', background: 'var(--bg)' }}>
                        {selected.qc_fail_reason?.trim() || '—'}
                      </div>
                    </div>
                    <div className="brx-field">
                      <span className="brx-field-label">RI Status</span>
                      <div className="inp" style={{ display: 'flex', alignItems: 'center', background: 'var(--bg)' }}>
                        {String(selected.reinspection_status ?? 'pending').trim()
                          ? String(selected.reinspection_status).charAt(0).toUpperCase() + String(selected.reinspection_status).slice(1).toLowerCase()
                          : 'Pending'}
                      </div>
                    </div>
                    <div className="brx-field">
                      <span className="brx-field-label">RI Done By</span>
                      <div className="inp" style={{ display: 'flex', alignItems: 'center', background: 'var(--bg)' }}>
                        {(() => {
                          const type = String(selected.reinspection_type ?? '').trim().toLowerCase()
                          if (type === 'floor_incharge' || type === 'team_member') return 'Floor Incharge'
                          if (type === 'surveyor') return 'Surveyor'
                          if (type === 'other') return selected.reinspection_by?.trim() ? `Other · ${selected.reinspection_by}` : 'Other'
                          return selected.reinspection_by?.trim() || '—'
                        })()}
                      </div>
                    </div>
                    <div className="brx-field">
                      <span className="brx-field-label">RI Done At</span>
                      <div className="inp" style={{ display: 'flex', alignItems: 'center', background: 'var(--bg)' }}>
                        {fmt(selected.reinspection_at)}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* ── Billing ── */}
              {detailTab === 'billing' && (
                <BodyshopSettlementPanel
                  card={selected}
                  toast={toast_}
                  onCardChange={(next) => {
                    setSelected(next)
                    setCards((prev) => prev.map((c) => (c.id === next.id ? next : c)))
                    setEditPatch((prev) => {
                      const nextPatch = { ...prev }
                      delete nextPatch.parts_entry_status
                      delete nextPatch.billed_amount
                      delete nextPatch.do_status
                      delete nextPatch.do_amount
                      delete nextPatch.customer_diff_amount
                      delete nextPatch.payment_status
                      return nextPatch
                    })
                  }}
                />
              )}

              </div>
            </div>
          </div>
        </div>
      ), document.body)}
    </div>
  )
}
