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
  /** `cover` paints white behind the text, where the form has a sample such as DD/MM/YYYY printed in the cell. */
  | { page: number; key: string; kind: 'text'; rows: Row[]; cover?: boolean }
  /** One letter per box. A value longer than the boxes is printed small across all of them. */
  | { page: number; key: string; kind: 'boxes'; x: number; y: number; pitch: number; count: number }
  /** One letter per box where the boxes are not equally wide: `edges` are the lines between them. */
  | { page: number; key: string; kind: 'cells'; y: number; edges: number[] }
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
const c = (page: number, key: string, y: number, ...edges: number[]): ClaimFormItem => ({ page, key, kind: 'cells', y, edges })
const over = (page: number, key: string, ...rows: Row[]): ClaimFormItem => ({ page, key, kind: 'text', rows, cover: true })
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
  'ecd27a79b1e01187e2fdd3d27aeb77801dcb86774991e4656633d5beed496b35': {
    insurer: 'Oriental', unit: 1, size: 8.5,
    items: [
      t(0, 'policy_no', [419, 245, 92]), t(0, 'policy_upto_text', [410, 267, 96]),
      t(0, 'owner_name', [268, 348.5, 238]), t(0, 'address', [268, 359.8, 240]), t(0, 'mobile', [268, 371, 238]),
      t(0, 'make_year', ...lines(92, 433, 100, 10, 3)), t(0, 'engine_no', [250, 418.5, 170]), t(0, 'chassis_no', [254, 429.8, 166]), t(0, 'reg_no', [430, 436, 76]),
      t(0, 'vehicle_use', [377, 507.5, 130]),
      t(1, 'driver_name', [302, 158.5, 205]), t(1, 'driver_age', [302, 169.5, 100]), t(1, 'driver_address', [302, 180.5, 205]),
      tick(1, 'driver_is_owner', 308, 202), tick(1, 'rel_paid', 308, 212.5), tick(1, 'rel_relative_friend', 308, 224),
      t(1, 'dl_no', [302, 314.5, 205]), t(1, 'dl_rto', [302, 325.5, 205]), t(1, 'dl_valid_till', [302, 336.5, 205]),
      t(1, 'accident_date_time', [302, 474.5, 204]), t(1, 'accident_place', [302, 486, 204]), t(1, 'cause', [302, 508.2, 250], [302, 518.5, 250]),
      t(1, 'damage', [302, 578.2, 250]), t(1, 'garage_full', [302, 600.5, 205], [302, 611.5, 205]),
      t(1, 'tp_name', [302, 657.8, 204]), t(1, 'tp_injured', [302, 680.2, 204]),
      t(2, 'police_answer', [322, 249.5, 60]), t(2, 'police_station', [302, 272.5, 204]), t(2, 'fir_no_date', [302, 283.5, 204]),
      t(2, 'today', [113, 553, 62]),
    ],
  },
  '0c45eea759c733869d107422f2eb5223a0c20ef145d30c63d193a4e771ba4477': {
    insurer: 'United India', unit: 1, size: 7.5,
    items: [
      c(0, 'policy_no', 113, 117, 133, 150, 166, 182, 201, 224, 240, 257, 273, 290, 306, 323, 339, 356, 372, 388, 405, 421, 438, 460),
      t(0, 'owner_name', [120, 128, 335]), t(0, 'address', [120, 144, 335], [120, 153, 335]),
      c(0, 'pincode', 162.5, 150, 166, 182, 201, 224, 240, 257), c(0, 'mobile', 162.5, 290, 306, 323, 339, 356, 372, 388, 405, 421, 438, 460),
      t(0, 'email_user', [152, 181.8, 135]), t(0, 'email_domain', [309, 181.8, 127]),
      c(0, 'reg_state', 195, 166, 182, 201, 224), c(0, 'reg_rto', 195, 240, 257, 273), c(0, 'reg_series', 195, 323, 339, 356, 372), c(0, 'reg_number', 195, 388, 405, 421, 438, 460),
      t(0, 'chassis_no', [169, 204.5, 265]), t(0, 'engine_no', [169, 214, 265]), t(0, 'make_short', [169, 224, 135]), t(0, 'model', [358, 224, 100]),
      t(0, 'financer', [169, 238, 288]),
      c(0, 'accident_dd', 254, 166, 182, 201), c(0, 'accident_month', 254, 224, 240, 257), c(0, 'accident_yyyy', 254, 273, 290, 306, 323, 339),
      c(0, 'accident_hh', 254, 356, 372, 388), c(0, 'accident_mm', 254, 405, 421, 438), circle(0, 'is_am', 443.5, 251), circle(0, 'is_pm', 453.5, 251),
      t(0, 'accident_place', [169, 266, 265]),
      t(0, 'driver_name', [185, 284, 272]), t(0, 'driver_address', [185, 296, 272], [185, 305.5, 272]), t(0, 'dl_no', [185, 318, 272]),
      c(0, 'dl_dd', 328, 182, 201, 224), c(0, 'dl_month', 328, 240, 257, 273), c(0, 'dl_yy', 328, 290, 306, 323), t(0, 'dl_rto', [358, 328, 100]),
      t(0, 'cause', [120, 362, 335], [120, 371, 335]), c(0, 'persons', 392, 273, 290),
      t(0, 'garage_name', [204, 408, 230]), t(0, 'garage_address', [204, 416, 230]), t(0, 'garage_phone', [169, 437, 102]),
      tick(0, 'is_theft', 125.5, 458.5),
      tick(0, 'police_yes', 212.5, 500.5), tick(0, 'police_no', 248.5, 500.5),
      c(0, 'fir_dd', 513.3, 201, 224, 240), c(0, 'fir_month', 513.3, 257, 273, 290), c(0, 'fir_yyyy', 513.3, 306, 323, 339, 356, 372),
      t(0, 'police_station', [204, 523.5, 230]), c(0, 'fir_no', 533.3, 201, 224, 240, 257, 273, 290, 306, 323, 339, 356, 372, 388, 405, 421, 438, 460),
      tick(0, 'tp_involved', 192, 545), tick(0, 'tp_not_involved', 232, 545), tick(0, 'tp_injury', 232, 555), tick(0, 'is_property', 265, 555),
      t(0, 'tp_name', [184, 592, 38], [184, 599.8, 38]), t(0, 'tp_mobile', [423, 592, 37]), t(0, 'tp_vehicle', [374, 592, 46]),
      t(0, 'today', [64, 734.5, 80]), t(0, 'place', [64, 742, 80]),
    ],
  },
  '62d784a2e33e901caa79da34fb26fd5731cca644dc47ed8703b596b69d299bab': {
    insurer: 'HDFC ERGO', unit: A4, size: 8,
    items: [
      b(0, 'policy_no', 85, 274, 15.13, 18), b(0, 'owner_name', 169, 325, 15.13, 46), b(0, 'address', 169, 345, 15.13, 46),
      b(0, 'city', 442, 364, 15.13, 19), b(0, 'pincode', 775, 364, 15.12, 6), b(0, 'mobile', 275, 383, 15.13, 10), t(0, 'email', [491, 383, 370]),
      b(0, 'pan', 79, 403, 15.13, 10), b(0, 'reg_no', 307, 403, 15.13, 11), b(0, 'engine_no', 88, 423, 15.13, 14), b(0, 'chassis_no', 369, 422, 15.13, 14), t(0, 'odometer', [698, 422, 76]),
      b(0, 'driver_name', 78, 474, 15.13, 52), b(0, 'driver_address', 78, 494, 15.13, 52), b(0, 'driver_city', 459, 513, 15.13, 19), b(0, 'driver_pincode', 775, 513, 15.12, 6),
      b(0, 'driver_mobile', 78, 533, 15.13, 10), t(0, 'driver_email', [298, 535, 398]), b(0, 'driver_dob_ddmmyyyy', 745, 533, 15.13, 8),
      tick(0, 'driver_is_owner', 85.5, 549), tick(0, 'rel_paid', 152.5, 549), tick(0, 'rel_relative_friend', 234.5, 549), t(0, 'dl_no', [748, 553, 116]),
      b(0, 'dl_rto', 113, 574, 15.12, 12), b(0, 'dl_ddmmyyyy', 457, 574, 15.13, 8),
      b(0, 'accident_ddmmyyyy', 63, 647, 15.13, 8), b(0, 'accident_hhmm', 336, 647, 15.13, 4), circle(0, 'is_am', 409, 643), circle(0, 'is_pm', 425, 643),
      t(0, 'accident_place', [567, 647, 295]), tick(0, 'is_accident', 126.5, 666.5), tick(0, 'is_theft', 370.5, 666.5),
      b(0, 'persons', 112, 714, 15.15, 3), t(0, 'cause', [194, 765, 678], [40, 789, 824]),
      b(0, 'tp_name', 108, 859, 15.13, 50), t(0, 'tp_injured', [156, 940, 715]),
      b(0, 'place', 68, 1272, 15.13, 13), b(0, 'today_ddmmyyyy', 68, 1296, 15.13, 8),
    ],
  },
  '0d553c8a127ff38bc5131f188b1e25ea2ee0b03d3ee78e30eb307324423e0602': {
    insurer: 'ICICI Lombard', unit: A4, size: 9,
    items: [
      b(0, 'policy_no', 216, 262, 22.24, 22), b(0, 'owner_name', 173, 315, 22.25, 31), b(0, 'mobile', 282, 341, 22.18, 10), b(0, 'email', 108, 366, 22.19, 34),
      // this box is headed "Registration Number", although the line itself says "Name of the Insured"
      b(0, 'reg_no', 173, 426, 21.71, 10), b(0, 'chassis_no', 506, 426, 21.98, 16), b(0, 'make_short', 129, 450, 21.83, 12), b(0, 'model', 506, 450, 21.83, 12),
      b(0, 'accident_ddmmyyyy', 154, 510, 21.7, 8), b(0, 'accident_hhmm', 455, 510, 21.8, 4), circle(0, 'is_am', 561, 504), circle(0, 'is_pm', 588, 504),
      t(0, 'accident_place', [360, 534, 500], [48, 562, 812]), tick(0, 'is_parked', 306, 578), tick(0, 'is_moving', 401, 578),
      t(0, 'cause', [257, 611, 603], [48, 640, 812]), tick(0, 'tp_injury', 208, 660), tick(0, 'tp_no_injury', 280, 660),
      tick(0, 'driver_is_owner', 237, 725), tick(0, 'driver_not_owner', 369, 725), b(0, 'driver_name', 151, 758, 22.23, 32), b(0, 'dl_no', 216, 784, 22.13, 16),
      b(0, 'tp_name', 282, 855, 22.33, 26), tick(0, 'police_yes', 136, 957), tick(0, 'police_no', 208, 957),
      b(0, 'police_station', 194, 988, 22.27, 30), b(0, 'fir_no', 129, 1012, 22.13, 16),
      tick(0, 'always', 248, 1066), b(0, 'garage_name', 151, 1100, 22.23, 32), t(0, 'garage_address', [225, 1122, 635]),
      b(1, 'today_ddmmyyyy', 115, 822, 21.65, 8),
    ],
  },
  '7c18145d497a75e2f91498b40f973ef97c53245f85f68f2b0648219fe8be3f8a': {
    insurer: 'Royal Sundaram', unit: A4, size: 9,
    items: [
      b(0, 'policy_no', 204, 315, 19.49, 16), b(0, 'owner_name', 204, 349, 19.49, 34), t(0, 'address', [208, 384, 655], [208, 419, 655]), b(0, 'pincode', 749, 453, 19.49, 6),
      b(0, 'mobile', 204, 488, 19.49, 10), b(0, 'pan', 515, 488, 19.49, 10), b(0, 'email', 204, 523, 19.49, 34), b(0, 'reg_no', 178, 595, 19.49, 12),
      b(0, 'accident_ddmmyyyy', 166, 696, 19.49, 8), b(0, 'accident_hhmm', 463, 696, 19.49, 4), circle(0, 'is_am', 561, 689), circle(0, 'is_pm', 583, 689),
      t(0, 'accident_place', [264, 727, 598]), t(0, 'cause', ...lines(52, 784, 805, 20, 4)), t(0, 'vehicle_use', [326, 877, 536]), b(0, 'persons', 366, 951, 19.49, 2),
      b(0, 'driver_name', 243, 1034, 19.49, 32), b(0, 'driver_dob_ddmmyyyy', 175, 1068, 19.49, 8), b(0, 'dl_no', 476, 1068, 19.49, 20), b(0, 'driver_mobile', 175, 1101, 19.49, 10),
      tick(0, 'driver_is_owner', 239.5, 1125.5), tick(0, 'rel_relative', 297.5, 1125.5), tick(0, 'rel_friend', 375.5, 1125.5), tick(0, 'rel_paid', 446.5, 1125.5),
      tick(0, 'rel_other', 544.5, 1125.5), t(0, 'rel_other_text', [600, 1125, 262]),
      tick(0, 'police_yes', 274.5, 1205.5), tick(0, 'police_no', 328.5, 1205.5), t(0, 'fir_no', [543, 1205, 196]), b(0, 'fir_ddmmyyyy', 75, 1233, 19.49, 8), t(0, 'police_station', [328, 1231, 534]),
      t(1, 'tp_name', [90, 146, 230]), t(1, 'tp_mobile', [328, 146, 222]), t(1, 'tp_injured', [696, 146, 166]), t(1, 'tp_vehicle', [172, 282, 260]),
      b(1, 'today_ddmmyyyy', 81, 1126, 21.65, 8), t(1, 'place', [308, 1121, 148]),
    ],
  },
  'd5c97f80796029e9716c39ec3c15a5f3c9c4a348dac8196c0938b2c06f692f6b': {
    insurer: 'Go Digit', unit: A4, size: 9,
    items: [
      t(0, 'owner_name', [200, 260, 262]), t(0, 'mobile', [548, 260, 184]), t(0, 'policy_no', [177, 303, 285]), t(0, 'reg_no', [625, 303, 100]),
      t(0, 'model', [241, 346, 221]), t(0, 'today', [588, 346, 140]), t(0, 'accident_date', [228, 428, 234]), t(0, 'accident_time_ampm', [522, 428, 220]),
      t(0, 'accident_place', [249, 470, 530]), t(0, 'fir_no_station', [334, 509, 436]), t(0, 'cause', ...lines(110, 589, 700, 39, 3)),
      t(0, 'owner_name', [261, 892, 201]), t(0, 'mobile', [555, 892, 176]), t(0, 'today', [525, 935, 215]),
    ],
  },
  '723aaaaff4295b20f2d9b22a04cbc87e13b639da7133533eaea3d10cac030ca5': {
    insurer: 'Future Generali / Generali Central', unit: A4, size: 8.5,
    items: [
      t(0, 'policy_no', [158, 206, 700]), t(0, 'reg_no', [158, 225, 700]), t(0, 'owner_name', [120, 291, 740]), t(0, 'address', [120, 308, 740], [120, 328, 740]),
      t(0, 'state', [120, 346, 285]), t(0, 'city', [449, 346, 190]), t(0, 'pincode', [709, 346, 150]), t(0, 'mobile', [120, 367, 175]), t(0, 'email', [628, 367, 234]), t(0, 'pan', [676, 453, 185]),
      b(0, 'accident_ddmmyyyy', 200, 528, 20.82, 8), b(0, 'accident_hhmm', 447, 528, 20.82, 4), circle(0, 'is_am', 546, 524), circle(0, 'is_pm', 569, 524),
      t(0, 'accident_place', [167, 548, 695]), tick(0, 'is_own_damage', 192, 571), tick(0, 'is_theft', 356, 571), tick(0, 'is_third_party', 465, 571),
      t(0, 'cause', [236, 596, 625], [58, 610.5, 800], [58, 630, 800]), t(0, 'police_details', [236, 649, 625]),
      t(0, 'driver_name', [127, 696, 583]), t(0, 'driver_age', [760, 696, 100]), t(0, 'dl_no', [168, 721, 197]), t(0, 'dl_rto', [473, 721, 197]),
      t(0, 'tp_name', [48, 941, 225]), t(0, 'tp_mobile', [280, 941, 60]), t(0, 'tp_injured', [346, 941, 158]),
      b(0, 'today_ddmmyyyy', 85, 1175, 20.82, 8),
    ],
  },
  '6513f25f3a32adb7e842e9b5e7e33c55c7e6b910c5a8e1f0064c14ff8f1e8ec3': {
    insurer: 'Liberty', unit: A4, size: 8.5,
    items: [
      t(0, 'policy_no', [163, 309.5, 515]), b(0, 'policy_dd', 394.4, 345, 18.13, 2), b(0, 'policy_month', 448.8, 345, 18.13, 2), b(0, 'policy_yyyy', 503.2, 345, 18.13, 4),
      b(0, 'owner_name', 195, 409, 18.13, 37), t(0, 'address', [145, 427, 715], [90, 445, 770]), b(0, 'city', 123, 463, 18.13, 14), b(0, 'state', 413, 463, 18.13, 16), b(0, 'pincode', 757, 463, 18.13, 6),
      b(0, 'mobile', 684.4, 481, 18.13, 10), b(0, 'email', 141, 499, 18.13, 40),
      b(0, 'accident_ddmmyyyy', 141, 563, 18.13, 8), b(0, 'accident_hh', 322, 563, 18.13, 2), b(0, 'accident_mm', 376.4, 563, 18.13, 2), circle(0, 'is_am', 430, 558.5), circle(0, 'is_pm', 457, 558.5),
      t(0, 'accident_location', [145, 581, 355]), b(0, 'accident_city', 540, 581, 18.13, 13), b(0, 'accident_state', 123, 599, 18.13, 14), b(0, 'accident_pincode', 449, 599, 18.13, 6),
      tick(0, 'is_own_damage', 148.5, 657), tick(0, 'is_theft', 237.5, 657), tick(0, 'tp_injury', 253, 677), tick(0, 'is_property', 358.5, 677),
      t(0, 'vehicle_use', [436, 696, 428]), b(0, 'persons', 231, 724, 18.13, 3), t(0, 'tp_vehicle', [425, 719, 438]),
      t(0, 'cause', ...lines(88, 920, 775, 21.5, 3)),
      tick(0, 'police_yes', 244.5, 1163), tick(0, 'police_no', 289, 1163), b(0, 'fir_no', 268, 1191, 18.13, 23), b(0, 'fir_ddmmyyyy', 721, 1191, 18.13, 8), b(0, 'police_station', 195, 1209, 18.13, 37),
      b(1, 'reg_no', 159, 148, 18.13, 14), b(1, 'make_short', 123, 166, 18.13, 18), b(1, 'model', 485, 166, 18.13, 21), b(1, 'chassis_no', 159, 184, 18.13, 12), b(1, 'engine_no', 449, 184, 18.13, 14), b(1, 'odometer', 757, 184, 18.13, 6),
      b(1, 'colour', 123, 202, 18.13, 8), b(1, 'reg_ddmmyyyy', 377, 202, 18.13, 8), t(1, 'rto', [616, 203, 248]), tick(1, 'is_private_car', 253.5, 216.5),
      b(1, 'driver_name', 177, 286, 18.13, 26), b(1, 'dob_dd', 721, 286, 18.13, 2), b(1, 'dob_month', 775, 286, 18.13, 2), b(1, 'dob_yy', 830, 286, 18.13, 2),
      b(1, 'driver_relation', 213, 304, 18.13, 28), b(1, 'driver_mobile', 684.4, 340, 18.13, 10), b(1, 'driver_email', 141, 358, 18.13, 40), b(1, 'dl_no', 195, 376, 18.13, 37), b(1, 'dl_ddmmyyyy', 431, 395, 18.13, 8), t(1, 'dl_rto', [150, 415, 445]),
      t(1, 'tp_name', [110, 564, 86]), t(1, 'tp_mobile', [391, 564, 77]), t(1, 'tp_injured', [473, 564, 73]),
      b(1, 'place', 123, 963, 18.13, 12), b(1, 'today_ddmmyyyy', 123, 981, 18.13, 8), t(1, 'owner_name', [638, 976, 226]),
    ],
  },
  '12ad548cab0e0729e7f3e8db322dc5ba25d5dbaacd85bedd9934f6c074618264': {
    insurer: 'National', unit: A4, size: 9,
    items: [
      t(0, 'policy_no', [132, 109, 320]), t(0, 'reg_no', [141, 142, 196]), t(0, 'engine_no', [418, 142, 140]), t(0, 'chassis_no', [641, 142, 205]),
      t(0, 'owner_name', [102, 212, 745]), t(0, 'address', [115, 243, 732]), t(0, 'mobile', [130, 275, 256]), t(0, 'email', [457, 275, 388]),
      t(0, 'accident_date_time', [295, 377, 233]), t(0, 'accident_place', [615, 377, 234]),
      tick(0, 'is_own_damage', 159.5, 405.5), tick(0, 'is_theft', 267, 405.5), tick(0, 'is_third_party', 357.5, 405.5),
      t(0, 'cause', [298, 440, 548], [64, 471, 785], [64, 512, 785]),
      t(0, 'driver_name', [102, 580, 515]), t(0, 'driver_age', [647, 580, 190]), tick(0, 'driver_is_owner', 228.5, 609.5), tick(0, 'rel_paid', 420.5, 609.5), tick(0, 'rel_relative_friend', 613.5, 609.5),
      t(0, 'dl_no', [184, 643, 378]), t(0, 'dl_valid_till', [631, 643, 210]), t(0, 'dl_rto', [557, 675, 286]),
      tick(0, 'police_yes', 222, 875.5), tick(0, 'police_no', 273, 875.5), t(0, 'fir_no', [441, 878, 112]), t(0, 'police_station', [685, 878, 157]),
      tick(0, 'tp_involved', 644, 907.5), tick(0, 'tp_not_involved', 762, 907.5), t(0, 'tp_details', [634, 941, 210], [64, 974, 785]),
      t(0, 'today', [97, 1146, 125]), t(0, 'place', [266, 1146, 172]),
    ],
  },
  'c04f2d6bb958d60b5dd811e863d7940860f7284dd92345919330d2c2de82a56d': {
    insurer: 'Zuno', unit: A4, size: 8.5,
    items: [
      b(0, 'policy_no', 116, 512, 17.32, 17), t(0, 'owner_name', [151, 611, 700]), t(0, 'address', [116, 634, 735]), t(0, 'city', [91, 657, 285]), t(0, 'state', [429, 657, 165]), b(0, 'pincode', 665, 657, 17.32, 6),
      b(0, 'mobile', 142, 683, 17.32, 10), t(0, 'email', [653, 683, 202]),
      b(0, 'reg_no', 129, 756, 17.32, 10), b(0, 'chassis_no', 518, 756, 17.32, 19), b(0, 'engine_no', 129, 782, 17.32, 14), t(0, 'make_short', [429, 780, 168]), t(0, 'model', [659, 780, 194]), b(0, 'reg_ddmmyyyy', 168, 805, 17.32, 8),
      b(0, 'accident_ddmmyyyy', 90, 882, 17.32, 8), b(0, 'accident_hh', 311, 882, 17.32, 2), b(0, 'accident_mm', 358, 882, 17.32, 2), t(0, 'accident_place', [482, 882, 371]),
      b(0, 'persons_other', 269, 906, 17.32, 3), t(0, 'vehicle_use', [556, 904, 297]), t(0, 'cause', [211, 929, 642], [62, 952, 791], [62, 975, 791], [62, 996, 791]),
      t(0, 'driver_name', [235, 1067, 618]), b(0, 'dl_no', 130, 1092, 17.32, 12), b(0, 'dl_ddmmyyyy', 356, 1118, 17.32, 8), b(0, 'driver_mobile', 629, 1118, 17.32, 10),
      t(0, 'driver_relation', [230, 1139, 258]), b(0, 'driver_dob_ddmmyyyy', 584, 1139, 17.32, 8), t(0, 'driver_occupation', [632, 1162, 221]),
      t(1, 'tp_name', [51, 411, 126]), t(1, 'tp_mobile', [348, 411, 117]), t(1, 'tp_injured', [472, 411, 119]),
      b(1, 'today_ddmmyyyy', 96, 594, 17.32, 8), t(1, 'place', [101, 616, 135]),
    ],
  },
  '11ee14ec9648452333b3e15fd7d58a6997721c20920d92b672ac1d1e7fa98552': {
    insurer: 'Chola MS', unit: A4, size: 8.5,
    items: [
      circle(0, 'is_own_damage', 763, 279), circle(0, 'is_theft', 763, 299),
      t(0, 'policy_no', [110, 346, 340]), t(0, 'policy_upto', [475, 367, 218]), t(0, 'owner_name', [88, 452, 772]), t(0, 'owner_dob', [131, 481, 76]),
      t(0, 'occupation', [115, 507, 172]), t(0, 'pan', [667, 507, 193]), t(0, 'mobile', [94, 529, 355]), t(0, 'email', [507, 529, 353]),
      t(0, 'address', [124, 592, 326]), t(0, 'city', [76, 656, 130]), t(0, 'pincode', [480, 656, 133]), t(0, 'state', [653, 656, 207]),
      t(0, 'reg_no', [131, 699, 238]), t(0, 'reg_date', [451, 699, 162]), t(0, 'engine_no', [111, 720, 340]), t(0, 'make_short', [493, 720, 367]), t(0, 'chassis_no', [113, 741, 338]), t(0, 'model', [498, 741, 362]),
      t(0, 'financer', [105, 784, 346]), t(0, 'odometer', [563, 784, 297]),
      t(0, 'accident_date', [121, 827, 167]), t(0, 'accident_time12', [367, 827, 84]), circle(0, 'is_am', 466, 823), circle(0, 'is_pm', 488, 823), t(0, 'today', [643, 827, 217]),
      t(0, 'accident_place_city', [124, 848, 327]), t(0, 'accident_state', [491, 848, 369]), t(0, 'persons', [376, 945, 74]), t(0, 'vehicle_use', [423, 967, 437]),
      circle(0, 'police_yes', 465, 1006), circle(0, 'police_no', 487, 1006), t(0, 'fir_date', [745, 1009, 115]), t(0, 'police_station', [199, 1030, 252]), t(0, 'fir_no', [521, 1030, 339]),
      t(0, 'cause', ...lines(52, 1096, 805, 20, 4)),
      t(1, 'garage_name_place', [129, 235, 322]), t(1, 'garage_phone', [516, 235, 344]),
      t(1, 'driver_name', [159, 370, 292]), t(1, 'driver_dob_age', [578, 370, 282]), t(1, 'dl_no', [155, 391, 296]), t(1, 'dl_rto', [277, 412, 174]), t(1, 'dl_valid_till', [538, 412, 322]), t(1, 'driver_relation', [458, 456, 155]),
    ],
  },
  '60e8a1042f8e16329d58d39f9ec29b984ab391e9898ed2df5c468f61d229b4d0': {
    insurer: 'Shriram', unit: A4, size: 9,
    items: [
      t(0, 'policy_no', [412, 330, 173]), t(0, 'owner_name', [634, 330, 218]), t(0, 'policy_upto', [570, 371, 282]), t(0, 'mobile', [570, 411, 282]), t(0, 'address', [92, 450, 760], [60, 467, 792]),
      t(0, 'reg_no', [152, 544, 166]), t(0, 'reg_date', [433, 544, 152]), t(0, 'rto', [718, 544, 134]), t(0, 'make_model', [152, 568, 166], [152, 582, 166]), t(0, 'fuel', [422, 584, 163]), t(0, 'colour', [680, 584, 172]),
      t(0, 'owner_name', [158, 625, 160]), t(0, 'engine_no', [112, 667, 340]), t(0, 'chassis_no', [518, 667, 334]), t(0, 'body_type', [154, 708, 164]), t(0, 'vehicle_class', [422, 708, 163]), t(0, 'seats', [688, 708, 164]),
      t(0, 'accident_date', [218, 847, 234]), t(0, 'accident_time_ampm', [496, 849, 356]), t(0, 'accident_place', [210, 887, 242]),
      t(0, 'garage_full', [60, 943, 792]), t(0, 'vehicle_use', [60, 1006, 792]), t(0, 'persons', [430, 1055, 100]), t(0, 'police_details', [60, 1117, 792]), t(0, 'cause', [60, 1183, 792], [60, 1203, 792]),
      t(1, 'tp_name', [60, 333, 190]), t(1, 'tp_injured', [460, 333, 190]), t(1, 'tp_vehicle', [385, 522, 467]),
      t(1, 'driver_name', [154, 597, 298]), t(1, 'driver_address_phone', [575, 597, 278]), t(1, 'dl_no', [194, 635, 258]), t(1, 'dl_valid_till', [722, 635, 130]), t(1, 'owner_name', [158, 673, 294]),
      t(1, 'place', [132, 1139, 220]), t(1, 'today', [138, 1167, 214]),
    ],
  },
  '29292bb82640517e6597120c1aa208b0d04be13aee78e4e820d0ae6c6a14f6c0': {
    insurer: 'Reliance General / IndusInd', unit: A4, size: 9,
    items: [
      t(0, 'policy_no', [262, 269, 236]), over(0, 'policy_upto', [657, 297, 190]), over(0, 'owner_name', [412, 326, 436]), t(0, 'address', [262, 383, 586], [262, 412, 586]),
      t(0, 'city', [262, 469, 236]), t(0, 'pincode', [657, 469, 190]), t(0, 'state', [262, 498, 586]), t(0, 'mobile', [657, 607, 190]), t(0, 'email', [262, 664, 236]), over(0, 'owner_dob', [657, 664, 190]), t(0, 'pan', [657, 693, 190]),
      t(0, 'reg_no', [262, 902, 236]), over(0, 'reg_date', [659, 902, 190]), t(0, 'chassis_no', [262, 973, 236]), t(0, 'engine_no', [659, 973, 190]), t(0, 'make_short', [262, 1001, 236]), t(0, 'model', [659, 1001, 190]),
      tick(0, 'is_private_car', 267, 1025), tick(0, 'is_financed', 267, 1053), t(0, 'financer', [533, 1055, 304]),
      over(1, 'accident_date', [261, 196, 200]), over(1, 'accident_time_ampm', [659, 196, 150]), t(1, 'accident_place', [262, 254, 236]), t(1, 'odometer', [659, 254, 190]), t(1, 'fir_no', [262, 288, 236]), t(1, 'police_station', [659, 288, 190]),
      t(1, 'garage_name_place', [262, 326, 586]), t(1, 'garage_phone', [659, 356, 190]), t(1, 'persons_other', [262, 400, 200]), t(1, 'cause', ...lines(262, 440, 586, 16, 3)),
      tick(1, 'use_personal', 267, 512), tick(1, 'use_hire', 353.5, 512), tick(1, 'use_goods', 523, 512),
      tick(1, 'tp_involved', 267, 591), tick(1, 'tp_not_involved', 321.5, 591), t(1, 'tp_vehicle', [563, 594, 278]),
      t(1, 'driver_name', [262, 868, 586]), t(1, 'driver_address', [262, 896, 586]), t(1, 'driver_mobile', [262, 925, 236]), over(1, 'driver_dob', [261, 954, 200]), t(1, 'dl_no', [659, 954, 190]), t(1, 'dl_rto', [262, 984, 236]), over(1, 'dl_valid_till', [659, 984, 190]),
      tick(1, 'driver_is_owner', 267, 1049), tick(1, 'rel_paid', 329, 1049), tick(1, 'driver_other_person', 419, 1049), t(1, 'driver_other_text', [648, 1051, 190]),
      t(3, 'policy_no', [262, 161, 586]), t(3, 'policy_upto_text', [262, 191, 586]),
    ],
  },
  '9a8636c14c559aeb243e9848ef28e37d3767f787b43364c47a1cb44ffc01a607': {
    insurer: 'Kotak General', unit: A4, size: 9,
    items: [
      tick(0, 'is_own_damage', 40.5, 392), tick(0, 'is_third_party', 205, 392), tick(0, 'tp_injury', 345, 392), tick(0, 'is_property', 505.5, 392),
      b(0, 'policy_no', 205, 478, 21.65, 12), b(0, 'owner_name', 97, 533, 21.65, 36), b(0, 'owner_dob_ddmmyyyy', 623, 581, 21.65, 8),
      t(0, 'address', [200, 640, 665], [200, 667, 665]), b(0, 'city', 542, 697, 21.65, 15), b(0, 'state', 196, 725, 21.65, 12), b(0, 'pincode', 542, 725, 21.65, 6),
      b(0, 'mobile', 545, 895, 21.65, 10), t(0, 'email', [549, 922, 230]), b(0, 'pan', 183, 952, 21.65, 12),
      b(0, 'reg_ddmmyyyy', 155, 1082, 21.65, 8), b(0, 'reg_no', 512, 1082, 21.58, 12), b(0, 'engine_no', 132, 1111, 21.65, 12), b(0, 'chassis_no', 511, 1111, 21.65, 12),
      t(0, 'make_short', [137, 1139, 185]), t(0, 'model', [517, 1139, 250]), b(0, 'odometer', 132, 1168, 21.65, 6), tick(0, 'is_financed', 464, 1191.5), t(0, 'financer', [351, 1228, 522]),
      b(1, 'driver_name', 97, 98, 21.65, 36), b(1, 'driver_dob_ddmmyyyy', 623, 149, 21.65, 8), t(1, 'driver_address', [198, 205, 665], [198, 232, 665]), b(1, 'driver_city', 540, 262, 21.65, 15), b(1, 'driver_state', 194, 290, 21.65, 12), b(1, 'driver_pincode', 542, 290, 21.65, 6),
      b(1, 'driver_mobile', 184, 461, 21.65, 10), t(1, 'driver_email', [545, 460, 316]), tick(1, 'driver_is_owner', 194.5, 485.5), tick(1, 'rel_paid', 281, 485.5), tick(1, 'rel_relative_friend', 389.5, 485.5),
      t(1, 'dl_no', [641, 517, 222]), t(1, 'dl_rto', [128, 548, 152]), b(1, 'dl_ddmmyyyy', 378, 550, 21.65, 8),
      b(1, 'accident_ddmmyyyy', 65, 703, 21.65, 8), b(1, 'accident_hhmm', 319, 703, 21.65, 4), circle(1, 'is_am', 420, 697), circle(1, 'is_pm', 446, 697),
      t(1, 'persons', [130, 731, 44]), t(1, 'accident_place', [545, 731, 234], [34, 759, 745]), t(1, 'cause', [227, 788, 552], [34, 815, 745]),
      t(1, 'garage_short', [124, 921, 154]), t(1, 'garage_phone', [418, 921, 126]), t(1, 'garage_address', [244, 951, 532]),
      t(1, 'tp_name', [76, 1074, 148]), t(1, 'tp_mobile', [574, 1074, 111]), t(1, 'tp_injured', [772, 1074, 102]), t(1, 'tp_vehicle', [426, 1190, 448]),
      tick(2, 'police_yes', 273, 208), tick(2, 'police_no', 338, 208), t(2, 'police_station', [178, 299, 231]), t(2, 'fir_no', [586, 299, 288]), b(2, 'fir_ddmmyyyy', 173, 328, 21.65, 8),
    ],
  },
  '21b9908879215dc1e284a975780f5f4d12f9162a6c9162d72827218f63e4cdc5': {
    insurer: 'IFFCO Tokio', unit: A4, size: 9,
    items: [
      t(0, 'owner_name', [195, 447, 398]), t(0, 'policy_no', [697, 447, 178]), t(0, 'address', [195, 469, 680]), t(0, 'city', [195, 491, 100]), t(0, 'state', [512, 491, 174]), t(0, 'pincode', [795, 491, 80]), t(0, 'email', [195, 515, 305]), t(0, 'mobile', [632, 515, 243]),
      t(0, 'policy_no', [192, 581, 266]), t(0, 'mfg_year', [677, 581, 197]), t(0, 'reg_no', [192, 605, 266]), t(0, 'reg_date', [677, 605, 197]), t(0, 'make', [192, 630, 266]), t(0, 'model', [677, 630, 197]),
      t(0, 'chassis_no', [192, 655, 266]), t(0, 'engine_no', [677, 655, 197]), t(0, 'financer', [192, 679, 266]), t(0, 'fuel', [677, 679, 197]),
      over(0, 'accident_date', [200, 778, 112]), over(0, 'accident_time_ampm', [478, 778, 112]), t(0, 'accident_place', [371, 803, 503]), t(0, 'vehicle_use', [371, 868, 503]), t(0, 'persons', [371, 934, 200]),
      tick(0, 'police_yes', 243.5, 951), tick(0, 'police_no', 281.5, 951), t(0, 'police_station', [371, 965, 503]), t(0, 'fir_no_date', [316, 996, 236]), t(0, 'garage_full', [371, 1026, 503]),
      t(1, 'driver_name', [195, 252, 263]), t(1, 'driver_relation', [677, 252, 197]), t(1, 'driver_address', [195, 274, 680]), t(1, 'driver_city', [195, 296, 214]), t(1, 'driver_state', [512, 296, 154]), t(1, 'driver_pincode', [777, 296, 98]),
      t(1, 'driver_email', [195, 320, 306]), t(1, 'driver_mobile', [632, 320, 243]), t(1, 'dl_no', [195, 345, 306]), t(1, 'dl_rto', [632, 345, 243]), over(1, 'dl_valid_till', [285, 370, 130]),
      t(1, 'cause', ...lines(54, 465, 818, 22, 5)),
    ],
  },
  'c986d6f387171f456442f553db2e6f6bf0fc916842955c7ad4f69c58f3962774': {
    insurer: 'Zurich Kotak', unit: A4, size: 9,
    items: [
      tick(0, 'is_own_damage', 169.5, 490), tick(0, 'is_third_party', 300.5, 490),
      t(0, 'policy_no', [166, 573, 293]), t(0, 'owner_name', [166, 599, 706]), t(0, 'address', [166, 643, 706], [166, 669, 706]), t(0, 'city', [166, 721, 136]), t(0, 'state', [355, 721, 137]), t(0, 'pincode', [564, 721, 106]),
      t(0, 'mobile', [166, 747, 136]), t(0, 'email', [355, 747, 518]), b(0, 'reg_ddmmyyyy', 164, 825, 17.7, 8), t(0, 'reg_no', [447, 825, 156]), t(0, 'engine_no', [718, 825, 156]), t(0, 'chassis_no', [166, 851, 140]), t(0, 'make_short', [447, 851, 156]), t(0, 'model', [718, 851, 156]), t(0, 'odometer', [166, 877, 72]),
      t(0, 'driver_name', [166, 955, 706]), b(0, 'driver_dob_ddmmyyyy', 567, 999, 17.7, 8), t(0, 'dl_no', [166, 1025, 223]), t(0, 'dl_rto', [569, 1025, 304]), b(0, 'dl_ddmmyyyy', 164, 1051, 17.7, 8), t(0, 'driver_relation', [569, 1077, 148]),
      b(1, 'accident_ddmmyyyy', 71, 77, 17.7, 8), b(1, 'accident_hhmm', 265, 77, 17, 4), circle(1, 'is_am', 352, 72), circle(1, 'is_pm', 381, 72), t(1, 'persons', [808, 77, 64]),
      t(1, 'accident_place', [410, 103, 463], [37, 129, 836]), t(1, 'cause', ...lines(37, 176, 836, 26, 3)),
      tick(1, 'police_yes', 231, 249), tick(1, 'police_no', 283, 249), t(1, 'police_station', [311, 306, 275]), t(1, 'fir_no', [753, 306, 120]),
      t(1, 'garage_name', [122, 430, 415]), t(1, 'garage_phone', [708, 430, 165]), t(1, 'garage_address', [234, 456, 638]),
      t(1, 'tp_name', [81, 571, 268]), t(1, 'tp_mobile', [626, 571, 77]), t(1, 'tp_injured', [771, 571, 102]), t(1, 'tp_vehicle', [444, 729, 428]),
      b(2, 'today_ddmmyyyy', 74, 244, 17.7, 8), t(2, 'place', [300, 243, 168]),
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

  const shortMake = v.manufacturer.replace(/[\s,]+(private|pvt\.?|limited|ltd\.?)(?=\W|$)/gi, '')
  const plate = v.reg_no.match(/^([A-Z]{2})(\d{1,2})([A-Z]{1,3})(\d{1,4})$/) ?? []
  const other = !self && Boolean(relation)
  const known = /relative|family|friend|paid/i.test(relation)
  const time12 = time ? `${hh}:${mm} ${hour < 12 ? 'AM' : 'PM'}` : ''
  const email = v.email.toLowerCase()

  const out: Record<string, string> = {
    always: 'X', fuel: v.fuel_type, body_type: v.body_type, vehicle_class: v.vehicle_class, seats: v.seat_capacity,
    reg_state: plate[1] ?? '', reg_rto: plate[2] ?? '', reg_series: plate[3] ?? '', reg_number: plate[4] ?? '',
    is_financed: yes(Boolean(v.financer)), email_user: email.split('@')[0], email_domain: email.split('@')[1] ?? '',
    owner_dob: own(dob), driver_dob_ddmmyyyy: digitsOfDate(dob), driver_dob_age: join([dob, ageOn(acc.driver_dob, acc.accident_date)], ' / '),
    driver_not_owner: yes(!self && Boolean(v.driver_name)), rel_other: yes(other && !known), rel_other_text: other && !known ? relation : '',
    driver_other_person: yes(other && !/paid/i.test(relation)), driver_other_text: /paid/i.test(relation) ? '' : relation,
    driver_address_phone: join([driverAddress, driverMobile]),
    persons_other: Number(persons) > 0 ? String(Number(persons) - 1) : '',
    accident_date_time: join([accidentDate, time12], ' '), is_parked: yes(acc.vehicle_parked === 'yes'), is_moving: yes(acc.vehicle_parked === 'no'),
    is_third_party: yes(loss ? loss.some((x) => x === 'third_party' || x === 'body_injury' || x === 'property') : otherParty),
    is_property: yes(Boolean(loss?.includes('property'))), tp_involved: yes(otherParty), tp_not_involved: yes(acc.third_party === 'no'),
    tp_details: otherParty ? join([cleanText(acc.tp_name), cleanText(acc.tp_mobile), cleanText(acc.tp_vehicle_no), hurt && `Injury: ${hurt}`]) : '',
    police_answer: police ? 'Yes' : acc.police_case === 'no' ? 'No' : '', police_details: join([firNo && `FIR ${firNo}`, firDate, station]), fir_ddmmyyyy: digitsOfDate(firDate),
    garage_short: garageName.replace(/\s*\(.*$/, ''), garage_name_place: join([garageName, garageAddress]),
    policy_no: v.policy_no, policy_upto: policyUpto, policy_upto_text: policyUpto && `Up to ${policyUpto}`,
    reg_no: v.reg_no, chassis_no: v.chassis_no, engine_no: v.engine_no, make: v.manufacturer, make_model: v.make_model, make_year: join([shortMake, v.mfg_month_year]), make_short: shortMake, model: v.model, colour: v.colour,
    mfg_year: v.mfg_month_year, cc: v.cubic_capacity && `${v.cubic_capacity.replace(/\.0+$/, '')} CC`, rto: v.rto_authority, odometer: v.odometer_km,
    reg_date: regDate, reg_ddmmyyyy: digitsOfDate(regDate), financer: v.financer,
    is_private_car: yes(/motor car/i.test(v.vehicle_class) && rc.is_commercial !== true),
    owner_name: v.owner_name, address: v.present_address, city: v.city, state: v.state || stateIn(v.present_address), pincode: v.pincode,
    owner_and_address: join([v.owner_name, v.present_address]),
    mobile: v.mobile.replace(/\D/g, '').slice(-10), email,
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
    driver_mobile: driverMobile, driver_email: own(email),
    dl_no: v.dl_no, dl_valid_till: dlDate, dl_ddmmyyyy: digitsOfDate(dlDate),
    accident_date: accidentDate, accident_ddmmyyyy: digitsOfDate(accidentDate),
    accident_hh: hh, accident_mm: mm, accident_hhmm: hh + mm, accident_time12: time ? `${hh}:${mm}` : '',
    accident_time_ampm: time12,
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
  for (const [key, date] of [['accident', accidentDate], ['dl', dlDate], ['fir', firDate], ['today', today], ['policy', policyUpto], ['dob', dob]]) {
    const d = digitsOfDate(date)
    Object.assign(out, { [`${key}_dd`]: d.slice(0, 2), [`${key}_month`]: d.slice(2, 4), [`${key}_yyyy`]: d.slice(4), [`${key}_yy`]: d.slice(6) })
  }
  // the forms ask for block letters
  for (const key of Object.keys(out)) if (!key.includes('email')) out[key] = out[key].toUpperCase()
  return out
}

export async function findClaimFormMap(templateBytes: Uint8Array): Promise<ClaimFormMap | null> {
  const hash = await crypto.subtle.digest('SHA-256', templateBytes as unknown as ArrayBuffer)
  const hex = Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, '0')).join('')
  return CLAIM_FORM_MAPS[hex] ?? null
}
