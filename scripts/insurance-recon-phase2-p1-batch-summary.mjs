#!/usr/bin/env node
/** Summarize P1 batch refresh log + production coverage into JSON for acceptance report. */
import { readFileSync, existsSync, writeFileSync } from 'fs'
import { resolve } from 'path'
import { spawnSync } from 'child_process'

const EVIDENCE = resolve('docs/Implementation_plans/webversion/categories/bodyshop/evidence')
const LOG = resolve(EVIDENCE, 'BODYSHOP-INS-RECON-001_P1_BATCH_REFRESH_LOG.jsonl')
const OUT = resolve(EVIDENCE, 'BODYSHOP-INS-RECON-001_P1_BATCH_REFRESH_SUMMARY.json')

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
function psql(sql) {
  const r = spawnSync(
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
      '-v',
      'ON_ERROR_STOP=1',
      '-At',
      '-c',
      sql,
    ],
    { env: psqlEnv, encoding: 'utf8' },
  )
  if (r.status !== 0) throw new Error(r.stderr || r.stdout)
  return r.stdout.trim()
}

let totalMainExcluded = 0
let batches = 0
let keys = 0
const statusChanges = []
if (existsSync(LOG)) {
  for (const line of readFileSync(LOG, 'utf8').split('\n').filter(Boolean)) {
    const e = JSON.parse(line)
    batches += 1
    keys += e.keys?.length ?? 0
    totalMainExcluded += -(e.main_delta ?? 0)
    for (const sc of e.status_changes ?? []) {
      if (sc.duplicate_main_excluded && Math.abs(sc.duplicate_main_excluded) > 0.02) {
        statusChanges.push(sc)
      }
    }
  }
}

const insurerTotals = JSON.parse(
  psql(`
SELECT coalesce(jsonb_agg(x ORDER BY x.insurer), '[]'::jsonb)::text
FROM (
  SELECT split_part(match_key, '|', 1) AS insurer,
    sum(coalesce(suggested_main, 0))::numeric AS total_main,
    sum(coalesce(suggested_gst, 0))::numeric AS total_gst,
    sum(coalesce(suggested_tds, 0))::numeric AS total_tds,
    count(*) AS claims
  FROM public.insurance_recon_claim_status
  WHERE last_event_at >= '2026-03-01'::timestamptz
  GROUP BY 1
) x;
`),
)

const golden = JSON.parse(
  psql(`
SELECT coalesce(jsonb_agg(to_jsonb(cs)), '[]'::jsonb)::text
FROM public.insurance_recon_claim_status cs
WHERE cs.match_key IN (
  'SBI General|MVO4114047',
  'ICICI Lombard|MOT18182634',
  'Tata AIG|TP20038298',
  'Tata AIG|3001672209'
);
`),
)

const coverage = JSON.parse(
  psql(`
SELECT json_build_object(
  'dedup_stamped', (SELECT count(*) FROM public.insurance_recon_claim_status
    WHERE last_event_at >= '2026-03-01' AND integrity_flags->>'financial_duplicate_dedup' = 'true'),
  'stale', (SELECT count(*) FROM public.insurance_recon_claim_status
    WHERE last_event_at >= '2026-03-01' AND coalesce(integrity_flags->>'financial_duplicate_dedup','false') <> 'true')
)::text;
`),
)

const summary = {
  generated_at: new Date().toISOString(),
  batches,
  keys_refreshed: keys,
  estimated_duplicate_main_excluded_inr: totalMainExcluded,
  duplicate_claim_adjustments: statusChanges.length,
  coverage,
  insurer_totals_post_refresh: insurerTotals,
  golden_cases: golden,
  sample_duplicate_adjustments: statusChanges.slice(0, 25),
}

writeFileSync(OUT, JSON.stringify(summary, null, 2) + '\n')
console.log(JSON.stringify(summary, null, 2))