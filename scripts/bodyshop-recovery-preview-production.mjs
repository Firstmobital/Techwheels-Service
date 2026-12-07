#!/usr/bin/env node
/**
 * Production reconciliation snapshot for New Recovery (Preview). Read-only.
 * Run: node scripts/bodyshop-recovery-preview-production.mjs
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

function fetchLegacyRecoveryRows() {
  const sql = `
    SELECT COALESCE(json_agg(to_jsonb(x)), '[]'::json)
    FROM (
      SELECT
        s.repair_card_id,
        s.job_card_no,
        c.reg_number,
        c.customer_name,
        c.branch,
        c.sa_name,
        c.insurance_company,
        c.overall_status,
        c.current_stage,
        s.invoice_number,
        s.invoice_date,
        s.invoice_amount,
        s.invoice_account,
        s.do_amount,
        s.do_released_amount,
        s.insurance_due_amount,
        s.do_payment_status,
        s.needs_accounts_review,
        s.do_recovery_remark
      FROM public.bodyshop_settlements s
      JOIN public.bodyshop_repair_cards c ON c.id = s.repair_card_id
      WHERE s.do_amount IS NOT NULL
        AND COALESCE(c.overall_status, 'active') <> 'cancelled'
    ) x;
  `
  const res = spawnSync(
    'psql',
    [
      '-h',
      process.env.SUPABASE_DB_HOST,
      '-p',
      process.env.SUPABASE_DB_PORT || '5432',
      '-U',
      process.env.SUPABASE_DB_USER,
      '-d',
      process.env.SUPABASE_DB_NAME,
      '-t',
      '-A',
      '-c',
      sql,
    ],
    {
      encoding: 'utf8',
      env: { ...process.env, PGPASSWORD: process.env.SUPABASE_DB_PASSWORD },
    },
  )
  if (res.status !== 0) {
    console.error(res.stderr || res.stdout)
    process.exit(1)
  }
  const raw = String(res.stdout ?? '').trim()
  return JSON.parse(raw || '[]')
}

loadEnvLocal()
const url = process.env.VITE_SUPABASE_URL
const key =
  process.env.VITE_SUPABASE_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY
if (!url || !key) {
  console.error('Need VITE_SUPABASE_URL + VITE_SUPABASE_SERVICE_KEY in .env.local')
  process.exit(1)
}
if (!process.env.SUPABASE_DB_HOST || !process.env.SUPABASE_DB_PASSWORD) {
  console.error('Need SUPABASE_DB_HOST + SUPABASE_DB_PASSWORD for legacy recovery SQL')
  process.exit(1)
}

process.env.VITE_SUPABASE_URL = url
process.env.VITE_SUPABASE_ANON_KEY = key

const legacyRecovery = fetchLegacyRecoveryRows()
const { loadBodyshopRecoveryPreviewDataset } = await import('../src/lib/bodyshopRecoveryPreview.ts')

const dataset = await loadBodyshopRecoveryPreviewDataset({ legacyRecovery })
console.log(
  JSON.stringify(
    { reconciliation: dataset.reconciliation, sources: dataset.sources, loaded_at: dataset.loaded_at },
    null,
    2,
  ),
)