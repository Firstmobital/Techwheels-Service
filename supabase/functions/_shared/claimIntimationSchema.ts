/**
 * Shared types, registration/insurer matching, semantic field builder, and AcroForm field-name
 * matcher for the Claim Intimation RC Auto-Fill & Insurer PDF generation workflow (DBL-0377).
 *
 * Pure TypeScript (no Deno-only or browser-only imports) so it can be shared cleanly across
 * Supabase Edge Functions and unit test harnesses.
 */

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

export const WORKSHOP_BRANCH_OPTIONS = ['Sitapura', 'Ajmer Road', 'Shahpura'] as const

export type SplitAddress = {
  address_line?: string
  city?: string[]
  district?: string[]
  state?: Array<string[] | string>
  pincode?: string
  country?: string[]
}

export type ClaimIntimationRcData = Record<string, unknown> & {
  reg_no?: string
  class?: string
  chassis?: string
  engine?: string
  vehicle_manufacturer_name?: string
  model?: string
  vehicle_colour?: string
  type?: string
  norms_type?: string
  body_type?: string
  owner_count?: string
  owner_name?: string
  owner_father_name?: string
  mobile_number?: string
  status?: string
  status_as_on?: string
  reg_authority?: string
  reg_date?: string
  vehicle_manufacturing_month_year?: string
  rc_expiry_date?: string
  vehicle_tax_upto?: string
  vehicle_insurance_company_name?: string
  vehicle_insurance_upto?: string
  vehicle_insurance_policy_number?: string
  rc_financer?: string
  present_address?: string
  split_present_address?: SplitAddress | null
  permanent_address?: string
  split_permanent_address?: SplitAddress | null
  vehicle_cubic_capacity?: string
  gross_vehicle_weight?: string
  unladen_weight?: string
  vehicle_category?: string
  rc_standard_cap?: string
  vehicle_cylinders_no?: string
  vehicle_seat_capacity?: string
  vehicle_sleeper_capacity?: string
  vehicle_standing_capacity?: string
  wheelbase?: string
  pucc_number?: string
  pucc_upto?: string
  blacklist_status?: string
  blacklist_details?: unknown[]
  challan_details?: unknown[]
  permit_issue_date?: string
  permit_number?: string
  permit_type?: string
  permit_valid_from?: string
  permit_valid_upto?: string
  non_use_status?: string
  non_use_from?: string
  non_use_to?: string
  national_permit_number?: string
  national_permit_upto?: string
  national_permit_issued_by?: string
  is_commercial?: boolean | null
  noc_details?: string
  rto_code?: string
  financed?: boolean | null
}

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
  // Web page only (TMI portal fields); older applications and the mobile apps do not send them.
  policy_type?: string
  accident_city?: string
  accident_state?: string
  accident_pincode?: string
  loss_type?: string
  vehicle_parked?: string
  damage_sides?: string[]
  third_party?: string
  police_case?: string
  police_station?: string
  police_fir_date?: string
  // Asked in "Receive the car" (Repair Tracker step 1), DBL-0392; checked by the database (bodyshop_receive_left).
  driver_type?: string
  driver_relation?: string
  driver_mobile?: string
  driver_address?: string
  driver_dob?: string
  dl_issuing_rto?: string
  persons_in_car?: string
  vehicle_use?: string
  customer_pan?: string
  customer_occupation?: string
  /** own_damage, third_party, body_injury, property, partial, total, theft (DBL-0395); loss_type and third_party follow from it. */
  loss_types?: string[]
  tp_vehicle_no?: string
  tp_name?: string
  tp_mobile?: string
  tp_injured?: string
}

export type ClaimIntimationFormPayload = {
  application_no: string
  reg_no: string
  insurer_display_name: string
  rc_data: ClaimIntimationRcData
  accident_data: ClaimIntimationAccidentData
}

export type InsurerMatchCandidate = {
  id: number
  display_name: string
  claim_form_pdf_path?: string | null
  claim_form_pdf_name?: string | null
}

export type InsurerAliasRow = {
  company_id: number
  alias_key: string
  alias_key_compact?: string | null
}

export function normalizeRegNo(value: unknown): string {
  return String(value ?? '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '')
}

export function formatRegNo(value: unknown): string {
  const clean = normalizeRegNo(value)
  const m = clean.match(/^([A-Z]{2})(\d{1,2})([A-Z]{1,3})(\d{1,4})$/)
  return m ? `${m[1]}-${m[2]}-${m[3]}-${m[4]}` : clean
}

export function cleanText(value: unknown): string {
  const s = String(value ?? '').replace(/\s+/g, ' ').trim()
  if (!s || /^n\/?a$/i.test(s) || s === 'null' || s === 'undefined') return ''
  return s
}

/** Hindi and other Indian scripts, which the fonts of a printed form do not have. */
export const hasIndianLetters = (value: unknown): boolean => /[\u0900-\u0DFF]/.test(String(value ?? ''))

export function normalizeInsurerKey(value: unknown): string {
  return String(value ?? '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\b(the|co|company|ltd|limited|pvt|private|india|indian|general|insurance|assurance|corp|corporation|motor|auto)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function compactInsurerKey(value: unknown): string {
  return normalizeInsurerKey(value).replace(/\s+/g, '')
}

const BUILTIN_INSURER_KEYWORDS: Array<{ match: RegExp; target: RegExp }> = [
  { match: /\b(icici|lombard)\b/i, target: /icici\s*lombard/i },
  { match: /\b(hdfc|ergo)\b/i, target: /hdfc\s*ergo/i },
  { match: /\b(tata\s*aig|tataaig)\b/i, target: /tata\s*aig/i },
  { match: /\b(bajaj|allianz)\b/i, target: /bajaj/i },
  { match: /\b(acko)\b/i, target: /acko/i },
  { match: /\b(go\s*digit|godigit|digit)\b/i, target: /go\s*digit/i },
  { match: /\b(sbi\s*general|sbig)\b/i, target: /sbi\s*general/i },
  { match: /\b(iffco|tokio)\b/i, target: /iffco/i },
  { match: /\b(new\s*india|niacl)\b/i, target: /new\s*india/i },
  { match: /\b(oriental|oicl)\b/i, target: /oriental/i },
  { match: /\b(united\s*india|uiic)\b/i, target: /united\s*india/i },
  { match: /\b(national\s*ins|nicl)\b/i, target: /national/i },
  { match: /\b(reliance|indusind)\b/i, target: /reliance/i },
  { match: /\b(royal\s*sundaram|rsgi)\b/i, target: /royal\s*sundaram/i },
  { match: /\b(shriram)\b/i, target: /shriram/i },
  { match: /\b(chola|cholamandalam)\b/i, target: /chola/i },
  { match: /\b(future\s*generali)\b/i, target: /future\s*generali/i },
  { match: /\b(generali\s*central)\b/i, target: /generali\s*central/i },
  { match: /\b(liberty)\b/i, target: /liberty/i },
  { match: /\b(magma|hdi)\b/i, target: /magma/i },
  { match: /\b(universal\s*sompo|usgi)\b/i, target: /universal\s*sompo/i },
  { match: /\b(zuno|edelweiss)\b/i, target: /zuno/i },
  { match: /\b(zurich\s*kotak)\b/i, target: /zurich\s*kotak/i },
  { match: /\b(kotak)\b/i, target: /zurich\s*kotak|kotak/i },
]

/** Match raw IDSPay `vehicle_insurance_company_name` to a `settings_insurance_companies` row. */
export function matchInsurerCompany<T extends InsurerMatchCandidate>(
  rawName: string | null | undefined,
  companies: T[],
  aliases: InsurerAliasRow[] = [],
): T | null {
  const raw = cleanText(rawName)
  if (!raw || !companies.length) return null

  const rawLower = raw.toLowerCase()
  const rawNorm = normalizeInsurerKey(raw)
  const rawCompact = compactInsurerKey(raw)
  const byId = new Map(companies.map((c) => [c.id, c]))

  // 1) Exact / normalized display_name match
  for (const c of companies) {
    if (c.display_name.toLowerCase() === rawLower) return c
    const cNorm = normalizeInsurerKey(c.display_name)
    if (cNorm && rawNorm && cNorm === rawNorm) return c
  }

  // 2) Exact alias table match
  for (const a of aliases) {
    const aKey = String(a.alias_key ?? '').trim().toLowerCase()
    const aCompact = String(a.alias_key_compact ?? '').trim().toLowerCase()
    if (aKey && (aKey === rawLower || aKey === rawNorm)) {
      const hit = byId.get(a.company_id)
      if (hit) return hit
    }
    if (aCompact && rawCompact && aCompact === rawCompact) {
      const hit = byId.get(a.company_id)
      if (hit) return hit
    }
  }

  // 3) Built-in Indian insurer keyword patterns
  for (const rule of BUILTIN_INSURER_KEYWORDS) {
    if (rule.match.test(raw)) {
      const hit = companies.find((c) => rule.target.test(c.display_name))
      if (hit) return hit
    }
  }

  // 4) Substring fallback on normalized core tokens (length >= 4)
  if (rawCompact.length >= 4) {
    for (const c of companies) {
      const cCompact = compactInsurerKey(c.display_name)
      if (cCompact.length >= 4 && (rawCompact.includes(cCompact) || cCompact.includes(rawCompact))) {
        return c
      }
    }
  }

  return null
}

function firstSplitValue(arr: unknown): string {
  if (!Array.isArray(arr) || !arr.length) return ''
  const first = arr[0]
  if (Array.isArray(first)) return cleanText(first[0])
  return cleanText(first)
}

export function buildEmptyAccidentData(overrides: Partial<ClaimIntimationAccidentData> = {}): ClaimIntimationAccidentData {
  return {
    driver_same_as_owner: false,
    driver_name: '',
    dl_no: '',
    dl_valid_till: '',
    accident_date: '',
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
    ...overrides,
  }
}

export function validateAccidentData(a: Partial<ClaimIntimationAccidentData>): string[] {
  const errors: string[] = []
  const mobileDigits = String(a.customer_mobile ?? '').replace(/\D/g, '').slice(-10)
  if (!cleanText(a.driver_name)) errors.push('Driver name is required.')
  if (!cleanText(a.dl_no)) errors.push('Driving licence number is required.')
  if (!cleanText(a.accident_date)) errors.push('Date of accident is required.')
  if (!cleanText(a.accident_place)) errors.push('Place of accident is required.')
  if (!cleanText(a.cause_of_loss)) errors.push('Brief cause / description of accident is required.')
  if (!/^[6-9]\d{9}$/.test(mobileDigits)) errors.push('Valid 10-digit customer mobile number is required.')
  return errors
}

/**
 * Canonical semantic field dictionary used for AcroForm auto-fill, coordinate overlay,
 * and the formatted A4 Motor Insurance Claim Schedule PDF.
 */
export function buildSemanticFieldValues(payload: ClaimIntimationFormPayload): Record<string, string> {
  const rc = payload.rc_data ?? {}
  const acc = buildEmptyAccidentData(payload.accident_data)
  const splitPresent = (rc.split_present_address && typeof rc.split_present_address === 'object'
    ? rc.split_present_address
    : null) as SplitAddress | null

  const regNo = normalizeRegNo(payload.reg_no || rc.reg_no)
  const make = cleanText(rc.vehicle_manufacturer_name)
  const model = cleanText(rc.model)
  const makeModel = make && model
    ? (model.toLowerCase().includes(make.toLowerCase()) ? model : `${make} ${model}`)
    : (model || make)

  const ownerName = cleanText(rc.owner_name)
  const driverName = acc.driver_same_as_owner ? (cleanText(acc.driver_name) || ownerName) : cleanText(acc.driver_name)
  const mobile = cleanText(acc.customer_mobile) || cleanText(rc.mobile_number)
  const insurerName = cleanText(payload.insurer_display_name) || cleanText(rc.vehicle_insurance_company_name)
  const branch = cleanText(acc.workshop_branch) || 'Sitapura'
  const workshopName = `First Mobital Pvt. Ltd. (Techwheels Tata Motors Service - ${branch}, Jaipur)`
  const accDateTime = [cleanText(acc.accident_date), cleanText(acc.accident_time)].filter(Boolean).join(' ')
  const damagedText = Array.isArray(acc.damaged_parts) && acc.damaged_parts.length
    ? acc.damaged_parts.join(', ')
    : ''
  const firDate = cleanText(acc.police_fir_date).split('-').reverse().join('/')
  const policeText = acc.police_reported
    ? [cleanText(acc.police_station), cleanText(acc.police_fir_no), firDate && `dated ${firDate}`].filter(Boolean).join(', ')
    : ''
  const sidesText = Array.isArray(acc.damage_sides)
    ? acc.damage_sides.map((s) => cleanText(s).replace(/_/g, ' ')).filter(Boolean).join(', ')
    : ''
  // the place as typed, plus city, state and pincode where the place does not already name them
  const accidentPlace = [acc.accident_place, acc.accident_city, acc.accident_state, acc.accident_pincode]
    .map(cleanText)
    .reduce((all, part) => (!part || all.toLowerCase().includes(part.toLowerCase()) ? all : all ? `${all}, ${part}` : part), '')
  const nowIst = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10).split('-').reverse().join('/')

  return {
    application_no: cleanText(payload.application_no),
    insurer_name: insurerName,
    policy_no: cleanText(rc.vehicle_insurance_policy_number),
    policy_valid_upto: cleanText(rc.vehicle_insurance_upto),
    reg_no: regNo,
    reg_no_formatted: formatRegNo(regNo),
    chassis_no: cleanText(rc.chassis),
    engine_no: cleanText(rc.engine),
    manufacturer: make,
    model,
    make_model: makeModel,
    vehicle_class: cleanText(rc.class),
    vehicle_category: cleanText(rc.vehicle_category),
    body_type: cleanText(rc.body_type),
    fuel_type: cleanText(rc.type),
    norms_type: cleanText(rc.norms_type),
    colour: cleanText(rc.vehicle_colour),
    mfg_month_year: cleanText(rc.vehicle_manufacturing_month_year),
    reg_date: cleanText(rc.reg_date),
    rc_expiry_date: cleanText(rc.rc_expiry_date),
    tax_upto: cleanText(rc.vehicle_tax_upto),
    rto_authority: cleanText(rc.reg_authority),
    rto_code: cleanText(rc.rto_code),
    cubic_capacity: cleanText(rc.vehicle_cubic_capacity),
    cylinders: cleanText(rc.vehicle_cylinders_no),
    seat_capacity: cleanText(rc.vehicle_seat_capacity),
    gross_weight: cleanText(rc.gross_vehicle_weight),
    unladen_weight: cleanText(rc.unladen_weight),
    pucc_number: cleanText(rc.pucc_number),
    pucc_upto: cleanText(rc.pucc_upto),
    rc_status: cleanText(rc.status),
    owner_name: ownerName,
    insured_name: ownerName,
    owner_father_name: cleanText(rc.owner_father_name),
    owner_count: cleanText(rc.owner_count),
    present_address: cleanText(rc.present_address),
    permanent_address: cleanText(rc.permanent_address) || cleanText(rc.present_address),
    city: firstSplitValue(splitPresent?.city) || firstSplitValue(splitPresent?.district),
    district: firstSplitValue(splitPresent?.district),
    state: firstSplitValue(splitPresent?.state),
    pincode: cleanText(splitPresent?.pincode),
    mobile,
    email: cleanText(acc.customer_email),
    financed: rc.financed === true ? 'Yes' : rc.financed === false ? 'No' : (cleanText(rc.rc_financer) ? 'Yes' : 'No'),
    financer: cleanText(rc.rc_financer),
    is_commercial: rc.is_commercial === true ? 'Commercial' : 'Private',
    driver_name: driverName,
    driver_relation: acc.driver_same_as_owner ? 'Self (Insured / Owner)' : (cleanText(acc.driver_relation) || 'Authorized Driver'),
    dl_no: cleanText(acc.dl_no).toUpperCase(),
    dl_valid_till: cleanText(acc.dl_valid_till),
    accident_date: cleanText(acc.accident_date),
    accident_time: cleanText(acc.accident_time),
    accident_datetime: accDateTime,
    accident_place: accidentPlace,
    cause_of_loss: cleanText(acc.cause_of_loss),
    damaged_parts: [damagedText, sidesText && `Side: ${sidesText}`].filter(Boolean).join('; '),
    odometer_km: cleanText(acc.odometer_km),
    police_reported: acc.police_reported ? 'Yes' : 'No',
    police_fir_no: policeText,
    third_party_injury: acc.third_party_injury || acc.loss_types?.includes('body_injury') ? 'Yes' : 'No',
    workshop_name: workshopName,
    workshop_branch: branch,
    workshop_contact: '70451 81062',
    remarks: cleanText(acc.remarks),
    declaration_date: nowIst,
    declaration_place: 'Jaipur',
  }
}

const ACRO_RULES: Array<{ key: string; pattern: RegExp }> = [
  { key: 'policy_no', pattern: /policy.*(no|num)|pol_?no/i },
  { key: 'policy_valid_upto', pattern: /policy.*(to|end|exp|upto|valid)/i },
  { key: 'reg_no', pattern: /(reg|registration|vehicle).*(no|num)|veh_?no|vrn/i },
  { key: 'chassis_no', pattern: /chassis|chasi|\bvin\b/i },
  { key: 'engine_no', pattern: /engine.*(no|num)|eng_?no/i },
  { key: 'make_model', pattern: /make.*model|model.*make|vehicle.*model|maker/i },
  { key: 'manufacturer', pattern: /\bmake\b|manufacturer/i },
  { key: 'model', pattern: /\bmodel\b|variant/i },
  { key: 'colour', pattern: /colou?r/i },
  { key: 'fuel_type', pattern: /\bfuel\b/i },
  { key: 'cubic_capacity', pattern: /cubic|\bcc\b/i },
  { key: 'mfg_month_year', pattern: /(mfg|manuf|year).*(year|date|mf)/i },
  { key: 'reg_date', pattern: /date.*reg|reg.*date/i },
  { key: 'rto_authority', pattern: /\brto\b|registering.*auth/i },
  { key: 'seat_capacity', pattern: /seat.*cap/i },
  { key: 'odometer_km', pattern: /odometer|mileage|\bkm\b|kilomet/i },
  { key: 'insured_name', pattern: /(insured|owner|claimant|proposer).*name|name.*(insured|owner)/i },
  { key: 'owner_father_name', pattern: /father|s\/o|husband/i },
  { key: 'present_address', pattern: /(present|correspondence|mailing|insured|owner|contact).*addr|\baddress\b/i },
  { key: 'permanent_address', pattern: /permanent.*addr/i },
  { key: 'pincode', pattern: /pin\s*code|postal|zip/i },
  { key: 'city', pattern: /\bcity\b|town/i },
  { key: 'state', pattern: /\bstate\b/i },
  { key: 'mobile', pattern: /mobile|phone|\btel\b|contact.*no/i },
  { key: 'email', pattern: /e-?mail/i },
  { key: 'financer', pattern: /financ|hypothecat|bank.*name/i },
  { key: 'driver_name', pattern: /driver.*name|name.*driver|person.*driving/i },
  { key: 'dl_no', pattern: /(\bdl\b|licen[cs]e).*(no|num)|driving.*licen/i },
  { key: 'dl_valid_till', pattern: /(\bdl\b|licen[cs]e).*(valid|exp|upto|to)/i },
  { key: 'accident_date', pattern: /(accident|loss|incident).*date|date.*(accident|loss|incident)/i },
  { key: 'accident_time', pattern: /(accident|loss|incident).*time|time.*(accident|loss|incident)/i },
  { key: 'accident_place', pattern: /(place|location|spot).*(accident|loss|incident)|(accident|loss).*place/i },
  { key: 'cause_of_loss', pattern: /(cause|description|details|how|circumstance).*(accident|loss|damage|incident)/i },
  { key: 'damaged_parts', pattern: /(damage|parts|extent).*(detail|part|desc|loss)/i },
  { key: 'police_fir_no', pattern: /\bfir\b|police.*(station|no|report|gd)/i },
  { key: 'workshop_name', pattern: /workshop|garage|repairer|dealer/i },
  { key: 'declaration_date', pattern: /decl.*date|sign.*date|^date$/i },
  { key: 'declaration_place', pattern: /decl.*place|sign.*place|^place$/i },
]

/** Map an arbitrary AcroForm field name from an insurer PDF to a canonical semantic key. */
export function resolveAcroFormFieldKey(rawFieldName: string): string | null {
  const cleaned = String(rawFieldName ?? '').trim()
  if (!cleaned) return null
  for (const rule of ACRO_RULES) {
    if (rule.pattern.test(cleaned)) return rule.key
  }
  return null
}
