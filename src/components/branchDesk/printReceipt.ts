import type { AccountsMechanicalCase } from '../../lib/api/accounts'
import { openMechanicalCustomerReceiptPrint } from '../../lib/accounts/mechanicalCustomerReceiptPrint'
import { MODE_LABEL, type DeskBill, type DeskReceipt } from '../../lib/api/branchDesk'
import { fmtDay } from './format'

/** Same printed receipt as the Sitapura desk. Without a bill it is the receipt of one payment. */
export function printDeskReceipt(bill: DeskBill | null, receipts: DeskReceipt[]) {
  const first = receipts[0]
  if (!first) return
  const last = receipts.reduce((a, b) => (b.received_date > a.received_date ? b : a), first)
  openMechanicalCustomerReceiptPrint({
    // The print reads only the vehicle, invoice and job card.
    caseRow: {
      reg_number: bill?.reg_number ?? first.reg_number,
      invoice_number: bill?.invoice_number ?? 'Bill awaited',
      jc_number: bill?.job_card_number ?? first.job_card_number ?? '—',
      model: null,
    } as unknown as AccountsMechanicalCase,
    partyName: bill?.customer_name ?? first.customer_name ?? '—',
    lines: [],
    receiptNumber: last.voucher_no,
    receiptDateYmd: last.received_date,
    totalReceived: receipts.reduce((s, r) => s + Number(r.amount), 0),
    breakup: receipts.map((r) => ({
      line: {} as never,
      dateLabel: fmtDay(r.received_date),
      modeLabel: MODE_LABEL[r.payment_mode],
      referenceCell: r.reference || '—',
      voucherRef: r.voucher_no,
      amount: Number(r.amount),
    })),
    partyGstin: null,
    addressLines: ['Techwheels — Tata Motors Authorised Service Centre', 'Ajmer Road, Jaipur, Rajasthan'],
  })
}
