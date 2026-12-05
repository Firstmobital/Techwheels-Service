#!/usr/bin/env node
/**
 * S1: baseline → apply DBL-0140 + DBL-0143 → post-verify (production read/compare).
 * Uses scripts/apply-sql-files.mjs (SUPABASE_MANAGEMENT_TOKEN in .env.local).
 */
import { createClient } from '@supabase/supabase-js'
import { readFileSync, writeFileSync, existsSync } from 'fs'
import { resolve } from 'path'
import { spawnSync } from 'child_process'

const OUT = resolve(
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INS-RECON-001_S1_PRODUCTION_DEPLOYMENT_REPORT.json',
)
const MIGS = [
  'supabase/migrations/20261205200000_insurance_recon_phase2_dev_scaffold_DBL_0140.sql',
  'supabase/migrations/20261205230000_insurance_recon_phase2_feature_gates_DBL_0143.sql',
]

function loadEnvLocal() {
  const p = resolve(process.cwd(), '.env.local')
  if (!existsSync(p)) return
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, '')
  }
}

async function snapshot(sb) {
  const { data: settings } = await sb.from('insurance_recon_settings').select('key, value')
  const { count: events } = await sb.from('insurance_recon_events').select('id', { count: 'exact', head: true })
  const { data: sample } = await sb
    .from('insurance_recon_claim_status')
    .select('match_key, effective_main, effective_gst, effective_tds, integrity_flags')
    .in('match_key', [
      'Bajaj General|OC271401187000002269',
      'ICICI Lombard|MOT18182634',
      'Tata AIG|TP20038298',
    ])
  return {
    settings: Object.fromEntries((settings ?? []).map((r) => [r.key, r.value])),
    event_count: events,
    golden_sample: sample,
  }
}

async function postChecks(sb) {
  const gates = [
    'phase2_p2_classification_active',
    'phase2_p3_liability_version_active',
    'phase2_p4_outstanding_authoritative_active',
    'phase2_p6_recalc_queue_active',
  ]
  const { data: settings } = await sb.from('insurance_recon_settings').select('key, value').in('key', gates)
  const gateMap = Object.fromEntries((settings ?? []).map((r) => [r.key, r.value]))

  const { data: tables } = await sb.rpc('noop').catch(() => ({ data: null }))
  void tables

  const checks = {
    tables_expected: [
      'insurance_recon_payment_component_classifications',
      'insurance_recon_evidence_revisions',
      'insurance_recon_recalc_queue',
    ],
    all_gates_false: gates.every((k) => gateMap[k] === 'false' || gateMap[k] == null),
    matcher_v2: (await sb.from('insurance_recon_settings').select('value').eq('key', 'matcher_version').maybeSingle()).data
      ?.value,
    dedup: (await sb.from('insurance_recon_settings').select('value').eq('key', 'financial_duplicate_dedup').maybeSingle()).data
      ?.value,
  }
  return { gateMap, checks }
}

async function main() {
  loadEnvLocal()
  const url = process.env.VITE_SUPABASE_URL
  const key = process.env.VITE_SUPABASE_SERVICE_KEY
  const token = process.env.SUPABASE_MANAGEMENT_TOKEN || process.env.SUPABASE_ACCESS_TOKEN
  const ref = process.env.SUPABASE_PROJECT_REF || (url?.match(/https:\/\/([^.]+)/)?.[1] ?? '')
  if (!url || !key) {
    console.error('Missing Supabase URL/service key')
    process.exit(2)
  }
  const sb = createClient(url, key)
  const report = { at: new Date().toISOString(), phase: 'S1', migrations: MIGS }

  report.before = await snapshot(sb)

  if (!token || !ref) {
    report.deploy_status = 'BLOCKED_NO_SUPABASE_MANAGEMENT_TOKEN'
    report.note = 'Preflight complete; run: node scripts/apply-sql-files.mjs <0140> <0143>'
    writeFileSync(OUT, JSON.stringify(report, null, 2))
    console.log(JSON.stringify(report, null, 2))
    return
  }

  const apply = spawnSync(
    'node',
    ['scripts/apply-sql-files.mjs', ...MIGS.map((m) => resolve(m))],
    { encoding: 'utf8', cwd: resolve('.'), env: { ...process.env, SUPABASE_ACCESS_TOKEN: token, SUPABASE_PROJECT_REF: ref } },
  )
  report.apply_stdout = (apply.stdout || '').slice(-2000)
  report.apply_stderr = (apply.stderr || '').slice(-2000)
  report.apply_exit = apply.status

  report.after = await snapshot(sb)
  report.post = await postChecks(sb)

  const unchanged =
    report.before.event_count === report.after.event_count &&
    JSON.stringify(report.before.golden_sample) === JSON.stringify(report.after.golden_sample)
  report.financial_unchanged_spot_check = unchanged
  report.deploy_status = apply.status === 0 ? (unchanged ? 'PASS' : 'VERIFY_CONCURRENT_INGEST') : 'FAIL'

  writeFileSync(OUT, JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
  if (apply.status !== 0) process.exit(1)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})