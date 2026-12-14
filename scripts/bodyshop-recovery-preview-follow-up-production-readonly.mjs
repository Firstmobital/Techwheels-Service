#!/usr/bin/env node
/**
 * Read-only Follow-Up population audit (Recovery Preview Issues tab).
 * Run: node scripts/bodyshop-recovery-preview-follow-up-production-readonly.mjs
 */
import { readFileSync, existsSync, writeFileSync } from 'fs'
import { resolve } from 'path'

function loadEnvLocal() {
  const p = resolve(process.cwd(), '.env.local')
  if (!existsSync(p)) return false
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, '')
  }
  return true
}

function currentMonthRange() {
  const ist = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
  const y = ist.slice(0, 4)
  const m = ist.slice(5, 7)
  const lastDay = new Date(Number(y), Number(m), 0).getDate()
  return { from: `${y}-${m}-01`, to: `${y}-${m}-${String(lastDay).padStart(2, '0')}` }
}

if (!loadEnvLocal()) {
  console.error('Need .env.local')
  process.exit(2)
}

const url = process.env.VITE_SUPABASE_URL
const key = process.env.VITE_SUPABASE_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY
if (!url || !key) {
  console.error('Need VITE_SUPABASE_URL + service key')
  process.exit(2)
}
process.env.VITE_SUPABASE_URL = url
process.env.VITE_SUPABASE_ANON_KEY = key

const range = currentMonthRange()
const { loadBodyshopRecoveryPreviewDataset, applyRecoveryPreviewPeriod, authoritativeInvoiceAmountOnRow } =
  await import('../src/lib/bodyshopRecoveryPreview.ts')
const { buildRecoveryPreviewIssuesDashboard } = await import('../src/lib/bodyshopRecoveryPreviewIssues.ts')
const {
  buildRecoveryPreviewFollowUpIssueCases,
  dmsInvoiceRowHasInsurerOnBillTo,
  advisoryReceivedTotal,
  shortPaymentThreshold,
  classifyFollowUpKind,
} = await import('../src/lib/bodyshopRecoveryPreviewFollowUp.ts')
const { aggregateMailboxByCard } = await import('../src/lib/bodyshopRecoveryPreviewAr.ts')
const { gapByRepairCard } = await import('../src/lib/bodyshopRecoveryPreviewAdvisory.ts')

const dataset = await loadBodyshopRecoveryPreviewDataset({ legacyRecovery: [] })
const period = { invoice_date_from: range.from, invoice_date_to: range.to }
const periodView = applyRecoveryPreviewPeriod(
  dataset.rows,
  period,
  dataset.legacy_recovery,
  dataset.payment_lines,
)

const eligibleRows = []
const seenCards = new Map()
for (const row of periodView.rows) {
  if (!row.in_period) continue
  if (row.dms_id == null || (Number(row.dms_invoice_amount) || 0) <= 0.01) continue
  if (String(row.overall_status ?? '').toLowerCase() === 'cancelled') continue
  const ct = String(row.customer_type ?? '').trim().toLowerCase()
  if (ct === 'cash' || ct === 'foc') continue
  if (!dmsInvoiceRowHasInsurerOnBillTo(row)) continue
  eligibleRows.push(row)
  if (row.repair_card_id != null) {
    const id = row.repair_card_id
    const prev = seenCards.get(id) ?? []
    prev.push({
      row_key: row.row_key,
      invoice: row.dms_invoice_number ?? row.invoice_number,
      settlement_primary: row.settlement_primary,
      amt: authoritativeInvoiceAmountOnRow(row),
    })
    seenCards.set(id, prev)
  }
}

const multiInvoiceCards = [...seenCards.entries()].filter(([, v]) => v.length > 1)

function sumInvoiceFromCases(arr) {
  return arr.reduce((n, c) => {
    const invM = /invoice ₹([\d,]+)/.exec(c.blocking_reason)
    const m2 = /DMS invoice ([\d,]+)/.exec(c.blocking_reason)
    const raw = invM?.[1] ?? m2?.[1]
    return raw ? n + Number(raw.replace(/,/g, '')) : n
  }, 0)
}

function summarizeAtPct(pct) {
  const built = buildRecoveryPreviewFollowUpIssueCases(dataset, periodView.rows, pct)
  const cases = built.cases
  const noAdv = cases.filter((c) => c.kinds.includes('follow_up_no_advisory'))
  const short = cases.filter((c) => c.kinds.includes('follow_up_short_payment'))
  let aggShortfall = 0
  for (const c of short) {
    const invM = /invoice ₹([\d,]+)/.exec(c.blocking_reason)
    const advM = /Advisory received ₹([\d,]+)/.exec(c.blocking_reason)
    const inv = invM ? Number(invM[1].replace(/,/g, '')) : 0
    const adv = advM
      ? Number(advM[1].replace(/,/g, ''))
      : advisoryReceivedTotal({ main: c.advised_main, gst: c.advised_gst, tds: c.advised_tds })
    aggShortfall += Math.max(0, inv - adv)
  }
  const keys = new Set(cases.map((c) => c.issue_row_key))
  return {
    pct,
    total_cases: cases.length,
    no_advisory: { count: noAdv.length, invoice_value: Math.round(sumInvoiceFromCases(noAdv) * 100) / 100 },
    short_payment: {
      count: short.length,
      aggregate_shortfall_vs_invoice: Math.round(aggShortfall * 100) / 100,
    },
    unique_repair_cards: new Set(cases.map((c) => c.repair_card_id).filter(Boolean)).size,
    unique_invoices: new Set(cases.map((c) => c.invoice_number).filter(Boolean)).size,
    duplicate_issue_keys: cases.length - keys.size,
  }
}

const toleranceGrid = [0, 5, 10, 15, 20, 50].map(summarizeAtPct)
if (dataset.mailbox_load?.status === 'failed') {
  console.error(
    JSON.stringify({
      error: 'mailbox_load_failed',
      message: dataset.mailbox_load.error_message,
      hint: 'Use admin browser session or psql authority — do not trust Follow-Up KPIs',
    }),
  )
  process.exit(1)
}

const cases10 = buildRecoveryPreviewFollowUpIssueCases(dataset, periodView.rows, 10)
const dash10 = buildRecoveryPreviewIssuesDashboard(dataset, {
  invoiceRows: periodView.rows,
  followUpShortPaymentPct: 10,
})
const kpiNo = dash10.kpis.find((k) => k.id === 'no_advisory')
const kpiShort = dash10.kpis.find((k) => k.id === 'short_payment')

const gaps = gapByRepairCard(dataset.mailbox_recon)
const samples = {
  boundary_tolerance: [],
  excluded_no_advisory: [],
  multi_invoice_card: [],
  multi_gap_row_cards: [],
  liability_compare: [],
}

for (const c of cases10.cases) {
  const id = c.repair_card_id
  const gap = id != null ? gaps.get(id) : undefined
  if (gap?.excluded_advice_mail_present && c.kinds.includes('follow_up_no_advisory')) {
    samples.excluded_no_advisory.push({
      repair_card_id: id,
      invoice: c.invoice_number,
      insurer: c.insurer,
      match_key: c.match_key,
      subject: gap.excluded_advice_email_subject,
    })
  }
  if (id != null && gap) {
    const liab = Number(gap.effective_liability_inr ?? NaN)
    if (Number.isFinite(liab) && liab > 0) {
      const row =
        periodView.rows.find((r) => r.repair_card_id === id && r.settlement_primary) ??
        periodView.rows.find((r) => r.repair_card_id === id)
      const inv = row ? authoritativeInvoiceAmountOnRow(row) : null
      const adv = advisoryReceivedTotal({ main: c.advised_main, gst: c.advised_gst, tds: c.advised_tds })
      samples.liability_compare.push({
        repair_card_id: id,
        invoice: c.invoice_number,
        kind: c.kinds[0],
        dms_invoice_amt: inv,
        mailbox_liability_inr: liab,
        advisory_mgt_total: adv,
        insurance_payable: row?.card_fin?.insurance_payable ?? null,
        insurance_due: row?.card_fin?.insurance_due ?? null,
      })
    }
  }
}

for (const row of periodView.rows) {
  if (!row.in_period || row.repair_card_id == null || row.dms_id == null) continue
  if (!dmsInvoiceRowHasInsurerOnBillTo(row)) continue
  const id = row.repair_card_id
  const posted = { main: Number(row.main_posted) || 0, gst: Number(row.gst_posted) || 0, tds: Number(row.tds_posted) || 0 }
  const mailboxForCards = dataset.mailbox_recon.filter((m) => m.repair_card_id === id)
  const mailByCard = aggregateMailboxByCard(mailboxForCards, new Map([[id, posted]]))
  const email = mailByCard.get(id)
  if (!email?.has_validated_payment_advice) continue
  const inv = authoritativeInvoiceAmountOnRow(row)
  const adv = advisoryReceivedTotal({ main: email.main_advised, gst: email.gst_advised, tds: email.tds_advised })
  const floor = shortPaymentThreshold(inv, 10)
  if (Math.abs(adv - floor) <= 0.02) {
    samples.boundary_tolerance.push({
      repair_card_id: id,
      invoice: row.dms_invoice_number ?? row.invoice_number,
      inv,
      adv,
      floor,
      classified: classifyFollowUpKind({
        hasValidatedPaymentAdvice: true,
        invoiceAmount: inv,
        advisoryReceived: adv,
        shortPaymentPct: 10,
      }),
    })
  }
}

samples.multi_invoice_card = multiInvoiceCards.slice(0, 12).map(([cardId, rows]) => ({
  cardId,
  rows,
  follow_up_case: cases10.cases.find((c) => c.repair_card_id === cardId) ?? null,
}))

const cardGapCounts = new Map()
for (const m of dataset.mailbox_recon) {
  if (m.repair_card_id == null) continue
  cardGapCounts.set(m.repair_card_id, (cardGapCounts.get(m.repair_card_id) ?? 0) + 1)
}
samples.multi_gap_row_cards = [...cardGapCounts.entries()]
  .filter(([, n]) => n > 1)
  .slice(0, 10)
  .map(([cardId, n]) => ({
    cardId,
    gap_rows: n,
    follow_up: cases10.cases.find((c) => c.repair_card_id === cardId) ?? null,
  }))

const eligibleInvValue = eligibleRows.reduce((s, r) => s + authoritativeInvoiceAmountOnRow(r), 0)

const out = {
  audited_at: new Date().toISOString(),
  period_ui_default_current_month: period,
  dataset_loaded_at: dataset.loaded_at,
  mailbox_rows: dataset.mailbox_recon.length,
  eligible_insurer_billed_dms_in_period: {
    row_count: eligibleRows.length,
    aggregate_invoice_value: Math.round(eligibleInvValue * 100) / 100,
    unique_repair_cards: new Set(eligibleRows.map((r) => r.repair_card_id).filter(Boolean)).size,
    unique_dms_invoices: new Set(eligibleRows.map((r) => r.dms_invoice_number ?? r.invoice_number).filter(Boolean))
      .size,
    cards_with_multiple_eligible_rows: multiInvoiceCards.length,
  },
  mailbox_load: dataset.mailbox_load,
  follow_up_cases_at_10pct: cases10.cases.length,
  follow_up_no_advisory_cases: cases10.cases.filter((c) => c.kinds.includes('follow_up_no_advisory')).length,
  follow_up_short_payment_cases: cases10.cases.filter((c) => c.kinds.includes('follow_up_short_payment')).length,
  follow_up_shared_advisory_cases: cases10.cases.filter((c) => c.kinds.includes('follow_up_shared_advisory')).length,
  tolerance_grid: toleranceGrid,
  kpi_dashboard_at_10pct: {
    no_advisory: kpiNo,
    short_payment: kpiShort,
  },
  kpi_vs_builder_at_10pct: {
    builder_no: cases10.cases.filter((c) => c.kinds.includes('follow_up_no_advisory')).length,
    builder_short: cases10.cases.filter((c) => c.kinds.includes('follow_up_short_payment')).length,
    note: 'KPI unique_claims uses match_key ?? card id; follow-up cases often have null match_key → card-level uniqueness',
  },
  samples: {
    boundary_tolerance: samples.boundary_tolerance.slice(0, 8),
    excluded_no_advisory: samples.excluded_no_advisory.slice(0, 10),
    multi_invoice_card: samples.multi_invoice_card,
    multi_gap_row_cards: samples.multi_gap_row_cards,
    liability_compare: samples.liability_compare.slice(0, 15),
  },
}

const outPath = resolve(
  process.cwd(),
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-RECOVERY-PREVIEW-FOLLOW-UP_AUDIT_2026-12-14.json',
)
writeFileSync(outPath, JSON.stringify(out, null, 2))
console.log(JSON.stringify(out, null, 2))