/**
 * Where each detail is printed on an insurer's own blank motor claim form.
 *
 * A map belongs to one exact PDF file and is found by the SHA-256 of that file. If the blank form in
 * Settings is replaced by another version, no map is found, so nothing is ever printed in a wrong place.
 *
 * x and y are measured from the top left of the page, in map units (`unit` = PDF points per map unit).
 * y is the line the letters stand on; for ticks and circles x and y are the centre.
 *
 * Only known details are printed: what was not asked (for example on the Claim Intimation page) stays blank. Bank details and
 * the discharge / satisfaction vouchers always stay blank for the customer.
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
      tick(0, 'is_own_damage', 303, 960), tick(0, 'is_theft', 397, 960), tick(0, 'tp_injury', 515, 993),
      t(0, 'vehicle_use', [595, 1034, 975]), t(0, 'persons', [264, 1069, 86]), t(0, 'tp_vehicle', [581, 1069, 990]),
      t(0, 'cause', [375, 1351, 1195], [45, 1381, 1525], [45, 1410, 1525]),
      tick(0, 'police_yes', 292, 1922), tick(0, 'police_no', 372, 1922),
      t(0, 'fir_no', [314, 1994, 775]), t(0, 'fir_date', [1186, 1994, 390]), t(0, 'police_station', [204, 2030, 775]),
      t(1, 'garage_name', [178, 109, 630]), t(1, 'garage_address', [1011, 109, 565]), t(1, 'garage_phone', [216, 180, 420]),
      t(1, 'reg_no', [132, 268, 725]), t(1, 'make', [104, 303, 700]), t(1, 'model', [911, 303, 660]),
      t(1, 'chassis_no', [160, 338, 420]), t(1, 'engine_no', [722, 338, 430]), t(1, 'odometer', [1360, 338, 215]),
      t(1, 'colour', [113, 374, 420]), t(1, 'reg_date', [749, 374, 310]), t(1, 'rto', [1251, 374, 325]),
      tick(1, 'is_private_car', 422, 406),
      t(1, 'driver_name', [184, 497, 780]), t(1, 'driver_dob', [1120, 497, 455]), t(1, 'driver_relation', [269, 532, 780]), t(1, 'driver_mobile', [1087, 603, 490]),
      t(1, 'driver_email', [136, 638, 1440]), t(1, 'dl_no', [222, 673, 1350]), t(1, 'dl_valid_till', [853, 709, 530]), t(1, 'dl_rto', [163, 745, 790]),
      t(1, 'tp_name', [117, 970, 165]), t(1, 'tp_mobile', [626, 970, 165]), t(1, 'tp_injured', [803, 970, 182]),
      t(1, 'place', [110, 1497, 695]), t(1, 'today', [103, 1532, 700]), t(1, 'owner_name', [1103, 1532, 470]),
    ],
  },
  '18ff3862c07e6ab2bf6cc2c8b59aa23b0f6dd62f2b38eda46839aba26ac764e6': {
    insurer: 'Bajaj General', unit: A4, size: 8.5,
    emptyBoxes: [[0, 647, 568], [0, 705, 567], [0, 325, 867], [0, 377, 867]],
    items: [
      b(0, 'pan', 487, 227, 18.36, 10), b(0, 'owner_dob_ddmmyyyy', 730, 227, 18.36, 8),
      b(0, 'policy_no', 159, 267, 18.36, 39), b(0, 'owner_name', 159, 285, 18.36, 39), b(0, 'mobile', 214, 303, 18.36, 10),
      b(0, 'address', 159, 320, 18.36, 39), b(0, 'city', 159, 337, 18.36, 17), b(0, 'state', 508, 337, 18.36, 20),
      b(0, 'pincode', 159, 355, 18.36, 6), b(0, 'email', 325, 355, 18.36, 30),
      b(0, 'reg_no', 159, 439, 18.36, 12), b(0, 'chassis_no', 565, 439, 18.36, 17),
      b(0, 'accident_ddmmyyyy', 159, 456, 18.36, 8), b(0, 'accident_hhmm', 325, 456, 18.36, 4),
      circle(0, 'is_am', 412, 451), circle(0, 'is_pm', 429, 451), b(0, 'persons', 547, 456, 18.36, 2),
      tick(0, 'police_yes', 661, 451), tick(0, 'police_no', 692, 451), t(0, 'fir_no', [787, 455, 88]),
      t(0, 'police_station', [163, 472, 712]), t(0, 'accident_place', [163, 491, 712]),
      b(0, 'driver_name', 159, 539, 18.36, 39), b(0, 'dl_no', 159, 556, 18.36, 22), b(0, 'driver_mobile', 214, 573, 18.36, 10), b(0, 'dl_rto', 638, 556, 18.36, 13),
      tick(0, 'driver_is_owner', 540, 567), tick(0, 'rel_relative', 586, 567), tick(0, 'rel_friend', 647, 567), tick(0, 'rel_paid', 705, 567), tick(0, 'rel_employee', 781, 567),
      t(0, 'cause', ...lines(38, 628, 836, 16, 3)),
      tick(0, 'third_party_yes', 745, 723), tick(0, 'third_party_no', 778, 723),
      t(0, 'tp_name', [86, 788, 196]), t(0, 'tp_mobile', [463, 788, 86]), t(0, 'tp_vehicle', [557, 788, 124]), t(0, 'tp_injured', [689, 788, 180]),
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
      b(0, 'owner_dob_ddmmyyyy', 159, 400, 19.4, 8), b(0, 'pan', 159, 425, 19.49, 12), tick(0, 'occupation_given', 644, 447), t(0, 'occupation', [711, 453, 168]),
      b(0, 'accident_ddmmyyyy', 133, 556, 19.4, 8), b(0, 'accident_hh', 397, 557, 19.6, 2), b(0, 'accident_mm', 452, 557, 19.6, 2),
      circle(0, 'is_am', 507, 552), circle(0, 'is_pm', 531, 552), t(0, 'accident_place_city', [616, 554, 262]),
      t(0, 'cause', [188, 575, 694], [38, 595, 843], [38, 614, 843]),
      t(0, 'persons', [568, 742, 310]), tick(0, 'use_commercial', 479, 758), tick(0, 'use_private', 711, 758),
      b(0, 'driver_age', 83, 838, 19.5, 2),
      b(0, 'driver_name', 82, 814, 19.51, 41), b(0, 'driver_mobile', 336, 838, 19.51, 28), b(0, 'driver_address', 161, 864, 19.51, 37),
      b(0, 'driver_city', 200, 888, 19.51, 10), b(0, 'driver_state', 454, 888, 19.51, 14), b(0, 'driver_pincode', 766, 888, 19.51, 6),
      b(0, 'driver_mobile', 688, 912, 19.51, 10), tick(0, 'driver_is_owner', 229, 931), tick(0, 'rel_paid', 326, 931), tick(0, 'rel_relative_friend', 443, 931),
      b(0, 'dl_no', 161, 961, 19.51, 17), b(0, 'dl_ddmmyyyy', 109, 986, 19.5, 8),
      tick(1, 'police_yes', 176, 157), tick(1, 'police_no', 228, 157),
      t(1, 'fir_no', [374, 160, 190]), t(1, 'police_station', [662, 160, 216]),
      tick(1, 'third_party_no', 845, 178), tick(1, 'tp_injury', 382, 179), tick(1, 'tp_no_injury', 440, 179),
      t(1, 'tp_name', [40, 272, 194]), t(1, 'tp_mobile', [490, 272, 118]), t(1, 'tp_injured', [615, 272, 118]), t(1, 'tp_vehicle', [740, 272, 135]),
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
      t(0, 'tp_vehicle', [273, 510, 114]), t(0, 'vehicle_use', [395, 580, 464]), circle(0, 'more_persons_yes', 312, 876), circle(0, 'more_persons_no', 347, 876),
      t(0, 'cause', ...lines(158, 613, 700, 15, 6)),
      t(0, 'reg_no', [50, 813, 100]), t(0, 'make', ...lines(158, 807, 108, 12, 2)), t(0, 'mfg_year', [273, 813, 115]),
      t(0, 'engine_no', ...lines(395, 807, 108, 12, 2)), t(0, 'chassis_no', ...lines(511, 807, 108, 12, 2)), t(0, 'cc', [626, 813, 234]),
      t(1, 'driver_name_address', ...lines(273, 324, 230, 14, 8)), tick(1, 'driver_is_owner', 295, 455), t(1, 'driver_age', [626, 374, 234]), t(1, 'other_relation', [626, 459, 234]), t(1, 'dl_rto', [511, 499, 348]),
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
      t(0, 'pan', [128, 431, 370]), t(0, 'occupation', [240, 449, 328]), t(0, 'driver_age', [588, 490, 44]), t(0, 'driver_occupation', [708, 490, 114]),
      tick(0, 'rel_paid', 231, 504), tick(0, 'rel_relative_friend', 322, 504),
      t(0, 'driver_name', [329, 489, 230]), tick(0, 'driver_is_owner', 162, 504), t(0, 'dl_no', [204, 525, 333]),
      t(0, 'driver_address', [143, 544, 525]), t(0, 'driver_pincode', [730, 544, 98]),
      t(0, 'garage_name', [244, 628, 585]), t(0, 'garage_address', [237, 645, 590]), t(0, 'garage_phone', [240, 662, 585]),
      t(0, 'accident_date', [386, 812, 112]), t(0, 'accident_time12', [631, 812, 140]), circle(0, 'is_am', 783, 810), circle(0, 'is_pm', 811, 810),
      t(0, 'accident_place', [334, 830, 490]), t(0, 'odometer', [360, 866, 468]),
      t(0, 'vehicle_use', [332, 849, 498]), tick(0, 'use_personal', 100, 972), tick(0, 'use_official', 176, 972), tick(0, 'use_business', 243, 972),
      tick(0, 'use_hire', 321, 972), tick(0, 'use_goods', 369, 972), tick(0, 'tp_injury', 319, 918), t(0, 'persons', [788, 1084, 40]),
      tick(0, 'is_own_damage', 169, 918), tick(0, 'is_theft', 267, 918),
      t(0, 'fir_no_station', [364, 992, 325]), t(0, 'fir_date', [743, 992, 86]),
      t(1, 'cause', ...lines(77, 65, 756, 17.2, 5)),
      t(1, 'tp_name', [104, 235, 157]), t(1, 'tp_mobile', [362, 235, 54]), t(1, 'tp_injured', [421, 235, 118]),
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
      tick(0, 'tp_injury', 540, 735), b(0, 'driver_age', 133, 917, 19, 2), b(0, 'driver_occupation', 268, 917, 18.75, 29),
      b(0, 'driver_name', 193, 886, 18.74, 33), b(0, 'dl_no', 220, 948, 18.75, 18), ...dateBoxes(0, 'dl', 979, 642, 689, 736),
      ...dateBoxes(0, 'fir', 1186, 158, 205, 252), b(0, 'fir_no', 662, 1186, 18.7, 8), b(0, 'police_station', 188, 1215, 18.65, 16),
      t(1, 'tp_name', [159, 179, 124]), t(1, 'tp_mobile', [378, 179, 80]), t(1, 'tp_injured', [465, 179, 80]), b(1, 'pan', 322, 693, 18.75, 10),
      b(1, 'owner_name', 322, 671, 18.75, 26), b(1, 'email', 322, 875, 18.75, 26),
      b(1, 'place', 137, 1079, 18.65, 16), ...dateBoxes(1, 'today', 1113, 133, 180, 228),
    ],
  },
  '9194fa25501c9b23ddf198617a234f29aea3ec9a500ff4c49b29f7a56110dc1b': {
    insurer: 'SBI General', unit: 1, size: 8.5,
    items: [
      t(0, 'policy_no', [73, 169.5, 207]), t(0, 'policy_upto', [468, 169.5, 86]),
      t(0, 'owner_name', [102, 185.3, 178]), t(0, 'owner_name', [349, 185.3, 205]), t(0, 'address', [68, 201.2, 486]),
      t(0, 'pincode', [68, 217.5, 135]), t(0, 'state', [235, 217.5, 103]), t(0, 'email', [374, 217.5, 180]), t(0, 'mobile', [258, 235.5, 133]),
      t(0, 'reg_no', [93, 280.8, 117]), t(0, 'engine_no', [262, 280.8, 107]), t(0, 'chassis_no', [421, 280.8, 133]),
      t(0, 'make_short', [56, 299.2, 105]), t(0, 'model', [193, 299.2, 124]), t(0, 'reg_date', [398, 299.2, 156]),
      tick(0, 'is_private_car', 96.5, 317.4), t(0, 'financer', [362, 318.3, 192]),
      tick(0, 'is_accident', 30.2, 353.4), tick(0, 'is_theft', 92.7, 353.4),
      t(0, 'accident_date', [102, 376.8, 59]), t(0, 'accident_time12', [240, 376.8, 38]), circle(0, 'is_am', 289.3, 376.3), circle(0, 'is_pm', 311.3, 376.3),
      t(0, 'accident_place_city', [104, 395.3, 114]), t(0, 'cause', [120, 419.9, 434], [120, 435.3, 434]),
      t(0, 'persons', [167, 452.4, 80]), t(0, 'vehicle_use', [363, 452.4, 190]),
      tick(0, 'police_yes', 125.8, 472.4), tick(0, 'police_no', 158, 472.4), t(0, 'police_station', [240, 473.9, 162]), t(0, 'fir_no_date', [467, 473.9, 87]),
      t(0, 'driver_name', [91, 535.7, 122]), t(0, 'driver_mobile', [263, 535.7, 93]), t(0, 'driver_relation', [452, 535.7, 102]),
      t(0, 'dl_no', [105, 555.5, 111]), t(0, 'dl_rto', [440, 555.5, 114]), t(0, 'dl_valid_till', [487, 575, 67]),
      t(0, 'garage_name', [130, 704.3, 132]), t(0, 'garage_phone', [475, 704.3, 79]), t(0, 'garage_address', [66, 723.9, 306]),
      t(1, 'place', [51, 453.4, 110]), t(1, 'today', [198, 453.4, 112]),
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
/** Full years between two dates (YYYY-MM-DD). */
function ageOn(birth: unknown, day: unknown): string {
  const [a, b] = [cleanText(birth), cleanText(day)]
  if (!/^\d{4}-\d\d-\d\d$/.test(a) || !/^\d{4}-\d\d-\d\d$/.test(b)) return ''
  const years = Number(b.slice(0, 4)) - Number(a.slice(0, 4)) - (b.slice(5) < a.slice(5) ? 1 : 0)
  return years > 0 && years < 100 ? String(years) : ''
}
/** The RC often has the state only inside the address ("... Jaipur Rajasthan 302017"). */
const stateIn = (address: string) =>
  address.match(/\b(Rajasthan|Haryana|Delhi|Uttar Pradesh|Madhya Pradesh|Gujarat|Punjab|Maharashtra|Uttarakhand|Bihar|Karnataka)\W+\d{6}\W*$/i)?.[1] ?? ''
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

  // the Claim Intimation page does not ask the details of another driver: those lines then stay blank
  const self = Boolean(acc.driver_same_as_owner)
  const own = (s: string) => (self ? s : '')
  const driverAddress = self ? v.present_address : cleanText(acc.driver_address)
  const driverMobile = (self ? v.mobile : cleanText(acc.driver_mobile)).replace(/\D/g, '').slice(-10)
  const relation = self ? '' : cleanText(acc.driver_relation)
  const rel = (re: RegExp) => yes(re.test(relation))
  const dob = formDate(acc.driver_dob)
  const use = cleanText(acc.vehicle_use)
  const persons = cleanText(acc.persons_in_car)
  const otherParty = acc.third_party === 'yes'
  // "Receive the car" asks the type of loss with several answers; the Claim Intimation page asks one
  const loss = Array.isArray(acc.loss_types) && acc.loss_types.length ? acc.loss_types : null
  const hurt = otherParty ? cleanText(acc.tp_injured) : ''
  const nobodyHurt = /^(none|no|nil|na|0|no ?(one|body)( .*)?)\.?$/i.test(hurt)
  const garageName = 'First Mobital Pvt. Ltd. (Techwheels)'
  const garageAddress = join([v.workshop_branch, 'Jaipur', 'Rajasthan'])

  const out: Record<string, string> = {
    policy_no: v.policy_no, policy_upto: policyUpto, policy_upto_text: policyUpto && `Up to ${policyUpto}`,
    reg_no: v.reg_no, chassis_no: v.chassis_no, engine_no: v.engine_no, make: v.manufacturer, make_short: v.manufacturer.replace(/[\s,]+(private|pvt\.?|limited|ltd\.?)(?=\W|$)/gi, ''), model: v.model, colour: v.colour,
    mfg_year: v.mfg_month_year, cc: v.cubic_capacity && `${v.cubic_capacity.replace(/\.0+$/, '')} CC`, rto: v.rto_authority, odometer: v.odometer_km,
    reg_date: regDate, reg_ddmmyyyy: digitsOfDate(regDate), financer: v.financer,
    is_private_car: yes(/motor car/i.test(v.vehicle_class) && rc.is_commercial !== true),
    owner_name: v.owner_name, address: v.present_address, city: v.city, state: v.state || stateIn(v.present_address), pincode: v.pincode,
    owner_and_address: join([v.owner_name, v.present_address]),
    mobile: v.mobile.replace(/\D/g, '').slice(-10), email: v.email.toLowerCase(),
    driver_name: v.driver_name, driver_is_owner: yes(self), driver_relation: self ? 'Self' : relation, other_relation: relation,
    rel_relative: rel(/relative|family/i), rel_friend: rel(/friend/i), rel_paid: rel(/paid/i), rel_employee: rel(/employee/i),
    rel_relative_friend: rel(/relative|family|friend/i),
    driver_dob: dob, owner_dob_ddmmyyyy: own(digitsOfDate(dob)), driver_age: ageOn(acc.driver_dob, acc.accident_date), dl_rto: cleanText(acc.dl_issuing_rto),
    pan: cleanText(acc.customer_pan), occupation: cleanText(acc.customer_occupation), occupation_given: yes(Boolean(cleanText(acc.customer_occupation))),
    driver_occupation: own(cleanText(acc.customer_occupation)),
    persons, more_persons_yes: yes(Number(persons) > 1), more_persons_no: yes(persons === '1'),
    vehicle_use: use, use_personal: yes(/personal/i.test(use)), use_private: yes(/personal|official/i.test(use)), use_official: yes(/official/i.test(use)),
    use_business: yes(/business/i.test(use)), use_hire: yes(/hire|taxi/i.test(use)), use_goods: yes(/goods/i.test(use)), use_commercial: yes(/hire|taxi|goods|business/i.test(use)),
    tp_vehicle: otherParty ? cleanText(acc.tp_vehicle_no) : '', tp_name: otherParty ? cleanText(acc.tp_name) : '', tp_mobile: otherParty ? cleanText(acc.tp_mobile) : '',
    tp_injured: hurt, tp_injury: yes(loss ? loss.includes('body_injury') : Boolean(hurt) && !nobodyHurt),
    tp_no_injury: yes(loss ? !loss.includes('body_injury') : nobodyHurt || acc.third_party === 'no'),
    driver_address: driverAddress, driver_city: own(v.city), driver_state: own(v.state), driver_pincode: own(v.pincode),
    driver_name_address: join([v.driver_name, driverAddress]),
    driver_mobile: driverMobile, driver_email: own(v.email.toLowerCase()),
    dl_no: v.dl_no, dl_valid_till: dlDate, dl_ddmmyyyy: digitsOfDate(dlDate),
    accident_date: accidentDate, accident_ddmmyyyy: digitsOfDate(accidentDate),
    accident_hh: hh, accident_mm: mm, accident_hhmm: hh + mm, accident_time12: time ? `${hh}:${mm}` : '',
    accident_time_ampm: time ? `${hh}:${mm} ${hour < 12 ? 'AM' : 'PM'}` : '',
    is_am: yes(hour < 12), is_pm: yes(hour >= 12),
    accident_place: v.accident_place, accident_location: cleanText(acc.accident_place),
    accident_place_city: join([cleanText(acc.accident_place), cleanText(acc.accident_city)]), accident_city: cleanText(acc.accident_city),
    accident_state: cleanText(acc.accident_state), accident_pincode: cleanText(acc.accident_pincode),
    cause: v.cause_of_loss, damage: v.damaged_parts,
    is_accident: yes(loss ? !loss.includes('theft') : Boolean(acc.loss_type) && acc.loss_type !== 'theft'),
    is_theft: yes(acc.loss_type === 'theft'),
    is_own_damage: yes(loss ? loss.some((x) => x === 'own_damage' || x === 'partial' || x === 'total') : Boolean(acc.loss_type) && acc.loss_type !== 'theft'),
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
