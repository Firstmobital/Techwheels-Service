/**
 * Shared accounts-receivable position for bodyshop invoices (P0 authority).
 * Gross receivable uses component dues; operational net balance stays on settlement.outstanding_amount.
 */
export function roundMoney(n: number): number {
  return Math.round(n * 100) / 100
}

export function isDoLiabilityEstablished(
  doAmount: number | null | undefined,
  doStatus: string | null | undefined,
): boolean {
  if (doAmount == null || !Number.isFinite(Number(doAmount))) return false
  const amt = Number(doAmount)
  const st = String(doStatus ?? '').toLowerCase()
  /** Explicit zero DO = insurer share nil (self-pay / C/O customer), not missing DO. */
  if (amt === 0) return true
  if (st === 'received' && amt >= 0) return true
  return amt > 0
}

export type BodyshopSettlementKind = 'due' | 'refund' | 'none' | null | undefined

export type DeriveBodyshopArPositionInput = {
  invoice_amount: number | null | undefined
  do_amount: number | null | undefined
  do_status: string | null | undefined
  customer_settlement_kind?: BodyshopSettlementKind
  customer_diff_amount?: number | null
  customer_payment_status?: string | null
  main_posted?: number | null
  gst_posted?: number | null
  tds_posted?: number | null
  waiver_posted?: number | null
  customer_receipt_total?: number | null
  customer_refund_total?: number | null
  /** Operational net from recalc — not used for gross outstanding authority. */
  operational_outstanding_amount?: number | null
}

export type BodyshopArPosition = {
  invoice_amount: number
  has_do: boolean
  insurance_payable: number
  customer_payable: number
  /** Gross insurance MAIN+GST+TDS posted. */
  insurance_recorded: number
  /** Gross customer receipts − refunds (net inflow; refunds reduce net). */
  customer_recorded_net: number
  settlement_recorded_gross: number
  insurance_applied: number
  customer_applied: number
  applied_settlement: number
  approved_waiver: number
  insurance_due: number
  customer_due: number
  unallocated_due: number
  total_outstanding: number
  insurance_excess: number
  customer_excess: number
  excess_total: number
  /** DO on billing exceeds invoice — recon discrepancy only, never excess. */
  do_exceeds_invoice_discrepancy: number
  /** MAIN+GST portion of insurance_applied (cash collection recognition). */
  insurance_cash_applied: number
  /** TDS portion of insurance_applied (non-cash recognition). */
  tds_recognized: number
  identity_gap: number
  operational_net_outstanding: number | null
}

function allocateInsuranceApplied(
  main: number,
  gst: number,
  tds: number,
  waiver: number,
  insurancePayable: number,
): { insApplied: number; cashApplied: number; tdsRecognized: number } {
  let remaining = Math.max(0, insurancePayable - waiver)
  const mainApplied = Math.min(main, remaining)
  remaining = Math.max(0, remaining - mainApplied)
  const gstApplied = Math.min(gst, remaining)
  remaining = Math.max(0, remaining - gstApplied)
  const tdsRecognized = Math.min(tds, remaining)
  const cashApplied = mainApplied + gstApplied
  const insApplied = cashApplied + tdsRecognized
  return { insApplied, cashApplied, tdsRecognized }
}

/** Customer payer confirmed on settlement without insurer DO capture. */
export function isConfirmedCustomerLiabilityWithoutDo(input: {
  invoice_amount: number | null | undefined
  customer_settlement_kind?: BodyshopSettlementKind
  customer_diff_amount?: number | null
}): boolean {
  const invoice = Math.max(0, Number(input.invoice_amount) || 0)
  if (invoice <= 0) return false
  const kind = String(input.customer_settlement_kind ?? '').toLowerCase()
  if (kind !== 'due' && kind !== 'refund') return false
  const diff = input.customer_diff_amount
  if (diff != null && Number.isFinite(Number(diff)) && Math.abs(Number(diff)) > 0.005) return true
  return false
}

export function deriveBodyshopArPosition(input: DeriveBodyshopArPositionInput): BodyshopArPosition {
  const invoice = Math.max(0, Number(input.invoice_amount) || 0)
  const main = Math.max(0, Number(input.main_posted) || 0)
  const gst = Math.max(0, Number(input.gst_posted) || 0)
  const tds = Math.max(0, Number(input.tds_posted) || 0)
  const waiver = Math.max(0, Number(input.waiver_posted) || 0)
  const custReceipt = Math.max(0, Number(input.customer_receipt_total) || 0)
  const custRefund = Math.max(0, Number(input.customer_refund_total) || 0)
  const custNet = Math.max(0, custReceipt - custRefund)

  const insuranceRecorded = main + gst + tds
  const settlementRecordedGross = insuranceRecorded + custNet

  const hasDo = isDoLiabilityEstablished(input.do_amount, input.do_status)
  const confirmedCustWithoutDo = !hasDo && isConfirmedCustomerLiabilityWithoutDo(input)
  const liabilitySplitKnown = hasDo || confirmedCustWithoutDo

  const rawDo = hasDo ? Math.max(0, Number(input.do_amount) || 0) : 0
  /** Invoice caps insurer share so payer dues cannot exceed billed invoice. */
  const insurancePayable = hasDo ? Math.min(rawDo, invoice) : 0
  const doExceedsInvoiceDiscrepancy =
    hasDo && rawDo > invoice + 0.005 ? roundMoney(rawDo - invoice) : 0

  const diff = invoice - rawDo
  const kind =
    input.customer_settlement_kind ??
    (hasDo && diff < -0.005 ? 'refund' : diff > 0.005 ? 'due' : 'none')

  let customerPayable = 0
  let customerRefundObligation = 0
  if (hasDo) {
    if (diff < -0.005) {
      customerRefundObligation = 0
      customerPayable = 0
    } else if (input.customer_settlement_kind === 'none') {
      // The server says nothing is to come from the customer (FOC, or an old job from before the app, DBL-0387).
      customerPayable = 0
    } else if (kind === 'refund') {
      customerRefundObligation = Math.abs(diff)
      customerPayable = 0
    } else if (kind === 'due' || diff > 0.005) {
      customerPayable = diff
    }
  } else if (confirmedCustWithoutDo) {
    const custDiff = Math.abs(Number(input.customer_diff_amount) || 0)
    if (kind === 'refund') {
      customerRefundObligation = Math.min(invoice, custDiff || invoice)
      customerPayable = 0
    } else {
      customerPayable = Math.min(invoice, custDiff > 0.005 ? custDiff : invoice)
    }
  }

  const { insApplied, cashApplied, tdsRecognized } = allocateInsuranceApplied(
    main,
    gst,
    tds,
    waiver,
    insurancePayable,
  )

  let customerApplied = 0
  if (!liabilitySplitKnown) {
    customerApplied = Math.min(custNet, invoice)
  } else if (customerRefundObligation > 0) {
    customerApplied = Math.min(custRefund, customerRefundObligation)
  } else {
    customerApplied = Math.min(custNet, customerPayable)
  }

  const appliedSettlement = insApplied + customerApplied
  const approvedWaiver = waiver

  const insuranceDue = hasDo ? Math.max(0, insurancePayable - insuranceRecorded - waiver) : 0
  let customerDue = 0
  if (liabilitySplitKnown) {
    if (customerRefundObligation > 0) {
      customerDue = Math.max(0, customerRefundObligation - customerApplied)
    } else {
      customerDue = Math.max(0, customerPayable - customerApplied)
    }
  }

  const unallocatedDue = !liabilitySplitKnown
    ? Math.max(0, invoice - insApplied - customerApplied - waiver)
    : 0

  const totalOutstanding = insuranceDue + customerDue + unallocatedDue

  const insuranceExcess = liabilitySplitKnown
    ? Math.max(0, insuranceRecorded - insApplied)
    : Math.max(0, insuranceRecorded)

  let customerExcess = 0
  if (!liabilitySplitKnown) {
    customerExcess = Math.max(0, custNet - customerApplied)
  } else if (customerRefundObligation > 0) {
    customerExcess = Math.max(0, custRefund - customerApplied)
  } else {
    customerExcess = Math.max(0, custNet - customerApplied)
  }

  const identityGap = invoice - appliedSettlement - approvedWaiver - totalOutstanding

  const opOut = input.operational_outstanding_amount
  const operationalNet =
    opOut != null && Number.isFinite(Number(opOut)) ? roundMoney(Number(opOut)) : null

  return {
    invoice_amount: roundMoney(invoice),
    has_do: hasDo,
    insurance_payable: roundMoney(insurancePayable),
    customer_payable: roundMoney(customerPayable),
    insurance_recorded: roundMoney(insuranceRecorded),
    customer_recorded_net: roundMoney(custNet),
    settlement_recorded_gross: roundMoney(settlementRecordedGross),
    insurance_applied: roundMoney(insApplied),
    customer_applied: roundMoney(customerApplied),
    applied_settlement: roundMoney(appliedSettlement),
    approved_waiver: roundMoney(approvedWaiver),
    insurance_due: roundMoney(insuranceDue),
    customer_due: roundMoney(customerDue),
    unallocated_due: roundMoney(unallocatedDue),
    total_outstanding: roundMoney(totalOutstanding),
    insurance_excess: roundMoney(insuranceExcess),
    customer_excess: roundMoney(customerExcess),
    excess_total: roundMoney(insuranceExcess + customerExcess),
    do_exceeds_invoice_discrepancy: doExceedsInvoiceDiscrepancy,
    insurance_cash_applied: roundMoney(cashApplied),
    tds_recognized: roundMoney(tdsRecognized),
    identity_gap: roundMoney(identityGap),
    operational_net_outstanding: operationalNet,
  }
}

export function arPositionFromPreviewRollup(input: DeriveBodyshopArPositionInput): BodyshopArPosition {
  return deriveBodyshopArPosition(input)
}