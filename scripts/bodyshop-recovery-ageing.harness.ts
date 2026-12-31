import {
  aggregateRecoveryAgeingByCustomer,
  aggregateRecoveryAgeingByInsurer,
  ageingDaysFromInvoice,
  bodyshopCustomerGroupKey,
  bucketForAgeingDays,
  buildRecoveryAgeingCaseRows,
  emptyBucketAmounts,
  filterRecoveryAgeingCases,
  recoveryAgeingCasesForDrill,
  sumBucketAmounts,
  todayIstYmd,
  type RecoveryAgeingEnrichment,
} from '../src/lib/bodyshopRecoveryAgeing.ts'
import type { DoRecoveryRow } from '../src/lib/api/bodyshopRecovery.ts'

const asOn = todayIstYmd()
const fixedAsOn = '2026-12-25'

assert(bucketForAgeingDays(0) === 'd0_30')
assert(bucketForAgeingDays(31) === 'd31_60')
assert(bucketForAgeingDays(91) === 'd91_120')
assert(bucketForAgeingDays(181) === 'd180_plus')
assert(bucketForAgeingDays(null) === 'no_date')
assert(ageingDaysFromInvoice('2026-12-01', fixedAsOn) === 24)

const k1 = bodyshopCustomerGroupKey({ reception_entry_id: 42, customer_phone: '9999999999' })
assert(k1 === 'reception:42')
const k2 = bodyshopCustomerGroupKey({ customer_phone: '+91 98765 43210' })
assert(k2 === 'mobile:9876543210')

const row: DoRecoveryRow = {
  repair_card_id: 1,
  job_card_no: 'JC001',
  reg_number: 'RJ01AB1234',
  customer_name: 'Test',
  branch: 'Ajmer Road',
  sa_name: null,
  insurance_company: 'ICICI',
  overall_status: 'active',
  current_stage: 18,
  invoice_number: 'INV1',
  invoice_date: '2026-11-01',
  invoice_amount: 100000,
  invoice_account: 'ICICI',
  do_amount: 80000,
  do_released_amount: 50000,
  insurance_due_amount: 30000,
  customer_remaining_amount: 5000,
  customer_posted_amount: 15000,
  do_payment_status: 'partial',
  needs_accounts_review: false,
}

const enrichment: RecoveryAgeingEnrichment = {
  settlements: new Map([
    [
      1,
      {
        repair_card_id: 1,
        do_status: 'received',
        customer_settlement_kind: 'due',
        customer_diff_amount: 20000,
        customer_payment_status: 'partial',
        customer_discount_amount: 0,
        customer_remaining_amount: 5000,
        insurance_due_amount: 30000,
        invoice_amount: 100000,
        billed_amount: 100000,
        do_amount: 80000,
        outstanding_amount: 35000,
      },
    ],
  ]),
  cards: new Map([
    [
      1,
      {
        repair_card_id: 1,
        customer_phone: '9876543210',
        reception_entry_id: 99,
        insurance_policy_no: 'POL-99',
        claim_intimation_no: 'CLM-42',
      },
    ],
  ]),
  linesByCard: new Map(),
  historicalLimited: false,
}

const built = buildRecoveryAgeingCaseRows([row], enrichment, new Map(), asOn)
assert(built.cases.length === 1)
assert(built.cases[0]!.insurance_outstanding === 30000)
assert(built.cases[0]!.customer_outstanding === 5000)
assert(built.cases[0]!.insurance_policy_no === 'POL-99')
assert(built.cases[0]!.claim_intimation_no === 'CLM-42')

const custCases = filterRecoveryAgeingCases(built.cases, 'customer', {
  branch: 'all',
  asOnDate: asOn,
  insurer: 'all',
  search: '',
  bucket: 'all',
}, new Map())
const custAgg = aggregateRecoveryAgeingByCustomer(custCases)
assert(custAgg.length === 1)
assert(custAgg[0]!.buckets.total === 5000)

const insCases = filterRecoveryAgeingCases(built.cases, 'insurance', {
  branch: 'all',
  asOnDate: asOn,
  insurer: 'all',
  search: '',
  bucket: 'all',
}, new Map())
const insAgg = aggregateRecoveryAgeingByInsurer(insCases)
assert(insAgg[0]!.buckets.total === 30000)

const drill = recoveryAgeingCasesForDrill(custCases, 'customer', custAgg[0]!.key, 'total')
assert(drill.length === 1)
const drillSum = drill.reduce((s, c) => s + c.customer_outstanding, 0)
assert(drillSum === custAgg[0]!.buckets.total)

const buckets = sumBucketAmounts(custAgg)
assert(buckets.total === 5000)
assert(Object.keys(emptyBucketAmounts()).length === 8)

console.log('bodyshop-recovery-ageing.harness: OK')

function assert(cond: boolean, msg = 'assertion failed') {
  if (!cond) {
    console.error(msg)
    process.exit(1)
  }
}