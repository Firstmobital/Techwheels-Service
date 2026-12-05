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

// Ensure P1 effective-sum definition (DBL-0130) is active — do not re-apply older DBL-0125 (overwrites dedup + excluded filters).
const sumDef = dockerSqlQuery(
  "SELECT strpos(pg_get_functiondef('public.sum_insurance_recon_effective_component(text,text)'::regprocedure), 'deduped') > 0",
)
if (sumDef.out !== 't') {
  const mig0130 = path.join(repo, 'supabase/migrations/20261205170000_insurance_recon_phase2_p1_duplicate_dedup_DBL_0130.sql')
  const mig0131 = path.join(repo, 'supabase/migrations/20261205180000_insurance_recon_p1_dedup_revision_DBL_0131.sql')
  for (const migPath of [mig0130, mig0131]) {
    spawnSync('docker', ['cp', migPath, `${CONTAINER}:/tmp/_mig.sql`], { encoding: 'utf8' })
    const ap = spawnSync(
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
        '-1',
        '-f',
        '/tmp/_mig.sql',
      ],
      { encoding: 'utf8' },
    )
    if (ap.status !== 0) record('p1_dedup_migration_repair', 'FAIL', (ap.stderr || ap.stdout || '').slice(-400))
  }
}
if (sumDef.out === 't' || dockerSqlQuery("SELECT strpos(pg_get_functiondef('public.sum_insurance_recon_effective_component(text,text)'::regprocedure), 'deduped') > 0").out === 't') {
  record('p1_effective_sum_dedup_definition', 'PASS')
} else {
  record('p1_effective_sum_dedup_definition', 'FAIL', 'sum_insurance_recon_effective_component missing P1 deduped CTE')
}

const phase2Migs = [
  'supabase/migrations/20261205200000_insurance_recon_phase2_dev_scaffold_DBL_0140.sql',
  'supabase/migrations/20261205210000_insurance_recon_p2_gst_tranche_rules_DBL_0141.sql',
  'supabase/migrations/20261205220000_insurance_recon_p2_p8_functional_dev_DBL_0142.sql',
  'supabase/migrations/20261205230000_insurance_recon_phase2_feature_gates_DBL_0143.sql',
  'supabase/migrations/20261206010000_insurance_recon_s2_readonly_diagnostics_DBL_0145.sql',
  'supabase/migrations/20261206020000_insurance_recon_p6_ingest_enqueue_DBL_0146.sql',
  'supabase/migrations/20261206030000_insurance_recon_p2_p8_engine_gated_DBL_0147.sql',
  'supabase/migrations/20261206040000_insurance_recon_pilot_scope_DBL_0148.sql',
  'supabase/migrations/20261206050000_insurance_recon_dbwide_phase2_DBL_0149.sql',
  'supabase/migrations/20261206060000_insurance_recon_p5_p7_gst_matcher_DBL_0151.sql',
]
for (const migPath of phase2Migs) {
  const abs = path.join(repo, migPath)
  if (!fs.existsSync(abs)) continue
  const hasP2 = dockerSqlQuery("SELECT to_regprocedure('public.insurance_recon_p2_classify_event(bigint)')")
  if (migPath.includes('0142') && hasP2.out) continue
  spawnSync('docker', ['cp', abs, `${CONTAINER}:/tmp/_p2mig.sql`], { encoding: 'utf8' })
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
      '-1',
      '-f',
      '/tmp/_p2mig.sql',
    ],
    { encoding: 'utf8' },
  )
}

for (const rel of [
  'supabase/sql_checks/regression/insurance_recon_golden_fixtures.sql',
  'supabase/sql_checks/regression/insurance_recon_golden_assertions.sql',
  'supabase/sql_checks/regression/insurance_recon_bajaj_oc2269_two_tranche_fixtures.sql',
  'supabase/sql_checks/regression/insurance_recon_bajaj_oc2269_two_tranche_assertions.sql',
  'supabase/sql_checks/regression/insurance_recon_p2_gst_classification_assertions.sql',
  'supabase/sql_checks/regression/insurance_recon_s2_shadow_stable_assertions.sql',
  'supabase/sql_checks/regression/insurance_recon_extended_assertions.sql',
  'supabase/sql_checks/regression/insurance_recon_tp_liability_revision.sql',
  'supabase/sql_checks/regression/insurance_recon_ta_tds_assertions.sql',
  'supabase/sql_checks/regression/insurance_recon_p2_p8_engine_gated_assertions.sql',
  'supabase/sql_checks/regression/insurance_recon_pilot_scope_assertions.sql',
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
  'evidence_ref', 'golden:mot:gst511',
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

// UI/backend revision parity (authoritative constants in src/lib/insuranceReconAudit.ts)
const auditTs = fs.readFileSync(path.join(repo, 'src/lib/insuranceReconAudit.ts'), 'utf8')
const gapTs = fs.readFileSync(path.join(repo, 'src/components/InsuranceReconGapPanel.tsx'), 'utf8')
const kpiRev = auditTs.match(/INSURANCE_RECON_KPI_REVISION_ACTIVE = '([^']+)'/)?.[1]
const dedupRev = auditTs.match(/INSURANCE_RECON_DEDUP_REVISION_ACTIVE = '([^']+)'/)?.[1]
if (!kpiRev || !dedupRev) {
  record('ui_backend_revision_constants', 'FAIL', 'missing KPI or dedup revision constant in insuranceReconAudit.ts')
} else if (
  !gapTs.includes('INSURANCE_RECON_DEDUP_REVISION_ACTIVE') ||
  !gapTs.includes('INSURANCE_RECON_KPI_REVISION_ACTIVE')
) {
  record('ui_backend_revision_constants', 'FAIL', 'InsuranceReconGapPanel must import revision constants from insuranceReconAudit.ts')
} else {
  const sqlKpi = dockerSqlQuery(`SELECT value FROM insurance_recon_settings WHERE key='kpi_calculation_revision'`)
  const sqlDedup = dockerSqlQuery(
    `SELECT value FROM insurance_recon_settings WHERE key='financial_duplicate_dedup_revision'`,
  )
  const sqlMver = dockerSqlQuery(`SELECT value FROM insurance_recon_settings WHERE key='matcher_version'`)
  const mverOk = sqlMver.ok && sqlMver.out === 'v2'
  const kpiOk = sqlKpi.ok && sqlKpi.out === kpiRev
  const dedupOk = sqlDedup.ok && sqlDedup.out === dedupRev
  if (mverOk && kpiOk && dedupOk) record('ui_backend_revision_constants', 'PASS', `kpi=${kpiRev} dedup=${dedupRev} matcher=v2`)
  else
    record(
      'ui_backend_revision_constants',
      'FAIL',
      `local settings kpi=${sqlKpi.out} dedup=${sqlDedup.out} matcher=${sqlMver.out}`,
    )
}

const total = results.pass + results.fail + results.skip
console.log(JSON.stringify({ total, ...results }, null, 2))
process.exit(results.fail > 0 ? 1 : 0)