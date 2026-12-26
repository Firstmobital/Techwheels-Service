#!/usr/bin/env node
/**
 * Controlled multi-insurer production pilot (service role + management SQL apply).
 *
 *   node scripts/insurance-recon-pilot-production.mjs deploy-infra
 *   node scripts/insurance-recon-pilot-production.mjs activate
 *   node scripts/insurance-recon-pilot-production.mjs validate
 *   node scripts/insurance-recon-pilot-production.mjs rollback
 *   node scripts/insurance-recon-pilot-production.mjs status
 */
import { createClient } from '@supabase/supabase-js'
import { readFileSync, writeFileSync, existsSync } from 'fs'
import { resolve } from 'path'
import { spawnSync } from 'child_process'
import { p2MainGstTds, close } from './insurance-recon-p2-sim-lib.mjs'

const PILOT_CFG = resolve(
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INS-RECON-001_PILOT_MATCH_KEYS.json',
)
const OUT_DIR = resolve(
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence',
)
const MIGS_PILOT = [
  'supabase/migrations/20261206020000_insurance_recon_p6_ingest_enqueue_DBL_0146.sql',
  'supabase/migrations/20261206040000_insurance_recon_pilot_scope_DBL_0148.sql',
]

function loadEnvLocal() {
  const p = resolve(process.cwd(), '.env.local')
  if (!existsSync(p)) return
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, '')
  }
}

function pilotConfig() {
  const raw = JSON.parse(readFileSync(PILOT_CFG, 'utf8'))
  return raw
}

async function client() {
  loadEnvLocal()
  const url = process.env.VITE_SUPABASE_URL
  const key = process.env.VITE_SUPABASE_SERVICE_KEY
  if (!url || !key) throw new Error('Need VITE_SUPABASE_URL + VITE_SUPABASE_SERVICE_KEY')
  return createClient(url, key)
}

async function resolveControlKeys(sb, cfg) {
  const keys = [...cfg.control_keys]
  const resolved = []
  for (const k of keys) {
    const { data } = await sb.from('insurance_recon_claim_status').select('match_key').eq('match_key', k).maybeSingle()
    if (data) resolved.push(k)
  }
  if (resolved.length >= 3) return resolved
  const { data: sample } = await sb
    .from('insurance_recon_claim_status')
    .select('match_key')
    .gte('last_event_at', '2026-03-01T00:00:00+05:30')
    .limit(80)
  for (const r of sample ?? []) {
    if (cfg.pilot_keys.includes(r.match_key)) continue
    if (resolved.includes(r.match_key)) continue
    resolved.push(r.match_key)
    if (resolved.length >= 5) break
  }
  return [...new Set(resolved)].slice(0, 5)
}

async function deployInfra() {
  loadEnvLocal()
  const token = process.env.SUPABASE_MANAGEMENT_TOKEN || process.env.SUPABASE_ACCESS_TOKEN
  if (!token) throw new Error('Need SUPABASE_MANAGEMENT_TOKEN for deploy-infra')
  const apply = spawnSync('node', ['scripts/apply-sql-files.mjs', ...MIGS_PILOT], {
    cwd: resolve('.'),
    encoding: 'utf8',
    env: { ...process.env, SUPABASE_MANAGEMENT_TOKEN: token },
  })
  spawnSync(
    'node',
    ['scripts/insurance-recon-record-migration-ledger.mjs', '20261206020000', '20261206040000'],
    { cwd: resolve('.'), encoding: 'utf8' },
  )
  const out = {
    at: new Date().toISOString(),
    apply_status: apply.status,
    stderr: (apply.stderr || '').slice(-600),
  }
  writeFileSync(resolve(OUT_DIR, 'BODYSHOP-INS-RECON-001_PILOT_INFRA_DEPLOY.json'), JSON.stringify(out, null, 2))
  console.log(JSON.stringify(out))
  if (apply.status !== 0) process.exit(1)
}

async function activate() {
  const sb = await client()
  const cfg = pilotConfig()
  const runId = `pilot-${cfg.revision}-${new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })}`
  const control = await resolveControlKeys(sb, cfg)

  const { data: begin, error: e1 } = await sb.rpc('insurance_recon_pilot_begin_run', {
    p_run_id: runId,
    p_match_keys: cfg.pilot_keys,
    p_control_keys: control,
  })
  if (e1) throw e1

  await sb
    .from('insurance_recon_settings')
    .upsert({ key: 'phase2_p6_recalc_queue_active', value: 'true' })

  const { data: refreshed, error: e2 } = await sb.rpc('insurance_recon_pilot_refresh_keys', {
    p_match_keys: cfg.pilot_keys,
  })
  if (e2) throw e2

  const report = {
    at: new Date().toISOString(),
    run_id: runId,
    pilot_keys: cfg.pilot_keys.length,
    control_keys: control,
    begin,
    refreshed,
    p6_recalc_queue: true,
    pilot_active: true,
  }
  writeFileSync(resolve(OUT_DIR, 'BODYSHOP-INS-RECON-001_PILOT_ACTIVATION.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
}

async function validate() {
  const sb = await client()
  const cfg = pilotConfig()
  const { data: settings } = await sb.from('insurance_recon_settings').select('key, value').like('key', 'phase2_%')
  const { data: dedupSetting } = await sb
    .from('insurance_recon_settings')
    .select('value')
    .eq('key', 'financial_duplicate_dedup')
    .maybeSingle()
  const dedupOn = ['true', '1', 'yes', 'on'].includes(String(dedupSetting?.value ?? '').toLowerCase())

  const impactBefore = existsSync(resolve(OUT_DIR, 'BODYSHOP-INS-RECON-001_P2_FINANCIAL_IMPACT.json'))
    ? JSON.parse(readFileSync(resolve(OUT_DIR, 'BODYSHOP-INS-RECON-001_P2_FINANCIAL_IMPACT.json'), 'utf8'))
    : null

  const rows = []
  let sqlSimMismatches = 0
  let csSqlMismatches = 0
  let pilotDeltaMain = 0
  let pilotDeltaGst = 0
  let evidenceValidated = 0

  for (const match_key of cfg.pilot_keys) {
    const { data: bundle, error } = await sb.rpc('insurance_recon_pilot_effective_bundle', { p_match_key: match_key })
    if (error) throw error
    const { data: events } = await sb
      .from('insurance_recon_events')
      .select(
        'id, event_type, payment_component, net_inr, net_advised_inr, gst_inr, tds_inr, utr, payment_date, excluded_from_post, effective_status, source_event_id, gmail_references, payment_notes, payload',
      )
      .eq('match_key', match_key)
    const { data: cs } = await sb
      .from('insurance_recon_claim_status')
      .select('effective_main, effective_gst, effective_tds, integrity_flags')
      .eq('match_key', match_key)
      .maybeSingle()

    const sim = p2MainGstTds(events ?? [], dedupOn)
    const sqlOk =
      close(bundle.main_inr, sim.main) && close(bundle.gst_inr, sim.gst) && close(bundle.tds_inr, sim.tds)
    const csOk =
      close(cs?.effective_main, bundle.main_inr) &&
      close(cs?.effective_gst, bundle.gst_inr) &&
      close(cs?.effective_tds, bundle.tds_inr)
    if (!sqlOk) sqlSimMismatches++
    if (!csOk) csSqlMismatches++

    const prodBefore = impactBefore?.top_deltas?.find((d) => d.match_key === match_key)
    const deltaMain =
      prodBefore != null
        ? Number(prodBefore.delta?.main ?? 0)
        : Number(cs?.effective_main ?? 0) - sim.main
    pilotDeltaMain += deltaMain
    pilotDeltaGst += prodBefore != null ? Number(prodBefore.delta?.gst ?? 0) : Number(cs?.effective_gst ?? 0) - sim.gst

    if (events?.length) evidenceValidated++

    rows.push({
      match_key,
      sql: bundle,
      sim,
      sql_matches_sim: sqlOk,
      claim_status_matches_sql: csOk,
      claim_status: cs,
      pre_pilot_sim_delta_main: prodBefore?.delta?.main ?? null,
    })
  }

  const control = await resolveControlKeys(sb, cfg)
  const controlStable = []
  for (const k of control) {
    const { data: before } = await sb
      .from('insurance_recon_pilot_claim_snapshots')
      .select('claim_status')
      .eq('match_key', k)
      .eq('snapshot_kind', 'before')
      .order('id', { ascending: false })
      .limit(1)
      .maybeSingle()
    const { data: now } = await sb
      .from('insurance_recon_claim_status')
      .select('effective_main, effective_gst, effective_tds')
      .eq('match_key', k)
      .maybeSingle()
    const b = before?.claim_status
    const stable =
      close(b?.effective_main, now?.effective_main) &&
      close(b?.effective_gst, now?.effective_gst) &&
      close(b?.effective_tds, now?.effective_tds)
    controlStable.push({ match_key: k, stable, before: b, now })
  }

  const fullAgg = impactBefore?.aggregate_delta_inr
  const report = {
    at: new Date().toISOString(),
    settings: Object.fromEntries((settings ?? []).map((r) => [r.key, r.value])),
    pilot_keys: cfg.pilot_keys.length,
    sql_sim_mismatches: sqlSimMismatches,
    claim_status_sql_mismatches: csSqlMismatches,
    sql_sim_pass: sqlSimMismatches === 0,
    claim_status_sql_pass: csSqlMismatches === 0,
    evidence_keys_with_events: evidenceValidated,
    pilot_pre_refresh_delta_main_inr: pilotDeltaMain,
    pilot_pre_refresh_delta_gst_inr: pilotDeltaGst,
    full_population_sim_delta_main_inr: fullAgg?.main ?? null,
    pilot_share_of_main_delta_pct:
      fullAgg?.main != null && fullAgg.main !== 0 ? (pilotDeltaMain / fullAgg.main) * 100 : null,
    fifteen_lakh_validation:
      'Pre-pilot delta on pilot keys measures production vs P2-sim (evidence-backed). Post-pilot claim_status effective_* should align with SQL bundle for pilot keys.',
    control_keys_stable: controlStable.every((c) => c.stable),
    control_detail: controlStable,
    rows,
    pass:
      sqlSimMismatches === 0 &&
      csSqlMismatches === 0 &&
      controlStable.every((c) => c.stable) &&
      settings?.find((s) => s.key === 'phase2_pilot_active')?.value === 'true',
  }

  writeFileSync(resolve(OUT_DIR, 'BODYSHOP-INS-RECON-001_PILOT_VALIDATION.json'), JSON.stringify(report, null, 2))
  console.log(
    JSON.stringify({
      pass: report.pass,
      sql_sim_pass: report.sql_sim_pass,
      control_stable: report.control_keys_stable,
      pilot_delta_main: pilotDeltaMain,
      full_delta_main: fullAgg?.main,
    }),
  )
  if (!report.pass) process.exit(1)
}

async function rollback() {
  const sb = await client()
  const { data: runRow } = await sb
    .from('insurance_recon_settings')
    .select('value')
    .eq('key', 'phase2_pilot_run_id')
    .maybeSingle()
  const runId = runRow?.value || ''
  if (!runId) throw new Error('No phase2_pilot_run_id — nothing to rollback')

  const { data, error } = await sb.rpc('insurance_recon_pilot_rollback', { p_run_id: runId })
  if (error) throw error

  await sb.from('insurance_recon_settings').upsert({ key: 'phase2_p6_recalc_queue_active', value: 'false' })

  writeFileSync(resolve(OUT_DIR, 'BODYSHOP-INS-RECON-001_PILOT_ROLLBACK.json'), JSON.stringify({ at: new Date().toISOString(), data }, null, 2))
  console.log(JSON.stringify(data))
}

async function status() {
  const sb = await client()
  const { data: settings } = await sb.from('insurance_recon_settings').select('key, value').like('key', 'phase2_%')
  const { count: q } = await sb.from('insurance_recon_recalc_queue').select('id', { count: 'exact', head: true })
  console.log(JSON.stringify({ settings: Object.fromEntries((settings ?? []).map((r) => [r.key, r.value])), recalc_queue_rows: q }))
}

const cmd = process.argv[2] || 'status'
const handlers = { 'deploy-infra': deployInfra, activate, validate, rollback, status }
if (!handlers[cmd]) {
  console.error('Usage: deploy-infra | activate | validate | rollback | status')
  process.exit(2)
}
handlers[cmd]().catch((e) => {
  console.error(e)
  process.exit(1)
})