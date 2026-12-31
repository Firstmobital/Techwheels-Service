/**
 * Where each detail is printed on an insurer's own blank motor claim form.
 *
 * A map belongs to one exact PDF file and is found by the SHA-256 of that file. If the blank form in
 * Settings is replaced by another version, no map is found, so nothing is ever printed in a wrong place.
 *
 * x and y are measured from the top left of the page, in map units (`unit` = PDF points per map unit).
 * y is the line the letters stand on; for ticks and circles x and y are the centre.
 *
 * Only known details are printed. PAN, date of birth, bank details, purpose of use, number of persons and the
 * discharge / satisfaction vouchers stay blank for the customer.
 *
 * Pure TypeScript (no Deno-only imports) so the unit harness can use it.
 */
import { buildEmptyAccidentData, buildSemanticFieldValues, cleanText, type ClaimIntimationFormPayload } from './claimIntimationSchema.ts'

type Row = [x: number, y: number, width: number]
export type ClaimFormItem =
  | { page: number; key: string; kind: 'text'; rows: Row[] }
  /** One letter per box. A value longer than the boxes is printed small across all of them. */
  | { page: number; key: string; kind: 'boxes'; x: number; y: number; pitch: number; count: number }
  | { page: number; key: string; kind: 'tick'; x: number; y: number }
  | { page: number; key: string; kind: 'circle'; x: number; y: number }

export type ClaimFormMap = {
  insurer: string
  unit: number
  size: number
  items: ClaimFormItem[]
  /** Tick boxes [page, x, y] that exist only as fillable boxes in the file and must be drawn again. */
  emptyBoxes?: Array<[number, number, number]>
}

const t = (page: number, key: string, ...rows: Row[]): ClaimFormItem => ({ page, key, kind: 'text', rows })
const b = (page: number, key: string, x: number, y: number, pitch: number, count: number): ClaimFormItem =>
  ({ page, key, kind: 'boxes', x, y, pitch, count })
const tick = (page: number, key: string, x: number, y: number): ClaimFormItem => ({ page, key, kind: 'tick', x, y })
const circle = (page: number, key: string, x: number, y: number): ClaimFormItem => ({ page, key, kind: 'circle', x, y })
/** Rows of the same width below each other. */
const lines = (x: number, y: number, width: number, step: number, count: number): Row[] =>
  Array.from({ length: count }, (_, i) => [x, y + i * step, width])
/** A date printed as separate day, month and year boxes. */
const dateBoxes = (page: number, key: string, y: number, xDay: number, xMonth: number, xYear: number): ClaimFormItem[] =>
  [b(page, `${key}_dd`, xDay, y, 19, 2), b(page, `${key}_month`, xMonth, y, 19, 2), b(page, `${key}_yyyy`, xYear, y, 18.9, 4)]

const A4 = 72 / 110

export const CLAIM_FORM_MAPS: Record<string, ClaimFormMap> = {
  '87b19b97fe0f6823b9b30feadfd0c2d93d2c68898cfbf5fc34f0595a258cc01a': {
    insurer: 'ACKO', unit: 1119 / 1623, size: 14,
    items: [
      t(0, 'policy_no', [180, 404, 640]), t(0, 'policy_upto', [604, 440, 330]),
      t(0, 'owner_name', [228, 527, 1340]), t(0, 'address', [127, 562, 1450], [45, 592, 1530]),
      t(0, 'city', [90, 628, 460]), t(0, 'state', [649, 628, 505]), t(0, 'pincode', [1280, 628, 290]),
      t(0, 'mobile', [1096, 663, 480]), t(0, 'email', [136, 698, 1440]),
      t(0, 'accident_date', [98, 786, 575]), t(0, 'accident_time12', [776, 786, 340]),
      tick(0, 'is_am', 1201, 783), tick(0, 'is_pm', 1280, 783),
      t(0, 'accident_location', [130, 821, 1445]),
      t(0, 'accident_city', [90, 856, 460]), t(0, 'accident_state', [649, 856, 505]), t(0, 'accident_pincode', [1280, 856, 290]),
      tick(0, 'is_own_damage', 303, 960), tick(0, 'is_theft', 397, 960),
      t(0, 'cause', [375, 1351, 1195], [45, 1381, 1525], [45, 1410, 1525]),
      tick(0, 'police_yes', 292, 1922), tick(0, 'police_no', 372, 1922),
      t(0, 'fir_no', [314, 1994, 775]), t(0, 'fir_date', [1186, 1994, 390]), t(0, 'police_station', [204, 2030, 775]),
      t(1, 'garage_name', [178, 109, 630]), t(1, 'garage_address', [1011, 109, 565]), t(1, 'garage_phone', [216, 180, 420]),
      t(1, 'reg_no', [132, 268, 725]), t(1, 'make', [104, 303, 700]), t(1, 'model', [911, 303, 660]),
      t(1, 'chassis_no', [160, 338, 420]), t(1, 'engine_no', [722, 338, 430]), t(1, 'odometer', [1360, 338, 215]),
      t(1, 'colour', [113, 374, 420]), t(1, 'reg_date', [749, 374, 310]), t(1, 'rto', [1251, 374, 325]),
      tick(1, 'is_private_car', 422, 406),
      t(1, 'driver_name', [184, 497, 780]), t(1, 'driver_relation', [269, 532, 780]), t(1, 'driver_mobile', [1087, 603, 490]),
      t(1, 'driver_email', [136, 638, 1440]), t(1, 'dl_no', [222, 673, 1350]), t(1, 'dl_valid_till', [853, 709, 530]),
      t(1, 'place', [110, 1497, 695]), t(1, 'today', [103, 1532, 700]), t(1, 'owner_name', [1103, 1532, 470]),
    ],
  },
  '18ff3862c07e6ab2bf6cc2c8b59aa23b0f6dd62f2b38eda46839aba26ac764e6': {
    insurer: 'Bajaj General', unit: A4, size: 8.5,
    emptyBoxes: [[0, 647, 568], [0, 705, 567], [0, 325, 867], [0, 377, 867]],
    items: [
      b(0, 'policy_no', 159, 267, 18.36, 39), b(0, 'owner_name', 159, 285, 18.36, 39), b(0, 'mobile', 214, 303, 18.36, 10),
      b(0, 'address', 159, 320, 18.36, 39), b(0, 'city', 159, 337, 18.36, 17), b(0, 'state', 508, 337, 18.36, 20),
      b(0, 'pincode', 159, 355, 18.36, 6), b(0, 'email', 325, 355, 18.36, 30),
      b(0, 'reg_no', 159, 439, 18.36, 12), b(0, 'chassis_no', 565, 439, 18.36, 17),
      b(0, 'accident_ddmmyyyy', 159, 456, 18.36, 8), b(0, 'accident_hhmm', 325, 456, 18.36, 4),
      circle(0, 'is_am', 412, 451), circle(0, 'is_pm', 429, 451),
      tick(0, 'police_yes', 661, 451), tick(0, 'police_no', 692, 451), t(0, 'fir_no', [787, 455, 88]),
      t(0, 'police_station', [163, 472, 712]), t(0, 'accident_place', [163, 491, 712]),
      b(0, 'driver_name', 159, 539, 18.36, 39), b(0, 'dl_no', 159, 556, 18.36, 22), b(0, 'driver_mobile', 214, 573, 18.36, 10),
      tick(0, 'driver_is_owner', 540, 567),
      t(0, 'cause', ...lines(38, 628, 836, 16, 3)),
      tick(0, 'third_party_yes', 745, 723), tick(0, 'third_party_no', 778, 723),
      t(0, 'owner_name', [68, 1227, 288]), b(0, 'today_ddmmyyyy', 729, 1228, 18.36, 8),
    ],
  },
  '9f9d8223549d83f81059e31b02ec768b4bea1ee1b763688d46a02beeddc96476': {
    insurer: 'Magma General', unit: A4, size: 8.5,
    items: [
      t(0, 'policy_no', [188, 173, 176]), t(0, 'reg_no', [115, 197, 190]), t(0, 'chassis_no', [412, 197, 174]),
      t(0, 'engine_no', [684, 197, 188]), b(0, 'reg_ddmmyyyy', 167, 223, 19.4, 8), t(0, 'odometer', [695, 222, 176]),
      b(0, 'owner_name', 162, 279, 19.49, 37), b(0, 'address', 162, 303, 19.49, 37),
      b(0, 'city', 201, 327, 19.49, 10), b(0, 'state', 454, 327, 19.49, 14), b(0, 'pincode', 766, 327, 19.49, 6),
      b(0, 'mobile', 688, 351, 19.49, 10), b(0, 'email', 220, 375, 19.49, 34),
      b(0, 'accident_ddmmyyyy', 133, 556, 19.4, 8), b(0, 'accident_hh', 397, 557, 19.6, 2), b(0, 'accident_mm', 452, 557, 19.6, 2),
      circle(0, 'is_am', 507, 552), circle(0, 'is_pm', 531, 552), t(0, 'accident_place_city', [616, 554, 262]),
      t(0, 'cause', [188, 575, 694], [38, 595, 843], [38, 614, 843]),
      b(0, 'driver_name', 82, 814, 19.51, 41), b(0, 'driver_mobile', 336, 838, 19.51, 28), b(0, 'driver_address', 161, 864, 19.51, 37),
      b(0, 'driver_city', 200, 888, 19.51, 10), b(0, 'driver_state', 454, 888, 19.51, 14), b(0, 'driver_pincode', 766, 888, 19.51, 6),
      b(0, 'driver_mobile', 688, 912, 19.51, 10), tick(0, 'driver_is_owner', 229, 931),
      b(0, 'dl_no', 161, 961, 19.51, 17), b(0, 'dl_ddmmyyyy', 109, 986, 19.5, 8),
      tick(1, 'police_yes', 176, 157), tick(1, 'police_no', 228, 157),
      t(1, 'fir_no', [374, 160, 190]), t(1, 'police_station', [662, 160, 216]),
      tick(1, 'third_party_no', 845, 178),
      t(1, 'place', [75, 829, 194]), b(1, 'today_ddmmyyyy', 73, 862, 19.6, 8),
    ],
  },
  '1ee0caa889f89f64edd71ed3a6c768b7bcf63816c975309fdfdb4e7b00a6c945': {
    insurer: 'New India', unit: A4, size: 8.5,
    items: [
      t(0, 'policy_no', [158, 264, 228]), t(0, 'policy_upto_text', [511, 264, 348]),
      t(0, 'owner_and_address', ...lines(50, 330, 335, 13, 3)), t(0, 'mobile', [127, 382, 260]), t(0, 'email', [123, 398, 264]),
      t(0, 'garage_full', ...lines(395, 335, 465, 14, 4)),
      t(0, 'accident_date', [158, 443, 108]), t(0, 'accident_time_ampm', [395, 443, 108]), t(0, 'accident_place', ...lines(626, 437, 234, 11, 2)),
      t(0, 'fir_no_date', ...lines(158, 463, 108, 11, 2)), t(0, 'police_station', [626, 470, 234]),
      t(0, 'cause', ...lines(158, 613, 700, 15, 6)),
      t(0, 'reg_no', [50, 813, 100]), t(0, 'make', ...lines(158, 807, 108, 12, 2)), t(0, 'mfg_year', [273, 813, 115]),
      t(0, 'engine_no', ...lines(395, 807, 108, 12, 2)), t(0, 'chassis_no', ...lines(511, 807, 108, 12, 2)), t(0, 'cc', [626, 813, 234]),
      t(1, 'driver_name_address', ...lines(273, 324, 230, 14, 8)), tick(1, 'driver_is_owner', 295, 455),
      t(1, 'dl_no', [273, 499, 115]), t(1, 'dl_valid_till', [511, 539, 348]),
      t(1, 'garage_full', ...lines(395, 792, 465, 14, 3)), t(1, 'damage', ...lines(158, 850, 230, 14, 6)),
      t(1, 'place', [158, 1084, 230]), t(1, 'today', [158, 1112, 230]),
    ],
  },
  'fd6a8c43312493199224ba4eda4de2befab9ba2bfd0618924d9f580bce6326c6': {
    insurer: 'Universal Sompo', unit: A4, size: 8.5,
    items: [
      t(0, 'policy_no', [502, 252, 328]), tick(0, 'is_private_car', 537, 268), t(0, 'reg_no', [247, 288, 186]),
      t(0, 'engine_no', [512, 288, 320]), t(0, 'chassis_no', [148, 306, 285]), t(0, 'reg_date', [674, 306, 158]), t(0, 'financer', [601, 325, 232]),
      t(0, 'owner_name', [235, 375, 263]), t(0, 'email', [555, 375, 272]), t(0, 'address', [145, 393, 685]),
      t(0, 'city', [125, 411, 120]), t(0, 'pincode', [272, 411, 112]), t(0, 'state', [424, 411, 176]), t(0, 'mobile', [635, 411, 192]),
      t(0, 'driver_name', [329, 489, 230]), tick(0, 'driver_is_owner', 162, 504), t(0, 'dl_no', [204, 525, 333]),
      t(0, 'driver_address', [143, 544, 525]), t(0, 'driver_pincode', [730, 544, 98]),
      t(0, 'garage_name', [244, 628, 585]), t(0, 'garage_address', [237, 645, 590]), t(0, 'garage_phone', [240, 662, 585]),
      t(0, 'accident_date', [386, 812, 112]), t(0, 'accident_time12', [631, 812, 140]), circle(0, 'is_am', 783, 810), circle(0, 'is_pm', 811, 810),
      t(0, 'accident_place', [334, 830, 490]), t(0, 'odometer', [360, 866, 468]),
      tick(0, 'is_own_damage', 169, 918), tick(0, 'is_theft', 267, 918),
      t(0, 'fir_no_station', [364, 992, 325]), t(0, 'fir_date', [743, 992, 86]),
      t(1, 'cause', ...lines(77, 65, 756, 17.2, 5)),
      t(1, 'place', [116, 975, 100]), t(1, 'today', [110, 992, 108]),
    ],
  },
  'daf83c2045cea7f4783ecc313a9116e6c19305024b997b230ed4466bde542099': {
    insurer: 'Tata AIG', unit: A4, size: 8.5,
    items: [
      b(0, 'policy_no', 426, 394, 18.15, 10), b(0, 'reg_no', 168, 421, 18.45, 10), b(0, 'owner_name', 247.5, 449, 18.77, 30),
      b(0, 'email', 160, 480, 18.59, 35), t(0, 'address', [162, 511, 645], [102, 542, 705]),
      b(0, 'city', 133, 573, 18.8, 13), b(0, 'pincode', 421, 573, 18.9, 6), b(0, 'mobile', 623, 573, 18.75, 10),
      // the form has two boxes for the time, so hours and minutes are printed small across both
      b(0, 'accident_time12', 347, 678, 19.2, 2), tick(0, 'is_am', 431.5, 672.5), tick(0, 'is_pm', 481.5, 672.5),
      ...dateBoxes(0, 'accident', 678, 552, 599, 646),
      b(0, 'accident_place', 210, 710, 18.8, 32), tick(0, 'is_own_damage', 306, 735), tick(0, 'third_party_yes', 431.5, 735),
      t(0, 'cause', [437, 769, 370], [102, 790, 705], [102, 810, 705]),
      b(0, 'driver_name', 193, 886, 18.74, 33), b(0, 'dl_no', 220, 948, 18.75, 18), ...dateBoxes(0, 'dl', 979, 642, 689, 736),
      ...dateBoxes(0, 'fir', 1186, 158, 205, 252), b(0, 'fir_no', 662, 1186, 18.7, 8), b(0, 'police_station', 188, 1215, 18.65, 16),
      b(1, 'owner_name', 322, 671, 18.75, 26), b(1, 'email', 322, 875, 18.75, 26),
      b(1, 'place', 137, 1079, 18.65, 16), ...dateBoxes(1, 'today', 1113, 133, 180, 228),
    ],
  },
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

/** 2026-12-31, 31-12-2026, 31/12/2026 and 31-Dec-2026 become 31/12/2026; anything else is kept as it is. */
export function formDate(value: unknown): string {
  const s = cleanText(value)
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/)
  if (m) return `${m[3].padStart(2, '0')}/${m[2].padStart(2, '0')}/${m[1]}`
  m = s.match(/^(\d{1,2})[-/. ](\d{1,2}|[A-Za-z]{3})[A-Za-z]*[-/. ](\d{4})$/)
  if (!m) return s
  const month = /\d/.test(m[2]) ? Number(m[2]) : MONTHS.indexOf(m[2].toLowerCase()) + 1
  return month >= 1 && month <= 12 ? `${m[1].padStart(2, '0')}/${String(month).padStart(2, '0')}/${m[3]}` : s
}
const digitsOfDate = (s: string) => (/^\d\d\/\d\d\/\d{4}$/.test(s) ? s.replace(/\//g, '') : '')
const join = (parts: string[], sep = ', ') => parts.filter(Boolean).join(sep)

/** Everything a map can print. Ticks and circles are printed when their value is not empty. */
export function claimFormValues(payload: ClaimIntimationFormPayload): Record<string, string> {
  const v = buildSemanticFieldValues(payload)
  const acc = buildEmptyAccidentData(payload.accident_data)
  const rc = payload.rc_data ?? {}
  const yes = (on: boolean) => (on ? 'X' : '')

  const time = cleanText(acc.accident_time).match(/^(\d{1,2}):(\d{2})/)
  const hour = time ? Number(time[1]) : NaN
  const hh = time ? String(hour % 12 || 12).padStart(2, '0') : ''
  const mm = time ? time[2] : ''
  const accidentDate = formDate(acc.accident_date)
  const regDate = formDate(rc.reg_date)
  const dlDate = formDate(acc.dl_valid_till)
  const today = v.declaration_date
  const policyUpto = formDate(rc.vehicle_insurance_upto)

  const police = Boolean(acc.police_reported)
  const firNo = police ? cleanText(acc.police_fir_no) : ''
  const firDate = police ? formDate(acc.police_fir_date) : ''
  const station = police ? cleanText(acc.police_station) : ''

  // details of another driver are not asked on the page, so those lines stay blank
  const self = Boolean(acc.driver_same_as_owner)
  const own = (s: string) => (self ? s : '')
  const garageName = 'First Mobital Pvt. Ltd. (Techwheels)'
  const garageAddress = join([v.workshop_branch, 'Jaipur', 'Rajasthan'])

  const out: Record<string, string> = {
    policy_no: v.policy_no, policy_upto: policyUpto, policy_upto_text: policyUpto && `Up to ${policyUpto}`,
    reg_no: v.reg_no, chassis_no: v.chassis_no, engine_no: v.engine_no, make: v.manufacturer, model: v.model, colour: v.colour,
    mfg_year: v.mfg_month_year, cc: v.cubic_capacity && `${v.cubic_capacity.replace(/\.0+$/, '')} CC`, rto: v.rto_authority, odometer: v.odometer_km,
    reg_date: regDate, reg_ddmmyyyy: digitsOfDate(regDate), financer: v.financer,
    is_private_car: yes(/motor car/i.test(v.vehicle_class) && rc.is_commercial !== true),
    owner_name: v.owner_name, address: v.present_address, city: v.city, state: v.state, pincode: v.pincode,
    owner_and_address: join([v.owner_name, v.present_address]),
    mobile: v.mobile.replace(/\D/g, '').slice(-10), email: v.email.toLowerCase(),
    driver_name: v.driver_name, driver_is_owner: yes(self), driver_relation: own('Self'),
    driver_address: own(v.present_address), driver_city: own(v.city), driver_state: own(v.state), driver_pincode: own(v.pincode),
    driver_name_address: join([v.driver_name, own(v.present_address)]),
    driver_mobile: own(v.mobile.replace(/\D/g, '').slice(-10)), driver_email: own(v.email.toLowerCase()),
    dl_no: v.dl_no, dl_valid_till: dlDate, dl_ddmmyyyy: digitsOfDate(dlDate),
    accident_date: accidentDate, accident_ddmmyyyy: digitsOfDate(accidentDate),
    accident_hh: hh, accident_mm: mm, accident_hhmm: hh + mm, accident_time12: time ? `${hh}:${mm}` : '',
    accident_time_ampm: time ? `${hh}:${mm} ${hour < 12 ? 'AM' : 'PM'}` : '',
    is_am: yes(hour < 12), is_pm: yes(hour >= 12),
    accident_place: v.accident_place, accident_location: cleanText(acc.accident_place),
    accident_place_city: join([cleanText(acc.accident_place), cleanText(acc.accident_city)]), accident_city: cleanText(acc.accident_city),
    accident_state: cleanText(acc.accident_state), accident_pincode: cleanText(acc.accident_pincode),
    cause: v.cause_of_loss, damage: v.damaged_parts,
    is_theft: yes(acc.loss_type === 'theft'), is_own_damage: yes(Boolean(acc.loss_type) && acc.loss_type !== 'theft'),
    // "No" is ticked only when somebody answered No, never for an unanswered question
    police_yes: yes(police), police_no: yes(!police && acc.police_case === 'no'),
    fir_no: firNo, fir_date: firDate, police_station: station,
    fir_no_date: join([firNo, firDate], ' '), fir_no_station: join([firNo, station]),
    third_party_yes: yes(acc.third_party_injury), third_party_no: yes(!acc.third_party_injury && acc.third_party === 'no'),
    garage_name: garageName, garage_address: garageAddress, garage_phone: v.workshop_contact,
    garage_full: join([garageName, garageAddress, v.workshop_contact]),
    place: v.declaration_place, today, today_ddmmyyyy: digitsOfDate(today),
  }
  for (const [key, date] of [['accident', accidentDate], ['dl', dlDate], ['fir', firDate], ['today', today]]) {
    const d = digitsOfDate(date)
    Object.assign(out, { [`${key}_dd`]: d.slice(0, 2), [`${key}_month`]: d.slice(2, 4), [`${key}_yyyy`]: d.slice(4) })
  }
  // the forms ask for block letters
  for (const key of Object.keys(out)) if (!key.endsWith('email')) out[key] = out[key].toUpperCase()
  return out
}

export async function findClaimFormMap(templateBytes: Uint8Array): Promise<ClaimFormMap | null> {
  const hash = await crypto.subtle.digest('SHA-256', templateBytes as unknown as ArrayBuffer)
  const hex = Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, '0')).join('')
  return CLAIM_FORM_MAPS[hex] ?? null
}
