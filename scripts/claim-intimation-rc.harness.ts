/**
 * Unit & contract harness for Claim Intimation RC Auto-Fill & Insurer PDF Mapping (DBL-0377).
 * Run: npx tsx scripts/claim-intimation-rc.harness.ts
 */
import assert from 'node:assert/strict'
import {
  IDSPAY_DATA_FIELD_KEYS,
  extractIdspayDataForResponse,
  isIdspayVerificationFailure,
  isIdspayVerificationSuccess,
  mapIdspayDataToColumns,
  pickIdspayDataPayload,
} from '../supabase/functions/_shared/idspayRcFields.ts'
import {
  buildEmptyAccidentData,
  buildSemanticFieldValues,
  formatRegNo,
  hasIndianLetters,
  matchInsurerCompany,
  normalizeRegNo,
  resolveAcroFormFieldKey,
  validateAccidentData,
} from '../supabase/functions/_shared/claimIntimationSchema.ts'

import type { ClaimIntimationAccidentData } from '../src/lib/api/claimIntimationForm.ts'
import { claimIntimationProblems, savedPoliceCase, savedThirdParty, tmiByHandReasons } from '../src/lib/claimIntimationTmi.ts'
import { CLAIM_FORM_MAPS, claimFormValues, formDate } from '../supabase/functions/_shared/claimFormMaps.ts'
import { CLAIM_FORM_KEYS, cleanPlaces, fileHash, mapForFile, readSavedMap, sampleFormValues } from '../supabase/functions/_shared/claimFormSetup.ts'

// 0) Insurer's own claim forms
assert.equal(formDate('2026-12-30'), '30/12/2026')
assert.equal(formDate('02-01-2025'), '02/01/2025')
assert.equal(formDate('5-Mar-2024'), '05/03/2024')
assert.equal(formDate('12/2024'), '12/2024')
{
  const sha256 = await fileHash(new Uint8Array([1, 2, 3]))
  assert.equal(mapForFile(sha256, null), null, 'an unknown or changed form gets no positions')
  const saved = { version: 1, sha256, status: 'approved', unit: 1, size: 9, items: [{ page: 0, key: 'policy_no', kind: 'text', rows: [[1, 2, 30]] }], saved_at: '', approved_by: null }
  assert.equal(mapForFile(sha256, saved)?.items.length, 1)
  assert.equal(mapForFile(sha256, { ...saved, status: 'draft' }), null, 'not before it is approved')
  assert.equal(mapForFile('other', saved), null, 'a replaced file loses the approval')
  for (const bad of [{ items: [{ page: 0, key: 'x', kind: 'text', rows: [] }] }, { items: [{ page: 0, key: 'x', kind: 'tick', x: '1', y: 2 }] }, { size: 0 }, { version: 2 }]) {
    assert.equal(readSavedMap({ ...saved, ...bad }), null)
  }
  const sample = sampleFormValues()
  for (const k of CLAIM_FORM_KEYS) assert.ok(sample[k.key], `${k.key} has no sample`)
  assert.equal(new Set(CLAIM_FORM_KEYS.map((k) => k.key)).size, CLAIM_FORM_KEYS.length)
  assert.deepEqual(cleanPlaces('{"places":{"1":"policy_no","2":"policy_no","3":"police_yes","4":"ampm","9":"mobile","5":"nonsense"}}', '[1:line 90] [2:tick] [3:tick] [4:ampm] [5:10 boxes]'),
    { 1: 'policy_no', 3: 'police_yes', 4: 'ampm' })
  assert.deepEqual(cleanPlaces('sorry', '[1:tick]'), {})
}
{
  const values = (over: object) => claimFormValues({
    application_no: 'CI-1', reg_no: 'RJ14AB1234', insurer_display_name: 'ACKO',
    rc_data: { owner_name: 'Ramesh Sharma', class: 'Motor Car(Lmv)', present_address: 'Tonk Road' },
    accident_data: buildEmptyAccidentData({ accident_time: '00:05', driver_name: 'Suresh', customer_mobile: '9876543210', ...over }),
  })
  const v = values({})
  for (const k of CLAIM_FORM_KEYS) assert.ok(k.key in v, `${k.key} is not a known detail`)
  for (const map of Object.values(CLAIM_FORM_MAPS)) {
    for (const item of map.items) assert.ok(item.key in v, `${map.insurer}: ${item.key} has no value`)
  }
  assert.equal(Object.keys(CLAIM_FORM_MAPS).length, 23)
  const full = values({
    driver_relation: 'Neighbour', third_party: 'yes', tp_name: 'Lalu', tp_vehicle_no: 'RJ45CY2754', police_case: 'yes', police_reported: true,
    police_fir_no: '12', police_fir_date: '2026-12-31', passengers_count: '3', customer_email: 'A.B@x.co.in',
  })
  assert.deepEqual([full.reg_state, full.reg_rto, full.reg_series, full.reg_number], ['RJ', '14', 'AB', '1234'])
  assert.deepEqual([full.email_user, full.email_domain], ['a.b', 'x.co.in'])
  assert.deepEqual([full.rel_other, full.rel_other_text, full.driver_other_person, full.driver_not_owner, full.driver_is_owner], ['X', 'NEIGHBOUR', 'X', 'X', ''])
  assert.deepEqual([full.police_answer, full.fir_ddmmyyyy, full.tp_involved, full.tp_details], ['YES', '31122026', 'X', 'LALU, RJ45CY2754'])
  assert.deepEqual([v.police_answer, v.tp_involved, v.tp_not_involved, v.is_parked, v.is_moving, v.rel_other], ['', '', '', '', '', ''], 'unanswered stays blank')
  assert.ok(Object.values(CLAIM_FORM_MAPS).some((m) => m.insurer === 'SBI General'))
  assert.deepEqual([values({ loss_types: ['own_damage'] }).is_accident, values({ loss_types: ['theft'] }).is_accident, v.is_accident], ['X', '', ''])
  assert.ok(hasIndianLetters('पीछे से टक्कर') && !hasIndianLetters('Hit from behind – ₹500'), 'Hindi cannot be printed on the form')
  const rcOnly = (rc_data: object) => claimFormValues({ application_no: '', reg_no: '', insurer_display_name: '', rc_data, accident_data: buildEmptyAccidentData({}) })
  assert.equal(rcOnly({ present_address: 'Hari Nagar, Jaipur Rajasthan 302017' }).state, 'RAJASTHAN')
  assert.equal(rcOnly({ present_address: 'Delhi Road, Jaipur' }).state, '')
  assert.equal(rcOnly({ vehicle_manufacturer_name: 'Tata Motors Passenger Vehicles Pvt. Ltd.' }).make_short, 'TATA MOTORS PASSENGER VEHICLES')
  assert.deepEqual([v.accident_time12, v.is_am, v.is_pm], ['12:05', 'X', ''])
  assert.deepEqual([values({ accident_time: '12:30' }).accident_time12, values({ accident_time: '12:30' }).is_pm], ['12:30', 'X'])
  assert.deepEqual([values({ accident_time: '' }).is_am, values({ accident_time: '' }).is_pm], ['', ''])
  assert.deepEqual([v.police_yes, v.police_no, v.third_party_no, v.is_own_damage], ['', '', '', ''], 'unanswered is not No')
  assert.deepEqual([v.driver_name, v.driver_address, v.driver_mobile], ['SURESH', '', ''], 'owner details are not given for another driver')
  // several types of loss, from "Receive the car" (loss_type and third_party as the database derives them)
  const ticks = (loss_types: string[], loss_type: string, third_party: string) => {
    const x = values({ loss_types, loss_type, third_party, third_party_injury: third_party === 'yes' })
    return [x.is_own_damage, x.is_theft, x.tp_injury, x.third_party_yes, x.third_party_no].map((y) => y || '-').join('')
  }
  assert.equal(ticks(['own_damage', 'third_party', 'body_injury'], 'partial', 'yes'), 'X-XX-')
  assert.equal(ticks(['property'], '', 'yes'), '---X-')
  assert.equal(ticks(['theft'], 'theft', 'no'), '-X--X')
  assert.equal(ticks(['theft', 'own_damage'], 'theft', 'no'), 'XX--X')
  assert.equal(ticks(['body_injury'], '', ''), '--X--')
  assert.equal(values({ police_case: 'no', police_fir_no: '1/26' }).fir_no, '')
  assert.equal(values({ driver_same_as_owner: true, driver_name: '' }).driver_mobile, '9876543210')
}

// 1) Registration normalization & formatting
assert.equal(normalizeRegNo(' rj-14 ab 1234 '), 'RJ14AB1234')
assert.equal(formatRegNo('rj14ab1234'), 'RJ-14-AB-1234')

// 2) IDSPay 59-field contract parity (from ServiceDocumentation.pdf)
const sampleSuccess = {
  status: { code: 200, type: 'success', message: 'RC validation successful.' },
  message: 'RC validation successful.',
  data: {
    reg_no: 'RJ14AB1234',
    class: 'LMV',
    chassis: 'MAT62712345678901',
    engine: 'REVOTRON123456',
    vehicle_manufacturer_name: 'TATA MOTORS LTD',
    model: 'NEXON XZ PLUS',
    vehicle_colour: 'DAYTONA GREY',
    type: 'PETROL',
    norms_type: 'BHARAT STAGE VI',
    body_type: 'SALOON',
    owner_count: '1',
    owner_name: 'RAHUL SHARMA',
    owner_father_name: 'SURESH SHARMA',
    mobile_number: '9876543210',
    status: 'ACTIVE',
    status_as_on: '30-12-2026',
    reg_authority: 'JAIPUR, RAJASTHAN',
    reg_date: '10-02-2024',
    vehicle_manufacturing_month_year: '01/2024',
    rc_expiry_date: '09-02-2039',
    vehicle_tax_upto: '09-02-2039',
    vehicle_insurance_company_name: 'ICICI LOMBARD GENERAL INSURANCE CO LTD',
    vehicle_insurance_upto: '09-02-2029',
    vehicle_insurance_policy_number: '3001/123456789/00/000',
    rc_financer: 'HDFC BANK LTD',
    present_address: '12 VAISHALI NAGAR, JAIPUR, RAJASTHAN 302021',
    split_present_address: {
      district: ['JAIPUR'],
      state: [['RAJASTHAN', 'RJ']],
      city: ['JAIPUR'],
      pincode: '302021',
      country: ['IN', 'IND', 'INDIA'],
      address_line: '12 VAISHALI NAGAR',
    },
    permanent_address: '12 VAISHALI NAGAR, JAIPUR, RAJASTHAN 302021',
    split_permanent_address: {
      district: ['JAIPUR'],
      state: [['RAJASTHAN', 'RJ']],
      city: ['JAIPUR'],
      pincode: '302021',
      country: ['IN', 'IND', 'INDIA'],
      address_line: '12 VAISHALI NAGAR',
    },
    vehicle_cubic_capacity: '1199',
    gross_vehicle_weight: '1750',
    unladen_weight: '1250',
    vehicle_category: 'LMV',
    rc_standard_cap: '0',
    vehicle_cylinders_no: '3',
    vehicle_seat_capacity: '5',
    vehicle_sleeper_capacity: '0',
    vehicle_standing_capacity: '0',
    wheelbase: '2498',
    pucc_number: 'RJ0140012345',
    pucc_upto: '09-02-2027',
    blacklist_status: '',
    blacklist_details: [],
    challan_details: [],
    permit_issue_date: 'Na',
    permit_number: '',
    permit_type: '',
    permit_valid_from: 'Na',
    permit_valid_upto: 'Na',
    non_use_status: '',
    non_use_from: '',
    non_use_to: '',
    national_permit_number: '',
    national_permit_upto: '',
    national_permit_issued_by: '',
    is_commercial: false,
    noc_details: '',
    rto_code: 'RJ14',
    financed: true,
  },
}

assert.equal(Object.keys(sampleSuccess.data).length, 59)
assert.equal(IDSPAY_DATA_FIELD_KEYS.length, 59)
assert.equal(isIdspayVerificationSuccess(sampleSuccess), true)
assert.equal(isIdspayVerificationFailure(sampleSuccess), false)
assert.equal(
  isIdspayVerificationFailure({ status_code: 422, success: false, message: 'Verification Failed.', message_code: 'verification_failed' }),
  true,
)
const mapped = mapIdspayDataToColumns(pickIdspayDataPayload(sampleSuccess))
const extracted = extractIdspayDataForResponse(mapped)
assert.equal(Object.keys(extracted).length, 59)
assert.equal(extracted.financed, true)
assert.equal(extracted.is_commercial, false)

// 3) Insurer matching (all common Indian IDSPay strings -> settings_insurance_companies)
const companies = [
  { id: 1, display_name: 'HDFC ERGO', claim_form_pdf_path: 'company-1/hdfc.pdf' },
  { id: 2, display_name: 'ICICI Lombard', claim_form_pdf_path: 'company-2/icici.pdf' },
  { id: 10, display_name: 'Tata AIG', claim_form_pdf_path: 'company-10/tata.pdf' },
  { id: 19, display_name: 'Bajaj General', claim_form_pdf_path: 'company-19/bajaj.pdf' },
  { id: 6, display_name: 'New India', claim_form_pdf_path: 'company-6/nia.pdf' },
  { id: 23, display_name: 'ACKO', claim_form_pdf_path: 'company-23/acko.pdf' },
]
assert.equal(matchInsurerCompany('ICICI LOMBARD GENERAL INSURANCE CO LTD', companies)?.id, 2)
assert.equal(matchInsurerCompany('HDFC ERGO General Insurance Company Limited', companies)?.id, 1)
assert.equal(matchInsurerCompany('BAJAJ ALLIANZ GENERAL INSURANCE CO. LTD.', companies)?.id, 19)
assert.equal(matchInsurerCompany('THE NEW INDIA ASSURANCE CO LTD', companies)?.id, 6)
assert.equal(matchInsurerCompany('TATA AIG GENERAL INSURANCE', companies)?.id, 10)
assert.equal(matchInsurerCompany('ACKO GENERAL INSURANCE LIMITED', companies)?.id, 23)

// 4) Accident validation
assert.ok(validateAccidentData(buildEmptyAccidentData()).length >= 5)
const validAccident = buildEmptyAccidentData({
  driver_same_as_owner: true,
  driver_name: 'RAHUL SHARMA',
  dl_no: 'RJ14 20180012345',
  accident_date: '2026-12-30',
  accident_time: '10:30',
  accident_place: 'Tonk Road, Jaipur',
  cause_of_loss: 'Front vehicle braked abruptly causing front bumper collision',
  damaged_parts: ['Front Bumper', 'Bonnet / Hood'],
  odometer_km: '24500',
  customer_mobile: '9876543210',
})
assert.deepEqual(validateAccidentData(validAccident), [])

// 5) Semantic field builder & AcroForm field resolver
const fields = buildSemanticFieldValues({
  application_no: 'CI-00001',
  reg_no: 'RJ14AB1234',
  insurer_display_name: 'ICICI Lombard',
  rc_data: extracted,
  accident_data: validAccident,
})
assert.equal(fields.policy_no, '3001/123456789/00/000')
assert.equal(fields.owner_name, 'RAHUL SHARMA')
assert.equal(fields.driver_name, 'RAHUL SHARMA')
assert.equal(fields.dl_no, 'RJ14 20180012345')
assert.equal(fields.damaged_parts, 'Front Bumper, Bonnet / Hood')
assert.equal(fields.accident_place, 'Tonk Road, Jaipur')
assert.equal(fields.city, 'JAIPUR')
assert.equal(fields.pincode, '302021')

assert.equal(resolveAcroFormFieldKey('PolicyNumber'), 'policy_no')
assert.equal(resolveAcroFormFieldKey('Vehicle_Reg_No'), 'reg_no')
assert.equal(resolveAcroFormFieldKey('Chassis_No'), 'chassis_no')
assert.equal(resolveAcroFormFieldKey('EngineNumber'), 'engine_no')
assert.equal(resolveAcroFormFieldKey('Name_of_Insured'), 'insured_name')
assert.equal(resolveAcroFormFieldKey('DriverName'), 'driver_name')
assert.equal(resolveAcroFormFieldKey('DrivingLicenceNo'), 'dl_no')
assert.equal(resolveAcroFormFieldKey('DateOfAccident'), 'accident_date')
assert.equal(resolveAcroFormFieldKey('Place_of_Accident'), 'accident_place')
assert.equal(resolveAcroFormFieldKey('CauseOfLoss'), 'cause_of_loss')

// 6) TMI portal fields: checks before the PDF, and what the PDF shows
const now = new Date('2026-12-31T12:00:00+05:30')
const blank: ClaimIntimationAccidentData = {
  ...buildEmptyAccidentData(), policy_type: '', accident_city: '', accident_state: '', accident_pincode: '', loss_type: '', vehicle_parked: '', damage_sides: [], third_party: '',
  police_case: '', police_station: '', police_fir_date: '',
}
const tmi: ClaimIntimationAccidentData = {
  ...blank, ...validAccident, policy_type: 'TMI', third_party: 'no', police_case: 'no', accident_place: 'Tonk Road', accident_city: 'Jaipur',
  accident_state: 'Rajasthan', accident_pincode: '302018', loss_type: 'partial', vehicle_parked: 'no', damage_sides: ['front', 'front_left'],
}
assert.deepEqual(claimIntimationProblems(tmi, 'P1', now), [])
assert.deepEqual(tmiByHandReasons(tmi, now), [])
assert.equal(claimIntimationProblems(blank, '', now).length, 3)
assert.deepEqual(claimIntimationProblems({ ...blank, policy_type: 'Non-TMI', third_party: 'no', police_case: 'no' }, '', now), [])
for (const bad of [{ accident_time: '' }, { accident_city: ' ' }, { accident_state: '' }, { accident_pincode: '3020' }, { accident_pincode: '' }, { damage_sides: [] },
  { cause_of_loss: 'hit' }, { cause_of_loss: 'word '.repeat(60) }, { accident_date: '2027-01-02' }, { accident_place: '12' }, { third_party: '' }, { police_case: '' }]) {
  assert.equal(claimIntimationProblems({ ...tmi, ...bad }, 'P1', now).length, 1, JSON.stringify(bad))
}
assert.equal(claimIntimationProblems(tmi, ' ', now).length, 1)
assert.equal(tmiByHandReasons({ ...tmi, loss_type: 'theft', third_party: 'yes', accident_date: '2026-01-01' }, now).length, 3)
assert.equal(savedThirdParty({ third_party_injury: false }), '')
assert.equal(savedThirdParty({ third_party_injury: true }), 'yes')
assert.equal(savedThirdParty({ third_party_injury: false, third_party: 'no' }), 'no')
const tmiFields = buildSemanticFieldValues({ application_no: 'CI-2', reg_no: 'RJ14AB1234', insurer_display_name: 'HDFC ERGO', rc_data: extracted, accident_data: tmi })
assert.equal(tmiFields.accident_place, 'Tonk Road, Jaipur, Rajasthan, 302018')
assert.equal(tmiFields.damaged_parts, 'Front Bumper, Bonnet / Hood; Side: front, front left')
const policeText = (d: object) => buildSemanticFieldValues({ application_no: 'CI-2', reg_no: 'RJ14AB1234', insurer_display_name: '', rc_data: extracted, accident_data: { ...tmi, ...d } }).police_fir_no
assert.equal(policeText({ police_reported: true, police_station: 'Sanganer', police_fir_no: '123/2026', police_fir_date: '2026-12-30' }), 'Sanganer, 123/2026, dated 30/12/2026')
assert.equal(policeText({ police_reported: true, police_fir_no: 'Sanganer 123' }), 'Sanganer 123')
assert.equal(policeText({ police_reported: false, police_fir_no: '123' }), '')
assert.equal(savedPoliceCase({ police_reported: true }), 'yes')
assert.equal(savedPoliceCase({ police_reported: false }), '')
assert.equal(savedPoliceCase({ police_reported: false, police_case: 'no' }), 'no')

console.log('PASS: Claim Intimation RC Auto-Fill & PDF mapping harness (all assertions passed).')
