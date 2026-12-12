#!/usr/bin/env node
/**
 * Full row-level recon + financial regression for BODYSHOP-INSURER-001.
 * Compares current production state to baseline snapshot JSON.
 */
import { readFileSync } from 'fs'
import { resolve } from 'path'
import { spawnSync } from 'child_process'

function loadEnv() {
  const p = resolve(process.cwd(), '.env.local')
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, '')
  }
}

function psql(sql) {
  const res = spawnSync(
    'psql',
    ['-h', process.env.SUPABASE_DB_HOST, '-U', process.env.SUPABASE_DB_USER, '-d', process.env.SUPABASE_DB_NAME, '-t', '-A', '-c', sql],
    { encoding: 'utf8', env: { ...process.env, PGPASSWORD: process.env.SUPABASE_DB_PASSWORD } },
  )
  if (res.status !== 0) {
    console.error(res.stderr || res.stdout)
    process.exit(1)
  }
  return String(res.stdout ?? '').trim()
}

function claimStatusSha256() {
  const copySql = `COPY (
  SELECT repair_card_id, match_key, match_confidence, coalesce(exception_codes::text,'')
  FROM insurance_recon_claim_status
  ORDER BY match_key, repair_card_id
) TO STDOUT;`
  const res = spawnSync(
    'psql',
    ['-h', process.env.SUPABASE_DB_HOST, '-U', process.env.SUPABASE_DB_USER, '-d', process.env.SUPABASE_DB_NAME, '-c', copySql],
    { encoding: 'utf8', env: { ...process.env, PGPASSWORD: process.env.SUPABASE_DB_PASSWORD } },
  )
  if (res.status !== 0) {
    console.error(res.stderr || res.stdout)
    process.exit(1)
  }
  const hash = spawnSync('shasum', ['-a', '256'], { input: res.stdout, encoding: 'utf8' })
  if (hash.status !== 0) process.exit(1)
  return String(hash.stdout).trim().split(/\s+/)[0]
}

loadEnv()

const baselinePath = resolve(
  process.cwd(),
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INSURER-001_IDENTITY_BASELINE_SNAPSHOT.json',
)
const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'))

const claimSha = claimStatusSha256()

const totals = JSON.parse(
  psql(`
SELECT json_build_object(
  'claim_status_rows', (SELECT count(*) FROM insurance_recon_claim_status WHERE match_key IS NOT NULL),
  'distinct_match_prefixes', (SELECT count(DISTINCT split_part(match_key,'|',1)) FROM insurance_recon_claim_status WHERE match_key LIKE '%|%'),
  'recovery_settlement_totals', (
    SELECT json_build_object(
      'invoice_amount', coalesce(sum(s.invoice_amount),0),
      'insurance_due', coalesce(sum(s.insurance_due_amount),0),
      'do_amount', coalesce(sum(s.do_amount),0),
      'customer_remaining', coalesce(sum(s.customer_remaining_amount),0)
    )
    FROM bodyshop_settlements s
    JOIN bodyshop_repair_cards c ON c.id = s.repair_card_id
    WHERE s.do_amount IS NOT NULL AND COALESCE(c.overall_status,'active') <> 'cancelled'
  ),
  'identity_resolved', (
    SELECT count(*) FROM bodyshop_insurer_identity WHERE business_company_id IS NOT NULL
  ),
  'identity_unresolved', (
    SELECT count(*) FROM bodyshop_insurer_identity WHERE business_company_id IS NULL AND resolution_status NOT IN ('non_insurance')
  ),
  'business_filter_options', (
    SELECT count(DISTINCT business_company_id) FROM bodyshop_insurer_identity
    WHERE business_company_id IS NOT NULL
  )
);
`),
)

const report = {
  claim_status_sha256: claimSha,
  claim_status_row_count: Number(totals.claim_status_rows),
  totals,
  baseline_recovery_totals: baseline.recovery_settlement_totals,
  baseline_claim_status_sha256: baseline.claim_status_sha256 ?? null,
  financial_ok:
    JSON.stringify(totals.recovery_settlement_totals) === JSON.stringify(baseline.recovery_settlement_totals),
  claim_count_ok: Number(totals.claim_status_rows) === Number(baseline.claim_status_rows),
  prefix_count_ok: Number(totals.distinct_match_prefixes) === Number(baseline.distinct_match_prefixes),
  claim_sha_ok: !baseline.claim_status_sha256 || claimSha === baseline.claim_status_sha256,
}

console.log(JSON.stringify(report, null, 2))
if (!report.financial_ok || !report.claim_count_ok || !report.prefix_count_ok || !report.claim_sha_ok) {
  process.exit(2)
}