#!/usr/bin/env node
/**
 * Before/after style validation for DBL-0251 Applied Auto provenance (read-only).
 * Run after applying supabase/migrations/20261222143000_bodyshop_applied_auto_provenance_DBL_0251.sql
 */
import { readFileSync, writeFileSync } from 'fs'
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
    ['-h', process.env.SUPABASE_DB_HOST, '-U', process.env.SUPABASE_DB_USER, '-d', process.env.SUPABASE_DB_NAME, '-t', '-A', '-c', sql],
    { encoding: 'utf8', env: { ...process.env, PGPASSWORD: process.env.SUPABASE_DB_PASSWORD }, maxBuffer: 80 * 1024 * 1024 },
  )
  if (res.status) throw new Error(res.stderr || res.stdout)
  return JSON.parse(String(res.stdout).trim())
}

loadEnv()

const card594 = psqlJson(`SELECT coalesce(json_agg(row_to_json(x)), '[]'::json) FROM (
  SELECT a.amount_inr, a.applied_at, a.evidence->>'match_key' AS evidence_match_key,
         pa.id AS pa_id, pa.source_email_received_at AS pa_received,
         pa.excluded_from_post AS pa_excluded
  FROM bodyshop_auto_apply_event a
  LEFT JOIN insurance_recon_events pa ON pa.match_key = a.evidence->>'match_key'
    AND pa.event_type = 'payment_advisory' AND NOT pa.excluded_from_post AND pa.effective_status = 'active'
  WHERE a.repair_card_id = 594 AND a.apply_category = 'advice'
) x`)

const pop = psqlJson(`SELECT coalesce(json_agg(row_to_json(x)), '[]'::json) FROM (
  SELECT
    (SELECT count(*) FROM bodyshop_auto_apply_event WHERE apply_category = 'advice')::int AS advice_cards,
    (SELECT count(*) FROM insurance_recon_events WHERE event_type = 'payment_advisory' AND NOT excluded_from_post
       AND effective_status = 'active' AND source_email_received_at IS NOT NULL) ::int AS pa_with_received,
    (SELECT count(*) FROM insurance_recon_events WHERE event_type = 'payment_advisory' AND NOT excluded_from_post
       AND effective_status = 'active' AND source_email_received_at IS NULL) ::int AS pa_missing_received
) x`)

const out = { validated_at: new Date().toISOString(), card594: card594[0] ?? null, population: pop[0] ?? null }
const path = resolve(
  process.cwd(),
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-APPLIED-AUTO-PROVENANCE-VALIDATION_2026-12-22.json',
)
writeFileSync(path, JSON.stringify(out, null, 2))
console.log(JSON.stringify(out, null, 2))