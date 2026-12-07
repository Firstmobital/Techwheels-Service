#!/usr/bin/env node
/** November 2026 invoice KPI snapshot (Accident DMS + billed repair cards). Read-only. */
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
  console.error('Need VITE_SUPABASE_URL + service key in .env.local')
  process.exit(1)
}
process.env.VITE_SUPABASE_URL = url
process.env.VITE_SUPABASE_ANON_KEY = key

const period = { invoice_date_from: '2026-11-01', invoice_date_to: '2026-11-30' }

const { loadBodyshopRecoveryPreviewDataset } = await import('../src/lib/bodyshopRecoveryPreview.ts')
const { buildRecoveryPreviewArDashboard, rowMatchesInvoiceDifferenceDrill } = await import(
  '../src/lib/bodyshopRecoveryPreviewAr.ts'
)

const dataset = await loadBodyshopRecoveryPreviewDataset({ legacyRecovery: [], period })
const dash = buildRecoveryPreviewArDashboard({
  rows: dataset.rows,
  period,
  filters: { insurer: 'all', branch: 'all' },
  mailboxRows: dataset.mailbox_recon ?? [],
})

const diffRows = dataset.rows.filter(
  (r) => r.in_period && rowMatchesInvoiceDifferenceDrill(r),
)

console.log(
  JSON.stringify(
    {
      period,
      invoicing: dash.invoicing,
      invoice_difference_drill_count: diffRows.length,
      drill: diffRows.map((r) => ({
        job_card_no: r.job_card_no,
        invoice_date: r.invoice_date,
        repair_card_primary: r.repair_card_primary,
        row_kind: r.row_kind,
        dms_invoice_amount: r.dms_invoice_amount,
        repair_card_invoice_amount: r.repair_card_invoice_amount,
        billed_amount: r.billed_amount,
        dms_match: r.dms_match,
        dms_diff: r.dms_diff,
        invoice_dms_recon_flag: r.invoice_dms_recon_flag,
      })),
      sources: dataset.sources,
    },
    null,
    2,
  ),
)