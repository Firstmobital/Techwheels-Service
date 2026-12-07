import { supabase } from '../supabase'

export type ClaimIntimationMismatchIssueType = 'values_differ' | 'missing_on_card'

export type ClaimIntimationMismatchReconFlag =
  | 'both_in_recon'
  | 'import_only'
  | 'card_only'
  | 'no_recon'

export type ClaimIntimationMismatchRow = {
  repair_card_id: number
  job_card_no: string | null
  reg_number: string | null
  customer_name: string | null
  branch: string | null
  sa_name: string | null
  card_claim: string | null
  import_claim: string | null
  batch_label: string | null
  import_result_status: string | null
  import_row_id: number | null
  issue_type: ClaimIntimationMismatchIssueType | null
  recon_on_import: boolean
  recon_on_card: boolean
  recon_flag: ClaimIntimationMismatchReconFlag | null
}

function normalizeMismatchRow(raw: Record<string, unknown>): ClaimIntimationMismatchRow {
  return {
    repair_card_id: Number(raw.repair_card_id),
    job_card_no: raw.job_card_no != null ? String(raw.job_card_no) : null,
    reg_number: raw.reg_number != null ? String(raw.reg_number) : null,
    customer_name: raw.customer_name != null ? String(raw.customer_name) : null,
    branch: raw.branch != null ? String(raw.branch) : null,
    sa_name: raw.sa_name != null ? String(raw.sa_name) : null,
    card_claim: raw.card_claim != null ? String(raw.card_claim) : null,
    import_claim: raw.import_claim != null ? String(raw.import_claim) : null,
    batch_label: raw.batch_label != null ? String(raw.batch_label) : null,
    import_result_status: raw.import_result_status != null ? String(raw.import_result_status) : null,
    import_row_id: raw.import_row_id != null ? Number(raw.import_row_id) : null,
    issue_type:
      raw.issue_type === 'values_differ' || raw.issue_type === 'missing_on_card'
        ? raw.issue_type
        : null,
    recon_on_import: Boolean(raw.recon_on_import),
    recon_on_card: Boolean(raw.recon_on_card),
    recon_flag:
      raw.recon_flag === 'both_in_recon'
      || raw.recon_flag === 'import_only'
      || raw.recon_flag === 'card_only'
      || raw.recon_flag === 'no_recon'
        ? raw.recon_flag
        : null,
  }
}

export async function listClaimIntimationMismatches(opts?: {
  branch?: string
}): Promise<ClaimIntimationMismatchRow[]> {
  const branch = String(opts?.branch ?? '').trim()
  const p_branch = branch && branch !== 'all' ? branch : null

  const { data, error } = await supabase.rpc('list_bodyshop_claim_intimation_mismatch', {
    p_branch,
  })

  if (error) throw error
  return ((data ?? []) as Record<string, unknown>[]).map(normalizeMismatchRow)
}