#!/usr/bin/env node
/**
 * Phase 2 P1 controlled production pilot: snapshot → enable dedup → refresh pilot keys only.
 * Usage: node scripts/insurance-recon-phase2-p1-pilot-execute.mjs [--apply] [--rollback]
 */
import { readFileSync, existsSync, writeFileSync, mkdirSync } from 'fs'
import { resolve } from 'path'
import { createHash } from 'crypto'
import { spawnSync } from 'child_process'

const SHADOW = resolve(
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INS-RECON-001_PHASE2_P1_SHADOW.json',
)
const MANIFEST_OUT = resolve(
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INS-RECON-001_P1_PILOT_RECOVERY_MANIFEST.json',
)
const REPORT_OUT = resolve(
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INS-RECON-001_PHASE2_P1_PILOT_EXECUTION_REPORT.md',
)

const GOLDEN = [
  'ICICI Lombard|MOT18182634',
  'Tata AIG|TP20038298',
  'Tata AIG|3001672209',
  'SBI General|MVO4114047',
]

function loadEnvLocal() {
  const p = resolve(process.cwd(), '.env.local')
  if (!existsSync(p)) return
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, '')
  }
}

loadEnvLocal()
const apply = process.argv.includes('--apply')
const rollback = process.argv.includes('--rollback')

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
  return JSON.parse(psql(sql))
}

const shadow = JSON.parse(readFileSync(SHADOW, 'utf8'))
const dupKeys = [...new Set((shadow.utr_duplicate_groups ?? []).map((g) => g.match_key))]
const pilotKeys = [...new Set([...GOLDEN, ...dupKeys])].sort()

function statusForKeys(keys) {
  if (!keys.length) return []
  const inList = keys.map((k) => `'${k.replace(/'/g, "''")}'`).join(',')
  return psqlJson(`
    SELECT coalesce(jsonb_agg(to_jsonb(cs) ORDER BY cs.match_key), '[]'::jsonb)::text
    FROM public.insurance_recon_claim_status cs WHERE cs.match_key IN (${inList});
  `)
}

function settingsSnap() {
  return psqlJson(`
    SELECT coalesce(jsonb_agg(to_jsonb(s)), '[]'::jsonb)::text
    FROM public.insurance_recon_settings s
    WHERE s.key IN (
      'financial_duplicate_dedup','financial_duplicate_dedup_revision',
      'kpi_calculation_revision','matcher_version','match_key_canonical_ingest'
    );
  `)
}

function healthSnap() {
  return psqlJson(`SELECT public.get_insurance_recon_ingest_health()::text;`)
}

function watermark() {
  return psqlJson(`
    SELECT json_build_object(
      'latest_event_id', (SELECT max(id) FROM public.insurance_recon_events e
        WHERE public.insurance_recon_event_is_operational(e.source_event_id)),
      'last_ingest', (SELECT max(ingested_at) FROM public.insurance_recon_events e
        WHERE public.insurance_recon_event_is_operational(e.source_event_id))
    )::text;
  `)
}

const safety = {
  dedup_scoped_to_match_key: true,
  null_utr_fingerprint_null_count: Number(
    psql(`
      SELECT count(*) FROM public.insurance_recon_events e
      WHERE e.effective_status = 'active' AND e.event_type = 'payment_advisory'
        AND nullif(btrim(e.utr), '') IS NULL
        AND public.insurance_recon_event_is_operational(e.source_event_id);
    `),
  ),
  utr_580491447_match_key_count: Number(
    psql(`
      SELECT count(DISTINCT match_key) FROM public.insurance_recon_events
      WHERE utr = '580491447' AND effective_status = 'active';
    `),
  ),
  payment_date_excluded_rationale:
    'Schedule vs advice rows share UTR+amount; different pay dates must still dedupe within same claim.',
}

const beforeStatus = statusForKeys(pilotKeys)
const manifest = {
  captured_at: new Date().toISOString(),
  pilot_keys: pilotKeys,
  pilot_key_count: pilotKeys.length,
  settings: settingsSnap(),
  ingest_watermark: watermark(),
  claim_status_before: beforeStatus,
  safety_checks: safety,
}
writeFileSync(MANIFEST_OUT, JSON.stringify(manifest, null, 2) + '\n')

if (rollback && apply) {
  psql(`UPDATE public.insurance_recon_settings SET value = 'false' WHERE key = 'financial_duplicate_dedup';`)
  for (const k of pilotKeys) {
    psql(`SELECT public.refresh_insurance_recon_match('${k.replace(/'/g, "''")}');`)
  }
  console.log('Rollback: dedup disabled, pilot keys refreshed')
  process.exit(0)
}

if (!apply) {
  console.log(JSON.stringify({ dry_run: true, pilot_keys: pilotKeys.length, manifest: MANIFEST_OUT }, null, 2))
  process.exit(0)
}

psql(`UPDATE public.insurance_recon_settings SET value = 'true' WHERE key = 'financial_duplicate_dedup';`)

const refreshResults = []
for (const k of pilotKeys) {
  try {
    psql(`SELECT public.refresh_insurance_recon_match('${k.replace(/'/g, "''")}');`)
    refreshResults.push({ match_key: k, ok: true })
  } catch (e) {
    refreshResults.push({ match_key: k, ok: false, error: String(e.message || e) })
  }
}

const afterStatus = statusForKeys(pilotKeys)
const sbi = afterStatus.find((r) => r.match_key === 'SBI General|MVO4114047')
const sbiPass =
  sbi &&
  Math.abs(Number(sbi.suggested_main ?? sbi.effective_main ?? 0) - 269875.81) < 0.02 &&
  Math.abs(Number(sbi.suggested_tds ?? sbi.effective_tds ?? 0) - 4653) < 0.02 &&
  Math.abs(Number(sbi.effective_liability_inr ?? 0) - 274528.81) < 0.02

const eventsPreserved =
  Number(
    psql(`
      SELECT count(*) FROM public.insurance_recon_events
      WHERE id IN (75, 2806, 319) AND effective_status = 'active';
    `),
  ) === 3

const failed = refreshResults.filter((r) => !r.ok)
const pilotPass = failed.length === 0 && sbiPass && eventsPreserved

if (!pilotPass) {
  psql(`UPDATE public.insurance_recon_settings SET value = 'false' WHERE key = 'financial_duplicate_dedup';`)
  for (const k of pilotKeys) {
    psql(`SELECT public.refresh_insurance_recon_match('${k.replace(/'/g, "''")}');`)
  }
}

const report = `# Phase 2 P1 production pilot execution report

**Generated:** ${new Date().toISOString()}  
**Pilot result:** ${pilotPass ? '**PASS**' : '**FAIL — dedup rolled back**'}

## Activation
- \`financial_duplicate_dedup\`: ${pilotPass ? '**true** (pilot)' : 'false (reverted)'}
- Revision: \`20261205-dbl-0130\`
- Keys refreshed: **${pilotKeys.length}**
- Failed refreshes: **${failed.length}**

## SBI MVO4114047
- Main: **${sbi?.suggested_main ?? '—'}** (expected ₹2,69,875.81)
- TDS: **${sbi?.suggested_tds ?? '—'}** (expected ₹4,653)
- Liability: **${sbi?.effective_liability_inr ?? '—'}** (expected ₹2,74,528.81)
- Events 75/2806/319 preserved: **${eventsPreserved}**

## Recovery manifest
- ${MANIFEST_OUT.split('/').pop()} (no full event payload committed)

## Operational health
\`\`\`json
${JSON.stringify(healthSnap(), null, 2)}
\`\`\`

## GO / NO-GO batched historical refresh
${pilotPass ? '**GO for approval** of controlled batched refresh (non-pilot keys only after sign-off).' : '**NO-GO** — fix failures before re-attempt.'}
`
writeFileSync(REPORT_OUT, report)

const snapDir = resolve(
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/recovery_snapshots',
)
mkdirSync(snapDir, { recursive: true })
const fullSnapPath = resolve(snapDir, `p1-pilot-pre-activate-${new Date().toISOString().replace(/[:.]/g, '-')}.json`)
writeFileSync(
  fullSnapPath,
  JSON.stringify({ ...manifest, after_status: afterStatus, refresh_results: refreshResults }, null, 2),
)
const digest = createHash('sha256').update(readFileSync(fullSnapPath)).digest('hex')

console.log(
  JSON.stringify(
    {
      pilot_pass: pilotPass,
      manifest: MANIFEST_OUT,
      report: REPORT_OUT,
      full_snapshot_sha256: digest,
      full_snapshot_path: fullSnapPath,
    },
    null,
    2,
  ),
)
process.exit(pilotPass ? 0 : 1)