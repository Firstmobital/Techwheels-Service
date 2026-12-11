#!/usr/bin/env node
/**
 * DBL-0192 historical card-link backfill — per-key refresh only (no aggregate resolver COUNT).
 *
 * Usage:
 *   node scripts/run-dbl-0192-card-link-backfill.mjs
 *   node scripts/run-dbl-0192-card-link-backfill.mjs --resume
 *   node scripts/run-dbl-0192-card-link-backfill.mjs --limit 100
 */
import { spawnSync } from 'child_process'
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'fs'
import { resolve } from 'path'

const EVIDENCE_DIR = resolve(
  process.cwd(),
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence',
)
const CHECKPOINT_PATH = resolve(EVIDENCE_DIR, 'DBL_0192_backfill_checkpoint.json')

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
const limitIdx = args.indexOf('--limit')
const limit = limitIdx >= 0 ? Number(args[limitIdx + 1]) : null

function psql(sql, { allowFail = false } = {}) {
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
  if (res.status !== 0 && !allowFail) {
    throw new Error(res.stderr || res.stdout || `psql exit ${res.status}`)
  }
  return { ok: res.status === 0, out: String(res.stdout ?? '').trim(), err: String(res.stderr ?? '').trim() }
}

function loadCheckpoint() {
  if (!resume || !existsSync(CHECKPOINT_PATH)) {
    return {
      started_at: new Date().toISOString(),
      processed: [],
      restored: [],
      failures: [],
      skipped_already_linked: 0,
    }
  }
  return JSON.parse(readFileSync(CHECKPOINT_PATH, 'utf8'))
}

function saveCheckpoint(state) {
  mkdirSync(EVIDENCE_DIR, { recursive: true })
  state.updated_at = new Date().toISOString()
  writeFileSync(CHECKPOINT_PATH, JSON.stringify(state, null, 2))
}

const keyQuery = `
  SELECT coalesce(json_agg(match_key ORDER BY validated DESC, match_key), '[]'::json)
  FROM (
    SELECT cs.match_key,
      public.bodyshop_recon_has_validated_payment_advice(cs.match_key) AS validated
    FROM insurance_recon_claim_status cs
    WHERE cs.repair_card_id IS NULL
      AND 'NO_CARD' = ANY (cs.exception_codes)
      AND EXISTS (
        SELECT 1 FROM insurance_recon_events e
        WHERE e.match_key = cs.match_key AND e.effective_status = 'active'
      )
  ) x;
`

const t0 = Date.now()
const state = loadCheckpoint()
const processedSet = new Set(state.processed)

const { out: keysJson } = psql(keyQuery)
let list = JSON.parse(keysJson)
if (limit != null && Number.isFinite(limit)) list = list.slice(0, limit)

let refreshed = 0
let restoredThisRun = 0
let skipped = 0

for (const matchKey of list) {
  if (processedSet.has(matchKey)) {
    skipped++
    continue
  }

  const esc = matchKey.replace(/'/g, "''")
  let before = ''
  let after = ''
  try {
    before = psql(
      `SELECT coalesce(repair_card_id::text, '') FROM insurance_recon_claim_status WHERE match_key = '${esc}';`,
    ).out

    if (before) {
      state.skipped_already_linked++
      state.processed.push(matchKey)
      processedSet.add(matchKey)
      saveCheckpoint(state)
      continue
    }

    const refreshSql = `
      BEGIN;
      SELECT set_config('statement_timeout', '90000', true);
      SELECT set_config('bodyshop.insurance_recon_skip_auto_sync', '1', true);
      SELECT public.refresh_insurance_recon_match('${esc}');
      SELECT set_config('bodyshop.insurance_recon_skip_auto_sync', '0', true);
      COMMIT;
    `
    const r = psql(refreshSql, { allowFail: true })
    if (!r.ok) {
      state.failures.push({ match_key: matchKey, error: (r.err || r.out).slice(0, 500) })
      psql(`ROLLBACK;`, { allowFail: true })
    }

    after = psql(
      `SELECT coalesce(repair_card_id::text, '') FROM insurance_recon_claim_status WHERE match_key = '${esc}';`,
    ).out

    refreshed++
    if (!before && after) {
      restoredThisRun++
      state.restored.push({
        match_key: matchKey,
        repair_card_id: Number(after),
        at: new Date().toISOString(),
      })
    }
  } catch (e) {
    state.failures.push({ match_key: matchKey, error: String(e.message || e).slice(0, 500) })
  }

  state.processed.push(matchKey)
  processedSet.add(matchKey)
  saveCheckpoint(state)

  if (refreshed > 0 && refreshed % 25 === 0) {
    console.error(
      `progress refreshed=${refreshed} restored_run=${restoredThisRun} total_restored=${state.restored.length} failures=${state.failures.length}`,
    )
  }
}

const durationMs = Date.now() - t0
const report = {
  revision: '20261211-dbl-0192-backfill',
  duration_ms: durationMs,
  keys_in_queue: list.length,
  refreshed_this_run: refreshed,
  restored_this_run: restoredThisRun,
  total_restored_checkpoint: state.restored.length,
  skipped_resume: skipped,
  failures: state.failures.length,
  failure_samples: state.failures.slice(0, 15),
  restored_samples: state.restored.slice(-25),
}

mkdirSync(EVIDENCE_DIR, { recursive: true })
writeFileSync(
  resolve(EVIDENCE_DIR, 'DBL_0192_backfill_run_report.json'),
  JSON.stringify(report, null, 2),
)

console.log(JSON.stringify(report, null, 2))