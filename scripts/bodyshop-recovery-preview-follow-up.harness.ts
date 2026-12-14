import assert from 'node:assert/strict'
import type { BodyshopRecoveryPreviewDataset } from '../src/lib/bodyshopRecoveryPreview'
import type { InvoiceRecoveryPreviewRow } from '../src/lib/bodyshopRecoveryPreview'
import {
  advisoryReceivedTotal,
  buildRecoveryPreviewFollowUpIssueCases,
  classifyFollowUpKind,
  dmsInvoiceRowHasInsurerOnBillTo,
  eligibleInvoiceCountByRepairCard,
  followUpEligibleRow,
  followUpInvoiceIdentityKey,
  listFollowUpEligibleInvoices,
  resolveFollowUpAdvisoryAttribution,
  shortPaymentThreshold,
} from '../src/lib/bodyshopRecoveryPreviewFollowUp'
import { buildRecoveryPreviewIssuesDashboard } from '../src/lib/bodyshopRecoveryPreviewIssues'

assert.equal(dmsInvoiceRowHasInsurerOnBillTo({ invoice_account: 'HDFC ERGO C/O John' } as never), true)
assert.equal(dmsInvoiceRowHasInsurerOnBillTo({ invoice_account: '' } as never), false)

assert.equal(
  classifyFollowUpKind({
    hasValidatedPaymentAdvice: false,
    invoiceAmount: 100_000,
    advisoryReceived: 0,
    shortPaymentPct: 10,
  }),
  'follow_up_no_advisory',
)

assert.equal(
  classifyFollowUpKind({
    hasValidatedPaymentAdvice: true,
    invoiceAmount: 100_000,
    advisoryReceived: 95_000,
    shortPaymentPct: 10,
  }),
  null,
)

assert.equal(
  classifyFollowUpKind({
    hasValidatedPaymentAdvice: true,
    invoiceAmount: 100_000,
    advisoryReceived: 89_999,
    shortPaymentPct: 10,
  }),
  'follow_up_short_payment',
)

assert.equal(shortPaymentThreshold(100_000, 10), 90_000)
assert.equal(advisoryReceivedTotal({ main: 80_000, gst: 18_000, tds: -2_000 }), 96_000)

assert.equal(
  resolveFollowUpAdvisoryAttribution({
    repairCardId: 1461,
    eligibleInvoicesOnCard: 3,
    hasValidatedPaymentAdvice: true,
  }),
  'shared_advice_unresolved',
)

assert.equal(
  resolveFollowUpAdvisoryAttribution({
    repairCardId: 1685,
    eligibleInvoicesOnCard: 1,
    hasValidatedPaymentAdvice: true,
  }),
  'card_aggregate',
)

const baseRow = (patch: Partial<InvoiceRecoveryPreviewRow>): InvoiceRecoveryPreviewRow =>
  ({
    row_key: 'k1',
    in_period: true,
    dms_id: 1,
    dms_invoice_amount: 10_000,
    invoice_amount: 10_000,
    customer_type: 'Insurance',
    overall_status: 'active',
    invoice_account: 'TATA AIG C/O TEST',
    repair_card_id: 1461,
    invoice_date: '2026-12-01',
    ...patch,
  }) as InvoiceRecoveryPreviewRow

const rows1461 = [
  baseRow({ dms_id: 101, row_key: 'a', dms_invoice_number: 'INV-A', repair_card_id: 1461 }),
  baseRow({ dms_id: 102, row_key: 'b', dms_invoice_number: 'INV-B', repair_card_id: 1461 }),
  baseRow({ dms_id: 103, row_key: 'c', dms_invoice_number: 'INV-C', repair_card_id: 1461 }),
]
const eligible1461 = listFollowUpEligibleInvoices(rows1461)
assert.equal(eligible1461.length, 3)
assert.equal(eligibleInvoiceCountByRepairCard(eligible1461).get(1461), 3)

const dup = [...rows1461, baseRow({ dms_id: 101, row_key: 'dup' })]
assert.equal(listFollowUpEligibleInvoices(dup).length, 3)

function minimalDataset(mailbox: BodyshopRecoveryPreviewDataset['mailbox_recon'], mailbox_load: BodyshopRecoveryPreviewDataset['mailbox_load']): BodyshopRecoveryPreviewDataset {
  return {
    rows: [],
    reconciliation: {
      invoice_period_rows: 0,
      in_period_invoice_amount: 0,
      legacy_only_count: 0,
      settlement_coverage_from: '2026-09-11',
    },
    loaded_at: new Date().toISOString(),
    payment_lines: [],
    legacy_recovery: [],
    mailbox_recon: mailbox,
    mailbox_load,
    claim_intimation_by_card_id: {},
    auto_apply_events: [],
    managed_exceptions_open: [],
    sources: {
      dms_invoices: 0,
      billed_repair_cards: 0,
      settlements: 0,
      legacy_recovery: 0,
      payment_lines: 0,
      mailbox_recon: mailbox.length,
      auto_apply_events: 0,
      managed_exceptions_open: 0,
    },
  }
}

const failedDs = minimalDataset([], { status: 'failed', error_message: 'permission denied', row_count: 0 })
const failedBuild = buildRecoveryPreviewFollowUpIssueCases(failedDs, rows1461, 10)
assert.equal(failedBuild.cases.length, 0)
assert.equal(failedBuild.skipped_mailbox_unavailable, true)

const emptyDs = minimalDataset([], { status: 'empty', error_message: null, row_count: 0 })
const noAdvBuild = buildRecoveryPreviewFollowUpIssueCases(emptyDs, rows1461, 10)
assert.equal(noAdvBuild.cases.filter((c) => c.kinds.includes('follow_up_no_advisory')).length, 3)

const dashFailed = buildRecoveryPreviewIssuesDashboard(failedDs, { invoiceRows: rows1461, followUpShortPaymentPct: 10 })
assert.equal(dashFailed.follow_up_skipped_mailbox_unavailable, true)
assert.equal(dashFailed.kpis.find((k) => k.id === 'no_advisory')?.unique_claims, 0)

assert.equal(followUpInvoiceIdentityKey(baseRow({ dms_id: 55 })), 'dms:55')
assert.equal(followUpEligibleRow(baseRow({ dms_id: null })), false)

console.log('bodyshop-recovery-preview-follow-up.harness: ok')