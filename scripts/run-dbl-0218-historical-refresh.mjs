#!/usr/bin/env node
/**
 * DBL-0217/0218 bounded historical refresh + deferred ledger drain.
 *
 * Usage:
 *   node scripts/run-dbl-0218-historical-refresh.mjs
 *   node scripts/run-dbl-0218-historical-refresh.mjs --resume
 *   node scripts/run-dbl-0218-historical-refresh.mjs --only-drain
 */
import { spawnSync } from 'child_process'
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'fs'
import { resolve } from 'path'

const EVIDENCE_DIR = resolve(
  process.cwd(),
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence',
)
const CHECKPOINT_PATH = resolve(EVIDENCE_DIR, 'DBL_0218_refresh_checkpoint.json')
const REPORT_PATH = resolve(EVIDENCE_DIR, 'DBL_0218_refresh_run_report.json')

function loadEnv() {
  const p = resolve(process.cwd(), '.env.local')
  if (!existsSync(p)) return
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, '')
  }
}

loadEnv()

const args = process.argv.slice(2)
const resume = args.includes('--resume')
const onlyDrain = args.includes('--only-drain')
const onlyEligibleIdx = args.indexOf('--only-eligible')
const onlyEligible = onlyEligibleIdx >= 0
const maxLoopsIdx = args.indexOf('--max-loops')
const maxLoops = maxLoopsIdx >= 0 ? Number(args[maxLoopsIdx + 1]) : 80

const BATCH = {
  invoice: { fn: 'insurance_recon_refresh_identity_invoice_keys_batch', limit: 35 },
  nocard: { fn: 'refresh_insurance_recon_match_card_link_backfill_batch', limit: 20 },
  eligible: { fn: 'insurance_recon_refresh_nocard_eligible_batch', limit: 15 },
}

function psqlJson(sql) {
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
    throw new Error(res.stderr || res.stdout || `psql exit ${res.status}`)
  }
  const raw = String(res.stdout ?? '').trim()
  if (!raw) return null
  const lines = raw.split('\n').map((l) => l.trim()).filter(Boolean)
  const jsonLine = [...lines].reverse().find((l) => l.startsWith('{'))
  if (!jsonLine) return null
  return JSON.parse(jsonLine)
}

function escSql(s) {
  return (s ?? '').replace(/'/g, "''")
}

function loadCheckpoint() {
  if (!resume || !existsSync(CHECKPOINT_PATH)) {
    return {
      started_at: new Date().toISOString(),
      cursors: { invoice: null, nocard: null, eligible: null },
      totals: { invoice: 0, nocard: 0, eligible: 0, restored: 0 },
      drain_runs: 0,
    }
  }
  return JSON.parse(readFileSync(CHECKPOINT_PATH, 'utf8'))
}

function saveCheckpoint(state) {
  mkdirSync(EVIDENCE_DIR, { recursive: true })
  state.updated_at = new Date().toISOString()
  writeFileSync(CHECKPOINT_PATH, JSON.stringify(state, null, 2))
}

async function runPhase(name, state) {
  const spec = BATCH[name]
  let loops = 0
  while (loops < maxLoops) {
    const after = state.cursors[name]
    const afterArg = after == null ? 'NULL' : `'${escSql(after)}'`
    const sql = `SELECT set_config('statement_timeout', '120000', false);
SELECT set_config('bodyshop.insurance_recon_skip_auto_sync', '1', true);
SELECT public.${spec.fn}(${spec.limit}, ${afterArg});`
    const out = psqlJson(sql)
    const refreshed = out?.refreshed_keys ?? 0
    state.totals[name] += refreshed
    if (name === 'nocard') {
      state.totals.restored += out?.restored_links ?? 0
    }
    if (out?.after_match_key) state.cursors[name] = out.after_match_key
    loops++
    if (refreshed === 0) break
    if (loops % 5 === 0) {
      console.error(`[${name}] loops=${loops} total_refreshed=${state.totals[name]}`)
    }
  }
}

function drainDeferred(runs = 6) {
  let n = 0
  for (let i = 0; i < runs; i++) {
    const out = psqlJson(`
      SELECT public.insurance_recon_drain_deferred_card_sync(25, 300000);
    `)
    n++
    if (out?.outcome === 'empty' || (out?.processed ?? 0) === 0) break
  }
  return n
}

function enqueueTpAndLinked() {
  psqlJson(`SELECT public.insurance_recon_enqueue_deferred_card_sync(
      1384, 'Tata AIG|TP20043762', 'dbl_0218_script'
    );`)
}

const t0 = Date.now()
const state = loadCheckpoint()

if (!onlyDrain) {
  if (!onlyEligible) {
    await runPhase('invoice', state)
    saveCheckpoint(state)
    await runPhase('nocard', state)
    saveCheckpoint(state)
  }
  await runPhase('eligible', state)
  saveCheckpoint(state)
}

enqueueTpAndLinked()
state.drain_runs += drainDeferred(12)
saveCheckpoint(state)

const validation = psqlJson(`
SELECT jsonb_build_object(
  'tp_match_key', (SELECT row_to_json(x) FROM (
    SELECT action_code, repair_card_id, match_confidence,
      public.sum_insurance_recon_effective_component('Tata AIG|TP20043762', 'MAIN') AS main_inr
    FROM insurance_recon_claim_status WHERE match_key = 'Tata AIG|TP20043762'
  ) x),
  'nocard_count', (SELECT count(*) FROM insurance_recon_claim_status WHERE action_code = 'NO_CARD'),
  'deferred_pending', (SELECT count(*) FROM insurance_recon_deferred_card_sync_queue WHERE completed_at IS NULL),
  'identity_revision', public.insurance_recon_identity_resolver_revision()
);
`)

const report = {
  revision: '20261214-dbl-0218-refresh',
  duration_ms: Date.now() - t0,
  checkpoint: state,
  validation,
}

writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2))
console.log(JSON.stringify(report, null, 2))