#!/usr/bin/env node
/** E2E audit: Dot resume cohort (id>=7093) vs auto-apply + sync eligibility */
import { readFileSync, writeFileSync, mkdirSync } from 'fs'
import { resolve } from 'path'
import { spawnSync } from 'child_process'

function loadEnv() {
  for (const line of readFileSync(resolve(process.cwd(), '.env.local'), 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, '')
  }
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
  if (res.status !== 0) throw new Error(res.stderr || res.stdout)
  const lines = String(res.stdout ?? '')
    .trim()
    .split('\n')
    .filter(Boolean)
  const jsonLine = [...lines].reverse().find((l) => l.startsWith('{') || l.startsWith('['))
  return jsonLine ? JSON.parse(jsonLine) : null
}

loadEnv()

const sql = `
SELECT set_config('statement_timeout', '180000', false);

WITH ev AS (
  SELECT e.id, e.source_event_id,
    e.ingested_at AT TIME ZONE 'Asia/Kolkata' AS ingested_ist,
    e.insurer, e.match_key, e.claim_norm, e.event_type, e.excluded_from_post,
    e.vehicle, left(coalesce(e.email_subject, ''), 80) AS subject
  FROM insurance_recon_events e
  WHERE e.effective_status = 'active'
    AND e.id >= 7093
    AND public.insurance_recon_event_is_operational(e.source_event_id)
  ORDER BY e.id
),
per_event AS (
  SELECT ev.*,
    cs.repair_card_id,
    cs.match_confidence,
    cs.action_code,
    cs.exception_codes,
    public.sum_insurance_recon_effective_component(ev.match_key, 'MAIN') AS eff_main,
    public.bodyshop_recon_has_validated_payment_advice(ev.match_key) AS has_validated_advice
  FROM ev
  LEFT JOIN insurance_recon_claim_status cs ON cs.match_key = ev.match_key
)
SELECT jsonb_build_object(
  'events', (SELECT coalesce(jsonb_agg(to_jsonb(per_event) ORDER BY id), '[]'::jsonb) FROM per_event),
  'distinct_keys', (SELECT count(DISTINCT match_key) FROM per_event WHERE nullif(btrim(match_key), '') IS NOT NULL),
  'auto_apply_since_dec14', (
    SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY applied_at DESC), '[]'::jsonb)
    FROM (
      SELECT * FROM bodyshop_auto_apply_event
      WHERE applied_at >= timestamptz '2026-12-14 00:00:00+05:30'
    ) x
  ),
  'auto_apply_dec14_count', (
    SELECT count(*) FROM bodyshop_auto_apply_event
    WHERE applied_at >= timestamptz '2026-12-14 00:00:00+05:30'
  ),
  'post_missing_eligible', (
    SELECT count(*) FROM insurance_recon_claim_status cs
    WHERE cs.action_code = 'POST_MISSING' AND cs.repair_card_id IS NOT NULL
      AND public.bodyshop_recon_has_validated_payment_advice(cs.match_key)
  ),
  'nocard', (SELECT count(*) FROM insurance_recon_claim_status WHERE action_code = 'NO_CARD')
);
`

const report = psqlJson(sql)
const out = resolve(
  process.cwd(),
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-DOT-14-E2E-AUDIT_2026-12-14.json',
)
mkdirSync(resolve(out, '..'), { recursive: true })
writeFileSync(out, JSON.stringify({ audited_at: new Date().toISOString(), ...report }, null, 2))
console.log(JSON.stringify(report, null, 2))