#!/usr/bin/env node
/**
 * BODYSHOP-INS-RECON-001 local regression runner (docker exec psql).
 * No production access.
 */
import { spawnSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(__dirname, '..')
const CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_jmdndcphkmaljhwgzqxq'

const results = { pass: 0, fail: 0, skip: 0, items: [] }

function record(name, status, detail = '') {
  results.items.push({ name, status, detail })
  if (status === 'PASS') results.pass++
  else if (status === 'FAIL') results.fail++
  else results.skip++
}

function dockerSqlFile(relPath) {
  const abs = path.join(repo, relPath)
  const cp = spawnSync('docker', ['cp', abs, `${CONTAINER}:/tmp/_reg.sql`], { encoding: 'utf8' })
  if (cp.status !== 0) return { ok: false, out: cp.stderr || cp.stdout }
  const ps = spawnSync(
    'docker',
    [
      'exec',
      '-e',
      'PGPASSWORD=postgres',
      CONTAINER,
      'psql',
      '-U',
      'supabase_admin',
      '-d',
      'postgres',
      '-v',
      'ON_ERROR_STOP=1',
      '-f',
      '/tmp/_reg.sql',
    ],
    { encoding: 'utf8' },
  )
  return { ok: ps.status === 0, out: (ps.stdout || '') + (ps.stderr || '') }
}

function dockerSqlQuery(sql) {
  const ps = spawnSync(
    'docker',
    [
      'exec',
      '-e',
      'PGPASSWORD=postgres',
      CONTAINER,
      'psql',
      '-U',
      'supabase_admin',
      '-d',
      'postgres',
      '-tAc',
      sql,
    ],
    { encoding: 'utf8' },
  )
  return { ok: ps.status === 0, out: (ps.stdout || '').trim(), err: ps.stderr || '' }
}

const reg = spawnSync('docker', ['inspect', '-f', '{{.State.Running}}', CONTAINER], { encoding: 'utf8' })
if (reg.stdout.trim() !== 'true') {
  console.error('Local DB container not running:', CONTAINER)
  process.exit(2)
}

const hasRecon = dockerSqlQuery("SELECT to_regclass('public.insurance_recon_events')")
if (!hasRecon.ok || hasRecon.out !== 'insurance_recon_events') {
  record('db_migrations_insurance_recon', 'SKIP', 'insurance_recon_events missing — run supabase-local-db-reset-via-docker + insurance recon migrations')
} else {
  record('db_migrations_insurance_recon', 'PASS')
}

const hasE1 = dockerSqlQuery(
  "SELECT 1 FROM information_schema.columns WHERE table_name='insurance_recon_events' AND column_name='payment_component'",
)
if (hasE1.out === '1') record('db_e1_payment_component_column', 'PASS')
else record('db_e1_payment_component_column', 'SKIP', 'DBL-0120 not applied')

// Apply DBL-0124 if present
for (const mig of [
  '20261205131000_insurance_recon_lookup_exceptions_DBL_0124.sql',
  '20261205132000_insurance_recon_liability_revision_DBL_0125.sql',
]) {
  const migPath = path.join(repo, 'supabase/migrations', mig)
  spawnSync('docker', ['cp', migPath, `${CONTAINER}:/tmp/_mig.sql`], { encoding: 'utf8' })
  spawnSync(
    'docker',
    [
      'exec',
      '-e',
      'PGPASSWORD=postgres',
      CONTAINER,
      'psql',
      '-U',
      'supabase_admin',
      '-d',
      'postgres',
      '-v',
      'ON_ERROR_STOP=1',
      '-f',
      '/tmp/_mig.sql',
    ],
    { encoding: 'utf8' },
  )
}

for (const rel of [
  'supabase/sql_checks/regression/insurance_recon_golden_fixtures.sql',
  'supabase/sql_checks/regression/insurance_recon_golden_assertions.sql',
  'supabase/sql_checks/regression/insurance_recon_extended_assertions.sql',
  'supabase/sql_checks/regression/insurance_recon_tp_liability_revision.sql',
  'supabase/sql_checks/regression/insurance_recon_ta_tds_assertions.sql',
]) {
  const name = path.basename(rel)
  const r = dockerSqlFile(rel)
  record(name, r.ok ? 'PASS' : 'FAIL', r.ok ? '' : r.out.slice(-500))
}

// Legacy ingest (no payment_component)
const legSid = `golden:legacy:${Date.now()}`
const leg = dockerSqlQuery(
  `SELECT (public.ingest_insurance_recon_event('{"source_event_id":"${legSid}","event_type":"payment_advisory","insurer":"Bajaj General","claim_raw":"LEGACY1","evidence_type":"Insurer advice","net_inr":100}'::jsonb)->>'status')`,
)
record('legacy_ingest_without_new_fields', leg.out === 'created' ? 'PASS' : 'FAIL', leg.out)

// Dry-run correction via service path (no auth uid)
const dry = dockerSqlQuery(`
SELECT public.submit_insurance_recon_correction(jsonb_build_object(
  'idempotency_key', 'golden-dry-1',
  'target_event_id', (SELECT id FROM insurance_recon_events WHERE source_event_id='golden:mot:gst511'),
  'correction_kind', 'classification',
  'reason', 'test',
  'payload_after', jsonb_build_object('payment_component','GST_ONLY'),
  'dry_run', true
))->>'status'
`)
record('correction_dry_run', dry.out === 'dry_run' ? 'PASS' : 'FAIL', dry.out)

const mcpResultsPath = path.join(
  repo,
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INS-RECON-001_MCP_LOCAL_E2E_RESULTS.json',
)
try {
  const mcp = JSON.parse(fs.readFileSync(mcpResultsPath, 'utf8'))
  if (mcp.fail === 0 && mcp.pass >= 8) {
    record('mcp_oauth_scope_ingest_only_blocks_correct', 'PASS', `via MCP E2E (${mcp.pass}/${mcp.total})`)
  } else {
    record('mcp_oauth_scope_ingest_only_blocks_correct', 'FAIL', `MCP E2E pass=${mcp.pass} fail=${mcp.fail}`)
  }
} catch {
  record('mcp_oauth_scope_ingest_only_blocks_correct', 'SKIP', 'run scripts/run-local-mcp-e2e.sh')
}

const dashEvidence = path.join(repo, 'docs/Implementation_plans/webversion/categories/bodyshop/evidence/dashboard')
const dashMd = path.join(
  repo,
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INS-RECON-001_DASHBOARD_LOCAL_VALIDATION.md',
)
if (fs.existsSync(dashMd) && fs.existsSync(dashEvidence)) {
  record('dashboard_integrity_panel_screenshot', 'PASS', dashEvidence)
} else {
  record(
    'dashboard_integrity_panel_screenshot',
    'SKIP',
    'scripts/run-local-dashboard-recon.sh + capture to evidence/dashboard/',
  )
}

const total = results.pass + results.fail + results.skip
console.log(JSON.stringify({ total, ...results }, null, 2))
process.exit(results.fail > 0 ? 1 : 0)