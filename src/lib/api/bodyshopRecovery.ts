import { supabase } from '../supabase'
import type { OverallStatus, RepairCard } from './bodyshopRepair'
import { settlementRpcError } from './bodyshopSettlement'

export interface DoRecoveryRow {
  repair_card_id: number
  job_card_no: string
  reg_number: string | null
  customer_name: string | null
  branch: string | null
  sa_name: string | null
  insurance_company: string | null
  insurance_policy_no?: string | null
  overall_status: string | null
  current_stage: number | null
  invoice_number: string | null
  invoice_date: string | null
  invoice_amount: number | null
  invoice_account: string | null
  do_amount: number | null
  do_released_amount: number | null
  insurance_due_amount: number
  /** Customer balance still due. Null when the settlement balance was not loaded. */
  customer_remaining_amount?: number | null
  customer_posted_amount?: number | null
  basic_amount?: number | null
  gst_amount?: number | null
  tds_amount?: number | null
  do_payment_status: string | null
  needs_accounts_review: boolean
  do_recovery_remark?: string | null
}

export interface RecoveryCaseDocument {
  doc_key: string
  file_name: string | null
  content_type: string | null
  drive_url: string | null
  drive_file_id: string | null
  storage_bucket: string | null
  storage_path: string | null
  uploaded_at: string | null
}

export interface RecoveryCase {
  repair_card_id: number
  job_card_no: string
  reg_number: string | null
  customer_name: string | null
  customer_phone: string | null
  customer_type: string | null
  branch: string | null
  sa_name: string | null
  insurance_company: string | null
  insurance_policy_no: string | null
  claim_intimation_no: string | null
  insurance_type: string | null
  insurance_valid_date: string | null
  invoice_number: string | null
  invoice_date: string | null
  invoice_amount: number | null
  invoice_account: string | null
  do_amount: number | null
  do_released_amount: number | null
  insurance_due_amount: number | null
  do_payment_status: string | null
  documents: RecoveryCaseDocument[]
}

export interface RecoveryExportCase {
  repair_card_id: number
  job_card_no: string
  reg_number: string | null
  customer_name: string | null
  customer_phone: string | null
  branch: string | null
  sa_name: string | null
  insurance_company: string | null
  insurance_policy_no: string | null
  claim_intimation_no: string | null
  invoice_number: string | null
  invoice_date: string | null
  invoice_amount: number | null
  invoice_account: string | null
  do_amount: number | null
  do_released_amount: number | null
  insurance_due_amount: number | null
  do_payment_status: string | null
  insurer_mismatch: boolean
  customer_posted_amount?: number | null
  do_recovery_remark?: string | null
}

export interface RecoveryExportLine {
  repair_card_id: number
  job_card_no: string
  reg_number: string | null
  component: string | null
  line_type: string | null
  amount: number | null
  reference: string | null
  remarks: string | null
  actor_email: string | null
  created_at: string | null
  is_reversed: boolean
}

export interface RecoveryExportDocument {
  repair_card_id: number
  job_card_no: string
  reg_number: string | null
  doc_key: string
  file_name: string | null
  drive_url: string | null
  storage_bucket: string | null
  storage_path: string | null
}

export interface RecoveryExportPayload {
  cases: RecoveryExportCase[]
  lines: RecoveryExportLine[]
  documents: RecoveryExportDocument[]
}

export function insurerPayerMismatch(
  policy: string | null | undefined,
  billTo: string | null | undefined,
): boolean {
  const strip = (raw: string) => {
    const lower = raw.trim().toLowerCase()
    const beforeCo = lower.split(/\s+c\/o\s+/)[0] ?? lower
    return beforeCo.replace(/^m\/s\.?\s+/, '').replace(/^the\s+/, '').trim()
  }
  const p = strip(String(policy ?? ''))
  const b = strip(String(billTo ?? ''))
  if (!p || !b) return false
  const p1 = p.split(/\s+/)[0] ?? ''
  const b1 = b.split(/\s+/)[0] ?? ''
  if (!p1 || !b1) return false
  return !b.includes(p1) && !p.includes(b1)
}

export function documentExportUrl(doc: {
  drive_url?: string | null
  storage_bucket?: string | null
  storage_path?: string | null
}): string {
  const drive = String(doc.drive_url ?? '').trim()
  if (drive) return drive
  const bucket = String(doc.storage_bucket ?? '').trim()
  const path = String(doc.storage_path ?? '').trim()
  if (bucket && path) return `storage://${bucket}/${path}`
  return ''
}

/** RPC list omits customer balance columns — merge from settlements (dashboard Customer O/s KPI). */
export async function attachSettlementCustomerBalances(rows: DoRecoveryRow[]): Promise<void> {
  if (rows.length === 0) return
  const byId = new Map<number, DoRecoveryRow>()
  for (const row of rows) byId.set(row.repair_card_id, row)

  const chunkSize = 400
  const ids = Array.from(byId.keys())
  for (let i = 0; i < ids.length; i += chunkSize) {
    const chunk = ids.slice(i, i + chunkSize)
    const { data, error } = await supabase
      .from('bodyshop_settlements')
      .select('repair_card_id, customer_remaining_amount, customer_posted_amount, do_recovery_remark')
      .in('repair_card_id', chunk)
    if (error) throw new Error(settlementRpcError(error))
    for (const raw of data ?? []) {
      const rec = raw as Record<string, unknown>
      const id = Number(rec.repair_card_id)
      const row = byId.get(id)
      if (!row) continue
      row.customer_remaining_amount =
        rec.customer_remaining_amount == null ? null : Number(rec.customer_remaining_amount)
      row.customer_posted_amount =
        rec.customer_posted_amount == null ? null : Number(rec.customer_posted_amount)
      if (row.do_recovery_remark == null && rec.do_recovery_remark != null) {
        row.do_recovery_remark = String(rec.do_recovery_remark)
      }
    }
  }
}

export async function listBodyshopDoRecovery(): Promise<DoRecoveryRow[]> {
  const { data, error } = await supabase.rpc('list_bodyshop_do_recovery')
  if (error) throw new Error(settlementRpcError(error))
  const rows = Array.isArray(data) ? (data as DoRecoveryRow[]) : []
  await attachSettlementCustomerBalances(rows)
  return rows
}

/** Scoped settlements for tracker/dashboard period — avoids org-wide `list_bodyshop_do_recovery`. */
export async function listDoRecoveryRowsForRepairCardIds(
  cardIds: number[],
  cardsById?: Map<number, Pick<RepairCard, 'id' | 'job_card_no' | 'reg_number' | 'customer_name' | 'branch' | 'sa_name' | 'insurance_company' | 'overall_status' | 'current_stage'>>,
): Promise<DoRecoveryRow[]> {
  const ids = Array.from(new Set(cardIds.filter((id) => Number.isFinite(id) && id > 0)))
  if (ids.length === 0) return []

  const out: DoRecoveryRow[] = []
  const chunkSize = 400
  for (let i = 0; i < ids.length; i += chunkSize) {
    const chunk = ids.slice(i, i + chunkSize)
    const { data, error } = await supabase
      .from('bodyshop_settlements')
      .select(
        'repair_card_id, job_card_no, invoice_number, invoice_date, invoice_amount, invoice_account, do_amount, do_released_amount, insurance_due_amount, do_payment_status, needs_accounts_review, do_recovery_remark, customer_remaining_amount, customer_posted_amount',
      )
      .in('repair_card_id', chunk)
    if (error) throw new Error(settlementRpcError(error))

    for (const raw of data ?? []) {
      const row = raw as Record<string, unknown>
      const repairCardId = Number(row.repair_card_id)
      const card = cardsById?.get(repairCardId)
      out.push({
        repair_card_id: repairCardId,
        job_card_no: String(row.job_card_no ?? card?.job_card_no ?? ''),
        reg_number: card?.reg_number ?? null,
        customer_name: card?.customer_name ?? null,
        branch: card?.branch ?? null,
        sa_name: card?.sa_name ?? null,
        insurance_company: card?.insurance_company ?? null,
        overall_status: card?.overall_status ?? null,
        current_stage: card?.current_stage ?? null,
        invoice_number: row.invoice_number == null ? null : String(row.invoice_number),
        invoice_date: row.invoice_date == null ? null : String(row.invoice_date),
        invoice_amount: row.invoice_amount == null ? null : Number(row.invoice_amount),
        invoice_account: row.invoice_account == null ? null : String(row.invoice_account),
        do_amount: row.do_amount == null ? null : Number(row.do_amount),
        do_released_amount: row.do_released_amount == null ? null : Number(row.do_released_amount),
        insurance_due_amount: Number(row.insurance_due_amount ?? 0),
        do_payment_status: row.do_payment_status == null ? null : String(row.do_payment_status),
        needs_accounts_review: Boolean(row.needs_accounts_review),
        do_recovery_remark: row.do_recovery_remark == null ? null : String(row.do_recovery_remark),
        customer_remaining_amount:
          row.customer_remaining_amount == null ? null : Number(row.customer_remaining_amount),
        customer_posted_amount: row.customer_posted_amount == null ? null : Number(row.customer_posted_amount),
      })
    }
  }
  return out
}

export function bodyshopDoRecoveryRemark(
  row: Pick<DoRecoveryRow, 'do_recovery_remark'>,
): string {
  return String(row.do_recovery_remark ?? '').trim()
}

export function isBodyshopDoRecoveryRemarkEditable(
  row: Pick<DoRecoveryRow, 'do_payment_status' | 'insurance_due_amount'>,
): boolean {
  const st = String(row.do_payment_status ?? 'pending').toLowerCase()
  if (st === 'received' && (Number(row.insurance_due_amount) || 0) <= 0) return false
  return st === 'pending' || st === 'partial' || st === 'not_received' || (Number(row.insurance_due_amount) || 0) > 0
}

export async function setBodyshopDoRecoveryRemark(
  repairCardId: number,
  remark: string | null,
): Promise<{ repair_card_id: number; do_recovery_remark: string | null }> {
  const { data, error } = await supabase.rpc('set_bodyshop_do_recovery_remark', {
    p_repair_card_id: repairCardId,
    p_remark: remark,
  })
  if (error) throw new Error(settlementRpcError(error))
  const raw = (data ?? {}) as { repair_card_id?: number; do_recovery_remark?: string | null }
  return {
    repair_card_id: Number(raw.repair_card_id ?? repairCardId),
    do_recovery_remark: raw.do_recovery_remark ?? null,
  }
}

export async function exportBodyshopDoRecovery(repairCardIds: number[]): Promise<RecoveryExportPayload> {
  const { data, error } = await supabase.rpc('export_bodyshop_do_recovery', {
    p_repair_card_ids: repairCardIds,
  })
  if (error) throw new Error(settlementRpcError(error))
  const raw = (data ?? {}) as RecoveryExportPayload
  return {
    cases: Array.isArray(raw.cases) ? raw.cases : [],
    lines: Array.isArray(raw.lines) ? raw.lines : [],
    documents: Array.isArray(raw.documents) ? raw.documents : [],
  }
}

export async function getBodyshopRecoveryCase(repairCardId: number): Promise<RecoveryCase> {
  const { data, error } = await supabase.rpc('get_bodyshop_recovery_case', {
    p_repair_card_id: repairCardId,
  })
  if (error) throw new Error(settlementRpcError(error))
  const raw = (data ?? {}) as RecoveryCase
  return {
    ...raw,
    documents: Array.isArray(raw.documents) ? raw.documents : [],
  }
}

export async function openRecoveryDocument(doc: RecoveryCaseDocument): Promise<void> {
  const drive = String(doc.drive_url ?? '').trim()
  if (drive) {
    window.open(drive, '_blank', 'noopener,noreferrer')
    return
  }
  const fileId = String(doc.drive_file_id ?? '').trim()
  if (fileId) {
    window.open(`https://drive.google.com/file/d/${fileId}/view`, '_blank', 'noopener,noreferrer')
    return
  }
  const bucket = String(doc.storage_bucket ?? '').trim()
  const path = String(doc.storage_path ?? '').trim()
  if (!bucket || !path) {
    throw new Error('No file uploaded for this document')
  }
  const { data, error } = await supabase.storage.from(bucket).createSignedUrl(path, 300)
  if (error || !data?.signedUrl) {
    throw new Error(error?.message ?? 'Unable to open file')
  }
  window.open(data.signedUrl, '_blank', 'noopener,noreferrer')
}

export function settlementCardFromRecoveryRow(row: DoRecoveryRow): RepairCard {
  const overall: OverallStatus =
    row.overall_status === 'delivered' || row.overall_status === 'cancelled'
      ? row.overall_status
      : 'active'
  return {
    id: row.repair_card_id,
    reception_entry_id: null,
    job_card_no: row.job_card_no,
    reg_number: row.reg_number,
    customer_name: row.customer_name,
    customer_phone: null,
    customer_type: null,
    branch: row.branch,
    sa_employee_code: null,
    sa_name: row.sa_name,
    current_stage: row.current_stage ?? 18,
    current_stage_name: 'Billing',
    customer_group_wa_sent_at: null,
    customer_group_wa_sent_by: null,
    overall_status: overall,
    insurance_policy_no: null,
    insurance_company: row.insurance_company,
    insurance_type: null,
    insurance_valid_date: null,
    doc_claim_form: false,
    doc_rc: false,
    doc_insurance: false,
    doc_dl: false,
    doc_aadhaar: false,
    doc_pan: false,
    doc_kyc: false,
    doc_gst: false,
    doc_company_pan: false,
    doc_bank_detail: false,
    doc_survey_approval: null,
    survey_date: null,
    survey_status: null,
    survey_hold_reason: null,
    customer_survey_approval_status: null,
    customer_survey_rejection_reason: null,
    customer_survey_decided_at: null,
    bodyshop_survey_manager_verify_status: null,
    bodyshop_survey_manager_verified_by: null,
    bodyshop_survey_manager_verified_at: null,
    bodyshop_survey_manager_verify_remark: null,
    survay_info_by: null,
    survay_info_at: null,
    survay_info_updated_by: null,
    survay_info_updated_at: null,
    bodyshop_floor: null,
    bodyshop_floor_since_at: null,
    claim_intimation_no: null,
    surveyor_name: null,
    surveyor_contact: null,
    surveyor_email: null,
    approved_parts: null,
    customer_approved: false,
    estimated_amount: null,
    estimation_by: null,
    estimation_at: null,
    estimation_approved_by: null,
    denter_name: null,
    denter_code: null,
    painter_name: null,
    painter_code: null,
    technician_name: null,
    technician_code: null,
    floor_status: null,
    floor_hold_reason: null,
    additional_approval: null,
    qc_status: null,
    qc_checked_by: null,
    qc_checked_at: null,
    qc_passed_by: null,
    qc_passed_at: null,
    qc_fail_reason: null,
    reinspection_status: null,
    reinspection_type: null,
    reinspection_by: null,
    reinspection_at: null,
    parts_entry_status: 'billed',
    billed_amount: row.invoice_amount,
    do_status: 'received',
    do_amount: row.do_amount,
    customer_diff_amount: null,
    payment_slip_url: null,
    payment_status: row.do_payment_status,
    do_payment_status: row.do_payment_status,
    customer_payment_status: null,
    customer_settlement_kind: null,
    delivery_status: null,
    delivery_marked_by: null,
    delivery_marked_at: null,
    received_at: null,
    delivered_at: null,
    created_by: null,
    created_at: '',
    updated_at: '',
  }
}

/** Single-card fetch for mailbox recon Post Payment when card is absent from list_bodyshop_do_recovery (e.g. no DO amount yet). */
export function doRecoveryRowFromCase(c: RecoveryCase): DoRecoveryRow {
  return {
    repair_card_id: c.repair_card_id,
    job_card_no: c.job_card_no,
    reg_number: c.reg_number,
    customer_name: c.customer_name,
    branch: c.branch,
    sa_name: c.sa_name,
    insurance_company: c.insurance_company,
    insurance_policy_no: c.insurance_policy_no,
    overall_status: null,
    current_stage: 18,
    invoice_number: c.invoice_number,
    invoice_date: c.invoice_date,
    invoice_amount: c.invoice_amount,
    invoice_account: c.invoice_account,
    do_amount: c.do_amount,
    do_released_amount: c.do_released_amount,
    insurance_due_amount: Number(c.insurance_due_amount) || 0,
    do_payment_status: c.do_payment_status,
    needs_accounts_review: false,
  }
}
