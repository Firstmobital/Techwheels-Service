import type { IncomeInvoice } from '../api/additionalIncome'
import { branchLabel } from '../api/additionalIncome'
import { amountInWordsInr } from './bodyshopCustomerReceipt'

function esc(value: string | number | null | undefined): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function inr(n: number): string {
  return Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

function fmtDate(ymd: string | null | undefined): string {
  if (!ymd) return '—'
  const [y, m, d] = ymd.slice(0, 10).split('-')
  return `${d}/${m}/${y}`
}

function monthLabel(ymd: string): string {
  const d = new Date(`${ymd.slice(0, 10)}T00:00:00`)
  return d.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })
}

function lines(text: string | null | undefined): string {
  return esc(text ?? '').replace(/\n/g, '<br>')
}

export function generateAdditionalIncomeInvoiceHtml(inv: IncomeInvoice): string {
  const s = inv.seller
  const b = inv.bill_to
  const qtyText = `${Number(inv.quantity).toLocaleString('en-IN', { maximumFractionDigits: 3 })} ${esc(inv.unit_label)}`
  const basisText = inv.basis === 'percent'
    ? `${inv.rate}% of purchase value ₹${inr(inv.purchase_amount)}`
    : `${qtyText} × ₹${inv.rate} per ${inv.basis === 'per_litre' ? 'litre' : esc(inv.unit_label)}`
  const taxRows = inv.igst_amount > 0
    ? `<tr><td class="lbl">IGST @ ${inv.gst_rate}%</td><td class="amt">${inr(inv.igst_amount)}</td></tr>`
    : `<tr><td class="lbl">CGST @ ${inv.gst_rate / 2}%</td><td class="amt">${inr(inv.cgst_amount)}</td></tr>
       <tr><td class="lbl">SGST @ ${inv.gst_rate / 2}%</td><td class="amt">${inr(inv.sgst_amount)}</td></tr>`
  const cancelled = inv.status === 'cancelled'

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${esc(inv.invoice_no)} · ${esc(inv.company_name)}</title>
  <style>
    @page { size: A4; margin: 14mm; }
    * { box-sizing: border-box; }
    body { font-family: Arial, Helvetica, sans-serif; color: #111; font-size: 12.5px; margin: 0; background: #f3f4f6; }
    .actions { text-align: center; padding: 12px; }
    .actions button { padding: 8px 18px; font-size: 14px; cursor: pointer; }
    .sheet { background: #fff; width: 182mm; margin: 0 auto 24px; padding: 10mm; border: 1px solid #d1d5db; position: relative; }
    h1 { font-size: 18px; text-align: center; margin: 0 0 10px; letter-spacing: .06em; }
    .row { display: flex; gap: 12px; }
    .box { border: 1px solid #333; padding: 8px 10px; flex: 1; }
    .box h3 { margin: 0 0 4px; font-size: 11px; text-transform: uppercase; color: #555; letter-spacing: .04em; }
    .name { font-weight: 700; font-size: 14px; }
    .meta { margin-top: 3px; line-height: 1.45; }
    table { width: 100%; border-collapse: collapse; margin-top: 12px; }
    th, td { border: 1px solid #333; padding: 6px 8px; vertical-align: top; }
    th { background: #f3f4f6; font-size: 11.5px; text-align: left; }
    .amt { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
    .tot td { font-weight: 700; }
    td.lbl { text-align: right; }
    .words { margin-top: 8px; }
    .foot { display: flex; justify-content: space-between; margin-top: 28px; gap: 16px; }
    .sign { text-align: right; min-width: 220px; }
    .sign .line { margin-top: 46px; border-top: 1px solid #333; padding-top: 4px; }
    .small { font-size: 11px; color: #444; }
    .void { position: absolute; top: 40%; left: 0; right: 0; text-align: center; font-size: 72px; color: rgba(220,38,38,.18); transform: rotate(-18deg); font-weight: 800; pointer-events: none; }
    @media print { body { background: #fff; } .actions { display: none; } .sheet { border: 0; margin: 0; width: auto; padding: 0; } }
  </style>
</head>
<body>
  <div class="actions"><button type="button" onclick="window.print()">Print / Save PDF</button></div>
  <div class="sheet">
    ${cancelled ? '<div class="void">CANCELLED</div>' : ''}
    <h1>TAX INVOICE</h1>
    <div class="row">
      <div class="box">
        <h3>From</h3>
        <div class="name">${esc(s.legal_name)}</div>
        <div class="meta">${lines(s.address)}${s.state ? `<br>State: ${esc(s.state)}` : ''}
          ${s.gstin ? `<br><strong>GSTIN:</strong> ${esc(s.gstin)}` : ''}
          ${s.pan ? `<br><strong>PAN:</strong> ${esc(s.pan)}` : ''}</div>
      </div>
      <div class="box" style="flex:.8">
        <h3>Invoice</h3>
        <div class="meta"><strong>Invoice No:</strong> ${esc(inv.invoice_no)}<br>
          <strong>Invoice Date:</strong> ${fmtDate(inv.invoice_date)}<br>
          <strong>Period:</strong> ${esc(monthLabel(inv.period_month))}<br>
          <strong>Branch:</strong> ${esc(branchLabel(inv.branch_scope))}</div>
      </div>
    </div>
    <div class="row" style="margin-top:10px">
      <div class="box">
        <h3>Bill to</h3>
        <div class="name">${esc(b.name)}</div>
        <div class="meta">${lines(b.address)}${b.state ? `<br>State: ${esc(b.state)}` : ''}
          ${b.gstin ? `<br><strong>GSTIN:</strong> ${esc(b.gstin)}` : ''}</div>
      </div>
    </div>

    <table>
      <thead>
        <tr><th style="width:36px">#</th><th>Description</th><th style="width:90px">SAC</th><th style="width:130px" class="amt">Amount (₹)</th></tr>
      </thead>
      <tbody>
        <tr>
          <td>1</td>
          <td><strong>${esc(inv.description || `Incentive on ${inv.company_name} purchases`)}</strong>
            <div class="small" style="margin-top:4px">Basis: ${basisText}</div>
            ${inv.basis !== 'percent' && inv.purchase_amount > 0 ? `<div class="small">Purchase value: ₹${inr(inv.purchase_amount)}</div>` : ''}
            ${inv.notes ? `<div class="small" style="margin-top:4px">${lines(inv.notes)}</div>` : ''}
          </td>
          <td>${esc(s.sac_code || '')}</td>
          <td class="amt">${inr(inv.taxable_amount)}</td>
        </tr>
        <tr><td colspan="3" class="amt">Taxable value</td><td class="amt">${inr(inv.taxable_amount)}</td></tr>
      </tbody>
    </table>
    <table style="margin-top:-1px">
      <tbody>
        ${taxRows}
        <tr class="tot"><td class="lbl">Invoice total</td><td class="amt" style="width:130px">${inr(inv.total_amount)}</td></tr>
      </tbody>
    </table>
    <div class="words"><strong>Amount in words:</strong> ${esc(amountInWordsInr(inv.total_amount))}</div>

    <div class="foot">
      <div class="small">${s.bank_details ? `<strong>Bank details</strong><br>${lines(s.bank_details)}` : ''}</div>
      <div class="sign">For ${esc(s.legal_name)}<div class="line">Authorised Signatory</div></div>
    </div>
  </div>
</body>
</html>`
}

export function openAdditionalIncomeInvoicePrint(inv: IncomeInvoice): void {
  const blob = new Blob([generateAdditionalIncomeInvoiceHtml(inv)], { type: 'text/html;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const win = window.open(url, '_blank')
  if (!win) {
    URL.revokeObjectURL(url)
    throw new Error('Allow pop-ups to open the invoice')
  }
  win.focus()
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
}
