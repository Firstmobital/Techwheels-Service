/**
 * Mobile API client for `claim-intimation-form` Supabase Edge Function (DBL-0377).
 * Supports both Customer App (`sessionToken`) and Staff / Service Advisor App (`supabase.auth.getSession()`).
 */
import type { PaperFound } from '../bodyshopSteps/receiveCar'
import { getSupabaseBaseUrl } from '../env'
import { supabase, SUPABASE_ANON_KEY } from '../supabase'

export const DAMAGED_PART_OPTIONS = [
  'Front Bumper',
  'Bonnet / Hood',
  'Front Windshield',
  'Headlights / Grille',
  'Left Side / Doors',
  'Right Side / Doors',
  'Rear Bumper',
  'Tailgate / Boot',
  'Rear Glass',
  'Roof',
  'Underbody / Suspension',
  'Side Mirror / Fender',
] as const

export const WORKSHOP_BRANCHES = ['Sitapura', 'Ajmer Road', 'Shahpura'] as const

export type ClaimAuthContext =
  | { mode: 'customer'; sessionToken: string }
  | { mode: 'staff' }

export type InsurerOption = {
  id: number
  display_name: string
  has_pdf: boolean
  pdf_name: string | null
}

export type ClaimIntimationRcData = Record<string, unknown>

export type ClaimIntimationAccidentData = {
  driver_same_as_owner: boolean
  driver_name: string
  dl_no: string
  dl_valid_till: string
  accident_date: string
  accident_time: string
  accident_place: string
  cause_of_loss: string
  damaged_parts: string[]
  odometer_km: string
  police_reported: boolean
  police_fir_no: string
  third_party_injury: boolean
  customer_mobile: string
  customer_email: string
  workshop_branch: string
  remarks: string
}

export type ClaimIntimationSummaryRow = {
  id: number
  application_no: string
  reg_no: string
  status: string
  submitted_by_kind: 'customer' | 'staff'
  customer_phone: string | null
  rc_source: 'rto_idspay' | 'live' | 'manual'
  rc_fetched_at: string | null
  insurer_company_id: number | null
  insurer_display_name: string | null
  owner_name: string | null
  model: string | null
  policy_no: string | null
  policy_valid_upto: string | null
  generated_pdf_path: string | null
  generated_pdf_name: string | null
  generated_pdf_at: string | null
  generated_pdf_mode: string | null
  created_at: string
}

export type ClaimIntimationApplication = ClaimIntimationSummaryRow & {
  rto_idspay_id: string | null
  rc_snapshot: Record<string, unknown> | null
  rc_data: ClaimIntimationRcData
  accident_data: Partial<ClaimIntimationAccidentData>
}

export type FetchRcResult = {
  source: 'rto_idspay' | 'live'
  from_cache: boolean
  rto_idspay_id: string | null
  fetched_at: string
  reg_no: string
  data: ClaimIntimationRcData
  matched_insurer: InsurerOption | null
}

export type GeneratedPdfInfo = {
  url: string
  file_name: string
  mode: string
  page_count: number
  filled_field_count: number
  insurer_template_used: boolean
  insurer_template_name: string | null
}

export function normalizeRegNo(raw: string): string {
  return String(raw ?? '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '')
}

export function formatRegNo(raw: string): string {
  const clean = normalizeRegNo(raw)
  const m = clean.match(/^([A-Z]{2})(\d{1,2})([A-Z]{1,3})(\d{1,4})$/)
  return m ? `${m[1]}-${m[2]}-${m[3]}-${m[4]}` : clean
}

export function emptyAccidentData(defaultMobile = ''): ClaimIntimationAccidentData {
  const todayIst = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)
  return {
    driver_same_as_owner: true,
    driver_name: '',
    dl_no: '',
    dl_valid_till: '',
    accident_date: todayIst,
    accident_time: '',
    accident_place: '',
    cause_of_loss: '',
    damaged_parts: [],
    odometer_km: '',
    police_reported: false,
    police_fir_no: '',
    third_party_injury: false,
    customer_mobile: defaultMobile.replace(/\D/g, '').slice(-10),
    customer_email: '',
    workshop_branch: 'Sitapura',
    remarks: '',
  }
}

async function callClaimFn<T>(auth: ClaimAuthContext, payload: Record<string, unknown>): Promise<T> {
  const baseUrl = getSupabaseBaseUrl()
  if (!baseUrl) throw new Error('App server URL is not configured.')

  let bearer = SUPABASE_ANON_KEY
  const body: Record<string, unknown> = { ...payload }

  if (auth.mode === 'customer') {
    if (!auth.sessionToken) throw new Error('Please sign in again.')
    body.session_token = auth.sessionToken
  } else {
    const { data } = await supabase.auth.getSession()
    const token = data.session?.access_token
    if (!token) throw new Error('Staff session expired. Please sign in again.')
    bearer = token
  }

  const res = await fetch(`${baseUrl}/functions/v1/claim-intimation-form`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${bearer}`,
      apikey: SUPABASE_ANON_KEY,
    },
    body: JSON.stringify(body),
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok || json?.ok === false) {
    throw new Error(String(json?.error ?? `Request failed (HTTP ${res.status})`))
  }
  return json as T
}

export async function listClaimInsurers(auth: ClaimAuthContext): Promise<InsurerOption[]> {
  const res = await callClaimFn<{ insurers: InsurerOption[] }>(auth, { action: 'list_insurers' })
  return res.insurers ?? []
}

export async function fetchRcForClaim(auth: ClaimAuthContext, regNo: string, forceRefresh = false): Promise<FetchRcResult> {
  return callClaimFn<FetchRcResult>(auth, {
    action: 'fetch_rc',
    reg_no: normalizeRegNo(regNo),
    force_refresh: forceRefresh,
  })
}

export async function saveClaimApplication(
  auth: ClaimAuthContext,
  input: {
    id?: number | null
    reg_no: string
    status?: 'draft' | 'submitted'
    rto_idspay_id?: string | null
    rc_source?: 'rto_idspay' | 'live' | 'manual'
    rc_fetched_at?: string | null
    rc_snapshot?: Record<string, unknown> | null
    rc_data: ClaimIntimationRcData
    accident_data: ClaimIntimationAccidentData
    insurer_company_id?: number | null
    insurer_display_name?: string | null
  },
): Promise<ClaimIntimationApplication> {
  const res = await callClaimFn<{ application: ClaimIntimationApplication }>(auth, {
    action: 'save',
    ...input,
  })
  return res.application
}

export async function generateClaimFormPdf(
  auth: ClaimAuthContext,
  input: {
    id?: number | null
    reg_no: string
    rto_idspay_id?: string | null
    rc_source?: 'rto_idspay' | 'live' | 'manual'
    rc_fetched_at?: string | null
    rc_snapshot?: Record<string, unknown> | null
    rc_data: ClaimIntimationRcData
    accident_data: ClaimIntimationAccidentData
    insurer_company_id?: number | null
    insurer_display_name?: string | null
  },
): Promise<{ application: ClaimIntimationApplication; pdf: GeneratedPdfInfo }> {
  return callClaimFn<{ application: ClaimIntimationApplication; pdf: GeneratedPdfInfo }>(auth, {
    action: 'generate_pdf',
    ...input,
  })
}

/** The saved application on the insurance company's form (nothing else is sent or changed). */
export async function printClaimForm(auth: ClaimAuthContext, id: number): Promise<GeneratedPdfInfo> {
  return (await callClaimFn<{ pdf: GeneratedPdfInfo }>(auth, { action: 'generate_pdf', id })).pdf
}

export async function downloadClaimFormPdf(
  auth: ClaimAuthContext,
  id: number,
): Promise<{ url: string; file_name: string | null; mode: string | null }> {
  return callClaimFn<{ url: string; file_name: string | null; mode: string | null }>(auth, {
    action: 'download_pdf',
    id,
  })
}

export async function listClaimApplications(
  auth: ClaimAuthContext,
  params: { search?: string; submitted_by_kind?: '' | 'customer' | 'staff'; limit?: number } = {},
): Promise<ClaimIntimationSummaryRow[]> {
  const res = await callClaimFn<{ items: ClaimIntimationSummaryRow[] }>(auth, {
    action: 'list',
    ...params,
  })
  return res.items ?? []
}

export async function getClaimApplication(
  auth: ClaimAuthContext,
  id: number,
): Promise<ClaimIntimationApplication> {
  const res = await callClaimFn<{ application: ClaimIntimationApplication }>(auth, {
    action: 'get',
    id,
  })
  return res.application
}

export async function transcribeAccidentVoice(
  auth: ClaimAuthContext,
  input: {
    audio_base64?: string
    mime_type?: string
    file_name?: string
    raw_text?: string
    damaged_parts?: string[]
    accident_place?: string
  },
): Promise<{ raw_transcript: string; polished_cause: string }> {
  return callClaimFn<{ raw_transcript: string; polished_cause: string }>(auth, {
    action: 'transcribe_accident',
    ...input,
  })
}

/** Details from the photo of a licence or PAN card that is saved on a repair card. */
export async function readPaper(repairCardId: number, docKey: string): Promise<PaperFound> {
  return (await callClaimFn<{ found: PaperFound }>({ mode: 'staff' }, { action: 'read_paper', repair_card_id: repairCardId, doc_key: docKey })).found
}
