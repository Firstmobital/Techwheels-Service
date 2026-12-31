/**
 * Web client for the `claim-intimation-form` Supabase Edge Function (DBL-0377).
 * Uses the signed-in staff JWT (`supabase.auth.getSession()`). Zero IDSPay credentials in browser.
 */
import type { PaperFound } from '../bodyshopSteps/receiveCar'
import { supabase } from '../supabase'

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
  /** Asked by the TMI portal; kept apart from accident_place. */
  policy_type: '' | 'TMI' | 'Non-TMI'
  accident_city: string
  accident_state: string
  accident_pincode: string
  loss_type: '' | 'partial' | 'total' | 'theft'
  vehicle_parked: '' | 'yes' | 'no'
  damage_sides: string[]
  /** '' = not answered yet. third_party_injury is kept the same for the mobile apps and the PDF. */
  third_party: '' | 'yes' | 'no'
  /** '' = not answered yet; police_reported is kept the same. The FIR / GD no. is police_fir_no. */
  police_case: '' | 'yes' | 'no'
  police_station: string
  police_fir_date: string
}

export type ClaimIntimationSummaryRow = {
  id: number
  application_no: string
  reg_no: string
  status: 'draft' | 'submitted' | 'pdf_generated' | 'archived'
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
  created_by_email: string | null
  created_at: string
  updated_at: string
}

export type ClaimIntimationApplication = ClaimIntimationSummaryRow & {
  rto_idspay_id: string | null
  rc_snapshot: Record<string, unknown> | null
  rc_data: ClaimIntimationRcData
  accident_data: Partial<ClaimIntimationAccidentData>
  chassis: string | null
  engine: string | null
  rc_financer: string | null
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
  mode: 'acroform' | 'overlay' | 'schedule_with_template' | 'standard_form'
  page_count: number
  filled_field_count: number
  insurer_template_used: boolean
  insurer_template_name: string | null
}

export function normalizeRegNo(raw: string): string {
  return raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '')
}

export function formatRegNo(raw: string): string {
  const clean = normalizeRegNo(raw)
  const m = clean.match(/^([A-Z]{2})(\d{1,2})([A-Z]{1,3})(\d{1,4})$/)
  return m ? `${m[1]}-${m[2]}-${m[3]}-${m[4]}` : clean
}

export function emptyAccidentData(): ClaimIntimationAccidentData {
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
    customer_mobile: '',
    customer_email: '',
    workshop_branch: 'Sitapura',
    remarks: '',
    policy_type: '',
    accident_city: '',
    accident_state: '',
    accident_pincode: '',
    loss_type: '',
    vehicle_parked: '',
    damage_sides: [],
    third_party: '',
    police_case: '',
    police_station: '',
    police_fir_date: '',
  }
}

export const RC_FIELD_GROUPS: Array<{
  title: string
  primary?: boolean
  fields: Array<{ key: string; label: string; kind?: 'text' | 'textarea' | 'boolean' | 'json' }>
}> = [
  {
    title: 'Owner, Vehicle & Insurance (Key Fields)',
    primary: true,
    fields: [
      { key: 'owner_name', label: 'Owner / Insured Name' },
      { key: 'owner_father_name', label: "Father's / Guardian Name" },
      { key: 'vehicle_manufacturer_name', label: 'Manufacturer / Make' },
      { key: 'model', label: 'Model / Variant' },
      { key: 'chassis', label: 'Chassis No.' },
      { key: 'engine', label: 'Engine No.' },
      { key: 'vehicle_insurance_company_name', label: 'RC Insurance Company' },
      { key: 'vehicle_insurance_policy_number', label: 'Insurance Policy No.' },
      { key: 'vehicle_insurance_upto', label: 'Insurance Valid Upto' },
      { key: 'rc_financer', label: 'Financer / Hypothecation' },
      { key: 'financed', label: 'Financed', kind: 'boolean' },
      { key: 'vehicle_colour', label: 'Vehicle Colour' },
      { key: 'type', label: 'Fuel Type' },
      { key: 'norms_type', label: 'Emission Norms' },
      { key: 'vehicle_manufacturing_month_year', label: 'Mfg. Month / Year' },
      { key: 'reg_date', label: 'Registration Date' },
      { key: 'rc_expiry_date', label: 'RC Expiry Date' },
      { key: 'reg_authority', label: 'RTO Authority' },
      { key: 'present_address', label: 'Present Address', kind: 'textarea' },
    ],
  },
  {
    title: 'Additional Vehicle Specs & Registration',
    fields: [
      { key: 'reg_no', label: 'RC Reg. No.' },
      { key: 'class', label: 'Vehicle Class' },
      { key: 'vehicle_category', label: 'Vehicle Category' },
      { key: 'body_type', label: 'Body Type' },
      { key: 'owner_count', label: 'Owner Serial Count' },
      { key: 'mobile_number', label: 'RC Mobile Number' },
      { key: 'status', label: 'RC Status' },
      { key: 'status_as_on', label: 'Status As On' },
      { key: 'rto_code', label: 'RTO Code' },
      { key: 'vehicle_tax_upto', label: 'Tax Valid Upto' },
      { key: 'vehicle_cubic_capacity', label: 'Cubic Capacity (CC)' },
      { key: 'vehicle_cylinders_no', label: 'Cylinders' },
      { key: 'vehicle_seat_capacity', label: 'Seating Capacity' },
      { key: 'vehicle_sleeper_capacity', label: 'Sleeper Capacity' },
      { key: 'vehicle_standing_capacity', label: 'Standing Capacity' },
      { key: 'rc_standard_cap', label: 'Standard Capacity' },
      { key: 'gross_vehicle_weight', label: 'Gross Vehicle Weight' },
      { key: 'unladen_weight', label: 'Unladen Weight' },
      { key: 'wheelbase', label: 'Wheelbase' },
      { key: 'pucc_number', label: 'PUCC Number' },
      { key: 'pucc_upto', label: 'PUCC Valid Upto' },
    ],
  },
  {
    title: 'Permanent Address, Permits & Compliance',
    fields: [
      { key: 'permanent_address', label: 'Permanent Address', kind: 'textarea' },
      { key: 'is_commercial', label: 'Commercial Vehicle', kind: 'boolean' },
      { key: 'permit_number', label: 'Permit Number' },
      { key: 'permit_type', label: 'Permit Type' },
      { key: 'permit_issue_date', label: 'Permit Issue Date' },
      { key: 'permit_valid_from', label: 'Permit Valid From' },
      { key: 'permit_valid_upto', label: 'Permit Valid Upto' },
      { key: 'national_permit_number', label: 'National Permit No.' },
      { key: 'national_permit_upto', label: 'National Permit Upto' },
      { key: 'national_permit_issued_by', label: 'National Permit Issued By' },
      { key: 'non_use_status', label: 'Non-Use Status' },
      { key: 'non_use_from', label: 'Non-Use From' },
      { key: 'non_use_to', label: 'Non-Use To' },
      { key: 'noc_details', label: 'NOC Details' },
      { key: 'blacklist_status', label: 'Blacklist Status' },
      { key: 'split_present_address', label: 'Split Present Address (JSON)', kind: 'json' },
      { key: 'split_permanent_address', label: 'Split Permanent Address (JSON)', kind: 'json' },
      { key: 'blacklist_details', label: 'Blacklist Details (JSON)', kind: 'json' },
      { key: 'challan_details', label: 'Challan Details (JSON)', kind: 'json' },
    ],
  },
]

async function invokeClaimFn<T>(payload: Record<string, unknown>): Promise<T> {
  const { data: sessData } = await supabase.auth.getSession()
  const token = sessData.session?.access_token
  if (!token) throw new Error('Session expired. Please sign in again.')

  const url = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/claim-intimation-form`
  const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      apikey: anonKey,
    },
    body: JSON.stringify(payload),
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok || json?.ok === false) {
    throw new Error(String(json?.error ?? `Request failed (HTTP ${res.status})`))
  }
  return json as T
}

export async function listClaimInsurers(): Promise<InsurerOption[]> {
  const res = await invokeClaimFn<{ insurers: InsurerOption[] }>({ action: 'list_insurers' })
  return res.insurers ?? []
}

export async function fetchRcForClaim(regNo: string, forceRefresh = false): Promise<FetchRcResult> {
  return invokeClaimFn<FetchRcResult>({
    action: 'fetch_rc',
    reg_no: normalizeRegNo(regNo),
    force_refresh: forceRefresh,
  })
}

export async function saveClaimApplication(input: {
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
}): Promise<ClaimIntimationApplication> {
  const res = await invokeClaimFn<{ application: ClaimIntimationApplication }>({
    action: 'save',
    ...input,
  })
  return res.application
}

export async function generateClaimFormPdf(input: {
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
}): Promise<{ application: ClaimIntimationApplication; pdf: GeneratedPdfInfo }> {
  return invokeClaimFn<{ application: ClaimIntimationApplication; pdf: GeneratedPdfInfo }>({
    action: 'generate_pdf',
    ...input,
  })
}

/** The saved application on the insurance company's form (nothing is sent or changed). */
export async function printClaimForm(id: number): Promise<GeneratedPdfInfo> {
  return (await invokeClaimFn<{ pdf: GeneratedPdfInfo }>({ action: 'generate_pdf', id })).pdf
}

export async function downloadClaimFormPdf(id: number): Promise<{ url: string; file_name: string | null; mode: string | null }> {
  return invokeClaimFn<{ url: string; file_name: string | null; mode: string | null }>({
    action: 'download_pdf',
    id,
  })
}

export async function listClaimApplications(params: {
  search?: string
  submitted_by_kind?: '' | 'customer' | 'staff'
  limit?: number
} = {}): Promise<ClaimIntimationSummaryRow[]> {
  const res = await invokeClaimFn<{ items: ClaimIntimationSummaryRow[] }>({
    action: 'list',
    ...params,
  })
  return res.items ?? []
}

export async function getClaimApplication(id: number): Promise<ClaimIntimationApplication> {
  const res = await invokeClaimFn<{ application: ClaimIntimationApplication }>({
    action: 'get',
    id,
  })
  return res.application
}

export async function transcribeAccidentVoice(input: {
  audio_base64?: string
  mime_type?: string
  file_name?: string
  raw_text?: string
  damaged_parts?: string[]
  accident_place?: string
}): Promise<{ raw_transcript: string; polished_cause: string }> {
  return invokeClaimFn<{ raw_transcript: string; polished_cause: string }>({
    action: 'transcribe_accident',
    ...input,
  })
}

/** Details from the photo of a licence or PAN card that is saved on a repair card. */
export async function readPaper(repairCardId: number, docKey: string): Promise<PaperFound> {
  return (await invokeClaimFn<{ found: PaperFound }>({ action: 'read_paper', repair_card_id: repairCardId, doc_key: docKey })).found
}
