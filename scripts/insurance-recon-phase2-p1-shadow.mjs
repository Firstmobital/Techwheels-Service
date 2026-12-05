#!/usr/bin/env node
/** Phase 2 P1 read-only shadow (psql): effective sums dedup on vs off in rolled-back transactions. */
import { readFileSync, existsSync, writeFileSync } from 'fs'
import { resolve } from 'path'
import { spawnSync } from 'child_process'

const OUT = resolve(
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INS-RECON-001_PHASE2_P1_SHADOW.json',
)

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
  if (r.status !== 0) throw new Error(r.stderr || r.stdout || `psql exit ${r.status}`)
  return r.stdout.trim()
}

const GOLDEN = [
  'SBI General|MVO4114047',
  'ICICI Lombard|MOT18182634',
  'Tata AIG|TP20038298',
  'Tata AIG|3001672209',
]

function sumsForKey(key, dedupOn) {
  const esc = key.replace(/'/g, "''")
  if (!dedupOn) {
    const line = psql(`
      SELECT json_build_object(
        'main', public.sum_insurance_recon_effective_component('${esc}', 'MAIN'),
        'gst', public.sum_insurance_recon_effective_component('${esc}', 'GST'),
        'tds', public.sum_insurance_recon_effective_component('${esc}', 'TDS'),
        'liability', public.sum_insurance_recon_effective_component('${esc}', 'LIABILITY')
      )::text;
    `)
    return JSON.parse(line)
  }
  const block = psql(`
BEGIN;
UPDATE public.insurance_recon_settings SET value = 'true' WHERE key = 'financial_duplicate_dedup';
SELECT json_build_object(
  'main', public.sum_insurance_recon_effective_component('${esc}', 'MAIN'),
  'gst', public.sum_insurance_recon_effective_component('${esc}', 'GST'),
  'tds', public.sum_insurance_recon_effective_component('${esc}', 'TDS'),
  'liability', public.sum_insurance_recon_effective_component('${esc}', 'LIABILITY')
)::text;
ROLLBACK;
`)
  const jsonLine = block.split('\n').find((l) => l.startsWith('{'))
  return JSON.parse(jsonLine || '{}')
}

const beforeGolden = Object.fromEntries(GOLDEN.map((k) => [k, sumsForKey(k, false)]))
const afterGolden = Object.fromEntries(GOLDEN.map((k) => [k, sumsForKey(k, true)]))

const health = JSON.parse(
  psql(`SELECT public.get_insurance_recon_ingest_health()::text;`),
)
const dupFlag = psql(
  `SELECT value FROM public.insurance_recon_settings WHERE key = 'financial_duplicate_dedup';`,
)

const utrDuplicateGroups = JSON.parse(
  psql(`
SELECT coalesce(jsonb_agg(g ORDER BY g.match_key), '[]'::jsonb)::text
FROM (
  SELECT e.match_key, e.utr, round(e.net_inr, 2) AS net_inr,
    coalesce(e.payment_component, '') AS payment_component,
    count(*) AS cnt, array_agg(e.id ORDER BY e.id) AS event_ids
  FROM public.insurance_recon_events e
  WHERE e.effective_status = 'active'
    AND public.insurance_recon_event_is_operational(e.source_event_id)
    AND e.event_type = 'payment_advisory'
    AND nullif(btrim(e.utr), '') IS NOT NULL
  GROUP BY 1, 2, 3, 4
  HAVING count(*) > 1
) g;
`),
)

const insurerBefore = JSON.parse(
  psql(`
SELECT coalesce(jsonb_agg(x ORDER BY x.insurer), '[]'::jsonb)::text
FROM (
  SELECT split_part(k.match_key, '|', 1) AS insurer,
    sum(public.sum_insurance_recon_effective_component(k.match_key, 'MAIN'))::numeric AS total_main
  FROM (SELECT DISTINCT match_key FROM public.insurance_recon_claim_status
        WHERE last_event_at >= '2026-03-01') k
  GROUP BY 1
) x;
`),
)

const insurerAfter = JSON.parse(
  psql(`
BEGIN;
UPDATE public.insurance_recon_settings SET value = 'true' WHERE key = 'financial_duplicate_dedup';
SELECT coalesce(jsonb_agg(x ORDER BY x.insurer), '[]'::jsonb)::text
FROM (
  SELECT split_part(k.match_key, '|', 1) AS insurer,
    sum(public.sum_insurance_recon_effective_component(k.match_key, 'MAIN'))::numeric AS total_main
  FROM (SELECT DISTINCT match_key FROM public.insurance_recon_claim_status
        WHERE last_event_at >= '2026-03-01') k
  GROUP BY 1
) x;
ROLLBACK;
`).split('\n').find((l) => l.startsWith('[')) || '[]',
)

const bajajMainGstPairs = Number(
  psql(`
SELECT count(*) FROM (
  SELECT e.match_key, e.utr
  FROM public.insurance_recon_events e
  WHERE e.insurer ILIKE '%Bajaj%'
    AND e.event_type = 'payment_advisory'
    AND e.effective_status = 'active'
    AND nullif(btrim(e.utr), '') IS NOT NULL
  GROUP BY 1, 2, round(e.net_inr, 2), coalesce(e.payment_component, '')
  HAVING count(*) > 1
) t;
`),
)

const sbi = afterGolden['SBI General|MVO4114047']
const sbiBefore = beforeGolden['SBI General|MVO4114047']

const report = {
  generated_at: new Date().toISOString(),
  financial_duplicate_dedup_production: dupFlag,
  ingest_health: health,
  golden_effective_sums: { dedup_off: beforeGolden, dedup_on_shadow_txn: afterGolden },
  sbi_mvo4114047_pass:
    Math.abs(Number(sbi?.main ?? 0) - 269875.81) < 0.02 &&
    Math.abs(Number(sbiBefore?.main ?? 0) - 539751.62) < 0.02,
  utr_duplicate_groups_count: utrDuplicateGroups.length,
  utr_duplicate_groups: utrDuplicateGroups,
  insurer_main_totals: { dedup_off: insurerBefore, dedup_on_shadow: insurerAfter },
  bajaj_multiline_utr_groups: bajajMainGstPairs,
  note: 'dedup_on_shadow uses rolled-back transactions; production flag stays false until financial activation GO.',
}

writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n')
console.log(JSON.stringify(report, null, 2))