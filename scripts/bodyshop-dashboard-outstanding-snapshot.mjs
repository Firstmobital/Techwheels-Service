#!/usr/bin/env node
/** Dashboard-scoped Total Outstanding (default Recovery Preview period). */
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

function fetchLegacyRecoveryRows() {
  const sql = `SELECT COALESCE(json_agg(to_jsonb(x)), '[]'::json) FROM (
    SELECT s.repair_card_id, s.job_card_no, c.reg_number, c.customer_name, c.branch, c.sa_name,
      c.insurance_company, c.overall_status, c.current_stage, s.invoice_number, s.invoice_date,
      s.invoice_amount, s.invoice_account, s.do_amount, s.do_released_amount, s.insurance_due_amount,
      s.do_payment_status, s.needs_accounts_review, s.do_recovery_remark
    FROM public.bodyshop_settlements s
    JOIN public.bodyshop_repair_cards c ON c.id = s.repair_card_id
    WHERE s.do_amount IS NOT NULL AND COALESCE(c.overall_status, 'active') <> 'cancelled'
  ) x;`
  const res = spawnSync('psql', ['-h', process.env.SUPABASE_DB_HOST, '-U', process.env.SUPABASE_DB_USER, '-d', process.env.SUPABASE_DB_NAME, '-t', '-A', '-c', sql], {
    encoding: 'utf8',
    env: { ...process.env, PGPASSWORD: process.env.SUPABASE_DB_PASSWORD },
  })
  if (res.status !== 0) throw new Error(res.stderr || res.stdout)
  return JSON.parse(String(res.stdout ?? '').trim() || '[]')
}

loadEnvLocal()
process.env.VITE_SUPABASE_URL = process.env.VITE_SUPABASE_URL
process.env.VITE_SUPABASE_ANON_KEY = process.env.VITE_SUPABASE_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY

const {
  loadBodyshopRecoveryPreviewDataset,
  applyRecoveryPreviewPeriod,
  defaultRecoveryPreviewPeriod,
  summarizeUniqueInvoiceAr,
} = await import('../src/lib/bodyshopRecoveryPreview.ts')
const { buildRecoveryPreviewArDashboard } = await import('../src/lib/bodyshopRecoveryPreviewAr.ts')

const period = defaultRecoveryPreviewPeriod()
const legacyRecovery = fetchLegacyRecoveryRows()
const dataset = await loadBodyshopRecoveryPreviewDataset({ legacyRecovery })
const pv = applyRecoveryPreviewPeriod(dataset.rows, period, dataset.legacy_recovery, dataset.payment_lines)
const unique = summarizeUniqueInvoiceAr(pv.rows.filter((r) => r.in_period))
const dash = buildRecoveryPreviewArDashboard({
  rows: pv.rows,
  period,
  filters: { branch: 'all', insurer: 'all', search: '', showHistorical: false },
  mailboxRows: dataset.mailbox_recon,
})

console.log(
  JSON.stringify(
    {
      at: new Date().toISOString(),
      period,
      dashboard_total_outstanding: dash.management.total_outstanding,
      insurance_due: dash.management.insurance_due,
      customer_due: dash.management.customer_due,
      unallocated_due: dash.management.unallocated_due,
      unique_invoice_count: unique.invoice_count,
    },
    null,
    2,
  ),
)