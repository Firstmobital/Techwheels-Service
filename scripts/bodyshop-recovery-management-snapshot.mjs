#!/usr/bin/env node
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
  invoice_date_from: process.argv[2] ?? '2026-09-11',
  invoice_date_to: process.argv[3] ?? '2026-12-31',
}

const { loadBodyshopRecoveryPreviewDataset, applyRecoveryPreviewPeriod } = await import(
  '../src/lib/bodyshopRecoveryPreview.ts'
)
const { buildRecoveryPreviewArDashboard } = await import('../src/lib/bodyshopRecoveryPreviewAr.ts')

const dataset = await loadBodyshopRecoveryPreviewDataset({ legacyRecovery: [] })
const pv = applyRecoveryPreviewPeriod(
  dataset.rows,
  period,
  dataset.legacy_recovery,
  dataset.payment_lines,
)
const dash = buildRecoveryPreviewArDashboard({
  rows: pv.rows,
  period,
  filters: { branch: 'all', insurer: 'all', search: '', showHistorical: false },
  mailboxRows: dataset.mailbox_recon,
})
console.log(JSON.stringify({ period, management: dash.management, panels: dash.panels }, null, 2))