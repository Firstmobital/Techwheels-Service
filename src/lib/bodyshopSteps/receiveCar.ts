/**
 * "Receive the car" with the claim details (Repair Tracker step 1, DBL-0392): the questions, their answers and the saving.
 * Pure. The same file is in mobile/src/lib/bodyshopSteps/receiveCar.ts (scripts/receive-car.harness.ts checks that both are equal).
 * What is still left is decided by the database (bodyshop_receive_left), never here.
 */

export type ReceivePart = 'car' | 'accident' | 'driver' | 'odometer' | 'finish'
export type ReceiveLeft = { part: ReceivePart; key: string; label: string; item: string }
export type ReceiveDetails = Record<string, string | string[] | undefined>
export type ReceivePolicy = { company?: string | null; no?: string | null; valid_till?: string | null; type?: string | null }

export type ReceiveInfo = {
  application_id: number | null
  details: ReceiveDetails
  rc: Record<string, unknown>
  rc_fetched_at: string | null
  policy: ReceivePolicy
  pdf_at: string | null
  left: ReceiveLeft[]
}

export type ReceiveField = {
  key: string
  label: string
  kind: 'text' | 'area' | 'date' | 'past_date' | 'time' | 'mobile' | 'digits' | 'email' | 'choice' | 'many'
  options?: readonly { value: string; label: string }[]
  /** asked only when this answer is given */
  when?: { key: string; is: string }
  max?: number
  upper?: boolean
  optional?: boolean
  hint?: string
  wide?: boolean
}

const same = (xs: readonly string[]) => xs.map((x) => ({ value: x, label: x }))
const YES_NO = [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }] as const

export const RECEIVE_PARTS: { id: ReceivePart; name: string; insuranceOnly?: boolean }[] = [
  { id: 'car', name: 'Car' },
  { id: 'accident', name: 'Accident', insuranceOnly: true },
  { id: 'driver', name: 'Driver', insuranceOnly: true },
  { id: 'odometer', name: 'Odometer' },
  { id: 'finish', name: 'Finish' },
]

export const CUSTOMER_FIELDS: ReceiveField[] = [
  { key: 'customer_mobile', label: 'Mobile no.', kind: 'mobile' },
  { key: 'customer_email', label: 'Email', kind: 'email', max: 120 },
]

export const ACCIDENT_FIELDS: ReceiveField[] = [
  { key: 'cause_of_loss', label: 'How did the accident happen?', kind: 'area', max: 1000, wide: true },
  { key: 'accident_date', label: 'Date', kind: 'past_date' },
  { key: 'accident_time', label: 'Time', kind: 'time' },
  { key: 'accident_place', label: 'Place', kind: 'text', max: 150, hint: 'Road and landmark' },
  { key: 'accident_pincode', label: 'Pincode', kind: 'digits', max: 6 },
  { key: 'accident_city', label: 'City', kind: 'text', max: 60 },
  { key: 'accident_state', label: 'State', kind: 'text', max: 60 },
  {
    key: 'damaged_parts', label: 'What is damaged?', kind: 'many', wide: true,
    options: same(['Front Bumper', 'Bonnet / Hood', 'Front Windshield', 'Headlights / Grille', 'Left Side / Doors', 'Right Side / Doors',
      'Rear Bumper', 'Tailgate / Boot', 'Rear Glass', 'Roof', 'Underbody / Suspension', 'Side Mirror / Fender']),
  },
  { key: 'loss_type', label: 'Type of loss', kind: 'choice', options: [{ value: 'partial', label: 'Repair' }, { value: 'total', label: 'Total loss' }, { value: 'theft', label: 'Theft' }] },
  { key: 'vehicle_parked', label: 'Was the car parked?', kind: 'choice', options: YES_NO },
  { key: 'third_party', label: 'Injury or other party?', kind: 'choice', options: YES_NO },
  { key: 'tp_vehicle_no', label: 'Other car no.', kind: 'text', max: 15, upper: true, when: { key: 'third_party', is: 'yes' }, hint: 'Write None if there was no car' },
  { key: 'tp_name', label: "Other person's name", kind: 'text', max: 80, when: { key: 'third_party', is: 'yes' } },
  { key: 'tp_mobile', label: 'Their mobile no.', kind: 'mobile', when: { key: 'third_party', is: 'yes' } },
  { key: 'tp_injured', label: 'Who is hurt?', kind: 'text', max: 120, when: { key: 'third_party', is: 'yes' }, hint: 'Write None if nobody is hurt' },
  { key: 'police_case', label: 'Police FIR / GD?', kind: 'choice', options: YES_NO },
  { key: 'police_fir_no', label: 'FIR / GD no.', kind: 'text', max: 40, when: { key: 'police_case', is: 'yes' } },
  { key: 'police_fir_date', label: 'FIR date', kind: 'past_date', when: { key: 'police_case', is: 'yes' } },
  { key: 'police_station', label: 'Police station', kind: 'text', max: 80, when: { key: 'police_case', is: 'yes' } },
]

export const DRIVER_FIELDS: ReceiveField[] = [
  { key: 'driver_type', label: 'Who was driving?', kind: 'choice', options: [{ value: 'owner', label: 'Owner' }, { value: 'other', label: 'Someone else' }], wide: true },
  { key: 'driver_name', label: "Driver's name", kind: 'text', max: 80, when: { key: 'driver_type', is: 'other' } },
  { key: 'driver_mobile', label: "Driver's mobile no.", kind: 'mobile', when: { key: 'driver_type', is: 'other' } },
  { key: 'driver_relation', label: 'Relation to owner', kind: 'choice', options: same(['Family / relative', 'Friend', 'Paid driver', 'Employee', 'Other']), when: { key: 'driver_type', is: 'other' }, wide: true },
  { key: 'driver_address', label: "Driver's address", kind: 'text', max: 200, when: { key: 'driver_type', is: 'other' }, wide: true },
  { key: 'dl_no', label: 'Licence no.', kind: 'text', max: 25, upper: true },
  { key: 'dl_valid_till', label: 'Licence valid till', kind: 'date' },
  { key: 'driver_dob', label: "Driver's date of birth", kind: 'past_date' },
  { key: 'dl_issuing_rto', label: 'Licence issued by (RTO)', kind: 'text', max: 60 },
]

export const FORM_FIELDS: ReceiveField[] = [
  { key: 'persons_in_car', label: 'People in the car (with driver)', kind: 'digits', max: 2 },
  { key: 'vehicle_use', label: 'Car used for', kind: 'choice', options: same(['Personal', 'Official', 'Business', 'Hire / taxi', 'Goods']), wide: true },
  { key: 'customer_pan', label: 'PAN', kind: 'text', max: 10, upper: true, optional: true },
  { key: 'customer_occupation', label: 'Occupation', kind: 'text', max: 60, optional: true },
]

export const ODOMETER_FIELDS: ReceiveField[] = [{ key: 'odometer_km', label: 'Odometer reading (km)', kind: 'digits', max: 7 }]

/** What was fetched for the car, and what "Correct" lets the advisor change. */
export const RC_FIELDS: { key: string; label: string; needed?: boolean; upper?: boolean }[] = [
  { key: 'owner_name', label: 'Owner', needed: true },
  { key: 'present_address', label: 'Address' },
  { key: 'model', label: 'Model' },
  { key: 'vehicle_colour', label: 'Colour' },
  { key: 'reg_date', label: 'Registration date' },
  { key: 'rc_financer', label: 'Loan from' },
  { key: 'chassis', label: 'Chassis no.', needed: true, upper: true },
  { key: 'engine', label: 'Engine no.', needed: true, upper: true },
]

export type ReceiveDoc = { key: string; label: string; when: 'insurance' | 'always' | 'other_party' | 'firm'; needed?: 'insurance' | 'always' }
export const CAR_DOCS: ReceiveDoc[] = [
  { key: 'doc_rc', label: 'RC front', when: 'always', needed: 'always' },
  { key: 'doc_rc_back', label: 'RC back', when: 'always' },
  { key: 'doc_dl', label: 'Licence front', when: 'insurance', needed: 'insurance' },
  { key: 'doc_dl_back', label: 'Licence back', when: 'insurance' },
  { key: 'doc_insurance', label: 'Policy', when: 'insurance', needed: 'insurance' },
]
export const OTHER_DOCS: ReceiveDoc[] = [
  { key: 'doc_aadhaar', label: 'Aadhaar front', when: 'always' },
  { key: 'doc_aadhaar_back', label: 'Aadhaar back', when: 'always' },
  { key: 'doc_pan', label: 'PAN card', when: 'always' },
  { key: 'doc_towing_bill', label: 'Towing bill', when: 'always' },
  { key: 'doc_tp_affidavit', label: 'Third party affidavit', when: 'other_party' },
  { key: 'doc_kyc', label: 'Firm KYC', when: 'firm' },
  { key: 'doc_gst', label: 'GST certificate', when: 'firm' },
  { key: 'doc_company_pan', label: 'Company PAN', when: 'firm' },
  { key: 'doc_bank_detail', label: 'Bank details', when: 'firm' },
]
export function shownDocs(docs: ReceiveDoc[], insurance: boolean, firm: boolean, details: ReceiveDetails): ReceiveDoc[] {
  return docs.filter((d) => d.when === 'always' || (d.when === 'insurance' && insurance) || (d.when === 'firm' && firm)
    || (d.when === 'other_party' && insurance && details.third_party === 'yes'))
}

export const shownFields = (fields: ReceiveField[], d: ReceiveDetails) => fields.filter((f) => !f.when || d[f.when.key] === f.when.is)

/** Typed text as it is kept: digits only for numbers, capitals for car and licence numbers. */
export function cleanAnswer(f: ReceiveField, raw: string): string {
  let v = raw
  if (f.kind === 'mobile') {
    v = v.replace(/\D/g, '')
    if (v.length > 10) v = v.replace(/^(0|91)/, '')
    return v.slice(0, 10)
  }
  if (f.kind === 'digits') v = v.replace(/\D/g, '')
  if (f.kind === 'email') v = v.replace(/\s/g, '')
  if (f.upper) v = v.toUpperCase()
  return f.max ? v.slice(0, f.max) : v
}

export const INDIAN_STATES = [
  'Andaman and Nicobar Islands', 'Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chandigarh', 'Chhattisgarh',
  'Dadra and Nagar Haveli and Daman and Diu', 'Delhi', 'Goa', 'Gujarat', 'Haryana', 'Himachal Pradesh', 'Jammu and Kashmir',
  'Jharkhand', 'Karnataka', 'Kerala', 'Ladakh', 'Lakshadweep', 'Madhya Pradesh', 'Maharashtra', 'Manipur', 'Meghalaya',
  'Mizoram', 'Nagaland', 'Odisha', 'Puducherry', 'Punjab', 'Rajasthan', 'Sikkim', 'Tamil Nadu', 'Telangana', 'Tripura',
  'Uttar Pradesh', 'Uttarakhand', 'West Bengal',
] as const

// First two digits of the pincode. Areas shared by two states are left out: the advisor types those.
const STATE_BY_PIN: [string, string][] = [
  ['11', 'Delhi'], ['12 13', 'Haryana'], ['14 15', 'Punjab'], ['17', 'Himachal Pradesh'], ['18 19', 'Jammu and Kashmir'],
  ['20 21 22 23 27 28', 'Uttar Pradesh'], ['30 31 32 33 34', 'Rajasthan'], ['36 37 38 39', 'Gujarat'], ['41 42 43 44', 'Maharashtra'],
  ['45 46 47 48', 'Madhya Pradesh'], ['49', 'Chhattisgarh'], ['50', 'Telangana'], ['51 52 53', 'Andhra Pradesh'], ['56 57 58 59', 'Karnataka'],
  ['61 62 63 64', 'Tamil Nadu'], ['67 69', 'Kerala'], ['70 71 72', 'West Bengal'], ['75 76 77', 'Odisha'], ['78', 'Assam'],
]
const CITY_BY_PIN: Record<string, string> = {
  '110': 'Delhi', '301': 'Alwar', '302': 'Jaipur', '304': 'Tonk', '305': 'Ajmer', '306': 'Pali', '307': 'Sirohi', '311': 'Bhilwara',
  '312': 'Chittorgarh', '313': 'Udaipur', '314': 'Dungarpur', '321': 'Bharatpur', '322': 'Sawai Madhopur', '323': 'Bundi', '324': 'Kota', '325': 'Baran',
  '326': 'Jhalawar', '327': 'Banswara', '328': 'Dholpur', '331': 'Churu', '332': 'Sikar', '333': 'Jhunjhunu', '334': 'Bikaner',
  '335': 'Sri Ganganagar', '341': 'Nagaur', '342': 'Jodhpur', '343': 'Jalore', '344': 'Barmer', '345': 'Jaisalmer',
}
/** City and state of a full pincode, as far as known. They stay open for correction. */
export function placeOfPincode(pin: string): { city: string; state: string } {
  if (!/^[1-9]\d{5}$/.test(pin)) return { city: '', state: '' }
  return {
    city: CITY_BY_PIN[pin.slice(0, 3)] ?? '',
    state: pin.startsWith('403') ? 'Goa' : pin.startsWith('160') ? 'Chandigarh' : pin.startsWith('194') ? 'Ladakh' : STATE_BY_PIN.find(([p]) => p.split(' ').includes(pin.slice(0, 2)))?.[1] ?? '',
  }
}

/** The answers one change gives: a full pincode also fills city and state, unless the advisor typed another one. */
export function answerPatch(f: ReceiveField, value: string | string[], d: ReceiveDetails): ReceiveDetails {
  const patch: ReceiveDetails = { [f.key]: value }
  if (f.key === 'accident_pincode' && typeof value === 'string') {
    const now = placeOfPincode(value)
    const before = placeOfPincode(String(d.accident_pincode ?? ''))
    if (now.city && (!d.accident_city || d.accident_city === before.city)) patch.accident_city = now.city
    if (now.state && (!d.accident_state || d.accident_state === before.state)) patch.accident_state = now.state
  }
  return patch
}

/** What was read from the photo of a licence or PAN card (edge function bodyshop-paper-read). */
export type PaperFound = Partial<Record<'dl_no' | 'driver_name' | 'driver_address' | 'driver_dob' | 'dl_valid_till' | 'dl_valid_till_transport' | 'dl_issuing_rto' | 'customer_pan', string>>

/** Papers whose details are read into the form. A firm's claim form needs the PAN of the firm, not of a person. */
export const isReadPaper = (key: string, insurance: boolean, firm: boolean) =>
  insurance && (key === 'doc_dl' || key === 'doc_dl_back' || key === (firm ? 'doc_company_pan' : 'doc_pan'))

export type PaperResult = { fill: ReceiveDetails; differ: ReceiveDetails; text: string; warn: string | null }
const plain = (v: unknown) => String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
const words = (v: unknown) => String(v ?? '').toUpperCase().split(/[^A-Z]+/).filter((w) => w.length > 2)

/** Empty answers are filled from the paper. A typed answer stays; when the paper says something else, that is offered. */
export function paperAnswers(key: string, found: PaperFound, d: ReceiveDetails, ownerName: string): PaperResult {
  const licence = key.startsWith('doc_dl')
  const hire = d.vehicle_use === 'Hire / taxi' || d.vehicle_use === 'Goods'
  const got: PaperFound = { ...found, dl_valid_till: (hire && found.dl_valid_till_transport) || found.dl_valid_till || found.dl_valid_till_transport }
  const keys = licence ? ['dl_no', 'dl_valid_till', 'driver_dob', 'dl_issuing_rto', ...(d.driver_type === 'owner' ? [] : ['driver_name', 'driver_address'])] : ['customer_pan']
  const fill: ReceiveDetails = {}
  const differ: ReceiveDetails = {}
  const missing: string[] = []
  const names: string[] = []
  for (const f of [...DRIVER_FIELDS, ...FORM_FIELDS].filter((x) => keys.includes(x.key))) {
    const raw = got[f.key as keyof PaperFound]
    const now = String(d[f.key] ?? '').trim()
    if (!raw) { if (!now) missing.push(f.label); continue }
    const v = cleanAnswer(f, raw)
    if (!now) { fill[f.key] = v; names.push(f.label) }
    // an address or office is written in many ways: only the exact ones are compared
    else if (f.key !== 'driver_address' && f.key !== 'dl_issuing_rto' && plain(now) !== plain(v)) differ[f.key] = v
  }
  const text = [
    names.length ? `Filled from the photo: ${names.join(', ')}. Please check.` : missing.length ? '' : Object.keys(differ).length ? '' : 'The photo is read. It matches what is filled in.',
    missing.length ? `Not readable: ${missing.join(', ')}. ${licence && key === 'doc_dl' ? 'Add the back too, or type.' : 'Please type.'}` : '',
  ].filter(Boolean).join(' ')
  const owner = words(ownerName)
  const holder = words(found.driver_name)
  const other = licence && d.driver_type === 'owner' && owner.length > 0 && holder.length > 0 && !holder.some((w) => owner.includes(w))
  return { fill, differ, text, warn: other ? `The licence is of ${found.driver_name}, the owner is ${ownerName}. Check who was driving.` : null }
}

/** "Licence no. RJ14…, Date…": what the paper says where the form says something else. */
export const differText = (differ: ReceiveDetails) => [...DRIVER_FIELDS, ...FORM_FIELDS].filter((f) => differ[f.key])
  .map((f) => `${f.label} ${f.kind === 'date' || f.kind === 'past_date' ? showDate(differ[f.key]) : differ[f.key]}`).join(', ')

/** YYYY-MM-DD from the ways the RC service writes a date. */
export function rcDate(raw: unknown): string {
  const s = String(raw ?? '').trim()
  let m = s.match(/^(\d{4})-(\d\d)-(\d\d)/)
  if (m) return `${m[1]}-${m[2]}-${m[3]}`
  m = s.match(/^(\d{1,2})[-/ ](\d{1,2})[-/ ](\d{4})$/)
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`
  m = s.match(/^(\d{1,2})[-/ ]([A-Za-z]{3})[a-z]*[-/ ](\d{4})$/)
  const mon = m ? 'janfebmaraprmayjunjulaugsepoctnovdec'.indexOf(m[2].toLowerCase()) / 3 : -1
  return m && Number.isInteger(mon) && mon >= 0 ? `${m[3]}-${String(mon + 1).padStart(2, '0')}-${m[1].padStart(2, '0')}` : ''
}

/** A date to read: 02/01/2025. What is not a date is shown as it came. */
export function showDate(raw: unknown): string {
  const d = rcDate(raw)
  return d ? d.split('-').reverse().join('/') : String(raw ?? '').trim()
}

/** What the fetched RC adds to the policy on the card. What is on the card already stays. */
export function policyFromRc(rc: Record<string, unknown>, matchedInsurer: string | null, card: ReceivePolicy): ReceivePolicy {
  const add: ReceivePolicy = {}
  const company = matchedInsurer || String(rc.vehicle_insurance_company_name ?? '').trim()
  const no = String(rc.vehicle_insurance_policy_number ?? '').trim()
  const till = rcDate(rc.vehicle_insurance_upto)
  if (!card.company && company) add.company = company
  if (!card.no && no) add.no = no
  if (!card.valid_till && till) add.valid_till = till
  return add
}

/** What is wrong with a typed answer that the database does not take. */
export function wrongText(f: ReceiveField): string {
  if (f.kind === 'mobile') return '10 digits, starting with 6, 7, 8 or 9.'
  if (f.kind === 'area') return 'Write a little more (20 letters or more).'
  if (f.kind === 'past_date') return 'This date cannot be after today.'
  if (f.key === 'accident_pincode') return '6 digits.'
  return 'Please check this.'
}

export const listShort = (xs: string[]) => (xs.length > 4 ? `${xs.slice(0, 4).join(', ')} and ${xs.length - 4} more` : xs.join(', '))

export const leftOf = (left: ReceiveLeft[], part: ReceivePart) => left.filter((l) => l.part === part)

/** Everything printed on the insurance company's form must be there before it is printed (papers may come later). */
export const leftBeforePrint = (left: ReceiveLeft[]) => left.filter((l) => l.part !== 'finish' && !l.key.startsWith('doc_') && l.key !== 'job_card_no' && l.key !== 'customer_group')

export type SaverState = { saving: boolean; error: string | null }
/**
 * Saves answers by itself a moment after typing, one save at a time. An answer that could not be saved is kept
 * and sent again with the next one; flush() saves now and says whether everything is saved.
 */
export function makeSaver(opts: {
  send: (details: ReceiveDetails) => Promise<ReceiveInfo>
  onSaved: (info: ReceiveInfo, waiting: ReceiveDetails) => void
  onState: (s: SaverState) => void
  delay?: number
}) {
  let waiting: ReceiveDetails = {}
  let timer: ReturnType<typeof setTimeout> | null = null
  let running: Promise<boolean> | null = null
  const work = async (): Promise<boolean> => {
    while (Object.keys(waiting).length) {
      const batch = waiting
      waiting = {}
      opts.onState({ saving: true, error: null })
      try {
        const info = await opts.send(batch)
        opts.onSaved(info, waiting)
      } catch (e) {
        waiting = { ...batch, ...waiting }
        opts.onState({ saving: false, error: e instanceof Error ? e.message : 'Could not save.' })
        return false
      }
    }
    opts.onState({ saving: false, error: null })
    return true
  }
  const flush = (): Promise<boolean> => {
    if (timer) { clearTimeout(timer); timer = null }
    if (!running) running = work().finally(() => { running = null })
    return running
  }
  return {
    edit(patch: ReceiveDetails) {
      waiting = { ...waiting, ...patch }
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => { void flush() }, opts.delay ?? 900)
    },
    flush,
    waiting: () => waiting,
  }
}
