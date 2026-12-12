#!/usr/bin/env node
/**
 * BODYSHOP-INSURER-001 — production alias coverage report (unmapped SA/DMS strings with counts).
 */
import { writeFileSync, readFileSync } from 'fs'
import { resolve } from 'path'
import { spawnSync } from 'child_process'

function loadEnv() {
  const p = resolve(process.cwd(), '.env.local')
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, '')
  }
}

function psqlJson(sql) {
  const res = spawnSync(
    'psql',
    ['-h', process.env.SUPABASE_DB_HOST, '-U', process.env.SUPABASE_DB_USER, '-d', process.env.SUPABASE_DB_NAME, '-t', '-A', '-c', sql],
    { encoding: 'utf8', env: { ...process.env, PGPASSWORD: process.env.SUPABASE_DB_PASSWORD } },
  )
  if (res.status !== 0) {
    console.error(res.stderr || res.stdout)
    process.exit(1)
  }
  const raw = String(res.stdout ?? '').trim()
  return raw ? JSON.parse(raw) : null
}

loadEnv()

const report = psqlJson(`
SELECT json_build_object(
  'generated_at', now(),
  'catalog_active', (SELECT count(*) FROM settings_insurance_companies WHERE is_active),
  'catalog_aliases', (SELECT count(*) FROM settings_insurance_company_aliases),
  'recon_alias_rows', (SELECT count(*) FROM insurance_recon_insurer_aliases),
  'card_identity_resolved', (SELECT count(*) FROM bodyshop_insurer_identity WHERE business_company_id IS NOT NULL),
  'card_identity_review', (SELECT count(*) FROM bodyshop_insurer_identity WHERE resolution_status IN ('review_required','unresolved')),
  'settlement_identity_resolved', (SELECT count(*) FROM bodyshop_settlement_insurer_identity WHERE business_company_id IS NOT NULL),
  'settlement_identity_review', (SELECT count(*) FROM bodyshop_settlement_insurer_identity WHERE resolution_status IN ('review_required','unresolved')),
  'top_unmapped_sa_raw', (
    SELECT coalesce(json_agg(x), '[]'::json)
    FROM (
      SELECT sa_insurer_raw AS raw, count(*) AS cards
      FROM bodyshop_insurer_identity
      WHERE business_company_id IS NULL
        AND resolution_status NOT IN ('non_insurance')
        AND nullif(btrim(sa_insurer_raw), '') IS NOT NULL
      GROUP BY 1
      ORDER BY count(*) DESC, 1
      LIMIT 25
    ) x
  ),
  'top_unmapped_dms_extract', (
    SELECT coalesce(json_agg(x), '[]'::json)
    FROM (
      SELECT dms_insurer_extracted AS raw, count(*) AS settlements
      FROM bodyshop_settlement_insurer_identity
      WHERE business_company_id IS NULL
        AND resolution_status NOT IN ('non_insurance')
        AND nullif(btrim(dms_insurer_extracted), '') IS NOT NULL
      GROUP BY 1
      ORDER BY count(*) DESC, 1
      LIMIT 25
    ) x
  )
) AS j;
`)

const outPath = resolve(
  process.cwd(),
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INSURER-001_ALIAS_COVERAGE_2026-12-12.json',
)
writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`)
console.log('Wrote', outPath)
console.log(JSON.stringify(report, null, 2))