import assert from 'node:assert/strict'
import { deriveBodyshopArPosition } from '../src/lib/bodyshopArPosition.ts'

function approx(a: number, b: number, tol = 0.01) {
  assert.ok(Math.abs(a - b) <= tol, `${a} vs ${b}`)
}

// Approved examples
const ex1 = deriveBodyshopArPosition({
  invoice_amount: 10000,
  do_amount: 7000,
  do_status: 'received',
  customer_receipt_total: 5000,
})
approx(ex1.applied_settlement, 3000)
approx(ex1.total_outstanding, 7000)
approx(ex1.insurance_due, 7000)
approx(ex1.customer_excess, 2000)
approx(ex1.identity_gap, 0)

const ex2 = deriveBodyshopArPosition({
  invoice_amount: 10000,
  do_amount: 7000,
  do_status: 'received',
  main_posted: 8000,
  customer_receipt_total: 4000,
})
approx(ex2.applied_settlement, 10000)
approx(ex2.total_outstanding, 0)
approx(ex2.insurance_excess, 1000)
approx(ex2.customer_excess, 1000)
approx(ex2.settlement_recorded_gross, 12000)
approx(ex2.settlement_recorded_gross - ex2.applied_settlement, 2000)
approx(ex2.identity_gap, 0)

// No-DO
const noDo = deriveBodyshopArPosition({ invoice_amount: 10000, do_amount: null, do_status: null })
approx(noDo.unallocated_due, 10000)
approx(noDo.total_outstanding, 10000)
approx(noDo.identity_gap, 0)

// Waiver
const wav = deriveBodyshopArPosition({
  invoice_amount: 10000,
  do_amount: 7000,
  do_status: 'received',
  main_posted: 3500,
  waiver_posted: 500,
  customer_settlement_kind: 'due',
})
approx(wav.applied_settlement, 3500)
approx(wav.approved_waiver, 500)
approx(wav.insurance_due, 3000)
approx(wav.customer_due, 3000)
approx(wav.total_outstanding, 6000)
approx(wav.identity_gap, 0)

// DO exceeds invoice — customer refund obligation suppressed; insurer share capped at invoice.
const doAboveInvoice = deriveBodyshopArPosition({
  invoice_amount: 8000,
  do_amount: 10000,
  do_status: 'received',
  customer_settlement_kind: 'refund',
  customer_refund_total: 1500,
})
approx(doAboveInvoice.insurance_payable, 8000)
approx(doAboveInvoice.customer_due, 0)
approx(doAboveInvoice.insurance_due, 8000)
approx(doAboveInvoice.insurance_excess, 0)
approx(doAboveInvoice.do_exceeds_invoice_discrepancy, 2000)
approx(doAboveInvoice.identity_gap, 0)

// Self-pay: explicit DO 0 → customer due, not unallocated.
const selfPay = deriveBodyshopArPosition({
  invoice_amount: 15000,
  do_amount: 0,
  do_status: 'pending',
  customer_settlement_kind: 'due',
  customer_diff_amount: 15000,
  customer_receipt_total: 5000,
})
approx(selfPay.unallocated_due, 0)
approx(selfPay.customer_due, 10000)
approx(selfPay.identity_gap, 0)

// Confirmed customer liability without DO capture.
const selfPayNoDo = deriveBodyshopArPosition({
  invoice_amount: 12000,
  do_amount: null,
  do_status: null,
  customer_settlement_kind: 'due',
  customer_diff_amount: 12000,
})
approx(selfPayNoDo.customer_due, 12000)
approx(selfPayNoDo.unallocated_due, 0)

// Recorded − applied = excess (no waiver).
approx(ex2.settlement_recorded_gross - ex2.applied_settlement, ex2.excess_total)

// Customer refund obligation when DO is within invoice.
const refund = deriveBodyshopArPosition({
  invoice_amount: 10000,
  do_amount: 9000,
  do_status: 'received',
  customer_settlement_kind: 'refund',
  customer_refund_total: 500,
})
approx(refund.customer_applied, 500)
approx(refund.customer_due, 500)

// TDS non-cash within applied
const tds = deriveBodyshopArPosition({
  invoice_amount: 10000,
  do_amount: 7000,
  do_status: 'received',
  main_posted: 6500,
  tds_posted: 500,
})
approx(tds.insurance_applied, 7000)
approx(tds.tds_recognized, 500)
approx(tds.insurance_cash_applied, 6500)

// Customer share settled per server (old job, FOC): the bill above the DO is no customer due.
const settled = deriveBodyshopArPosition({
  invoice_amount: 10000,
  do_amount: 7000,
  do_status: 'received',
  customer_settlement_kind: 'none',
  customer_diff_amount: 0,
})
approx(settled.customer_due, 0)
approx(settled.insurance_due, 7000)
approx(settled.total_outstanding, 7000)

console.log('bodyshop-ar-position.harness: ok')