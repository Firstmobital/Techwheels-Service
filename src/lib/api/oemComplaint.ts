import { supabase } from '../supabase'
import { normalizeRegNumber, ok, fail, type ApiResult } from './types'

export type OemComplaintIndicatorTier = 0 | 1 | 2 | 3

export type ReceptionOemComplaintContext = {
  has_oem_complaint_history: boolean
  registration_key?: string | null
  total_count?: number
  service_request_count?: number
  open_count?: number
  pre_or_dissat_count?: number
  indicator_tier?: OemComplaintIndicatorTier
}

export type OemComplaintListItem = {
  id: number
  complaint_ref_no: string
  complaint_at: string | null
  closed_at: string | null
  status: string | null
  sub_status: string | null
  primary_complaint_area: string | null
  sub_area: string | null
  problem_area: string | null
  handling_dealer: string | null
  employee: string | null
  is_service_request: boolean
  complaint_description: string | null
  action_taken: string | null
  resolution_comments: string | null
}

export type OemComplaintSummary = {
  has_oem_complaint_history?: boolean
  total_count: number
  service_request_count: number
  open_count: number
  pre_or_dissat_count: number
  indicator_tier: OemComplaintIndicatorTier
}

function parseReceptionOemComplaintContext(raw: unknown): ReceptionOemComplaintContext {
  if (!raw || typeof raw !== 'object') {
    return { has_oem_complaint_history: false }
  }
  const payload = raw as ReceptionOemComplaintContext
  return {
    has_oem_complaint_history: payload.has_oem_complaint_history === true,
    registration_key: payload.registration_key ?? null,
    total_count: payload.total_count,
    service_request_count: payload.service_request_count,
    open_count: payload.open_count,
    pre_or_dissat_count: payload.pre_or_dissat_count,
    indicator_tier: (payload.indicator_tier ?? 0) as OemComplaintIndicatorTier,
  }
}

export async function getReceptionOemComplaintContext(
  regNumber: string,
): Promise<ApiResult<ReceptionOemComplaintContext>> {
  const normalized = normalizeRegNumber(regNumber) || regNumber.trim().toUpperCase()
  if (!normalized) {
    return ok({ has_oem_complaint_history: false })
  }

  const { data, error } = await supabase.rpc('get_reception_oem_complaint_context', {
    p_reg_number: normalized,
  })

  if (error) return fail(error)
  return ok(parseReceptionOemComplaintContext(data))
}

export async function listOemComplaintsForRegistration(
  regNumber: string,
  limit = 50,
): Promise<ApiResult<{ items: OemComplaintListItem[]; include_sensitive: boolean }>> {
  const normalized = normalizeRegNumber(regNumber) || regNumber.trim().toUpperCase()
  if (!normalized) {
    return ok({ items: [], include_sensitive: false })
  }

  const { data, error } = await supabase.rpc('list_oem_complaints_for_registration', {
    p_reg_number: normalized,
    p_limit: limit,
  })

  if (error) return fail(error)

  const payload = (data ?? {}) as { items?: OemComplaintListItem[]; include_sensitive?: boolean }
  return ok({
    items: Array.isArray(payload.items) ? payload.items : [],
    include_sensitive: payload.include_sensitive === true,
  })
}

export async function getOemComplaintSummariesBatch(
  regNumbers: string[],
): Promise<ApiResult<Record<string, OemComplaintSummary>>> {
  const keys = Array.from(
    new Set(
      regNumbers
        .map((r) => normalizeRegNumber(r) || r.trim().toUpperCase().replace(/[^A-Z0-9]/g, ''))
        .filter(Boolean),
    ),
  )

  if (keys.length === 0) {
    return ok({})
  }

  const { data, error } = await supabase.rpc('get_oem_complaint_summaries_batch', {
    p_reg_keys: keys,
  })

  if (error) return fail(error)

  return ok((data ?? {}) as Record<string, OemComplaintSummary>)
}