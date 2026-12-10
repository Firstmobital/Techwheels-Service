#!/usr/bin/env node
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
process.env.VITE_SUPABASE_URL = process.env.VITE_SUPABASE_URL
process.env.VITE_SUPABASE_ANON_KEY =
  process.env.VITE_SUPABASE_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY

const period = {
  invoice_date_from: process.argv[2] ?? '2026-12-01',
  invoice_date_to: process.argv[3] ?? '2026-12-10',
}

const { loadBodyshopRecoveryPreviewDataset, applyRecoveryPreviewPeriod } = await import(
  '../src/lib/bodyshopRecoveryPreview.ts'
)

const dataset = await loadBodyshopRecoveryPreviewDataset({ legacyRecovery: [] })
const pv = applyRecoveryPreviewPeriod(
  dataset.rows,
  period,
  dataset.legacy_recovery,
  dataset.payment_lines,
)

const rows = pv.rows.filter(
  (r) => r.in_period && r.settlement_primary && r.row_kind === 'settlement_only',
)

const out = rows.map((r) => ({
  repair_card_id: r.repair_card_id,
  job_card_no: r.job_card_no,
  reg_number: r.reg_number,
  customer_name: r.customer_name,
  invoice_number: r.invoice_number,
  invoice_date: r.invoice_date,
  invoice_amount: r.invoice_amount,
  branch: r.branch,
  insurance_company: r.insurance_company,
  dms_id: r.dms_id,
  billed_amount: r.billed_amount,
}))

const sum = out.reduce((s, r) => s + (Number(r.invoice_amount) || 0), 0)

console.log(JSON.stringify({ period, count: out.length, invoice_sum: Math.round(sum * 100) / 100, cards: out }, null, 2))