#!/usr/bin/env node
/**
 * Production correction safety checks (dry_run only + blocked live paths).
 */
import { spawnSync } from 'child_process'
import { createClient } from '@supabase/supabase-js'
import { readFileSync, existsSync, writeFileSync } from 'fs'
import { resolve } from 'path'

const MCP = 'https://jmdndcphkmaljhwgzqxq.supabase.co/functions/v1/insurance-recon-mcp'
const OUT = resolve(
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INS-RECON-001_CORRECTION_SAFETY_RESULTS.json',
)

function loadEnvLocal() {
  const p = resolve(process.cwd(), '.env.local')
  if (!existsSync(p)) return
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, '')
  }
}

function mint(scope) {
  process.env.DOT_RECON_FUNCTIONS_BASE_URL = 'https://jmdndcphkmaljhwgzqxq.supabase.co'
  const sh = spawnSync('bash', [resolve('scripts/mint-dot-oauth-token.sh'), scope], {
    encoding: 'utf8',
    env: { ...process.env },
  })
  return sh.status === 0 ? sh.stdout.trim() : null
}

async function mcp(name, args, tok) {
  const r = await fetch(MCP, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  })
  const text = await r.text()
  return { http: r.status, text }
}

loadEnvLocal()
const correct = mint('insurance_recon:correct offline_access')
if (!correct) process.exit(1)

const sb = createClient(process.env.VITE_SUPABASE_URL, process.env.VITE_SUPABASE_SERVICE_KEY)
const ts = Date.now()
const dryKey = `safety-dry-${ts}`
const results = { generated_at: new Date().toISOString(), tests: {} }

const dry = await mcp(
  'dotApplyCorrection',
  {
    idempotency_key: dryKey,
    target_event_id: 75,
    correction_kind: 'classification',
    reason: 'safety dry_run',
    evidence_ref: 'stage3-safety-test',
    payload_after: { payment_component: 'GST_ONLY' },
    dry_run: true,
  },
  correct,
)
results.tests.dry_run_with_evidence = { pass: dry.text.includes('dry_run') }

const promoteBlocked = await mcp(
  'dotApplyCorrection',
  {
    idempotency_key: dryKey,
    target_event_id: 75,
    correction_kind: 'classification',
    reason: 'attempt live replay',
    evidence_ref: 'stage3-safety-test',
    payload_after: { payment_component: 'GST_ONLY' },
    dry_run: false,
    accounts_approved: true,
    approval_reference: 'TEST-INVALID',
    expected_record_version: 1,
  },
  correct,
)
results.tests.dry_key_live_replay_blocked = {
  pass: promoteBlocked.text.includes('dry_run idempotency_key') || promoteBlocked.text.includes('42501'),
}

const noApproval = await mcp(
  'dotApplyCorrection',
  {
    idempotency_key: `safety-live-${ts}`,
    target_event_id: 75,
    correction_kind: 'classification',
    reason: 'no accounts gate',
    evidence_ref: 'stage3-safety-test',
    payload_after: { payment_component: 'MAIN' },
    dry_run: false,
    expected_record_version: 1,
  },
  correct,
)
results.tests.live_without_accounts_blocked = {
  pass: noApproval.text.includes('accounts_approved'),
}

const shadowBefore = (
  await sb.rpc('compare_insurance_recon_matcher_v2_v3', { p_match_key: 'SBI General|MVO4114047' })
).data

const { error: finErr } = await sb.rpc('finalize_insurance_recon_correction', { p_correction_id: 1 })
results.tests.rejected_finalize_blocked = { pass: Boolean(finErr?.message?.includes('rejected')) }

const shadowAfter = (
  await sb.rpc('compare_insurance_recon_matcher_v2_v3', { p_match_key: 'SBI General|MVO4114047' })
).data
results.tests.pending_dry_no_effective_change = {
  pass: shadowBefore?.matcher_v2?.suggested_main === shadowAfter?.matcher_v2?.suggested_main,
}

results.overall = Object.values(results.tests).every((t) => t.pass) ? 'PASS' : 'FAIL'
writeFileSync(OUT, JSON.stringify(results, null, 2))
console.log(JSON.stringify(results, null, 2))
process.exit(results.overall === 'PASS' ? 0 : 1)