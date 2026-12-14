import { supabase } from '../supabase'
import { fail, normalizeRegNumber, ok, type ApiResult, type JobSummaryRow } from './types'

export type CreateJobCardInput = {
  regNumber: string
  jcNumber: string
  complaintDate: string
  kmReading?: number | null
  claimType?: string
  complaintText?: string
}

export type UpdateJobCardInput = {
  jcNumber: string
  complaintDate: string
  kmReading?: number | null
  claimType?: string
  complaintText?: string
}

export type JobCardStatus = 'draft' | 'submitted' | 'approved' | 'in_work' | 'completed'
export type JobDashboardSummaryRow = Pick<
  JobSummaryRow,
  | 'job_card_id'
  | 'jc_number'
  | 'reg_number'
  | 'vin'
  | 'model'
  | 'vehicle_year'
  | 'colour'
  | 'complaint_date'
  | 'status'
  | 'warranty_age_days'
  | 'tml_share_percent'
  | 'total_estimate_amount'
  | 'panel_count'
  | 'photo_count'
  | 'has_ppt_pre'
  | 'has_ppt_post'
  | 'has_excel_estimate'
  | 'owner_name'
  | 'km_reading'
> & {
  panel_names?: string[]
  pre_pic_count?: number
  under_repair_pic_count?: number
  post_pic_count?: number
}

const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export type JobReferenceHints = {
  jcNumber?: string | null
  regNumber?: string | null
}

export async function resolveExistingJobCardId(reference: string, hints?: JobReferenceHints): Promise<ApiResult<string>> {
  const needle = reference.trim()
  if (!needle) return fail('Job card reference is required')

  const hintedJc = String(hints?.jcNumber ?? '').trim()
  const hintedReg = normalizeRegNumber(String(hints?.regNumber ?? ''))
  const hasHints = Boolean(hintedJc || hintedReg)

  if (UUID_V4_PATTERN.test(needle)) {
    if (!hasHints) {
      // Fast path for canonical ids when no extra hints are available.
      return ok(needle)
    }

    const bySummaryIdRes = await supabase
      .from('job_card_summary')
      .select('job_card_id')
      .eq('job_card_id', needle)
      .limit(1)
      .maybeSingle<{ job_card_id: string | null }>()

    if (bySummaryIdRes.error) return fail(bySummaryIdRes.error)
    if (bySummaryIdRes.data?.job_card_id) return ok(needle)

    const byIdRes = await supabase
      .from('job_cards')
      .select('id')
      .eq('id', needle)
      .limit(1)
      .maybeSingle<{ id: string | null }>()

    if (byIdRes.error) return fail(byIdRes.error)
    if (byIdRes.data?.id) return ok(needle)
  }

  if (hintedJc) {
    const byHintJcSummaryRes = await supabase
      .from('job_card_summary')
      .select('job_card_id')
      .eq('jc_number', hintedJc)
      .order('jc_created_at', { ascending: false })
      .limit(1)
      .maybeSingle<{ job_card_id: string | null }>()

    if (byHintJcSummaryRes.error) return fail(byHintJcSummaryRes.error)
    if (byHintJcSummaryRes.data?.job_card_id) return ok(byHintJcSummaryRes.data.job_card_id)

    const byHintJcJobRes = await supabase
      .from('job_cards')
      .select('id')
      .eq('jc_number', hintedJc)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle<{ id: string | null }>()

    if (byHintJcJobRes.error) return fail(byHintJcJobRes.error)
    if (byHintJcJobRes.data?.id) return ok(byHintJcJobRes.data.id)
  }

  if (hintedReg) {
    const byHintRegSummaryRes = await supabase
      .from('job_card_summary')
      .select('job_card_id')
      .eq('reg_number', hintedReg)
      .order('jc_created_at', { ascending: false })
      .limit(1)
      .maybeSingle<{ job_card_id: string | null }>()

    if (byHintRegSummaryRes.error) return fail(byHintRegSummaryRes.error)
    if (byHintRegSummaryRes.data?.job_card_id) return ok(byHintRegSummaryRes.data.job_card_id)

    const byHintRegJobRes = await supabase
      .from('job_cards')
      .select('id')
      .eq('reg_number', hintedReg)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle<{ id: string | null }>()

    if (byHintRegJobRes.error) return fail(byHintRegJobRes.error)
    if (byHintRegJobRes.data?.id) return ok(byHintRegJobRes.data.id)
  }

  const bySummaryJcRes = await supabase
    .from('job_card_summary')
    .select('job_card_id')
    .eq('jc_number', needle)
    .order('jc_created_at', { ascending: false })
    .limit(1)
    .maybeSingle<{ job_card_id: string | null }>()

  if (bySummaryJcRes.error) return fail(bySummaryJcRes.error)
  if (bySummaryJcRes.data?.job_card_id) return ok(bySummaryJcRes.data.job_card_id)

  const byJcRes = await supabase
    .from('job_cards')
    .select('id')
    .eq('jc_number', needle)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle<{ id: string }>()

  if (byJcRes.error) return fail(byJcRes.error)
  if (byJcRes.data?.id) return ok(byJcRes.data.id)

  const normalizedReg = normalizeRegNumber(needle)
  if (normalizedReg) {
    const bySummaryRegRes = await supabase
      .from('job_card_summary')
      .select('job_card_id')
      .eq('reg_number', normalizedReg)
      .order('jc_created_at', { ascending: false })
      .limit(1)
      .maybeSingle<{ job_card_id: string | null }>()

    if (bySummaryRegRes.error) return fail(bySummaryRegRes.error)
    if (bySummaryRegRes.data?.job_card_id) return ok(bySummaryRegRes.data.job_card_id)

    const byRegRes = await supabase
      .from('job_cards')
      .select('id')
      .eq('reg_number', normalizedReg)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle<{ id: string }>()

    if (byRegRes.error) return fail(byRegRes.error)
    if (byRegRes.data?.id) return ok(byRegRes.data.id)
  }

  return fail(`Job card not found for reference: ${needle}`)
}
