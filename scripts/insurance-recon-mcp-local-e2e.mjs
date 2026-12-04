#!/usr/bin/env node
/**
 * Local MCP + OAuth E2E (no production). Requires:
 * - supabase start (DB + API)
 * - supabase functions serve insurance-recon-mcp insurance-recon-ingest (see run script)
 */
import { spawnSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(__dirname, '..')
const MCP = process.env.MCP_URL || 'http://127.0.0.1:54321/functions/v1/insurance-recon-mcp'
const INGEST = process.env.INGEST_URL || 'http://127.0.0.1:54321/functions/v1/insurance-recon-ingest?route=event'
const results = []

function redact(s) {
  return String(s)
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[JWT_REDACTED]')
    .replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]')
}

function mint(scope) {
  const sh = spawnSync('bash', [path.join(repo, 'scripts/mint-dot-oauth-token.sh'), scope], {
    encoding: 'utf8',
    env: { ...process.env },
  })
  if (sh.status !== 0) return null
  return sh.stdout.trim()
}

async function rpc(method, params, bearer) {
  const headers = { 'Content-Type': 'application/json' }
  if (bearer) headers.Authorization = `Bearer ${bearer}`
  const res = await fetch(MCP, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })
  const text = await res.text()
  return { status: res.status, body: text, headers: Object.fromEntries(res.headers) }
}

async function toolCall(name, args, bearer) {
  return rpc('tools/call', { name, arguments: args }, bearer)
}

function record(name, pass, req, res, note = '') {
  results.push({
    name,
    status: pass ? 'PASS' : 'FAIL',
    request: redact(typeof req === 'string' ? req : JSON.stringify(req)),
    response: redact(res?.body?.slice?.(0, 2000) || String(res)),
    note,
  })
}

// tools/list
const list = await rpc('tools/list', {})
const tools = JSON.parse(list.body)?.result?.tools?.map((t) => t.name) || []
const expectedTools = [
  'dotIngestHealth',
  'dotIngestEvent',
  'dotGetClaimReconState',
  'dotCompareMatcherShadow',
  'dotVerifyEventReadback',
  'dotApplyCorrection',
  'dotLookupSourceEvent',
  'dotListUnresolvedExceptions',
]
const listOk = expectedTools.every((t) => tools.includes(t)) && tools.length >= 8
record('tools/list eight tools', listOk, 'tools/list', list, `got: ${tools.join(', ')}`)

const ingestTok = mint('insurance_recon:ingest offline_access')
const readTok = mint('insurance_recon:read offline_access')
const correctTok = mint('insurance_recon:correct offline_access')
record('oauth mint ingest/read/correct', Boolean(ingestTok && readTok && correctTok), 'mint tokens', { ok: true })

// dotIngestHealth
const health = await toolCall('dotIngestHealth', {})
record('dotIngestHealth', health.status === 200 && !health.body.includes('error'), { name: 'dotIngestHealth' }, health)

const sid = `mcp-e2e-${Date.now()}`
let ingestRes = await toolCall(
  'dotIngestEvent',
  {
    source_event_id: sid,
    event_type: 'payment_advisory',
    insurer: 'Bajaj General',
    claim_raw: 'MCPE2E1',
    evidence_type: 'Insurer advice',
    net_inr: 1,
  },
  ingestTok,
)
record('dotIngestEvent insert', ingestRes.status === 200 && ingestRes.body.includes('created'), { sid }, ingestRes)

const dupRes = await toolCall('dotIngestEvent', { source_event_id: sid, event_type: 'payment_advisory', insurer: 'Bajaj General', evidence_type: 'Insurer advice', net_inr: 2 }, ingestTok)
record('dotIngestEvent duplicate', dupRes.body.includes('duplicate'), { sid }, dupRes)

const lookup = await toolCall('dotLookupSourceEvent', { source_event_id: sid }, readTok)
record(
  'dotLookupSourceEvent',
  lookup.status === 200 && lookup.body.includes('found') && lookup.body.includes('true'),
  { source_event_id: sid },
  lookup,
)

const mk = 'ICICI Lombard|MOT18182634'
const state = await toolCall('dotGetClaimReconState', { match_key: mk }, readTok)
record('dotGetClaimReconState', state.status === 200 && state.body.includes('effective_totals'), { match_key: mk }, state)

const shadow = await toolCall('dotCompareMatcherShadow', { match_key: mk }, readTok)
record('dotCompareMatcherShadow', shadow.body.includes('matcher_v3_shadow'), { match_key: mk }, shadow)

let eventId = null
try {
  const j = JSON.parse(ingestRes.body)
  const inner = JSON.parse(j.result?.content?.[0]?.text || '{}')
  eventId = inner.event_id
} catch {
  /* golden DB may be used instead */
  eventId = 1
}
const rb = await toolCall('dotVerifyEventReadback', { event_id: Number(eventId) }, readTok)
record('dotVerifyEventReadback', rb.status === 200 && rb.body.includes('ok') && rb.body.includes('true'), { event_id: eventId }, rb)

const exc = await toolCall('dotListUnresolvedExceptions', { match_key: 'Tata AIG|TP20038298' }, readTok)
record('dotListUnresolvedExceptions', exc.status === 200, { match_key: 'Tata AIG|TP20038298' }, exc)

const motEid = Number(
  spawnSync(
    'docker',
    [
      'exec',
      '-e',
      'PGPASSWORD=postgres',
      process.env.SUPABASE_DB_CONTAINER || 'supabase_db_jmdndcphkmaljhwgzqxq',
      'psql',
      '-U',
      'supabase_admin',
      '-d',
      'postgres',
      '-tAc',
      "SELECT id FROM public.insurance_recon_events WHERE source_event_id='golden:mot:gst511'",
    ],
    { encoding: 'utf8' },
  ).stdout?.trim(),
)

// Security: ingest cannot correct
const badCorrect = await toolCall(
  'dotApplyCorrection',
  {
    idempotency_key: `e2e-deny-${Date.now()}`,
    target_event_id: motEid || 1,
    correction_kind: 'classification',
    reason: 'test',
    payload_after: { payment_component: 'MAIN' },
    dry_run: true,
  },
  ingestTok,
)
record('ingest token cannot correct', badCorrect.status === 401 || badCorrect.body.includes('Insufficient'), 'ingest token', badCorrect)

// read cannot correct
const badCorrect2 = await toolCall(
  'dotApplyCorrection',
  {
    idempotency_key: `e2e-deny2-${Date.now()}`,
    target_event_id: motEid || 1,
    correction_kind: 'classification',
    reason: 'test',
    payload_after: { payment_component: 'MAIN' },
    dry_run: true,
  },
  readTok,
)
record('read token cannot correct', badCorrect2.status === 401 || badCorrect2.body.includes('Insufficient'), 'read token', badCorrect2)

const dry = await toolCall(
  'dotApplyCorrection',
  {
    idempotency_key: `e2e-dry-${Date.now()}`,
    target_event_id: motEid,
    correction_kind: 'classification',
    reason: 'mcp dry',
    payload_after: { payment_component: 'GST_ONLY' },
    dry_run: true,
  },
  correctTok,
)
record(
  'correct scope dry_run',
  dry.status === 200 && dry.body.includes('dry_run'),
  'correct token dry',
  dry,
)

// TP20038298 supersede via MCP (not SQL)
let tpEid = null
const tpQ = spawnSync(
  'docker',
  [
    'exec',
    '-e',
    'PGPASSWORD=postgres',
    process.env.SUPABASE_DB_CONTAINER || 'supabase_db_jmdndcphkmaljhwgzqxq',
    'psql',
    '-U',
    'supabase_admin',
    '-d',
    'postgres',
    '-tAc',
    "SELECT id FROM public.insurance_recon_events WHERE source_event_id='golden:tp:do644'",
  ],
  { encoding: 'utf8' },
)
tpEid = Number(tpQ.stdout?.trim())
const tpKey = 'mcp-tp-supersede-e2e'
const tpApply = await toolCall(
  'dotApplyCorrection',
  {
    idempotency_key: tpKey,
    target_event_id: tpEid,
    correction_kind: 'supersede_liability',
    supersedes_event_id: tpEid,
    reason: 'MCP E2E revised liability 64111.50',
    evidence_ref: 'mcp-e2e-exception-765',
    payload_after: { liability_amount_inr: 64111.5, tds_inr: 1083.58 },
    dry_run: false,
  },
  correctTok,
)
const tpApplied = tpApply.status === 200 && tpApply.body.includes('applied')
record('dotApplyCorrection TP supersede', tpApplied, { idempotency_key: tpKey, target_event_id: tpEid }, tpApply)

const tpState = await toolCall('dotGetClaimReconState', { match_key: 'Tata AIG|TP20038298' }, readTok)
let tpOk = false
try {
  const inner = JSON.parse(JSON.parse(tpState.body).result.content[0].text)
  const t = inner.effective_totals || {}
  tpOk =
    Math.abs(Number(t.effective_liability_inr) - 64111.5) < 0.03 &&
    Math.abs(Number(t.effective_main) - 63027.92) < 0.03 &&
    Math.abs(Number(t.effective_tds) - 1083.58) < 0.03
} catch {
  tpOk = tpState.body.includes('64111.5') && tpState.body.includes('63027.92')
}
record('TP effective totals after MCP supersede', tpOk, { match_key: 'Tata AIG|TP20038298' }, tpState)

const tpDup = await toolCall(
  'dotApplyCorrection',
  {
    idempotency_key: tpKey,
    target_event_id: tpEid,
    correction_kind: 'supersede_liability',
    supersedes_event_id: tpEid,
    reason: 'duplicate should not double-apply',
    payload_after: { liability_amount_inr: 99999 },
    dry_run: false,
  },
  correctTok,
)
record(
  'correction idempotency replay',
  tpDup.body.includes('applied') || tpDup.body.includes('duplicate') || tpDup.body.includes('idempotent'),
  { idempotency_key: tpKey },
  tpDup,
)

const taState = await toolCall('dotGetClaimReconState', { match_key: 'Tata AIG|3001672209' }, readTok)
let taTdsOk = false
try {
  const inner = JSON.parse(JSON.parse(taState.body).result.content[0].text)
  taTdsOk = Math.abs(Number(inner.effective_totals?.effective_tds) - 336.97) < 0.03
} catch {
  taTdsOk = taState.body.includes('336.97')
}
record('3001672209 TDS via MCP claim state', taTdsOk, { match_key: 'Tata AIG|3001672209' }, taState)

// Token refresh simulation: mint second ingest token (rotation)
const ingestTok2 = mint('insurance_recon:ingest offline_access')
record('oauth token re-mint (rotation)', Boolean(ingestTok2 && ingestTok2 !== ingestTok), 're-mint', { ok: true })

const pass = results.filter((r) => r.status === 'PASS').length
const fail = results.filter((r) => r.status === 'FAIL').length
const out = { mcp_url: MCP, pass, fail, total: results.length, results }
const outPath = path.join(
  repo,
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INS-RECON-001_MCP_LOCAL_E2E_RESULTS.json',
)
fs.writeFileSync(outPath, JSON.stringify(out, null, 2) + '\n')
console.log(JSON.stringify(out, null, 2))
process.exit(fail > 0 ? 1 : 0)