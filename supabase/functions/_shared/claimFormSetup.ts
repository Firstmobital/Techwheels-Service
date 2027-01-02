/**
 * Positions for a blank claim form that an admin set up in Settings, Insurance companies.
 * Stored in settings_insurance_companies.claim_form_field_map. They belong to one exact file (SHA-256) and are
 * used only after somebody approved them.
 */
import { CLAIM_FORM_MAPS, claimFormValues, type ClaimFormItem, type ClaimFormMap } from './claimFormMaps.ts'
import { buildEmptyAccidentData } from './claimIntimationSchema.ts'

export type SavedClaimFormMap = {
  version: 1
  sha256: string
  status: 'draft' | 'approved'
  unit: number
  size: number
  items: ClaimFormItem[]
  saved_at: string
  approved_by: string | null
}

export type ClaimFormKey = { key: string; label: string; kind: 'text' | 'tick' }

const text = (list: string): ClaimFormKey[] => list.trim().split('\n').map((l) => {
  const [key, label] = l.trim().split('|')
  return { key, label, kind: 'text' as const }
})
const tick = (list: string): ClaimFormKey[] => text(list).map((k) => ({ ...k, kind: 'tick' as const }))

/** The details that can be placed on a form. */
export const CLAIM_FORM_KEYS: ClaimFormKey[] = [
  ...text(`policy_no|Policy number
    policy_upto|Policy valid till (end date)
    policy_upto_text|Policy period, as "Up to date"
    owner_name|Owner / insured name
    address|Owner address (all)
    city|Owner city
    state|Owner state
    pincode|Owner PIN code
    owner_and_address|Owner name and address together
    mobile|Owner mobile
    email|Owner email
    email_user|Owner email, part before @
    email_domain|Owner email, part after @
    owner_dob|Owner date of birth
    owner_dob_ddmmyyyy|Owner date of birth, 8 boxes
    pan|Owner PAN number
    occupation|Owner occupation
    reg_no|Vehicle registration number
    reg_state|Registration number, state letters (RJ)
    reg_rto|Registration number, RTO digits (14)
    reg_series|Registration number, series letters
    reg_number|Registration number, last digits
    chassis_no|Chassis number
    engine_no|Engine number
    make_short|Vehicle make
    model|Vehicle model
    make_model|Vehicle make and model together
    make_year|Vehicle make and year together
    mfg_year|Month / year of manufacture
    colour|Vehicle colour
    fuel|Fuel type
    body_type|Body type
    vehicle_class|Class of vehicle
    seats|Seating capacity
    cc|Engine capacity (CC)
    rto|Registration authority / RTO
    reg_date|Date of registration
    reg_ddmmyyyy|Date of registration, 8 boxes
    odometer|Odometer / kilometre reading
    financer|Financer / hypothecation bank
    driver_name|Driver name
    driver_address|Driver address (all)
    driver_city|Driver city
    driver_state|Driver state
    driver_pincode|Driver PIN code
    driver_address_phone|Driver address and phone together
    driver_mobile|Driver mobile
    driver_email|Driver email
    driver_dob|Driver date of birth
    driver_dob_ddmmyyyy|Driver date of birth, 8 boxes
    driver_age|Driver age
    driver_dob_age|Driver date of birth and age together
    driver_relation|Relation of driver to owner
    driver_occupation|Driver occupation
    dl_no|Driving licence number
    dl_rto|Licence issuing authority / RTO
    dl_valid_till|Licence valid till
    dl_ddmmyyyy|Licence valid till, 8 boxes
    accident_date|Accident date
    accident_ddmmyyyy|Accident date, 8 boxes
    accident_date_time|Accident date and time together
    accident_time_ampm|Accident time with AM/PM
    accident_time12|Accident time without AM/PM
    accident_hhmm|Accident time, 4 boxes
    accident_hh|Accident hour, 2 boxes
    accident_mm|Accident minutes, 2 boxes
    accident_place|Accident place (all)
    accident_location|Accident place without city
    accident_city|Accident city
    accident_state|Accident state
    accident_pincode|Accident PIN code
    cause|How the accident happened
    damage|Damaged parts of the insured vehicle
    vehicle_use|Purpose the vehicle was used for
    persons|Persons in the vehicle, with driver
    persons_other|Persons in the vehicle, without driver
    police_answer|Reported to police: writes Yes or No
    police_station|Police station name
    fir_no|FIR / diary number
    fir_date|FIR date
    fir_ddmmyyyy|FIR date, 8 boxes
    fir_no_date|FIR number and date together
    fir_no_station|FIR number and police station together
    police_details|All police details together
    tp_name|Third party name
    tp_mobile|Third party phone
    tp_vehicle|Third party vehicle number
    tp_injured|Third party injury details
    tp_details|All third party details together
    garage_name|Garage / workshop name
    garage_short|Garage name, short
    garage_address|Garage address
    garage_phone|Garage phone
    garage_name_place|Garage name and address together
    garage_full|Garage name, address and phone together
    place|Place of signing the form
    today|Date of signing the form
    today_ddmmyyyy|Date of signing the form, 8 boxes`),
  ...text([['accident', 'Accident date'], ['dl', 'Licence valid till'], ['fir', 'FIR date'], ['today', 'Date of signing'], ['policy', 'Policy end date'], ['dob', 'Date of birth of driver']]
    .flatMap(([k, l]) => [`${k}_dd|${l}, day`, `${k}_month|${l}, month`, `${k}_yyyy|${l}, year (4 digits)`, `${k}_yy|${l}, year (2 digits)`]).join('\n')),
  ...tick(`is_own_damage|Loss: own damage
    is_accident|Loss: accident
    is_theft|Loss: theft
    is_third_party|Loss: third party
    tp_injury|Loss: third party injury, or injury Yes
    tp_no_injury|Third party injury: No
    is_property|Loss: third party property damage
    tp_involved|Third party involved: Yes
    tp_not_involved|Third party involved: No
    police_yes|Reported to police: Yes
    police_no|Reported to police: No
    driver_is_owner|Driver is the owner / self
    driver_not_owner|Driver is not the owner
    rel_paid|Driver is a paid driver
    rel_relative|Driver is a relative
    rel_friend|Driver is a friend
    rel_relative_friend|Driver is a relative or friend
    rel_employee|Driver is an employee
    rel_other|Driver is somebody else
    is_private_car|Vehicle class: private car
    is_financed|Vehicle is financed: Yes
    use_personal|Use: personal / private
    use_hire|Use: hire or taxi
    use_goods|Use: goods
    use_business|Use: business
    is_parked|Vehicle was parked
    is_moving|Vehicle was moving
    is_am|Accident time: AM
    is_pm|Accident time: PM
    always|Vehicle is at the garage: Yes`),
]

const KEYS = new Map(CLAIM_FORM_KEYS.map((k) => [k.key, k]))

export async function fileHash(bytes: Uint8Array): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', bytes as unknown as ArrayBuffer)
  return Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, '0')).join('')
}

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= -50 && v <= 5000

function validItem(raw: unknown): raw is ClaimFormItem {
  if (!raw || typeof raw !== 'object') return false
  const i = raw as Record<string, unknown>
  if (!Number.isInteger(i.page) || (i.page as number) < 0 || (i.page as number) > 40) return false
  if (typeof i.key !== 'string' || !/^[a-z0-9_]{1,40}$/.test(i.key)) return false
  switch (i.kind) {
    case 'text':
      return Array.isArray(i.rows) && i.rows.length > 0 && i.rows.length <= 30 && i.rows.every((r) => Array.isArray(r) && r.length === 3 && r.every(num) && r[2] >= 4)
    case 'boxes':
      return num(i.x) && num(i.y) && num(i.pitch) && i.pitch > 1 && Number.isInteger(i.count) && (i.count as number) > 0 && (i.count as number) <= 80
    case 'cells':
      return num(i.y) && Array.isArray(i.edges) && i.edges.length >= 2 && i.edges.length <= 81 && i.edges.every((e, n, all) => num(e) && (n === 0 || e > all[n - 1]))
    case 'tick':
    case 'circle':
      return num(i.x) && num(i.y)
    default:
      return false
  }
}

/** The stored value as a map; null when it is missing or not in the right shape. */
export function readSavedMap(raw: unknown): SavedClaimFormMap | null {
  const m = raw as SavedClaimFormMap | null
  if (!m || typeof m !== 'object' || m.version !== 1 || typeof m.sha256 !== 'string') return null
  if (m.status !== 'draft' && m.status !== 'approved') return null
  if (!num(m.unit) || m.unit <= 0 || !num(m.size) || m.size < 5 || m.size > 20) return null
  if (!Array.isArray(m.items) || m.items.length > 400 || !m.items.every(validItem)) return null
  return m
}

/** Positions to print with: what was approved in Settings for exactly this file, else the built-in ones. */
export function mapForFile(sha256: string, saved: unknown): ClaimFormMap | null {
  const builtIn = CLAIM_FORM_MAPS[sha256] ?? null
  const m = readSavedMap(saved)
  if (!m || m.status !== 'approved' || m.sha256 !== sha256 || !m.items.length) return builtIn
  const ratio = (builtIn?.unit ?? 1) / m.unit
  const emptyBoxes = builtIn?.emptyBoxes?.map(([p, x, y]): [number, number, number] => [p, x * ratio, y * ratio])
  return { insurer: 'Settings', unit: m.unit, size: m.size, items: m.items, emptyBoxes }
}

/** Invented details, so that every place on the form shows something. */
export function sampleFormValues(): Record<string, string> {
  const values = claimFormValues({
    application_no: 'TEST', reg_no: 'RJ14AB1234', insurer_display_name: 'Test',
    rc_data: {
      reg_no: 'RJ14AB1234', owner_name: 'Test Customer Name', present_address: '12, Test Colony, Tonk Road, Jaipur Rajasthan 302018',
      split_present_address: { pincode: '302018', city: ['Jaipur'], state: [['Rajasthan', 'RJ']] },
      chassis: 'MAT000000TEST0001', engine: 'TEST00ENGINE001', vehicle_manufacturer_name: 'Tata Motors Ltd', model: 'Nexon XZ',
      type: 'PETROL', class: 'Motor Car(LMV)', reg_date: '2023-10-18', rc_financer: 'Test Bank', vehicle_insurance_policy_number: 'TEST/POLICY/123456',
      vehicle_insurance_upto: '2027-10-17', vehicle_manufacturing_month_year: '09/2023', vehicle_colour: 'White', reg_authority: 'Jaipur', vehicle_seat_capacity: '5', body_type: 'SUV', vehicle_cubic_capacity: '1199',
    } as never,
    accident_data: buildEmptyAccidentData({
      policy_no: 'TEST/POLICY/123456', customer_mobile: '9000000000', customer_email: 'test@example.com', customer_pan: 'ABCDE1234F', customer_occupation: 'Business',
      driver_name: 'Test Driver Name', driver_mobile: '9000000001', driver_address: '5, Test Nagar, Jaipur', driver_relation: 'Friend', driver_dob: '1990-05-15',
      dl_no: 'RJ1420100012345', dl_valid_till: '2035-06-20', dl_issuing_rto: 'Jaipur', accident_date: '2026-12-25', accident_time: '10:45',
      accident_place: 'Near Test Circle, Tonk Road', accident_city: 'Jaipur', accident_state: 'Rajasthan', accident_pincode: '302018',
      cause_of_loss: 'Test: another car braked suddenly in front of my car and my front bumper was damaged.', damaged_parts: ['Front Bumper'], persons_in_car: '2', vehicle_use: 'Personal',
      odometer_km: '45210', police_case: 'yes', police_reported: true, police_fir_no: '123/2026', police_fir_date: '2026-12-26', police_station: 'Test Police Station',
      third_party: 'yes', third_party_injury: true, tp_name: 'Test Third Party', tp_mobile: '9000000002', tp_vehicle_no: 'RJ14CD5678', tp_injured: 'Hand injury',
    } as never),
  })
  for (const k of CLAIM_FORM_KEYS) if (k.kind === 'tick') values[k.key] = 'X'; else if (!values[k.key]) values[k.key] = k.label.toUpperCase()
  return values
}

const READ_PROMPT = `You prepare blank Indian motor insurance claim forms for automatic filling. You get the text of a form, line by line.
Places to write are marked [number:kind]: "line N" is a free line N points wide, "N boxes" is a row of N letter boxes, "tick" is a tick box, "ampm" is a printed "AM/PM" choice.
Decide which detail from the list belongs in which place.
Rules:
- A place normally belongs to the label directly to its left on the same line. A tick box belongs to the words directly to its right.
- Numbers alone on a line between two labelled lines are mostly borders. Leave them out, unless they clearly continue a long answer (accident description, address): then give each of them the same detail.
- Use the section heading: name, address and phone under the driver heading are driver details; under insured they are owner details. Theft sections, witness sections and commercial vehicle sections stay out.
- Use "tick" details only for tick places, and text details only for line and boxes places. For "ampm" answer "ampm" if it belongs to the accident time.
- Date in 8 boxes: the detail that says 8 boxes. Date in separate groups of 2, 2 and 4 boxes: the day, month and year details.
- Leave out everything you are not sure about and everything that has no detail in the list: claim number, bank details, account, IFSC, signature, Aadhaar, gender, estimate of loss, speed, discharge voucher, satisfaction voucher, documents checklist, office use, questions nobody asked (alcohol, previous claims).
Answer with JSON only: {"places": {"<number>": "<detail key>", ...}}`

/** Asks the AI which detail belongs in which place. Unknown details and places are dropped. */
export async function readFormLayout(openaiKey: string, layout: string): Promise<Record<string, string>> {
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${openaiKey}` },
    signal: AbortSignal.timeout(110_000),
    body: JSON.stringify({
      model: 'gpt-4o', temperature: 0, max_tokens: 4000, response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: READ_PROMPT },
        { role: 'user', content: `Details:\n${CLAIM_FORM_KEYS.map((k) => `${k.key} (${k.kind}) = ${k.label}`).join('\n')}\n\nForm:\n${layout}` },
      ],
    }),
  })
  if (!res.ok) {
    console.error('[claim-form-setup] AI error', res.status, (await res.text()).slice(0, 300))
    throw new Error('The AI could not read the form just now. Please try again, or place the details by hand.')
  }
  const json = await res.json().catch(() => ({}))
  return cleanPlaces(String(json?.choices?.[0]?.message?.content ?? ''), layout)
}

export function cleanPlaces(answer: string, layout: string): Record<string, string> {
  const kinds = new Map(Array.from(layout.matchAll(/\[(\d+):(line|tick|ampm|\d+ boxes)/g), (m) => [m[1], m[2]]))
  let places: unknown
  try { places = JSON.parse(answer)?.places } catch { places = null }
  const out: Record<string, string> = {}
  if (places && typeof places === 'object') {
    for (const [id, key] of Object.entries(places)) {
      const kind = kinds.get(id)
      if (!kind || typeof key !== 'string') continue
      if (kind === 'ampm' ? key === 'ampm' : KEYS.get(key)?.kind === (kind === 'tick' ? 'tick' : 'text')) out[id] = key
    }
  }
  return out
}
