#!/usr/bin/env node
/**
 * Controlled batched refresh for Phase 2 P1 dedup revision (not refresh_all).
 *
 *   node scripts/insurance-recon-phase2-p1-batched-refresh.mjs plan
 *   node scripts/insurance-recon-phase2-p1-batched-refresh.mjs --apply [--batch-size=50] [--max-batches=999]
 *   node scripts/insurance-recon-phase2-p1-batched-refresh.mjs --apply --resume
 */
import { readFileSync, existsSync, writeFileSync, mkdirSync, appendFileSync } from 'fs'
import { resolve } from 'path'
import { createHash } from 'crypto'
import { spawnSync } from 'child_process'

const SINCE = '2026-03-01T00:00:00+05:30'
const DEDUP_REV = '20261205-dbl-0130'
const EVIDENCE = resolve(
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence',
)
const STATE_PATH = resolve(EVIDENCE, 'BODYSHOP-INS-RECON-001_P1_BATCH_REFRESH_STATE.json')
const LOG_PATH = resolve(EVIDENCE, 'BODYSHOP-INS-RECON-001_P1_BATCH_REFRESH_LOG.jsonl')
const BASELINE_PATH = resolve(EVIDENCE, 'BODYSHOP-INS-RECON-001_P1_BATCH_REFRESH_BASELINE.json')

function loadEnvLocal() {
  const p = resolve(process.cwd(), '.env.local')
  if (!existsSync(p)) return
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, '')
  }
}

loadEnvLocal()

const psqlEnv = { ...process.env, PGPASSWORD: process.env.SUPABASE_DB_PASSWORD }
const psqlArgs = [
  '-h',
  process.env.SUPABASE_DB_HOST,
  '-p',
  process.env.SUPABASE_DB_PORT || '5432',
  '-U',
  process.env.SUPABASE_DB_USER,
  '-d',
  process.env.SUPABASE_DB_NAME,
  '-v',
  'ON_ERROR_STOP=1',
  '-At',
]

function psql(sql) {
  const r = spawnSync('psql', [...psqlArgs, '-c', sql], { env: psqlEnv, encoding: 'utf8' })
  if (r.status !== 0) throw new Error(r.stderr || r.stdout)
  return r.stdout.trim()
}

function psqlJson(sql) {
  const out = psql(sql)
  const line = out.split('\n').find((l) => l.startsWith('{') || l.startsWith('[')) ?? out
  return JSON.parse(line)
}

function numArg(name, fallback) {
  const m = process.argv.find((a) => a.startsWith(`--${name}=`))
  if (!m) return fallback
  return Number(m.split('=')[1]) || fallback
}

const mode = process.argv.includes('plan') ? 'plan' : 'run'
const apply = process.argv.includes('--apply')
const resume = process.argv.includes('--resume')
const batchSize = numArg('batch-size', 50)
const maxBatches = numArg('max-batches', 999)

function healthCheck() {
  const h = psqlJson(`SELECT public.get_insurance_recon_ingest_health()::text;`)
  const dedup = psql(`SELECT value FROM public.insurance_recon_settings WHERE key = 'financial_duplicate_dedup';`)
  if (dedup !== 'true') throw new Error('financial_duplicate_dedup is not true — abort')
  return { health: h, dedup }
}

function staleKeys() {
  return psqlJson(`
    SELECT coalesce(jsonb_agg(x.match_key ORDER BY x.prio, x.match_key), '[]'::jsonb)::text
    FROM (
      SELECT cs.match_key,
        CASE WHEN cs.exception_codes @> ARRAY['DUPLICATE_FINANCIAL_EVIDENCE']::text[] THEN 0 ELSE 1 END AS prio
      FROM public.insurance_recon_claim_status cs
      WHERE cs.last_event_at >= '${SINCE}'::timestamptz
        AND coalesce(cs.integrity_flags->>'financial_duplicate_dedup', 'false') <> 'true'
    ) x;
  `)
}

function rowSnap(keys) {
  if (!keys.length) return []
  const inList = keys.map((k) => `'${k.replace(/'/g, "''")}'`).join(',')
  return psqlJson(`
    SELECT coalesce(jsonb_agg(to_jsonb(cs)), '[]'::jsonb)::text
    FROM public.insurance_recon_claim_status cs WHERE cs.match_key IN (${inList});
  `)
}

function sumMain(keys) {
  if (!keys.length) return 0
  const inList = keys.map((k) => `'${k.replace(/'/g, "''")}'`).join(',')
  return Number(
    psql(`
      SELECT coalesce(sum(coalesce(suggested_main, 0)), 0)
      FROM public.insurance_recon_claim_status WHERE match_key IN (${inList});
    `),
  )
}

function coverageStats() {
  return psqlJson(`
    SELECT json_build_object(
      'total_since_mar', (SELECT count(*) FROM public.insurance_recon_claim_status WHERE last_event_at >= '${SINCE}'::timestamptz),
      'dedup_stamped', (SELECT count(*) FROM public.insurance_recon_claim_status WHERE last_event_at >= '${SINCE}'::timestamptz AND integrity_flags->>'financial_duplicate_dedup' = 'true'),
      'stale', (SELECT count(*) FROM public.insurance_recon_claim_status WHERE last_event_at >= '${SINCE}'::timestamptz AND coalesce(integrity_flags->>'financial_duplicate_dedup', 'false') <> 'true')
    )::text;
  `)
}

if (mode === 'plan' || !apply) {
  const pre = healthCheck()
  const keys = staleKeys()
  const cov = coverageStats()
  console.log(JSON.stringify({ plan: true, batch_size: batchSize, stale_count: keys.length, coverage: cov, ingest: pre.health.last_api_ingest_at }, null, 2))
  process.exit(0)
}

mkdirSync(EVIDENCE, { recursive: true })

let state = {
  started_at: new Date().toISOString(),
  dedup_revision: DEDUP_REV,
  completed_keys: [],
  failed: [],
  last_batch: 0,
}
if (resume && existsSync(STATE_PATH)) {
  state = JSON.parse(readFileSync(STATE_PATH, 'utf8'))
}

if (!existsSync(BASELINE_PATH) && !resume) {
  const pre = healthCheck()
  const allStale = staleKeys()
  const baseline = {
    captured_at: new Date().toISOString(),
    settings: psqlJson(`
      SELECT coalesce(jsonb_agg(to_jsonb(s)), '[]'::jsonb)::text
      FROM public.insurance_recon_settings s
      WHERE s.key LIKE 'financial%' OR s.key IN ('kpi_calculation_revision','matcher_version');
    `),
    coverage: coverageStats(),
    stale_key_count: allStale.length,
    ingest_health: pre.health,
    stale_keys: allStale,
    claim_status_snapshot: rowSnap(allStale.slice(0, 500)),
    note: 'Full per-key snapshot truncated to 500 rows in committed baseline; state file tracks completion.',
  }
  writeFileSync(BASELINE_PATH, JSON.stringify(baseline, null, 2) + '\n')
  const snapDir = resolve(EVIDENCE, 'recovery_snapshots')
  mkdirSync(snapDir, { recursive: true })
  const fullPath = resolve(snapDir, `p1-batch-pre-refresh-${baseline.captured_at.replace(/[:.]/g, '-')}.json`)
  writeFileSync(
    fullPath,
    JSON.stringify({ ...baseline, claim_status_snapshot: rowSnap(allStale) }, null, 2),
  )
  baseline.full_snapshot_sha256 = createHash('sha256').update(readFileSync(fullPath)).digest('hex')
  writeFileSync(BASELINE_PATH, JSON.stringify(baseline, null, 2) + '\n')
}

healthCheck()
const pending = staleKeys().filter((k) => !state.completed_keys.includes(k))
let batchNo = state.last_batch

const STOP_MAIN_DELTA = 50_000_000 // sanity: no batch should shift summed main by >5cr without review

while (pending.length > 0 && batchNo < maxBatches) {
  batchNo += 1
  const batch = pending.splice(0, batchSize)
  const t0 = Date.now()
  const before = rowSnap(batch)
  const mainBefore = sumMain(batch)
  const results = []
  let batchFailed = false

  for (const key of batch) {
    try {
      psql(`SELECT public.refresh_insurance_recon_match('${key.replace(/'/g, "''")}');`)
      results.push({ match_key: key, ok: true })
      state.completed_keys.push(key)
    } catch (e) {
      results.push({ match_key: key, ok: false, error: String(e.message || e) })
      state.failed.push({ match_key: key, error: String(e.message || e), batch: batchNo })
      batchFailed = true
    }
  }

  const after = rowSnap(batch)
  const mainAfter = sumMain(batch)
  const mainDelta = mainAfter - mainBefore

  const entry = {
    batch: batchNo,
    at: new Date().toISOString(),
    duration_ms: Date.now() - t0,
    keys: batch,
    refreshed_ok: results.filter((r) => r.ok).length,
    failed: results.filter((r) => !r.ok),
    main_before: mainBefore,
    main_after: mainAfter,
    main_delta: mainDelta,
    revision: DEDUP_REV,
    before,
    after,
    status_changes: before.map((b) => {
      const a = after.find((x) => x.match_key === b.match_key)
      if (!a) return null
      const dupExcluded =
        Number(b.suggested_main ?? 0) - Number(a.suggested_main ?? 0)
      return {
        match_key: b.match_key,
        action_before: b.action_code,
        action_after: a.action_code,
        main_before: b.suggested_main,
        main_after: a.suggested_main,
        gst_before: b.suggested_gst,
        gst_after: a.suggested_gst,
        tds_before: b.suggested_tds,
        tds_after: a.suggested_tds,
        liability_before: b.effective_liability_inr,
        liability_after: a.effective_liability_inr,
        duplicate_main_excluded: Math.abs(dupExcluded) > 0.02 ? dupExcluded : 0,
        exceptions_before: b.exception_codes,
        exceptions_after: a.exception_codes,
      }
    }).filter(Boolean),
  }

  appendFileSync(LOG_PATH, JSON.stringify(entry) + '\n')
  state.last_batch = batchNo
  writeFileSync(STATE_PATH, JSON.stringify(state, null, 2) + '\n')

  if (batchFailed) {
    console.error('Batch stopped due to refresh failure', batchNo)
    process.exit(1)
  }
  if (Math.abs(mainDelta) > STOP_MAIN_DELTA) {
    console.error('Batch stopped: unexplained main delta', mainDelta)
    process.exit(1)
  }

  const h = psqlJson(`SELECT public.get_insurance_recon_ingest_health()::text;`)
  const ageMs = h.last_api_ingest_at ? Date.now() - Date.parse(h.last_api_ingest_at) : 0
  if (ageMs > 2 * 60 * 60_000 && Number(h.events_last_1h ?? 0) === 0) {
    console.error('Ingest idle >2h with no events in 1h — pausing for safety (resume later)')
    break
  }

  console.log(`batch ${batchNo} ok keys=${batch.length} mainΔ=${mainDelta.toFixed(2)} remaining=${pending.length}`)
}

const cov = coverageStats()
writeFileSync(
  STATE_PATH,
  JSON.stringify({ ...state, finished_at: new Date().toISOString(), coverage: cov }, null, 2) + '\n',
)
console.log(JSON.stringify({ done: true, coverage: cov, completed: state.completed_keys.length, failed: state.failed.length }, null, 2))