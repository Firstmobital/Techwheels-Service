/**
 * Consolidated warranty dashboard model — seven import sources, ten claim-type rollups + PDI job cards.
 * Authority: WARRANTY_DASHBOARD_PROPOSAL.md; extraction patterns from WARRANTY-001_JSONB_EXTRACTION_MAPPINGS.md
 */
import { parseIst } from '../ist'
import { ttlCache } from '../cache/ttlCache'
import { isoInstantToCalendarYmd } from '../reportQueries'
import { supabase } from '../supabase'
import { canonicalReportBranch } from '../branches'
import {
  parseWarrantyReportDate,
  resolveWarrantyReportDateIso,
  resolveWarrantyReportDateYmd,
} from '../warrantyEffectiveDate'
import {
  buildPartConByCategory,
  emptyPartConByCategory,
  PART_CON_TABLE,
  type PartConByManagementCategory,
} from './partConDashboard'
import type { ManagementCategory } from './managementCategoryDashboard'

const MANAGEMENT_CATEGORY_LIST: ManagementCategory[] = [
  'PDI',
  'FSB',
  'Warranty',
  'Rusting',
  'Updation',
  'Goodwill',
  'AMC',
  'Loaner',
  'Other',
]

export const DASHBOARD_CLAIM_TYPES = [
  'PDI',
  'FSB',
  'UPDATION',
  'GOODWILL',
  'WARRANTY',
  'EXTENDED WARRANTY',
  'LOANER',
  'TYRE',
  'BATTERY',
  'RUSTING CLAIM',
] as const

export type DashboardClaimType = (typeof DASHBOARD_CLAIM_TYPES)[number]

export type ReportingStatus =
  | 'in_review'
  | 'awaiting_info'
  | 'approved'
  | 'settled'
  | 'rejected'
  | 'unknown'

export type AgeingBucket = '0-7' | '8-15' | '16-30' | '31+' | 'unknown'

export const WORKFLOW_SOURCE_TABLES = [
  { tableName: 'warranty_wc_data', category: 'Warranty Claim' },
  { tableName: 'warranty_part_wc_data', category: 'Part WC' },
  { tableName: 'warranty_updation_claim_data', category: 'Updation' },
  { tableName: 'warranty_goodwill_data', category: 'Goodwill' },
  { tableName: 'warranty_amc_data', category: 'AMC' },
  { tableName: 'warranty_fsb_data', category: 'FSB' },
  // WARRANTY-001: Import page "PDI Claim Data" upload (DBL-0203). Every row is a PDI claim by source.
  { tableName: 'warranty_pdi_claim_data', category: 'PDI Claim' },
] as const

export const PDI_CLAIM_TABLE = 'warranty_pdi_claim_data'

export const SETTLEMENT_TABLE = 'warranty_claim_settlement_report_data'

/** Import page "FSB Settlement Data" (Tata FSB settlement report: bill acceptance document, labour value, bill date). */
export const FSB_SETTLEMENT_TABLE = 'warranty_fsb_settlement_data'

export interface WarrantyDashboardClaim {
  claimKey: string
  sourceTable: string
  sourceId: number
  sourceCategory: string
  dashboardType: DashboardClaimType | 'AMC' | 'UNMAPPED'
  branch: string
  location: string
  portal: 'PV' | 'EV' | 'UNKNOWN'
  dealerCode: string
  jobCardNumber: string
  claimNumber: string
  registration: string
  vinSuffix: string
  model: string
  odometer: string
  rawStatus: string
  reportingStatus: ReportingStatus
  isOpen: boolean
  lodgedDate: string | null
  /** Legacy lodged date (PCR/cmpl/veh) for non-FSB ageing; null for FSB — see WARRANTY-001 FSB reporting rule. */
  lodgedYmd: string | null
  /** Sole date used for dashboard period filters and rollups (FSB: service_date only). */
  reportingPeriodYmd: string | null
  /** Informational — not used for FSB reporting period. */
  invoiceDateYmd: string | null
  /** Informational — parsed service_date (FSB). */
  serviceDateYmd: string | null
  /** FSB: empty service_date in source (no substitute date). */
  fsbServiceDateMissing: boolean
  /** FSB: service_date present but could not be normalized. */
  fsbServiceDateInvalid: boolean
  /** Stable business identity (FSB: normalized sr). */
  businessClaimKey: string
  approvalDate: string | null
  settlementDate: string | null
  claimedAmount: number
  settledAmount: number
  partsClaimed: number
  partsSettled: number
  labourClaimed: number
  labourSettled: number
  rejectedAmount: number
  pendingRecovery: number
  settlementShortfall: number
  ageingDays: number
  ageingBucket: AgeingBucket
  rejectionReason: string
  sourceFileName: string
  importedAt: string
  postingDocumentNumber: string
  prowacNo: string
  jobCode: string
  partDescription: string
  /** Workflow row marked settled in source but no matching posted settlement line (yet). */
  settlementEvidenceMissing?: boolean
  /** FSB: FI document number from VCM comments ("FSB FI Document 1601741293 posted."). */
  fsbFiDocument?: string
  /** PDI Claim Data and FSB: SR Status from the Tata claim report, kept as in the source. */
  srStatus?: string
  /** PDI Claim Data and FSB: Tata service type code without leading zeros ("1"–"3" = FSB, "4" = PDI). */
  serviceCode?: string
  /** Full chassis number, used to link PDI settlement lines. */
  chassisNumber?: string
  /** Tata reference of a WC / Updation / Goodwill / AMC claim; identifies repeat imports of one claim. */
  sourceClaimRef?: string
  complaint?: string
  /** FSB: bill acceptance document of the linked FSB settlement report line(s). */
  fsbSettlementDocument?: string
  /** FSB: DMS job card number(s) of the linked FSB settlement report line(s). */
  fsbSettlementJobCard?: string
}

/** FSB Settlement report service type: 001/002/003 = free service (FSB), 004 = PDI. */
export type FsbSettlementCategory = 'FSB' | 'PDI' | 'UNKNOWN'

export interface FsbSettlementLine {
  lineKey: string
  category: FsbSettlementCategory
  sourceId: number
  branch: string
  portal: WarrantyReportPortal
  documentNumber: string
  chassisNumber: string
  serviceNo: string
  jobCardNumber: string
  amount: number
  billDateYmd: string | null
  serviceDateYmd: string | null
  model: string
  kms: string
}

export interface FsbSettlementMatchStats {
  /** FSB lines only (service type 001–003); PDI and unknown lines are counted separately below. */
  lines: number
  /** Service type 004 lines: PDI settlements, never linked to FSB claims. */
  pdiLines: number
  pdiAmount: number
  /** PDI lines that settled a PDI claim already imported (WC / PDI Claim Data / SPL). */
  pdiLinkedToExistingClaims: number
  /** PDI job cards with no imported claim, shown as settled PDI claims built from the report. */
  pdiClaimsFromReport: number
  /** Lines whose service type is not 001–004. */
  unknownServiceTypeLines: number
  unknownServiceTypeAmount: number
  matchedByJobCard: number
  matchedByDocument: number
  unmatched: number
  /** Settlement job cards not found in DMS (psf_revenue_dms), so they could only link by document. */
  jobCardsNotInDms: number
  matchedAmount: number
  unmatchedAmount: number
}

export interface SettlementLine {
  lineKey: string
  sourceId: number
  branch: string
  portal: 'PV' | 'EV' | 'UNKNOWN'
  jobCardNumber: string
  prowacNo: string
  postingDocumentNumber: string
  claimedAmount: number
  settledAmount: number
  partsAmount: number
  labourAmount: number
  splLabourAmount: number
  invoiceDate: string | null
  postingDate: string | null
  isPosted: boolean
  jobCode: string
}

export interface SplAggregate {
  jobCardNumber: string
  sapClaim: string
  jobCode: string
  branch: string
  portal: 'PV' | 'EV' | 'UNKNOWN'
  dealerCode: string
  dashboardType: DashboardClaimType
  settledAmount: number
  labourSettled: number
  partsSettled: number
  postingDocumentNumber: string
  invoiceDate: string | null
}

export interface SourceCoverageRow {
  tableName: string
  branch: string
  rowCount: number
  latestImportAt: string | null
  minLodgedYmd: string | null
  maxLodgedYmd: string | null
}

export interface DashboardDrillFilter {
  claimType?: DashboardClaimType | 'AMC' | 'ALL_OPEN' | 'ALL'
  reportingStatus?: ReportingStatus | 'open'
  ageingBucket?: AgeingBucket
  branch?: string
  metric?:
    | 'total_claims'
    | 'open_claims'
    | 'settled_claims'
    | 'rejected_claims'
    | 'claimed_amount'
    | 'settled_amount'
    | 'labour_claimed'
    | 'labour_settled'
    | 'pending_recovery'
    | 'rejected_amount'
    | 'submitted_claims'
    | 'partial_recovery'
    | 'part_con_jcs'
  managementStatusBucket?: 'submitted' | 'open' | 'settled' | 'rejected' | 'partial_recovery'
  /** Normalized job card filter (JC matrix / register drill). */
  jobCard?: string
  /** Limit register to job cards billed in PART CON for the category drill. */
  partConJobCards?: string[]
  managementCategory?:
    | 'PDI'
    | 'FSB'
    | 'Warranty'
    | 'Rusting'
    | 'Updation'
    | 'Goodwill'
    | 'AMC'
    | 'Loaner'
    | 'Other'
  jcClaimMode?: 'single' | 'multi'
}

interface WarrantySourceRow {
  id: number
  branch: string
  location: string | null
  portal: 'PV' | 'EV' | 'UNKNOWN' | null
  source_file_name: string | null
  created_at: string
  claim_status?: string
  sr_status?: string
  total_amount?: string
  total_amount_jc?: string
  claimed_total_amount?: string
  material_amount?: string
  claimed_material_amount?: string
  labour_amount?: string
  claimed_labour_amount?: string
  total_material_amount_jc?: string
  total_labour_amount_jc?: string
  total_spl_lab_charges_jc?: string
  parent_product_line_name?: string
  chassis_type?: string
  job_card_no?: string
  job_card_number_number?: string
  tmcv_job_card_id?: string
  cmpl_report_date?: string
  veh_repair_date?: string
  vcm_comments?: string
  sap_comments?: string
  tml_comments?: string
  claim_category?: string
  pcr_creation_date?: string
  pcr_raising_date?: string
  pcr_created_date?: string
  service_type?: string
  model?: string
  posting_document_number?: string
  job_code?: string
  dealer_invc_no?: string
  invc_date_yyyy_mm_dd?: string
  posting_date_yyyy_mm_dd?: string
  tml_reference_number?: string
  list_price?: string
  labour_chgs?: string
  misc_chgs?: string
  ndp?: string
  spl_labour_chgs?: string
  spl_labour_charge_jc?: string
  dealer_invoice_no?: string
  invoice_no?: string
  prowac_no?: string
  prowac?: string
  goodwill_request_number?: string
  pcr_claim?: string
  job_no?: string
  warranty_type?: string
  part_description?: string
  complaint_desc?: string
  product_name?: string
  registration_number?: string
  chassis_no?: string
  kms?: string
  odometer?: string
  service_date?: string
  invoice_date?: string
  sr?: string
  chassis_number?: string
  bill_acceptance_document_number?: string
  labour_value_excluding_tax?: string
  bill_date?: string
  jc_number?: string
}

const TABLE_FLAT_SELECTS: Record<string, string> = {
  // Approved PDI claim report columns only (WARRANTY-001 permanent format; no job card, Prowac no or amounts).
  warranty_pdi_claim_data:
    'id,branch,location,portal,source_file_name,created_at,source_row_data->>claim_status,source_row_data->>sr_status,source_row_data->>sr,source_row_data->>chassis_number,source_row_data->>chassis_type,source_row_data->>kms,source_row_data->>invoice_no,source_row_data->>invoice_date,source_row_data->>service_date,source_row_data->>service_type,source_row_data->>vcm_comments',
  warranty_wc_data:
    'id,branch,location,portal,source_file_name,created_at,source_row_data->>claim_status,source_row_data->>total_amount,source_row_data->>total_amount_jc,source_row_data->>material_amount,source_row_data->>labour_amount,source_row_data->>total_labour_amount_jc,source_row_data->>total_material_amount_jc,source_row_data->>total_spl_lab_charges_jc,source_row_data->>parent_product_line_name,source_row_data->>chassis_type,source_row_data->>job_card_no,source_row_data->>cmpl_report_date,source_row_data->>veh_repair_date,source_row_data->>vcm_comments,source_row_data->>claim_category,source_row_data->>pcr_creation_date,source_row_data->>prowac_no,source_row_data->>warranty_type,source_row_data->>registration_number,source_row_data->>chassis_no,source_row_data->>kms,source_row_data->>prowac,source_row_data->>complaint_desc,source_row_data->>pcr_raising_date',
  warranty_updation_claim_data:
    'id,branch,location,portal,source_file_name,created_at,source_row_data->>claim_status,source_row_data->>total_amount_jc,source_row_data->>material_amount,source_row_data->>labour_amount,source_row_data->>total_labour_amount_jc,source_row_data->>total_material_amount_jc,source_row_data->>total_spl_lab_charges_jc,source_row_data->>parent_product_line_name,source_row_data->>chassis_type,source_row_data->>job_card_no,source_row_data->>cmpl_report_date,source_row_data->>veh_repair_date,source_row_data->>vcm_comments,source_row_data->>claim_category,source_row_data->>pcr_creation_date,source_row_data->>prowac_no,source_row_data->>registration_number,source_row_data->>chassis_no,source_row_data->>kms,source_row_data->>prowac,source_row_data->>complaint_desc,source_row_data->>pcr_raising_date',
  warranty_claim_settlement_report_data:
    'id,branch,location,portal,source_file_name,created_at,source_row_data->>posting_document_number,source_row_data->>dealer_invc_no,source_row_data->>invc_date_yyyy_mm_dd,source_row_data->>posting_date_yyyy_mm_dd,source_row_data->>tml_reference_number,source_row_data->>list_price,source_row_data->>labour_chgs,source_row_data->>misc_chgs,source_row_data->>ndp,source_row_data->>spl_labour_chgs,source_row_data->>job_card_number_number,source_row_data->>job_code,source_row_data->>prowac_no',
  warranty_amc_data:
    'id,branch,location,portal,source_file_name,created_at,source_row_data->>claim_status,source_row_data->>total_amount,source_row_data->>claimed_total_amount,source_row_data->>material_amount,source_row_data->>claimed_material_amount,source_row_data->>labour_amount,source_row_data->>claimed_labour_amount,source_row_data->>spl_labour_charge_jc,source_row_data->>dealer_invoice_no,source_row_data->>dealer_invoice_date,source_row_data->>cmpl_report_date,source_row_data->>pcr_created_date,source_row_data->>claim_category,source_row_data->>tml_comments,source_row_data->>tmcv_job_card_id,source_row_data->>parent_product_line_name,source_row_data->>registration_number,source_row_data->>chassis_no,source_row_data->>pcr_claim,source_row_data->>job_no',
  warranty_goodwill_data:
    'id,branch,location,portal,source_file_name,created_at,source_row_data->>claim_status,source_row_data->>total_amount,source_row_data->>total_amount_jc,source_row_data->>material_amount,source_row_data->>labour_amount,source_row_data->>total_labour_amount_jc,source_row_data->>total_material_amount_jc,source_row_data->>total_spl_lab_charges_jc,source_row_data->>parent_product_line_name,source_row_data->>chassis_type,source_row_data->>job_card_no,source_row_data->>cmpl_report_date,source_row_data->>veh_repair_date,source_row_data->>sap_comments,source_row_data->>claim_category,source_row_data->>pcr_creation_date,source_row_data->>prowac_no,source_row_data->>registration_number,source_row_data->>chassis_no,source_row_data->>kms,source_row_data->>goodwill_request_number,source_row_data->>complaint_desc,source_row_data->>pcr_raising_date',
  warranty_fsb_data:
    'id,branch,location,portal,source_file_name,created_at,source_row_data->>claim_status,source_row_data->>sr_status,source_row_data->>service_type,source_row_data->>vcm_comments,source_row_data->>invoice_no,source_row_data->>invoice_date,source_row_data->>service_date,source_row_data->>sr,source_row_data->>labour_amount,source_row_data->>material_amount,source_row_data->>total_amount,source_row_data->>chassis_type,source_row_data->>parent_product_line_name,source_row_data->>registration_number,source_row_data->>chassis_no,source_row_data->>chassis_number,source_row_data->>kms',
  warranty_fsb_settlement_data:
    'id,branch,location,portal,source_file_name,created_at,source_row_data->>chassis_number,source_row_data->>service_type,source_row_data->>jc_number,source_row_data->>labour_value_excluding_tax,source_row_data->>bill_acceptance_document_number,source_row_data->>bill_date,source_row_data->>service_date,source_row_data->>model,source_row_data->>kms',
  warranty_part_wc_data:
    'id,branch,location,portal,source_file_name,created_at,source_row_data->>claim_status,source_row_data->>total_amount,source_row_data->>total_amount_jc,source_row_data->>material_amount,source_row_data->>labour_amount,source_row_data->>total_labour_amount_jc,source_row_data->>total_material_amount_jc,source_row_data->>total_spl_lab_charges_jc,source_row_data->>parent_product_line_name,source_row_data->>chassis_type,source_row_data->>job_card_no,source_row_data->>cmpl_report_date,source_row_data->>veh_repair_date,source_row_data->>vcm_comments,source_row_data->>claim_category,source_row_data->>pcr_creation_date,source_row_data->>part_description,source_row_data->>complaint_desc,source_row_data->>product_name,source_row_data->>registration_number,source_row_data->>chassis_no,source_row_data->>kms,source_row_data->>pcr_raising_date',
}

const SPL_JOB_TO_TYPE: Record<string, DashboardClaimType> = {
  '980004': 'PDI',
  '980016': 'RUSTING CLAIM',
  '980019': 'WARRANTY',
  '980025': 'LOANER',
}

export function formatInr(value: number, compact = true): string {
  if (!Number.isFinite(value)) return '—'
  if (value === 0) return '₹0'
  const neg = value < 0
  const a = Math.abs(value)
  let s: string
  if (compact && a >= 10_000_000) s = `₹${(a / 10_000_000).toFixed(2).replace(/\.00$/, '')} Cr`
  else if (compact && a >= 100_000) s = `₹${(a / 100_000).toFixed(2).replace(/\.00$/, '')}L`
  else s = `₹${Math.round(a).toLocaleString('en-IN')}`
  return neg ? `-${s}` : s
}

export function formatInrFull(value: number): string {
  if (!Number.isFinite(value)) return '—'
  return `₹${Math.round(value).toLocaleString('en-IN')}`
}

function toNum(v: unknown): number {
  if (!v) return 0
  const cleaned = String(v).replace(/Rs\.?/gi, '').replace(/,/g, '').trim()
  return parseFloat(cleaned) || 0
}

function str(v: unknown): string {
  return v ? String(v).trim() : ''
}

function normalizeText(value: string): string {
  return value.trim().toLowerCase()
}

export type WarrantyReportPortal = 'PV' | 'EV' | 'UNKNOWN'

/** Authoritative portal: DB column first, then branch/location labels — never default to PV. */
export function resolveWarrantyPortal(row: {
  portal?: string | null
  branch?: string
  location?: string | null
}): WarrantyReportPortal {
  const p = str(row.portal).toUpperCase()
  if (p === 'PV' || p === 'EV') return p
  const label = normalizeText(`${row.branch ?? ''} ${row.location ?? ''}`)
  if (/\bev\b/.test(label) || label.includes('sitapura ev') || label.includes('500a840')) return 'EV'
  if (/\bpv\b/.test(label) || label.includes('ajmer road') || label.includes('sitapura pv') || label.includes('3001440') || label.includes('3000840'))
    return 'PV'
  return 'UNKNOWN'
}

function inferPortal(row: { portal?: string | null; branch?: string; location?: string | null }): WarrantyReportPortal {
  return resolveWarrantyPortal(row)
}

function inferDealerCode(branch: string, portal: WarrantyReportPortal): string {
  const b = normalizeText(branch)
  if (b.includes('500a840') || (b.includes('sitapura') && portal === 'EV')) return '500A840'
  if (b.includes('3001440') || b.includes('ajmer')) return '3001440'
  if (b.includes('3000840') || b.includes('sitapura')) return '3000840'
  return ''
}

export function mapReportingStatus(rawStatus: string, sourceCategory: string): ReportingStatus {
  const text = normalizeText(rawStatus)
  const cat = normalizeText(sourceCategory)
  if (!text) return 'unknown'
  if (text.includes('reject') || text.includes('cancelled') || text.includes('not validated')) return 'rejected'
  if (text.includes('settled') || text.includes('paid') || text.includes('closed')) return 'settled'
  if (text.includes('approved')) return 'approved'
  if (text.includes('accepted')) {
    if (cat === 'fsb' || cat === 'goodwill') return 'awaiting_info'
    return 'in_review'
  }
  if (text.includes('sop') || text.includes('review') || text.includes('await') || text.includes('sent to tm')) return 'in_review'
  if (text.includes('submit') || text.includes('under change')) return 'awaiting_info'
  if (text.includes('created')) return 'awaiting_info'
  return 'in_review'
}

export function isOpenReportingStatus(status: ReportingStatus): boolean {
  return status === 'in_review' || status === 'awaiting_info' || status === 'approved'
}

export function classifyPartWc(description: string, category: string): DashboardClaimType | 'UNMAPPED' {
  const blob = `${description} ${category}`.toLowerCase()
  if (blob.includes('tyre') || blob.includes('tire') || blob.includes('wheel')) return 'TYRE'
  if (blob.includes('battery') || blob.includes('batt')) return 'BATTERY'
  return 'UNMAPPED'
}

export function classifyWorkflowClaim(
  sourceCategory: string,
  row: WarrantySourceRow,
): DashboardClaimType | 'AMC' | 'UNMAPPED' {
  const cat = normalizeText(sourceCategory)
  const claimCat = normalizeText(row.claim_category ?? '')
  const prowac = str(row.prowac_no).slice(0, 2).toUpperCase()
  const warrantyType = normalizeText(row.warranty_type ?? '')

  if (cat === 'fsb') return 'FSB'
  if (cat === 'pdi claim') return 'PDI'
  if (cat === 'updation') return 'UPDATION'
  if (cat === 'goodwill') return 'GOODWILL'
  if (cat === 'amc') return 'AMC'
  if (cat === 'warranty claim') {
    if (claimCat.includes('pdi') || prowac === 'PD') return 'PDI'
    if (warrantyType.includes('extended') || ['EW', 'ER', 'EE'].includes(prowac)) return 'EXTENDED WARRANTY'
    return 'WARRANTY'
  }
  if (cat === 'part wc') {
    const textBlob = [row.part_description, row.complaint_desc, row.product_name, row.claim_category]
      .map((v) => str(v))
      .join(' ')
    const t = classifyPartWc(textBlob, str(row.claim_category))
    if (t !== 'UNMAPPED') return t
    const claimCat = normalizeText(row.claim_category ?? '')
    if (claimCat.includes('extended')) return 'EXTENDED WARRANTY'
    return 'WARRANTY'
  }
  return 'UNMAPPED'
}

/**
 * WARRANTY-001 (management confirmed): FSB reporting period is exclusively `service_date`.
 * Do not fall back to invoice, PCR, import or DB created_at.
 */
export function fsbReportingPeriodYmdFromRow(row: Pick<WarrantySourceRow, 'service_date'>): string | null {
  const serviceDate = str(row.service_date)
  if (!serviceDate) return null
  return resolveWarrantyReportDateYmd({ serviceDate })
}

function lodgedYmdFromRow(row: WarrantySourceRow): string | null {
  const candidates = [
    str(row.pcr_creation_date),
    // Newer Tata exports dropped PCR Creation Date; PCR Raising Date carries the same value.
    str(row.pcr_raising_date),
    str(row.pcr_created_date),
    str(row.cmpl_report_date),
    str(row.veh_repair_date),
    // PDI Claim Data (PDI claim report) has no PCR/complaint dates: its Service Date is the PDI date. Only that table
    // and FSB select service_date, and FSB uses fsbReportingPeriodYmdFromRow instead.
    str(row.service_date),
  ]
  for (const c of candidates) {
    if (!c) continue
    const ymd = resolveWarrantyReportDateYmd({ pcrCreationDate: c, cmplReportDate: c, vehRepairDate: c })
    if (ymd) return ymd
    const p = parseWarrantyReportDate(c)
    if (p) return p.slice(0, 10)
  }
  return null
}

/** Reporting-period date for dashboard filters — category-aware. */
export function reportingPeriodYmdFromRow(row: WarrantySourceRow, sourceCategory: string): string | null {
  if (normalizeText(sourceCategory) === 'fsb') {
    return fsbReportingPeriodYmdFromRow(row)
  }
  return lodgedYmdFromRow(row)
}

export function normalizeFsbBusinessClaimKey(sr: string, sourceId: number): string {
  const normalized = str(sr).replace(/\s+/g, '').toUpperCase()
  if (normalized) return normalized
  return `missing-sr:${sourceId}`
}

function preferFsbDuplicate(a: WarrantyDashboardClaim, b: WarrantyDashboardClaim): WarrantyDashboardClaim {
  const ay = a.reportingPeriodYmd ?? ''
  const by = b.reportingPeriodYmd ?? ''
  if (ay !== by) return ay > by ? a : b
  return a.sourceId >= b.sourceId ? a : b
}

/** Collapse duplicate imported FSB rows that share the same SR within branch+portal. */
export function dedupeFsbRollupClaims(claims: WarrantyDashboardClaim[]): WarrantyDashboardClaim[] {
  const rest: WarrantyDashboardClaim[] = []
  const byKey = new Map<string, WarrantyDashboardClaim>()
  for (const c of claims) {
    if (c.dashboardType !== 'FSB') {
      rest.push(c)
      continue
    }
    const key = `${c.branch}|${c.portal}|${c.businessClaimKey}`
    const existing = byKey.get(key)
    byKey.set(key, existing ? preferFsbDuplicate(existing, c) : c)
  }
  return [...rest, ...byKey.values()]
}

export interface FsbReportingStats {
  totalSourceRows: number
  missingServiceDate: number
  invalidServiceDate: number
  uniqueBusinessClaims: number
  duplicateSrRows: number
  /** Unique SR claims settled through the FSB settlement report. */
  settledFromReport: number
  /** Unique SR claims Accepted by Tata with no FSB settlement line yet. */
  acceptedNotSettled: number
}

export function computeFsbReportingStats(claims: WarrantyDashboardClaim[]): FsbReportingStats {
  const fsb = claims.filter((c) => c.dashboardType === 'FSB')
  let missing = 0
  let invalid = 0
  const keys = new Set<string>()
  const settledKeys = new Set<string>()
  const acceptedOpenKeys = new Set<string>()
  let withPeriod = 0
  for (const c of fsb) {
    const sr = `${c.branch}|${c.portal}|${c.businessClaimKey}`
    if (c.fsbSettlementDocument) settledKeys.add(sr)
    else if (normalizeText(c.rawStatus).includes('accepted')) acceptedOpenKeys.add(sr)
    if (c.fsbServiceDateMissing) missing += 1
    else if (c.fsbServiceDateInvalid) invalid += 1
    if (!c.reportingPeriodYmd) continue
    withPeriod += 1
    keys.add(`${c.branch}|${c.portal}|${c.businessClaimKey}`)
  }
  return {
    totalSourceRows: fsb.length,
    missingServiceDate: missing,
    invalidServiceDate: invalid,
    uniqueBusinessClaims: keys.size,
    duplicateSrRows: Math.max(0, withPeriod - keys.size),
    settledFromReport: settledKeys.size,
    acceptedNotSettled: [...acceptedOpenKeys].filter((k) => !settledKeys.has(k)).length,
  }
}

function ageingBucket(days: number): AgeingBucket {
  if (!Number.isFinite(days) || days < 0) return 'unknown'
  if (days <= 7) return '0-7'
  if (days <= 15) return '8-15'
  if (days <= 30) return '16-30'
  return '31+'
}

function computeAgeingDays(lodgedYmd: string | null, cutOff: Date): number {
  if (!lodgedYmd) return -1
  const d = parseIst(lodgedYmd)
  if (isNaN(d.getTime())) return -1
  const diff = cutOff.getTime() - d.getTime()
  return Math.max(0, Math.floor(diff / (86400000)))
}

function vinSuffix(chassis: string): string {
  const c = str(chassis).replace(/\s/g, '')
  if (c.length < 6) return c || '—'
  return `…${c.slice(-6)}`
}

export function normalizeWorkflowRow(
  row: WarrantySourceRow,
  sourceCategory: string,
  tableName: string,
  cutOff: Date,
): WarrantyDashboardClaim {
  const portal = inferPortal(row)
  const branch = canonicalReportBranch(row.branch, row.location)
  const rawStatus = str(row.claim_status) || str(row.sr_status)
  const reportingStatus = mapReportingStatus(rawStatus, sourceCategory)
  const dashboardType = classifyWorkflowClaim(sourceCategory, row)
  const parts = toNum(row.material_amount) || toNum(row.total_material_amount_jc)
  const labour = toNum(row.labour_amount) || toNum(row.total_labour_amount_jc)
  const spl = toNum(row.spl_labour_chgs) || toNum(row.total_spl_lab_charges_jc) || toNum(row.spl_labour_charge_jc)
  const misc = toNum(row.misc_chgs)
  let claimedAmount = parts + labour + spl + misc
  const totalJc = toNum(row.total_amount) || toNum(row.total_amount_jc)
  const claimedTotal = toNum(row.claimed_total_amount)
  if (sourceCategory === 'AMC' && claimedTotal > 0) claimedAmount = claimedTotal
  else if ((sourceCategory === 'Warranty Claim' || sourceCategory === 'Updation' || sourceCategory === 'PDI Claim') && totalJc > 0) claimedAmount = totalJc

  const settled = reportingStatus === 'settled'
  let settledAmount = 0
  let partsSettled = 0
  let labourSettled = 0
  let settlementEvidenceMissing = settled
  const rejectedAmount = reportingStatus === 'rejected' ? claimedAmount : 0
  const pendingRecovery =
    reportingStatus === 'approved' || reportingStatus === 'in_review' || reportingStatus === 'awaiting_info'
      ? Math.max(0, claimedAmount - settledAmount)
      : 0
  const settlementShortfall =
    reportingStatus === 'settled' && settledAmount > 0 && settledAmount < claimedAmount
      ? claimedAmount - settledAmount
      : 0

  const isFsb = normalizeText(sourceCategory) === 'fsb'
  const serviceDateRaw = str(row.service_date)
  const invoiceDateYmd = isFsb
    ? resolveWarrantyReportDateYmd({ invoiceDate: str(row.invoice_date) })
    : null
  const serviceDateYmd = isFsb ? fsbReportingPeriodYmdFromRow(row) : null
  const fsbServiceDateMissing = isFsb && !serviceDateRaw
  const fsbServiceDateInvalid = isFsb && Boolean(serviceDateRaw) && !serviceDateYmd
  const reportingPeriodYmd = reportingPeriodYmdFromRow(row, sourceCategory)
  const lodgedYmd = isFsb ? null : lodgedYmdFromRow(row)
  const ageingDays = isFsb ? -1 : computeAgeingDays(lodgedYmd, cutOff)

  const sr = str(row.sr)
  const isPdiClaimData = tableName === PDI_CLAIM_TABLE
  const businessClaimKey = isFsb
    ? normalizeFsbBusinessClaimKey(sr, row.id)
    : `${tableName}:${row.id}`
  const jobCard = isFsb
    ? sr || `row-${row.id}`
    : str(row.job_card_no) || str(row.job_card_number_number) || str(row.tmcv_job_card_id) || str(row.job_no) || `row-${row.id}`

  const settlementDate =
    isFsb || !settled || !lodgedYmd ? null : lodgedYmd

  return {
    claimKey: `${tableName}:${row.id}`,
    sourceTable: tableName,
    sourceId: row.id,
    sourceCategory,
    dashboardType,
    branch,
    location: str(row.location),
    portal,
    dealerCode: inferDealerCode(row.branch, portal),
    jobCardNumber: jobCard,
    // PDI Claim Data: the SR # is the claim identity. It is not a job card, so jobCardNumber stays `row-<id>` and the
    // claim is never matched to job cards, WC rows or settlement lines (no verified relationship).
    claimNumber: (isPdiClaimData && sr) || str(row.prowac_no) || str(row.invoice_no) || sr || jobCard,
    registration: str(row.registration_number),
    vinSuffix: vinSuffix(str(row.chassis_no) || str(row.chassis_number)),
    model: str(row.parent_product_line_name) || str(row.chassis_type),
    odometer: str(row.kms) || str(row.odometer),
    rawStatus,
    reportingStatus,
    isOpen: isOpenReportingStatus(reportingStatus),
    lodgedDate: lodgedYmd ? resolveWarrantyReportDateIso({ pcrCreationDate: lodgedYmd }) : null,
    lodgedYmd,
    reportingPeriodYmd,
    invoiceDateYmd,
    serviceDateYmd,
    fsbServiceDateMissing,
    fsbServiceDateInvalid,
    businessClaimKey,
    approvalDate: null,
    settlementDate,
    claimedAmount,
    settledAmount,
    partsClaimed: parts,
    partsSettled,
    labourClaimed: labour + spl,
    labourSettled,
    rejectedAmount,
    pendingRecovery,
    settlementShortfall,
    ageingDays,
    ageingBucket: ageingBucket(ageingDays),
    rejectionReason: str(row.vcm_comments) || str(row.sap_comments) || str(row.tml_comments),
    sourceFileName: str(row.source_file_name),
    importedAt: row.created_at,
    postingDocumentNumber: str(row.posting_document_number),
    prowacNo: str(row.prowac_no),
    jobCode: '',
    partDescription: str(row.part_description) || str(row.complaint_desc) || str(row.product_name),
    settlementEvidenceMissing,
    chassisNumber: normalizeChassis(str(row.chassis_no) || str(row.chassis_number)),
    sourceClaimRef: normalizeDmsNumber(
      str(row.pcr_claim) || str(row.goodwill_request_number) || str(row.prowac) || str(row.prowac_no),
    ),
    complaint: normalizeText(row.complaint_desc ?? ''),
    ...(isPdiClaimData || isFsb
      ? {
          srStatus: str(row.sr_status),
          serviceCode: normalizeFsbServiceNo(str(row.service_type)),
          fsbFiDocument: fsbFiDocumentFromComments(str(row.vcm_comments)),
        }
      : {}),
  }
}

function normalizeChassis(value: string): string {
  return value.replace(/\s+/g, '').toUpperCase()
}

/** "0003" / "3" / "3rd Free Service" → "3". */
export function normalizeFsbServiceNo(value: string): string {
  const m = str(value).match(/\d+/)
  return m ? String(Number(m[0])) : ''
}

/** FSB Settlement report service type → category: "001"/"0002"/"3" → FSB, "004"/"0004" → PDI. */
export function fsbSettlementCategory(serviceType: string): FsbSettlementCategory {
  const n = normalizeFsbServiceNo(serviceType)
  if (n === '1' || n === '2' || n === '3') return 'FSB'
  if (n === '4') return 'PDI'
  return 'UNKNOWN'
}

/** "FSB FI Document 1601741293 posted." → "1601741293". */
export function fsbFiDocumentFromComments(comments: string): string {
  const text = str(comments)
  const labelled = text.match(/document\D{0,5}(\d{8,12})/i)
  if (labelled) return labelled[1]!
  const bare = text.match(/\b(\d{10})\b/)
  return bare ? bare[1]! : ''
}

function fsbSettlementDateYmd(raw: string): string | null {
  const v = str(raw)
  if (!v) return null
  if (/^\d{4}-\d{2}-\d{2}/.test(v)) return v.slice(0, 10)
  return resolveWarrantyReportDateYmd({ invoiceDate: v })
}

export function parseFsbSettlementRow(row: WarrantySourceRow): FsbSettlementLine {
  return {
    lineKey: `${FSB_SETTLEMENT_TABLE}:${row.id}`,
    category: fsbSettlementCategory(str(row.service_type)),
    sourceId: row.id,
    branch: canonicalReportBranch(row.branch, row.location),
    portal: inferPortal(row),
    documentNumber: str(row.bill_acceptance_document_number).replace(/\D/g, ''),
    chassisNumber: normalizeChassis(str(row.chassis_number)),
    serviceNo: normalizeFsbServiceNo(str(row.service_type)),
    jobCardNumber: str(row.jc_number),
    amount: toNum(row.labour_value_excluding_tax),
    billDateYmd: fsbSettlementDateYmd(str(row.bill_date)),
    serviceDateYmd: fsbSettlementDateYmd(str(row.service_date)),
    model: str(row.model),
    kms: str(row.kms),
  }
}

/** Normalises DMS job card / SR numbers for matching ("JC-MbtPlt-JP1-…" vs "JC-MBTPLT-JP1-…"). */
export function normalizeDmsNumber(value: string): string {
  return str(value).replace(/\s+/g, '').toUpperCase()
}

/**
 * Links FSB settlement report lines to FSB claims and marks those claims settled with the paid labour value.
 * Only service types 001–003 are FSB; 004 (PDI) and unknown service types are counted but never linked.
 * 1. Job card: settlement JC number → SR number in DMS (psf_revenue_dms) → FSB claim with that SR.
 * 2. Fallback: bill acceptance document = FI document in the claim's VCM comments.
 * Both rules must point to exactly one SR; nothing is guessed. Every imported copy of a matched SR gets the
 * settlement, so the SR de-duplication in the rollup never double counts it.
 */
export function enrichFsbClaimsWithSettlement(
  claims: WarrantyDashboardClaim[],
  allLines: FsbSettlementLine[],
  jobCardToSr: Map<string, string>,
): { claims: WarrantyDashboardClaim[]; stats: FsbSettlementMatchStats } {
  const pdiLines = allLines.filter((l) => l.category === 'PDI')
  const unknownLines = allLines.filter((l) => l.category === 'UNKNOWN')
  const lines = allLines.filter((l) => l.category === 'FSB')
  const sum = (ls: FsbSettlementLine[]) => ls.reduce((t, l) => t + l.amount, 0)
  const stats: FsbSettlementMatchStats = {
    lines: lines.length,
    pdiLines: pdiLines.length,
    pdiAmount: sum(pdiLines),
    pdiLinkedToExistingClaims: 0,
    pdiClaimsFromReport: 0,
    unknownServiceTypeLines: unknownLines.length,
    unknownServiceTypeAmount: sum(unknownLines),
    matchedByJobCard: 0,
    matchedByDocument: 0,
    unmatched: 0,
    jobCardsNotInDms: lines.filter((l) => !jobCardToSr.has(normalizeDmsNumber(l.jobCardNumber))).length,
    matchedAmount: 0,
    unmatchedAmount: 0,
  }
  const fsb = claims.filter((c) => c.dashboardType === 'FSB')
  const srKey = (c: WarrantyDashboardClaim) => `${c.branch}|${c.portal}|${c.businessClaimKey}`
  const bySr = new Map<string, WarrantyDashboardClaim[]>()
  const byDoc = new Map<string, WarrantyDashboardClaim[]>()
  for (const c of fsb) {
    const sr = normalizeDmsNumber(c.businessClaimKey)
    bySr.set(sr, [...(bySr.get(sr) ?? []), c])
    if (c.fsbFiDocument) byDoc.set(c.fsbFiDocument, [...(byDoc.get(c.fsbFiDocument) ?? []), c])
  }

  type Alloc = { amount: number; billDates: string[]; documents: string[]; jobCards: string[] }
  const allocBySr = new Map<string, Alloc>()
  const add = (sr: string, line: FsbSettlementLine) => {
    const a = allocBySr.get(sr) ?? { amount: 0, billDates: [], documents: [], jobCards: [] }
    a.amount += line.amount
    if (line.billDateYmd) a.billDates.push(line.billDateYmd)
    if (line.documentNumber) a.documents.push(line.documentNumber)
    if (line.jobCardNumber) a.jobCards.push(line.jobCardNumber)
    allocBySr.set(sr, a)
    stats.matchedAmount += line.amount
  }
  const single = (hits: WarrantyDashboardClaim[] | undefined): string | null => {
    const keys = new Set((hits ?? []).map(srKey))
    return keys.size === 1 ? [...keys][0]! : null
  }

  for (const line of lines) {
    const sr = jobCardToSr.get(normalizeDmsNumber(line.jobCardNumber))
    const viaJobCard = sr ? single(bySr.get(sr)) : null
    if (viaJobCard) {
      add(viaJobCard, line)
      stats.matchedByJobCard += 1
      continue
    }
    const viaDocument = line.documentNumber ? single(byDoc.get(line.documentNumber)) : null
    if (viaDocument) {
      add(viaDocument, line)
      stats.matchedByDocument += 1
      continue
    }
    stats.unmatched += 1
    stats.unmatchedAmount += line.amount
  }

  return {
    stats,
    claims: claims.map((c) => {
      if (c.dashboardType !== 'FSB') return c
      const a = allocBySr.get(srKey(c))
      if (!a) return c
      const claimedAmount = c.claimedAmount > 0 ? c.claimedAmount : a.amount
      const labourClaimed = c.labourClaimed > 0 ? c.labourClaimed : a.amount
      return {
        ...c,
        reportingStatus: 'settled' as const,
        isOpen: false,
        claimedAmount,
        labourClaimed,
        settledAmount: a.amount,
        labourSettled: a.amount,
        rejectedAmount: 0,
        pendingRecovery: 0,
        settlementShortfall: claimedAmount > a.amount ? claimedAmount - a.amount : 0,
        settlementDate: a.billDates.sort().at(-1) ?? c.settlementDate,
        settlementEvidenceMissing: false,
        fsbSettlementDocument: a.documents.join(', '),
        fsbSettlementJobCard: a.jobCards.join(', '),
      }
    }),
  }
}

/**
 * Service type 004 lines of the FSB Settlement report are PDI settlements (paid labour per PDI job card).
 * Per branch + portal + job card: if a PDI claim is already imported (WC / PDI Claim Data / SPL) it is marked
 * settled with the paid amount; otherwise a settled PDI claim is built from the report line(s), so the PDI
 * rollup shows the money TML paid. Reporting period = service date (bill date when service date is missing).
 */
export function applyPdiSettlementLines(
  claims: WarrantyDashboardClaim[],
  allLines: FsbSettlementLine[],
): { claims: WarrantyDashboardClaim[]; linkedToExisting: number; createdFromReport: number } {
  type Agg = { lines: FsbSettlementLine[]; amount: number }
  const byKey = new Map<string, Agg>()
  for (const l of allLines) {
    if (l.category !== 'PDI') continue
    const key = settlementMatchKey(l.branch, l.portal, l.jobCardNumber || `doc-${l.documentNumber}-${l.sourceId}`)
    const a = byKey.get(key) ?? { lines: [], amount: 0 }
    a.lines.push(l)
    a.amount += l.amount
    byKey.set(key, a)
  }
  if (byKey.size === 0) return { claims, linkedToExisting: 0, createdFromReport: 0 }

  // The PDI claim report has no job card, so its claims are linked by FI document, then by chassis number.
  // Both must point to exactly one claim; nothing is guessed.
  const pdi = claims.filter((c) => c.dashboardType === 'PDI' && !isCancelledClaimRow(c))
  const jobCardKeys = new Set(pdi.map((c) => settlementMatchKey(c.branch, c.portal, c.jobCardNumber)))
  const groupBy = (f: (c: WarrantyDashboardClaim) => string | undefined) => {
    const m = new Map<string, WarrantyDashboardClaim[]>()
    for (const c of pdi) {
      const v = f(c)
      if (v) m.set(`${c.branch}|${c.portal}|${v}`, [...(m.get(`${c.branch}|${c.portal}|${v}`) ?? []), c])
    }
    return m
  }
  const byDoc = groupBy((c) => c.fsbFiDocument)
  const byChassis = groupBy((c) => c.chassisNumber)
  const keyByClaim = new Map<string, string>()
  const link = (index: Map<string, WarrantyDashboardClaim[]>, value: (l: FsbSettlementLine) => string) => {
    const done = new Set(keyByClaim.values())
    for (const [key, a] of byKey) {
      if (jobCardKeys.has(key) || done.has(key)) continue
      const l = a.lines.find((x) => value(x))
      const hits = l ? (index.get(`${l.branch}|${l.portal}|${value(l)}`) ?? []) : []
      if (hits.length === 1 && !keyByClaim.has(hits[0]!.claimKey)) keyByClaim.set(hits[0]!.claimKey, key)
    }
  }
  link(byDoc, (l) => l.documentNumber)
  link(byChassis, (l) => l.chassisNumber)

  const used = new Set<string>()
  let linkedToExisting = 0
  const out = claims.map((c) => {
    if (c.dashboardType !== 'PDI') return c
    const key = keyByClaim.get(c.claimKey) ?? settlementMatchKey(c.branch, c.portal, c.jobCardNumber)
    const a = byKey.get(key)
    if (!a) return c
    if (!used.has(key)) linkedToExisting += a.lines.length
    used.add(key)
    if (c.reportingStatus === 'settled' && c.settledAmount > 0) return c
    const billDate = a.lines.map((l) => l.billDateYmd).filter(Boolean).sort().at(-1) ?? null
    const claimedAmount = c.claimedAmount > 0 ? c.claimedAmount : a.amount
    const labourClaimed = c.labourClaimed > 0 ? c.labourClaimed : a.amount
    return {
      ...c,
      reportingStatus: 'settled' as const,
      isOpen: false,
      claimedAmount,
      labourClaimed,
      settledAmount: a.amount,
      labourSettled: a.amount,
      rejectedAmount: 0,
      pendingRecovery: 0,
      settlementShortfall: claimedAmount > a.amount ? claimedAmount - a.amount : 0,
      settlementDate: billDate ?? c.settlementDate,
      settlementEvidenceMissing: false,
      fsbSettlementDocument: a.lines.map((l) => l.documentNumber).filter(Boolean).join(', '),
      fsbSettlementJobCard: a.lines.map((l) => l.jobCardNumber).filter(Boolean).join(', '),
    }
  })

  let createdFromReport = 0
  for (const [key, a] of byKey) {
    if (used.has(key)) continue
    const first = a.lines[0]!
    const serviceYmd = a.lines.map((l) => l.serviceDateYmd).filter(Boolean).sort()[0] ?? null
    const billYmd = a.lines.map((l) => l.billDateYmd).filter(Boolean).sort().at(-1) ?? null
    const periodYmd = serviceYmd ?? billYmd
    const jobCard = first.jobCardNumber || first.documentNumber || `row-${first.sourceId}`
    createdFromReport += 1
    out.push({
      claimKey: `${FSB_SETTLEMENT_TABLE}:pdi:${key}`,
      sourceTable: FSB_SETTLEMENT_TABLE,
      sourceId: first.sourceId,
      sourceCategory: 'PDI Settlement',
      dashboardType: 'PDI',
      branch: first.branch,
      location: first.branch,
      portal: first.portal,
      dealerCode: inferDealerCode(first.branch, first.portal),
      jobCardNumber: jobCard,
      claimNumber: first.documentNumber || jobCard,
      registration: '',
      vinSuffix: vinSuffix(first.chassisNumber),
      model: first.model,
      odometer: first.kms,
      rawStatus: 'Settled (FSB Settlement report, service type 004)',
      reportingStatus: 'settled',
      isOpen: false,
      lodgedDate: periodYmd,
      lodgedYmd: periodYmd,
      reportingPeriodYmd: periodYmd,
      invoiceDateYmd: null,
      serviceDateYmd: serviceYmd,
      fsbServiceDateMissing: false,
      fsbServiceDateInvalid: false,
      businessClaimKey: `${FSB_SETTLEMENT_TABLE}:pdi:${key}`,
      approvalDate: null,
      settlementDate: billYmd,
      claimedAmount: a.amount,
      settledAmount: a.amount,
      partsClaimed: 0,
      partsSettled: 0,
      labourClaimed: a.amount,
      labourSettled: a.amount,
      rejectedAmount: 0,
      pendingRecovery: 0,
      settlementShortfall: 0,
      ageingDays: -1,
      ageingBucket: ageingBucket(-1),
      rejectionReason: '',
      sourceFileName: '',
      importedAt: '',
      postingDocumentNumber: '',
      prowacNo: '',
      jobCode: '',
      partDescription: '',
      settlementEvidenceMissing: false,
      fsbSettlementDocument: a.lines.map((l) => l.documentNumber).filter(Boolean).join(', '),
      fsbSettlementJobCard: a.lines.map((l) => l.jobCardNumber).filter(Boolean).join(', '),
    })
  }
  return { claims: out, linkedToExisting, createdFromReport }
}

/** DMS job card → SR number map (psf_revenue_dms), used to link FSB settlement lines to FSB claims. */
async function loadDmsJobCardSrMap(): Promise<Map<string, string>> {
  const map = new Map<string, string>()
  const pageSize = 2000
  let from = 0
  while (true) {
    const { data, error } = await supabase
      .from('psf_revenue_dms')
      .select('id,job_card_number,sr_number')
      .not('sr_number', 'is', null)
      .order('id', { ascending: true })
      .range(from, from + pageSize - 1)
    if (error) throw new Error(`psf_revenue_dms: ${error.message}`)
    const rows = (data as { job_card_number: string | null; sr_number: string | null }[] | null) ?? []
    for (const r of rows) {
      const jc = normalizeDmsNumber(r.job_card_number ?? '')
      const sr = normalizeDmsNumber(r.sr_number ?? '')
      if (jc && sr) map.set(jc, sr)
    }
    if (rows.length < pageSize) break
    from += pageSize
    if (from > 200_000) break
  }
  return map
}

export function isCancelledClaimRow(c: Pick<WarrantyDashboardClaim, 'rawStatus' | 'srStatus'>): boolean {
  const st = str(c.rawStatus).toLowerCase()
  const sr = str(c.srStatus ?? '').toLowerCase()
  return st.includes('cancel') || sr.includes('cancel')
}

/** Job cards with no remaining non-cancelled claims (genuine JC cancellation in workflow data). */
export function fullyCancelledJobCards(claims: WarrantyDashboardClaim[]): Set<string> {
  const byJc = new Map<string, { saw: boolean; active: boolean }>()
  for (const c of claims) {
    const jc = normalizeDmsNumber(c.jobCardNumber)
    if (!jc) continue
    if (!byJc.has(jc)) byJc.set(jc, { saw: false, active: false })
    byJc.get(jc)!.saw = true
    if (!isCancelledClaimRow(c)) byJc.get(jc)!.active = true
  }
  const out = new Set<string>()
  for (const [jc, v] of byJc) {
    if (v.saw && !v.active) out.add(jc)
  }
  return out
}

/** Drop individually cancelled claims only; keep other claims on the same job card. */
export function excludeIndividuallyCancelledClaims(claims: WarrantyDashboardClaim[]): {
  claims: WarrantyDashboardClaim[]
  excluded: number
  fullyCancelledJobCards: Set<string>
} {
  let excluded = 0
  const kept = claims.filter((c) => {
    if (isCancelledClaimRow(c)) {
      excluded += 1
      return false
    }
    return true
  })
  return { claims: kept, excluded, fullyCancelledJobCards: fullyCancelledJobCards(claims) }
}

export function splRowsToType(jobCode: string): DashboardClaimType | null {
  const code = str(jobCode).slice(0, 6)
  return SPL_JOB_TO_TYPE[code] ?? null
}

export function buildSplAggregates(
  splRows: Array<{
    id: number
    portal: string
    dealer_code: string
    job_card_number: string
    sap_claim: string
    job_code: string
    ndp: number
    labour_chgs: number
    spl_labour_chgs: number
    misc_chgs: number
    posting_document_number: string | null
    invc_date: string | null
  }>,
): SplAggregate[] {
  const map = new Map<string, SplAggregate>()
  for (const r of splRows) {
    const dtype = splRowsToType(r.job_code)
    if (!dtype) continue
    const portal: WarrantyReportPortal =
      r.portal === 'EV' ? 'EV' : r.portal === 'PV' ? 'PV' : resolveWarrantyPortal({ portal: r.portal, branch: r.dealer_code })
    const key = `${dtype}|${r.job_card_number}|${r.sap_claim || r.id}`
    const existing = map.get(key)
    const parts = (r.ndp || 0) + (r.misc_chgs || 0)
    const labour = (r.labour_chgs || 0) + (r.spl_labour_chgs || 0)
    const settled = parts + labour
    if (!existing) {
      map.set(key, {
        jobCardNumber: r.job_card_number,
        sapClaim: r.sap_claim,
        jobCode: str(r.job_code).slice(0, 6),
        branch: canonicalReportBranch(r.dealer_code, r.dealer_code),
        portal,
        dealerCode: str(r.dealer_code),
        dashboardType: dtype,
        settledAmount: settled,
        labourSettled: labour,
        partsSettled: parts,
        postingDocumentNumber: str(r.posting_document_number),
        invoiceDate: r.invc_date,
      })
    } else {
      existing.settledAmount += settled
      existing.labourSettled += labour
      existing.partsSettled += parts
    }
  }
  return [...map.values()]
}

export function mergeSplClaims(
  workflowClaims: WarrantyDashboardClaim[],
  splAggregates: SplAggregate[],
  cutOff: Date,
): WarrantyDashboardClaim[] {
  const covered = new Set(
    workflowClaims
      .filter((c) => c.dashboardType !== 'AMC' && c.dashboardType !== 'UNMAPPED')
      .map((c) => `${c.dashboardType}|${warrantyJobCardKey(c.jobCardNumber)}`),
  )
  const out = [...workflowClaims]
  for (const s of splAggregates) {
    if (covered.has(`${s.dashboardType}|${warrantyJobCardKey(s.jobCardNumber)}`)) continue
    const posted = Boolean(s.postingDocumentNumber && s.postingDocumentNumber !== '0')
    const reportingStatus: ReportingStatus = posted ? 'settled' : 'awaiting_info'
    const lodgedYmd = s.invoiceDate ? resolveWarrantyReportDateYmd({ invcDate: s.invoiceDate }) : null
    const ageingDays = computeAgeingDays(lodgedYmd, cutOff)
    out.push({
      claimKey: `spl:${s.dashboardType}:${s.jobCardNumber}:${s.sapClaim}`,
      sourceTable: 'warranty_spl_codes_data',
      sourceId: 0,
      sourceCategory: 'SPL',
      dashboardType: s.dashboardType,
      branch: s.branch,
      location: '',
      portal: s.portal,
      dealerCode: s.dealerCode,
      jobCardNumber: s.jobCardNumber,
      claimNumber: s.sapClaim || s.jobCardNumber,
      registration: '',
      vinSuffix: '—',
      model: '',
      odometer: '',
      rawStatus: posted ? 'Settled' : 'Created',
      reportingStatus,
      isOpen: isOpenReportingStatus(reportingStatus),
      lodgedDate: lodgedYmd,
      lodgedYmd,
      reportingPeriodYmd: lodgedYmd,
      invoiceDateYmd: lodgedYmd,
      serviceDateYmd: null,
      fsbServiceDateMissing: false,
      fsbServiceDateInvalid: false,
      businessClaimKey: `spl:${s.jobCardNumber}:${s.sapClaim}`,
      approvalDate: null,
      settlementDate: posted ? lodgedYmd : null,
      claimedAmount: s.settledAmount,
      settledAmount: posted ? s.settledAmount : 0,
      partsClaimed: s.partsSettled,
      partsSettled: posted ? s.partsSettled : 0,
      labourClaimed: s.labourSettled,
      labourSettled: posted ? s.labourSettled : 0,
      rejectedAmount: 0,
      pendingRecovery: posted ? 0 : s.settledAmount,
      settlementShortfall: 0,
      ageingDays,
      ageingBucket: ageingBucket(ageingDays),
      rejectionReason: '',
      sourceFileName: '',
      importedAt: '',
      postingDocumentNumber: s.postingDocumentNumber,
      prowacNo: '',
      jobCode: s.jobCode,
      partDescription: '',
      settlementEvidenceMissing: !posted,
    })
  }
  return out
}

export function settlementMatchKey(
  branch: string,
  portal: WarrantyReportPortal,
  jobCardNumber: string,
): string {
  return `${branch}|${portal}|${warrantyJobCardKey(jobCardNumber)}`
}

function normalizeSettlementRef(value: string): string {
  return str(value).replace(/\s+/g, '').toUpperCase()
}

function settlementLineMatchesClaim(line: SettlementLine, claim: WarrantyDashboardClaim): boolean {
  const prowac = normalizeSettlementRef(line.prowacNo)
  if (prowac) {
    if (normalizeSettlementRef(claim.prowacNo) === prowac) return true
    if (normalizeSettlementRef(claim.claimNumber) === prowac) return true
  }
  return false
}

function pickSettlementClaimTarget(
  line: SettlementLine,
  candidates: WarrantyDashboardClaim[],
): WarrantyDashboardClaim | null {
  if (candidates.length === 0) return null

  const prowacMatch = candidates.find((c) => settlementLineMatchesClaim(line, c))
  if (prowacMatch) return prowacMatch
  if (candidates.length === 1) return candidates[0]!

  const settled = candidates.filter((c) => c.reportingStatus === 'settled')
  const pool = settled.length > 0 ? settled : candidates
  return [...pool].sort((a, b) => b.claimedAmount - a.claimedAmount || a.sourceId - b.sourceId)[0] ?? null
}

export interface SettlementAllocationTotals {
  settledAmount: number
  partsSettled: number
  labourSettled: number
  postingYmds: string[]
  lineCount: number
}

/** Apply posted settlement-report lines to workflow claims (SPL-only claims already carry line amounts). */
export function enrichClaimsWithSettlementLines(
  claims: WarrantyDashboardClaim[],
  settlements: SettlementLine[],
): WarrantyDashboardClaim[] {
  const posted = settlements.filter((l) => l.isPosted)
  const claimsByKey = new Map<string, WarrantyDashboardClaim[]>()
  for (const c of claims) {
    if (c.sourceTable === 'warranty_spl_codes_data') continue
    const key = settlementMatchKey(c.branch, c.portal, c.jobCardNumber)
    if (!claimsByKey.has(key)) claimsByKey.set(key, [])
    claimsByKey.get(key)!.push(c)
  }

  const allocationByClaimKey = new Map<string, SettlementAllocationTotals>()
  const usedLineKeys = new Set<string>()

  const addToClaim = (claimKey: string, line: SettlementLine) => {
    if (usedLineKeys.has(line.lineKey)) return
    usedLineKeys.add(line.lineKey)
    const existing = allocationByClaimKey.get(claimKey) ?? {
      settledAmount: 0,
      partsSettled: 0,
      labourSettled: 0,
      postingYmds: [],
      lineCount: 0,
    }
    existing.settledAmount += line.settledAmount
    existing.partsSettled += line.partsAmount
    existing.labourSettled += line.labourAmount + line.splLabourAmount
    const ymd = resolveWarrantyReportDateYmd({
      postingDate: line.postingDate ?? undefined,
      invcDate: line.invoiceDate ?? undefined,
    })
    if (ymd) existing.postingYmds.push(ymd)
    existing.lineCount += 1
    allocationByClaimKey.set(claimKey, existing)
  }

  for (const line of posted) {
    const key = settlementMatchKey(line.branch, line.portal, line.jobCardNumber)
    const candidates = claimsByKey.get(key) ?? []
    const target = pickSettlementClaimTarget(line, candidates)
    if (!target) continue
    addToClaim(target.claimKey, line)
  }

  return claims.map((c) => {
    if (c.sourceTable === 'warranty_spl_codes_data') {
      return { ...c, settlementEvidenceMissing: false }
    }
    const alloc = allocationByClaimKey.get(c.claimKey)
    if (!alloc || alloc.lineCount === 0) return c

    const { settledAmount, partsSettled, labourSettled, postingYmds } = alloc
    const settlementDate = postingYmds.sort().at(-1) ?? c.settlementDate
    const settlementShortfall =
      c.claimedAmount > 0 && settledAmount > 0 && settledAmount < c.claimedAmount
        ? c.claimedAmount - settledAmount
        : 0
    const pendingRecovery =
      c.isOpen && c.claimedAmount > settledAmount ? Math.max(0, c.claimedAmount - settledAmount) : c.pendingRecovery

    return {
      ...c,
      settledAmount,
      partsSettled,
      labourSettled,
      settlementDate,
      settlementShortfall,
      pendingRecovery,
      settlementEvidenceMissing: false,
    }
  })
}

export function parseSettlementRow(row: WarrantySourceRow): SettlementLine {
  const portal = inferPortal(row)
  const parts = toNum(row.list_price) || toNum(row.ndp)
  const labour = toNum(row.labour_chgs)
  const spl = toNum(row.spl_labour_chgs)
  const misc = toNum(row.misc_chgs)
  const settledAmount = parts + labour + spl + misc
  const posting = str(row.posting_document_number)
  const isPosted = posting !== '' && posting !== '0'
  return {
    lineKey: `${SETTLEMENT_TABLE}:${row.id}`,
    sourceId: row.id,
    branch: canonicalReportBranch(row.branch, row.location),
    portal,
    jobCardNumber: str(row.job_card_number_number),
    prowacNo: str(row.prowac_no),
    postingDocumentNumber: posting,
    claimedAmount: settledAmount,
    settledAmount: isPosted ? settledAmount : 0,
    partsAmount: parts,
    labourAmount: labour,
    splLabourAmount: spl,
    invoiceDate: resolveWarrantyReportDateIso({
      invcDate: str(row.invc_date_yyyy_mm_dd),
      postingDate: str(row.posting_date_yyyy_mm_dd),
      tmlReference: str(row.tml_reference_number),
    }),
    postingDate: str(row.posting_date_yyyy_mm_dd) || null,
    isPosted,
    jobCode: str(row.job_code).slice(0, 6),
  }
}

async function fetchAllRows(tableName: string, selectCols: string): Promise<WarrantySourceRow[]> {
  const pageSize = 2000
  let from = 0
  const allRows: WarrantySourceRow[] = []
  while (true) {
    const { data, error } = await supabase
      .from(tableName)
      .select(selectCols)
      .order('id', { ascending: true })
      .range(from, from + pageSize - 1)
    if (error) throw new Error(`${tableName}: ${error.message}`)
    const rows = (data as unknown as WarrantySourceRow[] | null) ?? []
    allRows.push(...rows)
    if (rows.length < pageSize) break
    from += pageSize
    if (from > 120_000) break
  }
  return allRows
}

export interface PdiOpenJobCardRow {
  dmsKey: string
  branch: string
  portal: 'PV' | 'EV' | 'UNKNOWN'
  jobCardNumber: string
  jobCardKey: string
  openedAt: string | null
  openedYmd: string | null
  registration: string
  chassisNumber: string
  vinSuffix: string
  model: string
  dmsStatus: string
  assignedTo: string
  ageingDays: number
  linkedClaimKey: string | null
  linkedClaimStatus: string | null
  submissionStatus: 'not_submitted' | 'submitted_open' | 'settled' | 'spl_unposted'
  pendingClaimAmount: number
  openForDays: number | null
}

export interface WarrantyDashboardPayload {
  claims: WarrantyDashboardClaim[]
  settlements: SettlementLine[]
  splAggregates: SplAggregate[]
  pdiOpenJobCards: PdiOpenJobCardRow[]
  coverage: SourceCoverageRow[]
  fsbSettlementMatch: FsbSettlementMatchStats
  /** Claim rows removed — individually cancelled status only (not invoice-level). */
  cancelledClaimsExcluded: number
  partConByCategory: PartConByManagementCategory
  partConImportRows: Array<{
    branch: string
    location: string | null
    portal: WarrantyReportPortal
    source_row_data: Record<string, unknown>
  }>
  partConRowCount: number
  loadedAt: Date
}

/** Match key for DMS ↔ warranty job card numbers (e.g. 2627-001788). */
export function warrantyJobCardKey(raw: string): string {
  const normalized = str(raw).toUpperCase().replace(/\s+/g, '')
  const match = normalized.match(/(\d{4}-\d{3,7})/)
  return match ? match[1] : normalized
}

function dmsBranchToReport(branch: string): { branch: string; portal: WarrantyReportPortal } {
  const b = str(branch)
  if (b === 'Sitapura EV') return { branch: 'Sitapura', portal: 'EV' }
  if (b === 'Sitapura PV') return { branch: 'Sitapura', portal: 'PV' }
  if (b === 'Ajmer Road') return { branch: 'Ajmer Road', portal: 'PV' }
  if (b.includes('Ajmer')) return { branch: 'Ajmer Road', portal: 'PV' }
  if (b.includes('EV')) return { branch: canonicalReportBranch(branch), portal: 'EV' }
  if (b.includes('PV') || b.includes('Sitapura')) return { branch: canonicalReportBranch(branch), portal: 'PV' }
  return { branch: canonicalReportBranch(branch), portal: 'UNKNOWN' }
}

interface DmsOpenJobCardRow {
  id: number
  branch: string
  job_card_number: string
  status: string | null
  vehicle_registration_number: string | null
  created_date_time: string | null
  closed_date_time: string | null
  sr_type: string | null
  parent_product_line: string | null
  product_line: string | null
  chassis_number: string | null
  sr_assigned_to: string | null
  kms: number | null
  open_for_days: number | null
  total_invoice_amount: number | null
  effective_total_estimate: number | null
}

async function loadDmsPdiOpenJobCards(): Promise<DmsOpenJobCardRow[]> {
  const acc: DmsOpenJobCardRow[] = []
  let from = 0
  while (true) {
    const { data, error } = await supabase
      .from('open_job_cards')
      .select(
        'id,branch,job_card_number,status,vehicle_registration_number,created_date_time,closed_date_time,sr_type,parent_product_line,product_line,chassis_number,kms,open_for_days,total_invoice_amount,effective_total_estimate,sr_assigned_to',
      )
      .ilike('sr_type', 'PDI')
      .is('closed_date_time', null)
      .order('id', { ascending: true })
      .range(from, from + 999)
    if (error) throw new Error(`open_job_cards: ${error.message}`)
    const chunk = (data as DmsOpenJobCardRow[] | null) ?? []
    acc.push(...chunk)
    if (chunk.length < 1000) break
    from += 1000
  }
  return acc
}

export function buildPdiOpenJobCardReport(
  dmsRows: DmsOpenJobCardRow[],
  claims: WarrantyDashboardClaim[],
  splAggregates: SplAggregate[],
  cutOff: Date,
): PdiOpenJobCardRow[] {
  const pdiClaimsByKey = new Map<string, WarrantyDashboardClaim>()
  for (const c of claims) {
    if (c.dashboardType !== 'PDI') continue
    const key = warrantyJobCardKey(c.jobCardNumber)
    const existing = pdiClaimsByKey.get(key)
    if (!existing || c.claimedAmount > existing.claimedAmount) pdiClaimsByKey.set(key, c)
  }

  const splPdiByKey = new Map<string, SplAggregate>()
  for (const s of splAggregates) {
    if (s.dashboardType !== 'PDI') continue
    const key = warrantyJobCardKey(s.jobCardNumber)
    splPdiByKey.set(key, s)
  }

  return dmsRows.map((row) => {
    const { branch, portal } = dmsBranchToReport(row.branch)
    const jobCardKey = warrantyJobCardKey(row.job_card_number)
    const linked = pdiClaimsByKey.get(jobCardKey) ?? null
    const spl = splPdiByKey.get(jobCardKey) ?? null
    const openedYmd = row.created_date_time ? isoInstantToCalendarYmd(row.created_date_time) : null
    const ageingDays =
      row.open_for_days ??
      (openedYmd ? computeAgeingDays(openedYmd, cutOff) : -1)

    let submissionStatus: PdiOpenJobCardRow['submissionStatus'] = 'not_submitted'
    if (linked) {
      submissionStatus = linked.reportingStatus === 'settled' ? 'settled' : 'submitted_open'
    } else if (spl && !spl.postingDocumentNumber) {
      submissionStatus = 'spl_unposted'
    } else if (spl) {
      submissionStatus = 'settled'
    }

    const pendingFromDms = row.effective_total_estimate ?? row.total_invoice_amount ?? 0
    const pendingClaimAmount = linked
      ? linked.pendingRecovery || linked.claimedAmount - linked.settledAmount
      : pendingFromDms

    return {
      dmsKey: `open_job_cards:${row.id}`,
      branch,
      portal,
      jobCardNumber: row.job_card_number,
      jobCardKey,
      openedAt: row.created_date_time,
      openedYmd,
      registration: str(row.vehicle_registration_number),
      chassisNumber: str(row.chassis_number),
      vinSuffix: vinSuffix(str(row.chassis_number)),
      model: str(row.parent_product_line) || str(row.product_line),
      dmsStatus: str(row.status) || 'Open',
      assignedTo: str(row.sr_assigned_to),
      ageingDays: ageingDays < 0 ? 0 : ageingDays,
      linkedClaimKey: linked?.claimKey ?? null,
      linkedClaimStatus: linked ? statusLabelForExport(linked.reportingStatus) : null,
      submissionStatus,
      pendingClaimAmount: Math.max(0, pendingClaimAmount),
      openForDays: row.open_for_days,
    }
  })
}

export interface PdiOpenJobCardMetrics {
  outstanding: number
  openedInPeriod: number
  openToday: number
  pending1to3: number
  pending4to7: number
  pendingOver7: number
  avgPendingDays: number
  byBranchPortal: Array<{ branch: string; portal: WarrantyReportPortal; count: number }>
}

function pdiPendingDays(row: PdiOpenJobCardRow): number {
  const d = row.openForDays ?? row.ageingDays
  return Number.isFinite(d) && d >= 0 ? d : 0
}

export function computePdiOpenJobCardMetrics(
  rows: PdiOpenJobCardRow[],
  periodFrom: string | null,
  periodTo: string | null,
): PdiOpenJobCardMetrics {
  const openedInPeriodYmd = (ymd: string | null) => {
    if (!ymd) return false
    if (!periodFrom && !periodTo) return true
    if (periodFrom && ymd < periodFrom) return false
    if (periodTo && ymd > periodTo) return false
    return true
  }

  let sumDays = 0
  let openToday = 0
  let pending1to3 = 0
  let pending4to7 = 0
  let pendingOver7 = 0
  let openedInPeriod = 0
  const byBranchPortal = new Map<string, number>()

  for (const row of rows) {
    const days = pdiPendingDays(row)
    sumDays += days
    if (days === 0) openToday += 1
    else if (days <= 3) pending1to3 += 1
    else if (days <= 7) pending4to7 += 1
    else pendingOver7 += 1
    if (openedInPeriodYmd(row.openedYmd)) openedInPeriod += 1
    const bk = `${row.branch}|${row.portal}`
    byBranchPortal.set(bk, (byBranchPortal.get(bk) ?? 0) + 1)
  }

  return {
    outstanding: rows.length,
    openedInPeriod,
    openToday,
    pending1to3,
    pending4to7,
    pendingOver7,
    avgPendingDays: rows.length ? sumDays / rows.length : 0,
    byBranchPortal: [...byBranchPortal.entries()].map(([k, count]) => {
      const sep = k.lastIndexOf('|')
      const branch = k.slice(0, sep)
      const portal = k.slice(sep + 1) as WarrantyReportPortal
      return { branch, portal, count }
    }),
  }
}

function statusLabelForExport(s: ReportingStatus): string {
  const map: Record<ReportingStatus, string> = {
    in_review: 'In review',
    awaiting_info: 'Awaiting info',
    approved: 'Approved',
    settled: 'Settled',
    rejected: 'Rejected',
    unknown: 'Unknown',
  }
  return map[s]
}

const WARRANTY_DASHBOARD_CACHE_KEY = 'warranty-dashboard-payload-v6'
const WARRANTY_DASHBOARD_CACHE_TTL_MS = 10 * 60 * 1000

type SplRow = {
  id: number
  portal: string
  dealer_code: string
  job_card_number: string
  sap_claim: string
  job_code: string
  ndp: number
  labour_chgs: number
  spl_labour_chgs: number
  misc_chgs: number
  posting_document_number: string | null
  invc_date: string | null
}

async function loadSplRows(): Promise<SplRow[]> {
  const splSelect =
    'id,portal,dealer_code,job_card_number,sap_claim,job_code,ndp,labour_chgs,spl_labour_chgs,misc_chgs,posting_document_number,invc_date'
  let from = 0
  const splAcc: SplRow[] = []
  while (true) {
    const { data, error } = await supabase.from('warranty_spl_codes_data').select(splSelect).range(from, from + 999)
    if (error) throw new Error(`warranty_spl_codes_data: ${error.message}`)
    const chunk = (data as SplRow[] | null) ?? []
    splAcc.push(...chunk)
    if (chunk.length < 1000) break
    from += 1000
  }
  return splAcc
}

/**
 * PDI Claim Data uploads are the authoritative PDI claim population. A WC row classified as PDI (prowac PD /
 * PDI category) for the same branch, portal and job card is dropped so one claim is never counted twice.
 */
export function dedupePdiClaimSources(claims: WarrantyDashboardClaim[]): WarrantyDashboardClaim[] {
  const pdiKeys = new Set(
    claims
      // Only a real job card links a PDI claim to a WC row. The PDI claim report has none (jobCardNumber is the
      // `row-<id>` placeholder), so those claims never drop a WC row.
      .filter((c) => c.sourceTable === PDI_CLAIM_TABLE && !/^row-/i.test(c.jobCardNumber))
      .map((c) => `${c.branch}|${c.portal}|${warrantyJobCardKey(c.jobCardNumber)}`),
  )
  if (pdiKeys.size === 0) return claims
  return claims.filter(
    (c) =>
      c.sourceTable === PDI_CLAIM_TABLE ||
      c.dashboardType !== 'PDI' ||
      !pdiKeys.has(`${c.branch}|${c.portal}|${warrantyJobCardKey(c.jobCardNumber)}`),
  )
}

/**
 * Tata service type codes decide the category: 001/002/003 = FSB, 004 = PDI. The FSB claim export also carries the
 * 004 rows. Those already in PDI Claim Data (same SR) are dropped here; the rest become PDI claims. Rows with any
 * other or no code are left out of the rollups (UNMAPPED).
 */
export function applyFsbServiceCodeRule(claims: WarrantyDashboardClaim[], cutOff: Date): WarrantyDashboardClaim[] {
  const srKey = (c: WarrantyDashboardClaim, sr: string) => `${c.branch}|${c.portal}|${normalizeDmsNumber(sr)}`
  const pdiSrs = new Set(
    claims.filter((c) => c.sourceTable === PDI_CLAIM_TABLE).map((c) => srKey(c, c.claimNumber)),
  )
  const out: WarrantyDashboardClaim[] = []
  for (const c of claims) {
    if (c.dashboardType !== 'FSB') {
      out.push(c)
      continue
    }
    const category = fsbSettlementCategory(c.serviceCode ?? '')
    if (category === 'FSB') out.push(c)
    else if (category === 'UNKNOWN') out.push({ ...c, dashboardType: 'UNMAPPED' })
    else if (!pdiSrs.has(srKey(c, c.businessClaimKey))) {
      const ageingDays = computeAgeingDays(c.serviceDateYmd, cutOff)
      out.push({
        ...c,
        dashboardType: 'PDI',
        lodgedYmd: c.serviceDateYmd,
        lodgedDate: c.serviceDateYmd ? resolveWarrantyReportDateIso({ pcrCreationDate: c.serviceDateYmd }) : null,
        ageingDays,
        ageingBucket: ageingBucket(ageingDays),
      })
    }
  }
  return out
}

const REPEAT_IMPORT_TABLES = new Set<string>([
  'warranty_wc_data',
  'warranty_updation_claim_data',
  'warranty_goodwill_data',
  'warranty_amc_data',
])

/**
 * A changed status or export layout is stored as a new row, so one claim can be imported many times. Keeps the
 * newest row per claim: SR for FSB exports, job card + Tata reference for the others. Rows without a reference
 * are matched on job card + complaint, and give way to a newer row of that job card and complaint which has one.
 * When the newest row has no amount, the last known claimed amount is kept.
 */
export function keepLatestImportedClaims(claims: WarrantyDashboardClaim[]): WarrantyDashboardClaim[] {
  const keyOf = (c: WarrantyDashboardClaim): string | null => {
    const scope = `${c.sourceTable}|${c.branch}|${c.portal}`
    if (c.sourceTable === 'warranty_fsb_data') return `${scope}|${c.businessClaimKey}`
    if (!REPEAT_IMPORT_TABLES.has(c.sourceTable) || /^row-/i.test(c.jobCardNumber)) return null
    const jc = normalizeDmsNumber(c.jobCardNumber)
    return c.sourceClaimRef ? `${scope}|${jc}|ref:${c.sourceClaimRef}` : `${scope}|${jc}|text:${c.complaint ?? ''}`
  }
  const textKey = (c: WarrantyDashboardClaim) =>
    `${c.sourceTable}|${c.branch}|${c.portal}|${normalizeDmsNumber(c.jobCardNumber)}|${c.complaint ?? ''}`

  const latest = new Map<string, WarrantyDashboardClaim>()
  const newestWithRef = new Map<string, number>()
  for (const c of [...claims].sort((a, b) => a.sourceId - b.sourceId)) {
    const key = keyOf(c)
    if (!key) continue
    const prev = latest.get(key)
    latest.set(
      key,
      prev && c.claimedAmount === 0 && prev.claimedAmount > 0
        ? {
            ...c,
            claimedAmount: prev.claimedAmount,
            partsClaimed: prev.partsClaimed,
            labourClaimed: prev.labourClaimed,
            rejectedAmount: c.reportingStatus === 'rejected' ? prev.claimedAmount : 0,
            pendingRecovery: c.isOpen ? prev.claimedAmount : 0,
          }
        : c,
    )
    if (c.sourceClaimRef && c.complaint) newestWithRef.set(textKey(c), c.sourceId)
  }
  const out: WarrantyDashboardClaim[] = []
  for (const c of claims) {
    const key = keyOf(c)
    if (!key) {
      out.push(c)
      continue
    }
    const winner = latest.get(key)!
    if (winner.claimKey !== c.claimKey) continue
    const superseded =
      c.sourceTable !== 'warranty_fsb_data' && !c.sourceClaimRef && (newestWithRef.get(textKey(c)) ?? -1) > c.sourceId
    if (!superseded) out.push(winner)
  }
  return out
}

export function invalidateWarrantyDashboardCache(): void {
  ttlCache.invalidate(WARRANTY_DASHBOARD_CACHE_KEY)
}

async function loadPartConImportRows(): Promise<
  Array<{
    branch: string
    location: string | null
    portal: string
    source_file_name: string | null
    created_at: string
    source_row_data: Record<string, unknown>
  }>
> {
  try {
    const data = await fetchAllRows(
      PART_CON_TABLE,
      'id,branch,location,portal,source_file_name,created_at,source_row_data',
    )
    return (data as unknown as Array<{
      branch: string
      location: string | null
      portal: string
      source_file_name: string | null
      created_at: string
      source_row_data: Record<string, unknown>
    }>).map((r) => ({
      ...r,
      source_row_data: (r.source_row_data ?? {}) as Record<string, unknown>,
    }))
  } catch {
    return []
  }
}

async function fetchWarrantyDashboardPayloadUncached(cutOff: Date): Promise<WarrantyDashboardPayload> {
  const workflowRows: WarrantyDashboardClaim[] = []
  const coverage: SourceCoverageRow[] = []

  const [workflowBatches, settlementRaw, splAcc, dmsPdi, fsbSettlementRaw, dmsJobCardSr, partConRaw] = await Promise.all([
    Promise.all(
      WORKFLOW_SOURCE_TABLES.map(async ({ tableName, category }) => {
        const data = await fetchAllRows(tableName, TABLE_FLAT_SELECTS[tableName])
        return { tableName, category, data }
      }),
    ),
    fetchAllRows(SETTLEMENT_TABLE, TABLE_FLAT_SELECTS[SETTLEMENT_TABLE]),
    loadSplRows(),
    loadDmsPdiOpenJobCards(),
    fetchAllRows(FSB_SETTLEMENT_TABLE, TABLE_FLAT_SELECTS[FSB_SETTLEMENT_TABLE]),
    loadDmsJobCardSrMap(),
    loadPartConImportRows(),
  ])

  for (const { tableName, category, data } of workflowBatches) {
    const byBranch = new Map<string, WarrantySourceRow[]>()
    for (const row of data) {
      const b = canonicalReportBranch(row.branch, row.location)
      if (!byBranch.has(b)) byBranch.set(b, [])
      byBranch.get(b)!.push(row)
      workflowRows.push(normalizeWorkflowRow(row, category, tableName, cutOff))
    }
    for (const [branch, rows] of byBranch) {
      let minY: string | null = null
      let maxY: string | null = null
      let latestImport: string | null = null
      for (const r of rows) {
        const y = reportingPeriodYmdFromRow(r, category)
        if (y && (!minY || y < minY)) minY = y
        if (y && (!maxY || y > maxY)) maxY = y
        if (r.created_at && (!latestImport || r.created_at > latestImport)) latestImport = r.created_at
      }
      coverage.push({
        tableName,
        branch,
        rowCount: rows.length,
        latestImportAt: latestImport,
        minLodgedYmd: minY,
        maxLodgedYmd: maxY,
      })
    }
  }

  const settlements = settlementRaw.map(parseSettlementRow)
  for (const branch of new Set(settlements.map((s) => s.branch))) {
    const rows = settlementRaw.filter((r) => canonicalReportBranch(r.branch, r.location) === branch)
    coverage.push({
      tableName: SETTLEMENT_TABLE,
      branch,
      rowCount: rows.length,
      latestImportAt: rows.reduce<string | null>((m, r) => (!m || r.created_at > m ? r.created_at : m), null),
      minLodgedYmd: null,
      maxLodgedYmd: null,
    })
  }

  const fsbSettlementLines = fsbSettlementRaw.map(parseFsbSettlementRow)
  for (const branch of new Set(fsbSettlementLines.map((l) => l.branch))) {
    const rows = fsbSettlementRaw.filter((r) => canonicalReportBranch(r.branch, r.location) === branch)
    coverage.push({
      tableName: FSB_SETTLEMENT_TABLE,
      branch,
      rowCount: rows.length,
      latestImportAt: rows.reduce<string | null>((m, r) => (!m || r.created_at > m ? r.created_at : m), null),
      minLodgedYmd: null,
      maxLodgedYmd: null,
    })
  }

  const splAggregates = buildSplAggregates(splAcc)
  const merged = mergeSplClaims(
    dedupePdiClaimSources(applyFsbServiceCodeRule(keepLatestImportedClaims(workflowRows), cutOff)),
    splAggregates,
    cutOff,
  )
  const withSettlementLines = enrichClaimsWithSettlementLines(merged, settlements)
  const { claims: fsbEnriched, stats: fsbSettlementMatch } = enrichFsbClaimsWithSettlement(
    withSettlementLines,
    fsbSettlementLines,
    dmsJobCardSr,
  )
  const pdiApplied = applyPdiSettlementLines(fsbEnriched, fsbSettlementLines)
  const beforeCancel = pdiApplied.claims
  fsbSettlementMatch.pdiLinkedToExistingClaims = pdiApplied.linkedToExisting
  fsbSettlementMatch.pdiClaimsFromReport = pdiApplied.createdFromReport
  const cancelFilter = excludeIndividuallyCancelledClaims(beforeCancel)
  const claims = cancelFilter.claims
  const partConByCategory = buildPartConByCategory(
    partConRaw,
    MANAGEMENT_CATEGORY_LIST,
    cancelFilter.fullyCancelledJobCards,
  )
  const pdiOpenJobCards = buildPdiOpenJobCardReport(dmsPdi, claims, splAggregates, cutOff)

  if (partConRaw.length > 0) {
    for (const branch of new Set(partConRaw.map((r) => canonicalReportBranch(r.branch, r.location)))) {
      const rows = partConRaw.filter((r) => canonicalReportBranch(r.branch, r.location) === branch)
      coverage.push({
        tableName: PART_CON_TABLE,
        branch,
        rowCount: rows.length,
        latestImportAt: rows.reduce<string | null>((m, r) => (!m || r.created_at > m ? r.created_at : m), null),
        minLodgedYmd: null,
        maxLodgedYmd: null,
      })
    }
  }

  return {
    claims,
    settlements,
    splAggregates,
    pdiOpenJobCards,
    coverage,
    fsbSettlementMatch,
    cancelledClaimsExcluded: cancelFilter.excluded,
    partConByCategory,
    partConImportRows: partConRaw.map((r) => ({
      branch: canonicalReportBranch(r.branch, r.location),
      location: r.location,
      portal: (r.portal === 'EV' ? 'EV' : r.portal === 'PV' ? 'PV' : 'UNKNOWN') as WarrantyReportPortal,
      source_row_data: r.source_row_data ?? {},
    })),
    partConRowCount: partConRaw.length,
    loadedAt: cutOff,
  }
}

export async function loadWarrantyDashboardPayload(
  cutOff = new Date(),
  options?: { bypassCache?: boolean },
): Promise<WarrantyDashboardPayload> {
  if (!options?.bypassCache) {
    const cached = ttlCache.get<{ payload: WarrantyDashboardPayload; loadedAtIso: string }>(
      WARRANTY_DASHBOARD_CACHE_KEY,
    )
    if (cached?.payload) {
      return {
        ...cached.payload,
        cancelledClaimsExcluded: cached.payload.cancelledClaimsExcluded ?? 0,
        partConByCategory:
          cached.payload.partConByCategory ?? emptyPartConByCategory(MANAGEMENT_CATEGORY_LIST),
        partConImportRows: cached.payload.partConImportRows ?? [],
        partConRowCount: cached.payload.partConRowCount ?? 0,
        loadedAt: new Date(cached.loadedAtIso),
      }
    }
  }

  const payload = await fetchWarrantyDashboardPayloadUncached(cutOff)
  ttlCache.set(
    WARRANTY_DASHBOARD_CACHE_KEY,
    { payload, loadedAtIso: payload.loadedAt.toISOString() },
    WARRANTY_DASHBOARD_CACHE_TTL_MS,
  )
  return payload
}

export interface BranchScopeFilter {
  branch: string
  portal: 'ALL' | 'PV' | 'EV'
}

/** Decode Reports shell `branch` + optional `fuelType` into dashboard AND filters (Sitapura PV, ALL_EV, etc.). */
export function warrantyDashboardScopeFromBranch(
  branch: string,
  fuelType?: 'ALL' | 'PV' | 'EV',
): BranchScopeFilter {
  let scope: BranchScopeFilter
  if (!branch || branch === 'ALL') scope = { branch: 'ALL', portal: 'ALL' }
  else if (branch === 'ALL_PV') scope = { branch: 'ALL', portal: 'PV' }
  else if (branch === 'ALL_EV') scope = { branch: 'ALL', portal: 'EV' }
  else if (branch.endsWith(' PV')) scope = { branch: branch.replace(/ PV$/, ''), portal: 'PV' }
  else if (branch.endsWith(' EV')) scope = { branch: branch.replace(/ EV$/, ''), portal: 'EV' }
  else scope = { branch, portal: 'ALL' }

  if (scope.portal === 'ALL' && fuelType && fuelType !== 'ALL') {
    return { ...scope, portal: fuelType }
  }
  return scope
}

export function claimInBranchScope(claim: WarrantyDashboardClaim, scope: BranchScopeFilter): boolean {
  if (scope.branch !== 'ALL' && claim.branch !== scope.branch) return false
  if (scope.portal !== 'ALL') {
    if (claim.portal === 'UNKNOWN') return false
    if (claim.portal !== scope.portal) return false
  }
  return true
}

export function pdiJobCardInBranchScope(row: PdiOpenJobCardRow, scope: BranchScopeFilter): boolean {
  if (scope.branch !== 'ALL' && row.branch !== scope.branch) return false
  if (scope.portal !== 'ALL') {
    if (row.portal === 'UNKNOWN') return false
    if (row.portal !== scope.portal) return false
  }
  return true
}

export function claimMatchesPeriod(
  claim: WarrantyDashboardClaim,
  mode: 'submitted_in_period' | 'settled_in_period' | 'outstanding_cutoff',
  fromYmd: string | null,
  toYmd: string | null,
): boolean {
  if (!fromYmd && !toYmd) return true
  if (mode === 'settled_in_period') {
    const d = claim.settlementDate
    if (!d) return false
    if (fromYmd && d < fromYmd) return false
    if (toYmd && d > toYmd) return false
    return true
  }
  if (mode === 'outstanding_cutoff') {
    if (!claim.isOpen) return false
    const d = claim.reportingPeriodYmd
    if (!d) return false
    if (toYmd && d > toYmd) return false
    return true
  }
  const d = claim.reportingPeriodYmd
  if (!d) return false
  if (fromYmd && d < fromYmd) return false
  if (toYmd && d > toYmd) return false
  return true
}

export function applyDrillFilter(claims: WarrantyDashboardClaim[], drill: DashboardDrillFilter | null): WarrantyDashboardClaim[] {
  if (!drill) return claims
  return claims.filter((c) => {
    if (drill.branch && drill.branch !== 'ALL' && c.branch !== drill.branch) return false
    if (drill.claimType && drill.claimType !== 'ALL' && drill.claimType !== 'ALL_OPEN') {
      if (drill.claimType === 'AMC' && c.dashboardType !== 'AMC') return false
      if (drill.claimType !== 'AMC' && c.dashboardType !== drill.claimType) return false
    }
    if (drill.claimType === 'ALL_OPEN' && !c.isOpen) return false
    if (drill.reportingStatus === 'open' && !c.isOpen) return false
    if (drill.reportingStatus && drill.reportingStatus !== 'open' && c.reportingStatus !== drill.reportingStatus)
      return false
    if (drill.ageingBucket && c.ageingBucket !== drill.ageingBucket) return false
    if (drill.metric === 'total_claims') {
      if (c.dashboardType === 'AMC' || c.dashboardType === 'UNMAPPED') return false
      if (!ROLLUP_CLAIM_TYPES.includes(c.dashboardType as DashboardClaimType)) return false
    }
    if (drill.metric === 'settled_claims' && c.reportingStatus !== 'settled') return false
    if (drill.metric === 'open_claims' && !c.isOpen) return false
    if (drill.metric === 'rejected_claims' && c.reportingStatus !== 'rejected') return false
    if (drill.metric === 'settled_amount' && c.settledAmount <= 0) return false
    if (drill.metric === 'labour_settled' && c.labourSettled <= 0) return false
    if (drill.metric === 'labour_claimed' && c.labourClaimed <= 0) return false
    if (drill.metric === 'pending_recovery' && c.pendingRecovery <= 0) return false
    if (drill.metric === 'rejected_amount' && c.rejectedAmount <= 0) return false
    if (drill.metric === 'claimed_amount' && c.claimedAmount <= 0) return false
    if (drill.metric === 'submitted_claims' || drill.metric === 'partial_recovery') return true
    return true
  })
}

export const ROLLUP_CLAIM_TYPES: DashboardClaimType[] = [...DASHBOARD_CLAIM_TYPES]

export function rollupClaims(claims: WarrantyDashboardClaim[]): WarrantyDashboardClaim[] {
  const eligible = claims.filter(
    (c) => c.dashboardType !== 'AMC' && c.dashboardType !== 'UNMAPPED' && ROLLUP_CLAIM_TYPES.includes(c.dashboardType as DashboardClaimType),
  )
  return dedupeFsbRollupClaims(eligible)
}

export interface TypeBreakdownRow {
  type: DashboardClaimType
  code: string
  total: number
  settled: number
  approved: number
  inReview: number
  awaitingInfo: number
  rejected: number
  claimedAmount: number
  settledAmount: number
  partsAmount: number
  labourClaimed: number
  labourSettled: number
  rejectedAmount: number
}

export function computeTypeBreakdown(claims: WarrantyDashboardClaim[]): TypeBreakdownRow[] {
  const rollup = rollupClaims(claims)
  const codes: Record<DashboardClaimType, string> = {
    PDI: '01',
    FSB: '02',
    UPDATION: '03',
    GOODWILL: '04',
    WARRANTY: '05',
    'EXTENDED WARRANTY': '06',
    LOANER: '07',
    TYRE: '08',
    BATTERY: '09',
    'RUSTING CLAIM': '10',
  }
  return DASHBOARD_CLAIM_TYPES.map((type) => {
    const rows = rollup.filter((c) => c.dashboardType === type)
    return {
      type,
      code: codes[type],
      total: rows.length,
      settled: rows.filter((c) => c.reportingStatus === 'settled').length,
      approved: rows.filter((c) => c.reportingStatus === 'approved').length,
      inReview: rows.filter((c) => c.reportingStatus === 'in_review').length,
      awaitingInfo: rows.filter((c) => c.reportingStatus === 'awaiting_info').length,
      rejected: rows.filter((c) => c.reportingStatus === 'rejected').length,
      claimedAmount: rows.reduce((s, c) => s + c.claimedAmount, 0),
      settledAmount: rows.reduce((s, c) => s + c.settledAmount, 0),
      partsAmount: rows.reduce((s, c) => s + c.partsClaimed, 0),
      labourClaimed: rows.reduce((s, c) => s + c.labourClaimed, 0),
      labourSettled: rows.reduce((s, c) => s + c.labourSettled, 0),
      rejectedAmount: rows.reduce((s, c) => s + c.rejectedAmount, 0),
    }
  })
}

export interface OverviewMetrics {
  totalClaims: number
  openClaims: number
  settledClaims: number
  rejectedClaims: number
  claimedAmount: number
  settledAmount: number
  labourClaimed: number
  labourSettled: number
  pendingRecovery: number
  rejectedAmount: number
  settlementShortfall: number
  claimSettlementPct: number
  financialSettlementPct: number
}

export function computeOverviewMetrics(claims: WarrantyDashboardClaim[]): OverviewMetrics {
  const rollup = rollupClaims(claims)
  const totalClaims = rollup.length
  const openClaims = rollup.filter((c) => c.isOpen).length
  const settledClaims = rollup.filter((c) => c.reportingStatus === 'settled').length
  const rejectedClaims = rollup.filter((c) => c.reportingStatus === 'rejected').length
  const claimedAmount = rollup.reduce((s, c) => s + c.claimedAmount, 0)
  const settledAmount = rollup.reduce((s, c) => s + c.settledAmount, 0)
  const labourClaimed = rollup.reduce((s, c) => s + c.labourClaimed, 0)
  const labourSettled = rollup.reduce((s, c) => s + c.labourSettled, 0)
  const pendingRecovery = rollup.reduce((s, c) => s + c.pendingRecovery, 0)
  const rejectedAmount = rollup.reduce((s, c) => s + c.rejectedAmount, 0)
  const settlementShortfall = rollup.reduce((s, c) => s + c.settlementShortfall, 0)
  return {
    totalClaims,
    openClaims,
    settledClaims,
    rejectedClaims,
    claimedAmount,
    settledAmount,
    labourClaimed,
    labourSettled,
    pendingRecovery,
    rejectedAmount,
    settlementShortfall,
    claimSettlementPct: totalClaims ? (settledClaims / totalClaims) * 100 : 0,
    financialSettlementPct: claimedAmount ? (settledAmount / claimedAmount) * 100 : 0,
  }
}

export function reconcileBreakdownToOverview(
  breakdown: TypeBreakdownRow[],
  overview: OverviewMetrics,
): { ok: boolean; deltas: Record<string, number> } {
  const sum = (f: (r: TypeBreakdownRow) => number) => breakdown.reduce((s, r) => s + f(r), 0)
  const deltas = {
    totalClaims: sum((r) => r.total) - overview.totalClaims,
    claimedAmount: sum((r) => r.claimedAmount) - overview.claimedAmount,
    settledAmount: sum((r) => r.settledAmount) - overview.settledAmount,
  }
  const ok = Object.values(deltas).every((d) => Math.abs(d) < 0.01)
  return { ok, deltas }
}

export interface SourceReconciliationRow {
  sourceKey: string
  branch: string
  sourceRowCount: number
  dashboardClaimCount: number
  claimedAmount: number
  settledAmount: number
  partsClaimed: number
  labourClaimed: number
  rejectedAmount: number
  pendingRecovery: number
  splSupplementClaims: number
}

export interface FullReconciliationReport {
  generatedAt: string
  overview: OverviewMetrics
  breakdownReconciliation: ReturnType<typeof reconcileBreakdownToOverview>
  bySource: SourceReconciliationRow[]
  byBranch: Record<
    string,
    {
      rollupClaims: number
      claimedAmount: number
      settledAmount: number
      amcExcluded: number
      unmappedExcluded: number
    }
  >
  partWcClassification: { tyre: number; battery: number; unmapped: number }
  splDedup: { splAggregates: number; supplementalClaims: number; skippedDuplicates: number }
  pdiDms: { openJobCards: number; notSubmitted: number; submittedOpen: number }
  settlementLines: { total: number; postedAmount: number; unpostedAmount: number }
}

const REPORT_BRANCHES = ['Ajmer Road', 'Sitapura', 'Tonk', 'Shahpura', 'Unmapped'] as const

export function buildFullReconciliationReport(payload: WarrantyDashboardPayload): FullReconciliationReport {
  const { claims, settlements, splAggregates, pdiOpenJobCards } = payload
  const overview = computeOverviewMetrics(claims)
  const breakdown = computeTypeBreakdown(claims)
  const breakdownReconciliation = reconcileBreakdownToOverview(breakdown, overview)

  const bySource: SourceReconciliationRow[] = []
  const sourceTables = [...WORKFLOW_SOURCE_TABLES.map((t) => t.tableName), 'warranty_spl_codes_data']
  for (const tableName of sourceTables) {
    for (const branch of REPORT_BRANCHES) {
      const fromTable = claims.filter((c) => c.sourceTable === tableName && c.branch === branch)
      const sourceRowCount =
        tableName === 'warranty_spl_codes_data'
          ? splAggregates.filter((s) => s.branch === branch).length
          : payload.coverage.find((c) => c.tableName === tableName && c.branch === branch)?.rowCount ?? 0
      if (sourceRowCount === 0 && fromTable.length === 0) continue
      bySource.push({
        sourceKey: tableName,
        branch,
        sourceRowCount,
        dashboardClaimCount: fromTable.length,
        claimedAmount: fromTable.reduce((s, c) => s + c.claimedAmount, 0),
        settledAmount: fromTable.reduce((s, c) => s + c.settledAmount, 0),
        partsClaimed: fromTable.reduce((s, c) => s + c.partsClaimed, 0),
        labourClaimed: fromTable.reduce((s, c) => s + c.labourClaimed, 0),
        rejectedAmount: fromTable.reduce((s, c) => s + c.rejectedAmount, 0),
        pendingRecovery: fromTable.reduce((s, c) => s + c.pendingRecovery, 0),
        splSupplementClaims: tableName === 'warranty_spl_codes_data' ? fromTable.length : 0,
      })
    }
  }

  const settlementRaw = settlements
  bySource.push({
    sourceKey: SETTLEMENT_TABLE,
    branch: 'ALL',
    sourceRowCount: settlementRaw.length,
    dashboardClaimCount: settlementRaw.length,
    claimedAmount: settlementRaw.reduce((s, l) => s + l.claimedAmount, 0),
    settledAmount: settlementRaw.reduce((s, l) => s + l.settledAmount, 0),
    partsClaimed: settlementRaw.reduce((s, l) => s + l.partsAmount, 0),
    labourClaimed: settlementRaw.reduce((s, l) => s + l.labourAmount + l.splLabourAmount, 0),
    rejectedAmount: 0,
    pendingRecovery: settlementRaw.filter((l) => !l.isPosted).reduce((s, l) => s + l.claimedAmount, 0),
    splSupplementClaims: 0,
  })

  const byBranch: FullReconciliationReport['byBranch'] = {}
  for (const branch of REPORT_BRANCHES) {
    const rows = claims.filter((c) => c.branch === branch)
    byBranch[branch] = {
      rollupClaims: rollupClaims(rows).length,
      claimedAmount: rollupClaims(rows).reduce((s, c) => s + c.claimedAmount, 0),
      settledAmount: rollupClaims(rows).reduce((s, c) => s + c.settledAmount, 0),
      amcExcluded: rows.filter((c) => c.dashboardType === 'AMC').length,
      unmappedExcluded: rows.filter((c) => c.dashboardType === 'UNMAPPED').length,
    }
  }

  const partWc = claims.filter((c) => c.sourceTable === 'warranty_part_wc_data')
  const partWcClassification = {
    tyre: partWc.filter((c) => c.dashboardType === 'TYRE').length,
    battery: partWc.filter((c) => c.dashboardType === 'BATTERY').length,
    unmapped: partWc.filter((c) => c.dashboardType === 'UNMAPPED').length,
  }

  const supplementalClaims = claims.filter((c) => c.sourceTable === 'warranty_spl_codes_data').length
  const splDedup = {
    splAggregates: splAggregates.length,
    supplementalClaims,
    skippedDuplicates: Math.max(0, splAggregates.length - supplementalClaims),
  }

  const pdiDms = {
    openJobCards: pdiOpenJobCards.length,
    notSubmitted: pdiOpenJobCards.filter((p) => p.submissionStatus === 'not_submitted').length,
    submittedOpen: pdiOpenJobCards.filter((p) => p.submissionStatus === 'submitted_open' || p.submissionStatus === 'spl_unposted').length,
  }

  return {
    generatedAt: new Date().toISOString(),
    overview,
    breakdownReconciliation,
    bySource,
    byBranch,
    partWcClassification,
    splDedup,
    pdiDms,
    settlementLines: {
      total: settlements.length,
      postedAmount: settlements.filter((l) => l.isPosted).reduce((s, l) => s + l.settledAmount, 0),
      unpostedAmount: settlements.filter((l) => !l.isPosted).reduce((s, l) => s + l.claimedAmount, 0),
    },
  }
}

/** Validates workflow tables: one normalized claim per imported row (before SPL merge is tracked separately). */
export function reconcileWorkflowRowCounts(payload: WarrantyDashboardPayload): { ok: boolean; gaps: string[] } {
  const gaps: string[] = []
  for (const { tableName } of WORKFLOW_SOURCE_TABLES) {
    const expected = payload.coverage
      .filter((c) => c.tableName === tableName)
      .reduce((s, c) => s + c.rowCount, 0)
    const actual = payload.claims.filter(
      (c) => c.sourceTable === tableName && c.sourceId > 0,
    ).length
    if (expected !== actual) gaps.push(`${tableName}: db ${expected} vs claims ${actual}`)
  }
  return { ok: gaps.length === 0, gaps }
}