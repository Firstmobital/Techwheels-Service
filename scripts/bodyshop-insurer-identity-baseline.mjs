#!/usr/bin/env node
/**
 * Read-only pre-implementation baseline for BODYSHOP-INSURER-001 unified identity work.
 * Captures insurer counts, recon claim-key prefixes, and settlement money totals for regression compare.
 */
import { spawnSync } from 'child_process'
import { existsSync, readFileSync, writeFileSync } from 'fs'
import { resolve } from 'path'

function loadEnvLocal() {
  const p = resolve(process.cwd(), '.env.local')
  if (!existsSync(p)) return
  for (const line of readFileSync(p, 'utf8').split('\n')) {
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
  if (res.status !== 0) {
    console.error(res.stderr || res.stdout)
    process.exit(1)
  }
  const raw = String(res.stdout ?? '').trim()
  return raw ? JSON.parse(raw) : null
}

loadEnvLocal()
if (!process.env.SUPABASE_DB_HOST || !process.env.SUPABASE_DB_PASSWORD) {
  console.error('Need SUPABASE_DB_HOST + SUPABASE_DB_PASSWORD in .env.local')
  process.exit(1)
}

const snapshot = psqlJson(`
SELECT json_build_object(
  'captured_at', now(),
  'active_cards', (SELECT count(*) FROM bodyshop_repair_cards WHERE COALESCE(overall_status,'active') <> 'cancelled'),
  'distinct_card_insurer', (SELECT count(DISTINCT nullif(btrim(insurance_company),'')) FROM bodyshop_repair_cards),
  'cards_co_on_policy_field', (SELECT count(*) FROM bodyshop_repair_cards WHERE insurance_company ~* ' c/o '),
  'policy_equals_invoice_account', (
    SELECT count(*)::int
    FROM bodyshop_settlements s
    JOIN bodyshop_repair_cards c ON c.id = s.repair_card_id
    WHERE nullif(btrim(c.insurance_company),'') IS NOT NULL
      AND nullif(btrim(s.invoice_account),'') IS NOT NULL
      AND btrim(c.insurance_company) = btrim(s.invoice_account)
  ),
  'recon_alias_rows', (SELECT count(*) FROM insurance_recon_insurer_aliases),
  'claim_status_rows', (SELECT count(*) FROM insurance_recon_claim_status WHERE match_key IS NOT NULL),
  'distinct_match_prefixes', (
    SELECT count(DISTINCT split_part(match_key,'|',1))
    FROM insurance_recon_claim_status WHERE match_key LIKE '%|%'
  ),
  'recovery_raw_filter_options', (
    SELECT count(DISTINCT nullif(btrim(c.insurance_company),''))::int
    FROM bodyshop_settlements s
    JOIN bodyshop_repair_cards c ON c.id = s.repair_card_id
    WHERE s.do_amount IS NOT NULL AND COALESCE(c.overall_status,'active') <> 'cancelled'
  ),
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
  )
);
`)

const outPath = resolve(
  process.cwd(),
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INSURER-001_IDENTITY_BASELINE_SNAPSHOT.json',
)
writeFileSync(outPath, `${JSON.stringify(snapshot, null, 2)}\n`)
console.log('Wrote baseline snapshot:', outPath)
console.log(JSON.stringify(snapshot, null, 2))