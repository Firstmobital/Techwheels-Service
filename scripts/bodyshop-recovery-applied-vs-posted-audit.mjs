#!/usr/bin/env node
/** Read-only: reconcile Applied Settlement KPI vs Repair Card Total Insurer Posted. */
import { existsSync, readFileSync } from 'fs'
import { resolve } from 'path'

function loadEnvLocal() {
  const p = resolve(process.cwd(), '.env.local')
  if (!existsSync(p)) return
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, '')
  }
}

loadEnvLocal()
process.env.VITE_SUPABASE_URL = process.env.VITE_SUPABASE_URL
process.env.VITE_SUPABASE_ANON_KEY =
  process.env.VITE_SUPABASE_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY

const period = {
  invoice_date_from: process.argv[2] ?? '2026-11-01',
  invoice_date_to: process.argv[3] ?? '2026-11-30',
}

const { loadBodyshopRecoveryPreviewDataset, applyRecoveryPreviewPeriod, summarizeUniqueInvoiceAr } =
  await import('../src/lib/bodyshopRecoveryPreview.ts')
const { buildRecoveryPreviewArDashboard } = await import('../src/lib/bodyshopRecoveryPreviewAr.ts')

const dataset = await loadBodyshopRecoveryPreviewDataset({ legacyRecovery: [] })
const pv = applyRecoveryPreviewPeriod(
  dataset.rows,
  period,
  dataset.legacy_recovery,
  dataset.payment_lines,
)
const population = pv.rows.filter((r) => r.in_period)
const unique = summarizeUniqueInvoiceAr(population)
const dash = buildRecoveryPreviewArDashboard({
  rows: pv.rows,
  period,
  filters: { branch: 'all', insurer: 'all', search: '', showHistorical: false },
  mailboxRows: dataset.mailbox_recon,
})

let insAppliedPrimary = 0
let custAppliedPrimary = 0
let insRecordedPrimary = 0
let custRecordedPrimary = 0
let ledgerInsGross = 0
const cards = new Set()
for (const r of population) {
  if (!r.settlement_primary || r.repair_card_id == null || cards.has(r.repair_card_id)) continue
  cards.add(r.repair_card_id)
  const fin = r.card_fin
  if (!fin) continue
  insAppliedPrimary += fin.insurance_applied
  custAppliedPrimary += fin.customer_applied
  insRecordedPrimary += fin.insurance_recorded
  custRecordedPrimary += fin.customer_recorded_net
  ledgerInsGross +=
    (Number(r.main_posted) || 0) + (Number(r.gst_posted) || 0) + (Number(r.tds_posted) || 0)
}

let dmsOnlyApplied = 0
let dmsOnlyInsApplied = 0
let dmsOnlyCustApplied = 0
const settlementCards = new Set()
const dmsSeen = new Set()
for (const r of population) {
  if (r.settlement_primary && r.repair_card_id != null) settlementCards.add(r.repair_card_id)
}
for (const r of population) {
  if (r.settlement_primary && r.repair_card_id != null) {
    if (r.dms_id != null) dmsSeen.add(r.dms_id)
    continue
  }
  if (r.row_kind !== 'dms_only' || r.scope !== 'in_coverage' || r.dms_id == null) continue
  if (dmsSeen.has(r.dms_id)) continue
  const fin = r.card_fin
  if (!fin) continue
  dmsOnlyApplied += fin.applied_settlement
  dmsOnlyInsApplied += fin.insurance_applied
  dmsOnlyCustApplied += fin.customer_applied
}

const round = (n) => Math.round(n * 100) / 100

console.log(
  JSON.stringify(
    {
      period,
      unique_ar: {
        applied_settlement: unique.applied_settlement,
        settlement_recorded_gross: unique.settlement_recorded_gross,
        insurance_excess: unique.insurance_excess,
        customer_excess: unique.customer_excess,
        invoice_count: unique.invoice_count,
      },
      repair_panel_total_insurer_posted: dash.panels.repair.total_insurer_posted,
      repair_panel_customer_received_applied: dash.panels.customer.received,
      matrix_received_insurance: dash.matrix.received.insurance,
      matrix_received_customer: dash.matrix.received.customer,
      decomposition: {
        settlement_primary_cards: cards.size,
        insurance_applied_on_those_cards: round(insAppliedPrimary),
        customer_applied_on_those_cards: round(custAppliedPrimary),
        sum_applied_on_settlement_cards: round(insAppliedPrimary + custAppliedPrimary),
        ledger_insurer_gross_posted_same_cards: round(ledgerInsGross),
        insurance_recorded_same_cards: round(insRecordedPrimary),
        customer_recorded_net_same_cards: round(custRecordedPrimary),
        dms_only_extra_applied: round(dmsOnlyApplied),
        dms_only_ins_applied: round(dmsOnlyInsApplied),
        dms_only_cust_applied: round(dmsOnlyCustApplied),
      },
      bridge_applied_vs_insurer_posted: {
        applied_settlement_kpi: unique.applied_settlement,
        minus_insurer_ledger_gross: round(unique.applied_settlement - ledgerInsGross),
        explained_as_customer_applied_plus_dms_only: round(
          custAppliedPrimary + dmsOnlyApplied + (insAppliedPrimary - ledgerInsGross),
        ),
        customer_applied_component: round(
          custAppliedPrimary + dmsOnlyCustApplied,
        ),
        insurance_applied_minus_ledger_gross: round(
          insAppliedPrimary + dmsOnlyInsApplied - ledgerInsGross,
        ),
      },
      note:
        'Applied Settlement = insurance_applied + customer_applied (capped AR). Total Insurer Posted = gross MAIN+GST+TDS ledger on settlement-primary cards only (not customer, not DMS-only, not applied cap).',
    },
    null,
    2,
  ),
)