#!/usr/bin/env node
/**
 * Generates supplemental alias INSERTs for BODYSHOP-INSURER-001 from production distinct strings.
 */
import { spawnSync } from 'child_process'
import { readFileSync, writeFileSync } from 'fs'
import { resolve } from 'path'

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
  if (res.status !== 0) throw new Error(res.stderr || res.stdout)
  return String(res.stdout ?? '').trim()
}

function compact(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]/g, '')
}

function stripCo(s) {
  const lower = String(s).trim().toLowerCase()
  const before = (lower.split(/\s+c\/o\s+/)[0] ?? lower).replace(/^m\/s\.?\s+/, '').replace(/^the\s+/, '').trim()
  return before.replace(/\s+/g, ' ')
}

function inferCompany(stripped) {
  const s = stripped.toLowerCase()
  if (!s) return null
  if (s.includes('acko')) return 'ACKO'
  if (/go\s*digit|godigit/.test(s) || s === 'digit') return 'Go Digit'
  if (s.includes('icici')) return 'ICICI Lombard'
  if (s.includes('hdfc') && !s.includes('hdfc group')) return 'HDFC ERGO'
  if (s.includes('zuno')) return 'Zuno'
  if (s.includes('tata') && s.includes('aig')) return 'Tata AIG'
  if (s.includes('iffco')) return 'IFFCO Tokio'
  if (s.includes('bajaj')) return 'Bajaj General'
  if (s.includes('chola') || s.includes('cholamandalam')) return 'Chola MS'
  if (s.includes('kotak') || s.includes('zurich')) return 'Zurich Kotak'
  if (s.includes('universal') && s.includes('sompo')) return 'Universal Sompo'
  if (s.includes('united india')) return 'United India'
  if (s.includes('new india')) return 'New India'
  if (s.includes('national insurance')) return 'National Insurance'
  if (s.includes('royal sundaram')) return 'Royal Sundaram'
  if (s.includes('oriental')) return 'Oriental Insurance'
  if (s.includes('reliance')) return 'Reliance General'
  if (s.includes('sbi')) return 'SBI General'
  if (s.includes('liberty')) return 'Liberty General'
  if (s.includes('magma')) return 'Magma General'
  if (s.includes('generali')) return 'Generali Central'
  if (s.includes('future generali')) return 'Future Generali'
  if (s.includes('shriram')) return 'Shriram General'
  return null
}

loadEnv()

const rawLines = psql(`
SELECT DISTINCT v FROM (
  SELECT nullif(btrim(insurance_company),'') AS v FROM bodyshop_repair_cards
  UNION
  SELECT nullif(btrim(invoice_account),'') FROM bodyshop_settlements
  UNION
  SELECT canonical_insurer FROM insurance_recon_insurer_aliases
  UNION
  SELECT split_part(match_key,'|',1) FROM insurance_recon_claim_status WHERE match_key LIKE '%|%'
) s WHERE v IS NOT NULL ORDER BY 1;
`).split('\n').filter(Boolean)

const aliasMap = new Map()
for (const raw of rawLines) {
  const stripped = stripCo(raw)
  const company = inferCompany(stripped) ?? inferCompany(raw)
  if (!company) continue
  for (const key of [raw.trim().toLowerCase(), stripped.toLowerCase()].filter(Boolean)) {
    if (!aliasMap.has(key)) aliasMap.set(key, company)
  }
}

const rows = [...aliasMap.entries()].map(([alias_key, company]) => ({
  company,
  alias_key,
  alias_key_compact: compact(alias_key),
}))

const outSql = `-- AUTO-GENERATED supplemental aliases
INSERT INTO public.settings_insurance_company_aliases (company_id, alias_key, alias_key_compact, source_kind)
SELECT c.id, s.alias_key, s.alias_key_compact, 'production_seed'
FROM (
${rows
  .map(
    (r) =>
      `  SELECT '${r.company.replace(/'/g, "''")}'::text AS display_name, '${r.alias_key.replace(/'/g, "''")}'::text AS alias_key, '${r.alias_key_compact.replace(/'/g, "''")}'::text AS alias_key_compact`,
  )
  .join('\n  UNION ALL\n')}
) s
JOIN public.settings_insurance_companies c ON lower(btrim(c.display_name)) = lower(btrim(s.display_name))
ON CONFLICT (alias_key) DO NOTHING;

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT id FROM public.bodyshop_repair_cards ORDER BY id LOOP
    PERFORM public.refresh_bodyshop_insurer_identity(r.id);
  END LOOP;
END $$;
`

const outPath = resolve(process.cwd(), 'supabase/migrations/20261212143001_bodyshop_insurer_alias_production_seed.sql')
writeFileSync(outPath, outSql + '\n')
console.log('Wrote', outPath, 'rows', rows.length)