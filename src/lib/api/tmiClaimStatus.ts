import { supabase } from '../supabase'
import type { TmiClaimStatusRowPayload } from '../tmiClaimStatusColumnMapper'

export const TMI_UPLOAD_INTERVAL_DAYS = 15
const CHUNK_SIZE = 400

export type TmiFieldStatus = 'match' | 'mismatch' | 'missing_in_tmi' | 'missing_in_record'
export type TmiMismatchField = 'car_no' | 'policy_no' | 'claim_no'

export interface TmiClaimStatusLastUpload {
  uploaded_at: string
  file_name: string | null
  sheet_name: string | null
  row_count: number
  our_workshop_row_count: number
  inserted_count: number
  updated_count: number
}

export interface TmiClaimStatusMismatchRow {
  repair_card_id: number
  job_card_no: string | null
  branch: string | null
  overall_status: string | null
  received_at: string | null
  sa_name: string | null
  customer_name: string | null
  insurance_company: string | null
  card_reg_number: string | null
  card_policy_no: string | null
  card_claim_no: string | null
  tmi_record_id: number | null
  tmi_veh_regist_no: string | null
  tmi_policy_no: string | null
  tmi_ic_claim_number: string | null
  tmi_claim_notification_no: string | null
  tmi_claim_reg_no: string | null
  tmi_customer_name: string | null
  tmi_ic_short_name: string | null
  tmi_workshop_name: string | null
  tmi_workshop_code: string | null
  tmi_status: string | null
  tmi_main_status: string | null
  tmi_claim_reg_date: string | null
  tmi_accident_date: string | null
  match_tier: number | null
  match_reason: string | null
  reg_status: TmiFieldStatus
  policy_status: TmiFieldStatus
  claim_status: TmiFieldStatus
  mismatch_fields: TmiMismatchField[] | null
  has_value_diff: boolean
  has_missing_field: boolean
}

export interface TmiImportMeta {
  fileName: string
  sheetName: string | null
  uploadedByEmail: string | null
  fileHash: string | null
  skippedBlankRows: number
}

export interface TmiImportResult {
  rowCount: number
  ourWorkshopRowCount: number
  insertedCount: number
  updatedCount: number
}

export async function importTmiClaimStatusRows(
  rows: TmiClaimStatusRowPayload[],
  meta: TmiImportMeta,
  onProgress?: (done: number, total: number) => void,
): Promise<TmiImportResult> {
  const sessionId = crypto.randomUUID()
  let last: Record<string, unknown> = {}
  for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
    const chunk = rows.slice(i, i + CHUNK_SIZE)
    const { data, error } = await supabase.rpc('apply_tmi_claim_status_import', {
      p_upload_session_id: sessionId,
      p_file_name: meta.fileName,
      p_sheet_name: meta.sheetName,
      p_uploaded_by_email: meta.uploadedByEmail,
      p_rows: chunk,
      p_file_hash: meta.fileHash,
      p_skipped_blank_rows: i === 0 ? meta.skippedBlankRows : 0,
    })
    if (error) throw new Error(error.message)
    last = (data ?? {}) as Record<string, unknown>
    onProgress?.(Math.min(i + chunk.length, rows.length), rows.length)
  }
  return {
    rowCount: Number(last.row_count ?? rows.length),
    ourWorkshopRowCount: Number(last.our_workshop_row_count ?? 0),
    insertedCount: Number(last.inserted_count ?? 0),
    updatedCount: Number(last.updated_count ?? 0),
  }
}

export async function getLastTmiClaimStatusUpload(): Promise<TmiClaimStatusLastUpload | null> {
  const { data, error } = await supabase
    .from('tmi_claim_status_uploads')
    .select('uploaded_at,file_name,sheet_name,row_count,our_workshop_row_count,inserted_count,updated_count')
    .order('uploaded_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (error) throw new Error(error.message)
  return (data as TmiClaimStatusLastUpload | null) ?? null
}

export async function listTmiClaimStatusMismatches(opts: {
  branch?: string | null
  ourWorkshopOnly?: boolean
  includeMissing?: boolean
}): Promise<TmiClaimStatusMismatchRow[]> {
  const { data, error } = await supabase.rpc('list_tmi_claim_status_mismatches', {
    p_branch: opts.branch ?? null,
    p_our_workshop_only: opts.ourWorkshopOnly ?? true,
    p_include_missing: opts.includeMissing ?? true,
  })
  if (error) throw new Error(error.message)
  return (data ?? []) as TmiClaimStatusMismatchRow[]
}

export interface TmiCorrectionInput {
  repairCardId: number
  regNumber?: string | null
  policyNo?: string | null
  claimNo?: string | null
  tmiRecordId?: number | null
  note?: string | null
}

/** Only fields with a defined (not undefined) value are updated. */
export async function correctRepairCardFromTmi(input: TmiCorrectionInput): Promise<void> {
  const { error } = await supabase.rpc('correct_bodyshop_record_from_tmi', {
    p_repair_card_id: input.repairCardId,
    p_reg_number: input.regNumber ?? null,
    p_update_reg: input.regNumber !== undefined,
    p_insurance_policy_no: input.policyNo ?? null,
    p_update_policy: input.policyNo !== undefined,
    p_claim_intimation_no: input.claimNo ?? null,
    p_update_claim: input.claimNo !== undefined,
    p_tmi_record_id: input.tmiRecordId ?? null,
    p_note: input.note ?? null,
  })
  if (error) throw new Error(error.message)
}
