#!/usr/bin/env node
/**
 * Deploy P2–P8 engine migrations to production with all phase2 gates remaining false.
 * Applies DBL-0141, DBL-0142, DBL-0147 (not DBL-0146 ingest trigger — local-only policy).
 */
import { createClient } from '@supabase/supabase-js'
import { readFileSync, writeFileSync, existsSync } from 'fs'
import { resolve } from 'path'
import { spawnSync } from 'child_process'

const OUT = resolve(
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INS-RECON-001_P2P8_PRODUCTION_DEPLOYMENT_REPORT.json',
)
const MIGS = [
  'supabase/migrations/20261205210000_insurance_recon_p2_gst_tranche_rules_DBL_0141.sql',
  'supabase/migrations/20261205220000_insurance_recon_p2_p8_functional_dev_DBL_0142.sql',
  'supabase/migrations/20261206030000_insurance_recon_p2_p8_engine_gated_DBL_0147.sql',
]
const LEDGER_VERSIONS = ['20261205210000', '20261205220000', '20261206030000']

function loadEnvLocal() {
  const p = resolve(process.cwd(), '.env.local')
  if (!existsSync(p)) return
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, '')
  }
}

async function snapshot(sb) {
  const golden = [
    'Bajaj General|OC271401187000002269',
    'ICICI Lombard|MOT18182634',
    'Tata AIG|TP20038298',
  ]
  const { data: sample } = await sb
    .from('insurance_recon_claim_status')
    .select('match_key, effective_main, effective_gst, effective_tds, effective_liability_inr')
    .in('match_key', golden)
  const { data: settings } = await sb.from('insurance_recon_settings').select('key, value').like('key', 'phase2_%')
  return { golden_sample: sample, phase2_settings: Object.fromEntries((settings ?? []).map((r) => [r.key, r.value])) }
}

async function main() {
  loadEnvLocal()
  const url = process.env.VITE_SUPABASE_URL
  const key = process.env.VITE_SUPABASE_SERVICE_KEY
  const token = process.env.SUPABASE_MANAGEMENT_TOKEN || process.env.SUPABASE_ACCESS_TOKEN
  if (!url || !key) {
    console.error('Need VITE_SUPABASE_URL + VITE_SUPABASE_SERVICE_KEY')
    process.exit(2)
  }
  const sb = createClient(url, key)
  const before = await snapshot(sb)
  const report = { at: new Date().toISOString(), before, apply: [], after: null, parity_ok: false }

  if (process.argv.includes('--apply') && token) {
    const apply = spawnSync('node', ['scripts/apply-sql-files.mjs', ...MIGS], {
      cwd: resolve('.'),
      encoding: 'utf8',
      env: { ...process.env, SUPABASE_MANAGEMENT_TOKEN: token },
    })
    report.apply.push({ status: apply.status, stderr: (apply.stderr || '').slice(-800) })
    spawnSync('node', ['scripts/insurance-recon-record-migration-ledger.mjs', ...LEDGER_VERSIONS], {
      cwd: resolve('.'),
      encoding: 'utf8',
    })
  } else {
    report.apply.push({ skipped: true, reason: 'pass --apply with SUPABASE_MANAGEMENT_TOKEN' })
  }

  const rpc0147 = await sb.rpc('insurance_recon_historical_repair_plan_batch', {
    p_batch_key: 'deploy-parity-check',
    p_match_keys: ['Bajaj General|OC271401187000002269'],
    p_dry_run: true,
  })
  report.historical_repair_rpc = rpc0147.error ? { error: rpc0147.error.message } : { ok: true }

  const after = await snapshot(sb)
  report.after = after
  report.parity_ok =
    JSON.stringify(before.golden_sample) === JSON.stringify(after.golden_sample) &&
    Object.values(after.phase2_settings).every((v) => v === 'false' || v == null)

  writeFileSync(OUT, JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
  if (!report.parity_ok) process.exit(1)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})