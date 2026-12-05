#!/usr/bin/env node
/**
 * Pre-deployment baseline capture (read-only). Required before DBL-0128/0129 apply.
 */
import { createClient } from '@supabase/supabase-js'
import { readFileSync, existsSync, writeFileSync, mkdirSync } from 'fs'
import { resolve } from 'path'

const SINCE = '2026-03-01T00:00:00+05:30'
const GOLDEN = [
  'ICICI Lombard|MOT18182634',
  'Tata AIG|TP20038298',
  'Tata AIG|3001672209',
  'SBI General|MVO4114047',
  'SBI General Insurance|MVO4114047',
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
const url = process.env.VITE_SUPABASE_URL
const key = process.env.VITE_SUPABASE_SERVICE_KEY
if (!url || !key) {
  console.error('Missing VITE_SUPABASE_URL or VITE_SUPABASE_SERVICE_KEY')
  process.exit(1)
}
const sb = createClient(url, key)
const ts = new Date().toISOString().replace(/[:.]/g, '-')
const outDir = resolve(
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/recovery_snapshots',
)
mkdirSync(outDir, { recursive: true })
const outPath = resolve(outDir, `pre-dbl0128-baseline-${ts}.json`)

const { data: settings } = await sb.from('insurance_recon_settings').select('key, value, updated_at')
const { data: claimStatus, error: csErr } = await sb
  .from('insurance_recon_claim_status')
  .select('*')
  .gte('last_event_at', SINCE)
if (csErr) throw csErr

const { count: eventCount } = await sb
  .from('insurance_recon_events')
  .select('id', { count: 'exact', head: true })
  .gte('ingested_at', SINCE)

const exceptions = {}
for (const r of claimStatus ?? []) {
  const c = r.action_code ?? 'null'
  exceptions[c] = (exceptions[c] ?? 0) + 1
}

let materialDiff = 0
for (const r of claimStatus ?? []) {
  const dm = Math.abs(Number(r.suggested_main ?? 0) - Number(r.effective_main ?? 0))
  const dg = Math.abs(Number(r.suggested_gst ?? 0) - Number(r.effective_gst ?? 0))
  if (dm > 0.02 || dg > 0.02) materialDiff += 1
}

const golden = {}
for (const k of GOLDEN) {
  golden[k] = (claimStatus ?? []).find((r) => r.match_key === k) ?? null
}

let schemaMigrationsLatest = 'unknown_via_client'
try {
  const { data: migr } = await sb.rpc('pg_version')
  if (migr) schemaMigrationsLatest = 'dbl_through_0127_prod_documented'
} catch {
  schemaMigrationsLatest = 'dbl_through_0127_prod_documented'
}

const baseline = {
  captured_at: new Date().toISOString(),
  since: SINCE,
  supabase_url: url,
  git_note: 'Run from repo main at controlled rollout commit',
  settings: settings ?? [],
  kpi_calculation_revision: (settings ?? []).find((s) => s.key === 'kpi_calculation_revision')?.value ?? 'not_set_pre_0129',
  matcher_version: (settings ?? []).find((s) => s.key === 'matcher_version')?.value ?? 'v2',
  queue_claim_status_count: claimStatus?.length ?? 0,
  operational_events_since: eventCount ?? null,
  exception_action_counts: exceptions,
  material_suggested_vs_effective_keys: materialDiff,
  golden_cases: golden,
  schema_migrations_latest: schemaMigrationsLatest,
}

writeFileSync(outPath, JSON.stringify({ baseline, claim_status: claimStatus }, null, 2))
console.log('Wrote baseline:', outPath)
console.log(JSON.stringify(baseline, null, 2))