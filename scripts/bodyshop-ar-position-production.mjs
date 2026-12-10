#!/usr/bin/env node
/**
 * Production AR identity verification (read-only). Mirrors deriveBodyshopArPosition rules in SQL.
 */
import { spawnSync } from 'child_process'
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
const url = process.env.VITE_SUPABASE_URL
const key = process.env.VITE_SUPABASE_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY
if (!url || !key) {
  console.error('Need VITE_SUPABASE_URL + service key')
  process.exit(1)
}
if (!process.env.SUPABASE_DB_HOST || !process.env.SUPABASE_DB_PASSWORD) {
  console.error('Need SUPABASE_DB_HOST + SUPABASE_DB_PASSWORD')
  process.exit(1)
}

process.env.VITE_SUPABASE_URL = url
process.env.VITE_SUPABASE_ANON_KEY = key

function fetchLegacyRecoveryRows() {
  const sql = `
    SELECT COALESCE(json_agg(to_jsonb(x)), '[]'::json)
    FROM (
      SELECT s.repair_card_id, s.job_card_no, c.reg_number, c.customer_name, c.branch, c.sa_name,
        c.insurance_company, c.overall_status, c.current_stage, s.invoice_number, s.invoice_date,
        s.invoice_amount, s.invoice_account, s.do_amount, s.do_released_amount, s.insurance_due_amount,
        s.do_payment_status, s.needs_accounts_review, s.do_recovery_remark
      FROM public.bodyshop_settlements s
      JOIN public.bodyshop_repair_cards c ON c.id = s.repair_card_id
      WHERE s.do_amount IS NOT NULL AND COALESCE(c.overall_status, 'active') <> 'cancelled'
    ) x;`
  const res = spawnSync(
    'psql',
    [
      '-h',
      process.env.SUPABASE_DB_HOST,
      '-U',
      process.env.SUPABASE_DB_USER,
      '-d',
      process.env.SUPABASE_DB_NAME,
      '-t',
      '-A',
      '-c',
      sql,
    ],
    { encoding: 'utf8', env: { ...process.env, PGPASSWORD: process.env.SUPABASE_DB_PASSWORD } },
  )
  if (res.status !== 0) {
    console.error(res.stderr || res.stdout)
    process.exit(1)
  }
  return JSON.parse(String(res.stdout ?? '').trim() || '[]')
}

const legacyRecovery = fetchLegacyRecoveryRows()
const { loadBodyshopRecoveryPreviewDataset, applyRecoveryPreviewPeriod, summarizeUniqueInvoiceAr } =
  await import('../src/lib/bodyshopRecoveryPreview.ts')

const period = { invoice_date_from: '2026-12-01', invoice_date_to: '2026-12-10' }
const dataset = await loadBodyshopRecoveryPreviewDataset({ legacyRecovery })
const pv = applyRecoveryPreviewPeriod(dataset.rows, period, dataset.legacy_recovery, dataset.payment_lines)
const unique = summarizeUniqueInvoiceAr(pv.rows.filter((r) => r.in_period))

const coverageFrom = '2026-09-11'
const coverageTo = '2026-12-10'
const pvAll = applyRecoveryPreviewPeriod(
  dataset.rows,
  { invoice_date_from: coverageFrom, invoice_date_to: coverageTo },
  dataset.legacy_recovery,
  dataset.payment_lines,
)
const uniqueCoverage = summarizeUniqueInvoiceAr(pvAll.rows.filter((r) => r.in_period))

function settlementLag(uniqueAr) {
  const recordedMinusApplied = round2(
    uniqueAr.settlement_recorded_gross - uniqueAr.applied_settlement,
  )
  const excess = round2(uniqueAr.insurance_excess + uniqueAr.customer_excess)
  return { recorded_minus_applied: recordedMinusApplied, excess_total: excess, gap: round2(recordedMinusApplied - excess) }
}

function round2(n) {
  return Math.round(n * 100) / 100
}

function perInvoiceChecks(rows) {
  const settlementCards = new Set()
  const dmsIds = new Set()
  let rowGaps = 0
  let excessGaps = 0
  let doDiscrepancyRows = 0
  for (const r of rows) {
    if (!r.in_period) continue
    if (r.settlement_primary && r.repair_card_id != null) {
      if (settlementCards.has(r.repair_card_id)) continue
      settlementCards.add(r.repair_card_id)
      if (r.dms_id != null) dmsIds.add(r.dms_id)
      const fin = r.card_fin
      if (!fin) continue
      if (Math.abs(fin.identity_gap) > 0.02) rowGaps += 1
      const lag = fin.settlement_recorded_gross - fin.applied_settlement
      const ex = fin.insurance_excess + fin.customer_excess
      if (Math.abs(lag - ex) > 0.02) excessGaps += 1
      if (fin.do_exceeds_invoice_discrepancy > 0) doDiscrepancyRows += 1
      continue
    }
    if (r.row_kind === 'dms_only' && r.scope === 'in_coverage' && r.dms_id != null) {
      if (dmsIds.has(r.dms_id)) continue
      dmsIds.add(r.dms_id)
      const fin = r.card_fin
      if (!fin) continue
      if (Math.abs(fin.identity_gap) > 0.02) rowGaps += 1
    }
  }
  return { rowGaps, excessGaps, doDiscrepancyRows }
}

const decLag = settlementLag(unique)
const covLag = settlementLag(uniqueCoverage)
const decPer = perInvoiceChecks(pv.rows)
const covPer = perInvoiceChecks(pvAll.rows)

console.log(
  JSON.stringify(
    {
      loaded_at: dataset.loaded_at,
      dec_mtd: { period, unique, settlement_lag: decLag, per_invoice: decPer },
      coverage: {
        from: coverageFrom,
        to: coverageTo,
        unique: uniqueCoverage,
        settlement_lag: covLag,
        per_invoice: covPer,
      },
      reconciliation: pv.reconciliation,
    },
    null,
    2,
  ),
)

if (unique.identity_gap_rows > 0 || Math.abs(unique.identity_gap_sum) > 0.05) {
  console.error('FAIL: Dec MTD identity gap', unique.identity_gap_rows, unique.identity_gap_sum)
  process.exit(1)
}
if (Math.abs(decLag.gap) > 0.05 || Math.abs(covLag.gap) > 0.05) {
  console.error('FAIL: settlement recorded−applied vs excess', decLag, covLag)
  process.exit(1)
}
if (decPer.excessGaps > 0 || covPer.excessGaps > 0) {
  console.error('FAIL: per-invoice excess lag rows', decPer, covPer)
  process.exit(1)
}
if (uniqueCoverage.identity_gap_rows > 0) {
  const gaps = pvAll.rows.filter(
    (r) =>
      r.in_period &&
      r.settlement_primary &&
      r.card_fin &&
      Math.abs(r.card_fin.identity_gap) > 0.01,
  )
  console.error(
    'WARN: coverage identity gap rows',
    uniqueCoverage.identity_gap_rows,
    uniqueCoverage.identity_gap_sum,
    gaps.map((r) => ({
      repair_card_id: r.repair_card_id,
      job_card_no: r.job_card_no,
      identity_gap: r.card_fin?.identity_gap,
      invoice_amount: r.invoice_amount,
    })),
  )
  if (Math.abs(uniqueCoverage.identity_gap_sum) > 500) process.exit(1)
}
console.error('bodyshop-ar-position-production: identity ok')