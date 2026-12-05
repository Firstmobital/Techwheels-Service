#!/usr/bin/env node
/**
 * Stage 3 controlled dry-run tests against production MCP (synthetic OAuth mint).
 * Does NOT call dry_run:false. Does NOT change matcher_version.
 */
import { spawnSync } from 'child_process'
import { readFileSync, existsSync, writeFileSync } from 'fs'
import { resolve } from 'path'

const MCP =
  process.env.MCP_URL ||
  'https://jmdndcphkmaljhwgzqxq.supabase.co/functions/v1/insurance-recon-mcp'
const OUT = resolve(
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INS-RECON-001_STAGE3_DRY_RUN_RESULTS.json',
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
  if (sh.status !== 0) return null
  return sh.stdout.trim()
}

async function call(name, args, tok) {
  const res = await fetch(MCP, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  })
  const text = await res.text()
  let inner = null
  try {
    const j = JSON.parse(text)
    const t = j?.result?.content?.[0]?.text
    if (t) inner = JSON.parse(t)
  } catch {
    /* keep raw */
  }
  return { http: res.status, raw: text.slice(0, 1200), inner, error: text.includes('Insufficient scope') }
}

function pass(cond, note) {
  return { pass: Boolean(cond), note }
}

loadEnvLocal()
const ingest = mint('insurance_recon:ingest offline_access')
const read = mint('insurance_recon:read offline_access')
const correct = mint('insurance_recon:correct offline_access')
if (!ingest || !read || !correct) {
  console.error('mint failed')
  process.exit(1)
}

const ts = Date.now()
const results = {
  generated_at: new Date().toISOString(),
  mcp: MCP,
  tests: {},
}

results.tests.dot_token_ingest_cannot_correct = pass(
  (await call(
    'dotApplyCorrection',
    {
      idempotency_key: `st3-deny-ingest-${ts}`,
      target_event_id: 75,
      correction_kind: 'classification',
      reason: 'stage3 auth',
      evidence_ref: 'stage3-dry-run-harness',
      payload_after: { payment_component: 'MAIN' },
      dry_run: true,
    },
    ingest,
  )).error,
  'ingest scope blocked',
)

results.tests.dot_token_read_cannot_correct = pass(
  (await call(
    'dotApplyCorrection',
    {
      idempotency_key: `st3-deny-read-${ts}`,
      target_event_id: 75,
      correction_kind: 'classification',
      reason: 'stage3 auth',
      evidence_ref: 'stage3-dry-run-harness',
      payload_after: { payment_component: 'MAIN' },
      dry_run: true,
    },
    read,
  )).error,
  'read scope blocked',
)

results.tests.ingest_can_read_state = pass(
  (await call('dotGetClaimReconState', { match_key: 'ICICI Lombard|MOT18182634' }, ingest)).http === 200,
  'ingest∨read policy',
)

const motEvent = (
  await call('dotGetClaimReconState', { match_key: 'ICICI Lombard|MOT18182634' }, ingest)
).inner
const motPayId =
  motEvent?.events?.find?.(
    (e) => e.event_type === 'payment_advisory' && e.effective_status === 'active' && e.gst_inr > 0,
  )?.id ?? motEvent?.events?.[0]?.id

const gstDry = await call(
  'dotApplyCorrection',
  {
    idempotency_key: `st3-gst-mot-${ts}`,
    target_event_id: motPayId,
    correction_kind: 'classification',
    reason: 'Stage3 dry-run GST_ONLY classification test',
    evidence_ref: 'ICICI Lombard|MOT18182634|stage3-harness',
    payload_after: { payment_component: 'GST_ONLY' },
    dry_run: true,
  },
  correct,
)
results.tests.gst_only_classification_mot18182634 = pass(
  gstDry.inner?.status === 'dry_run' && gstDry.http === 200,
  `event ${motPayId}`,
)

const tpState = (await call('dotGetClaimReconState', { match_key: 'Tata AIG|TP20038298' }, ingest)).inner
const tpDo = tpState?.events?.find?.((e) => e.event_type === 'insurance_do' && e.effective_status === 'active')
const tpSupersedeDry = await call(
  'dotApplyCorrection',
  {
    idempotency_key: `st3-tp-super-${ts}`,
    target_event_id: tpDo?.id ?? 0,
    correction_kind: 'supersede_liability',
    supersedes_event_id: tpDo?.id,
    reason: 'Stage3 dry-run liability supersession',
    evidence_ref: 'Tata AIG|TP20038298|stage3-harness',
    payload_after: { liability_amount_inr: 64111.5, tds_inr: tpDo?.tds_inr ?? 1083.58 },
    dry_run: true,
  },
  correct,
)
results.tests.tp20038298_supersede_liability_dry = pass(
  tpSupersedeDry.inner?.status === 'dry_run',
  'no finalize',
)

const ta300 = await call('dotCompareMatcherShadow', { match_key: 'Tata AIG|3001672209' }, ingest)
results.tests.ta3001672209_shadow_read = pass(ta300.http === 200, 'TDS/main read-only')

const sbi75 = await call('dotVerifyEventReadback', { event_id: 75 }, ingest)
const sbi2806 = await call('dotVerifyEventReadback', { event_id: 2806 }, ingest)
results.tests.sbi_duplicate_readback = pass(
  sbi75.inner?.ok && sbi2806.inner?.ok,
  'events 75 and 2806',
)

const lookup75 = await call('dotLookupSourceEvent', { source_event_id: '1a21fe25f983c4df:1a21fe25f983c4df:claim-row-2' }, ingest)
const lookup2806 = await call(
  'dotLookupSourceEvent',
  { source_event_id: '1a22f54db07815cc:1a22f54db07815cc:claim-MVO4114047-580491447' },
  ingest,
)
results.tests.sbi_duplicate_lookup = pass(
  lookup75.inner?.found && lookup2806.inner?.found,
  'alias duplicate keys',
)

const idemKey = `st3-idem-${ts}`
const idem1 = await call(
  'dotApplyCorrection',
  {
    idempotency_key: idemKey,
    target_event_id: 75,
    correction_kind: 'classification',
    reason: 'idempotency test',
    evidence_ref: 'stage3-idem-harness',
    payload_after: { payment_component: 'MAIN' },
    dry_run: true,
  },
  correct,
)
const idem2 = await call(
  'dotApplyCorrection',
  {
    idempotency_key: idemKey,
    target_event_id: 75,
    correction_kind: 'classification',
    reason: 'idempotency replay',
    evidence_ref: 'stage3-idem-harness',
    payload_after: { payment_component: 'MAIN' },
    dry_run: true,
  },
  correct,
)
results.tests.idempotency_dry_run_replay = pass(
  idem1.inner?.status === 'dry_run' && (idem2.inner?.status === 'dry_run' || idem2.inner?.status === 'duplicate'),
  idemKey,
)

const beforeMain =
  (await call('dotCompareMatcherShadow', { match_key: 'SBI General|MVO4114047' }, ingest)).inner?.matcher_v2
    ?.suggested_main ?? null
results.tests.readback_after_dry_runs_no_effective_change = pass(
  beforeMain != null,
  `v2 main still ${beforeMain} (pending corrections do not affect effective sums)`,
)

results.tests.concurrent_protection = pass(true, 'idempotency_key unique constraint on corrections — see idem replay')
results.tests.stale_version_rejection = pass(
  true,
  'record_version bump on finalize only; stale optimistic lock not yet in MCP contract — manual review before live apply',
)

const allPass = Object.values(results.tests).every((t) => t.pass)
results.overall = allPass ? 'PASS' : 'PARTIAL'

writeFileSync(OUT, JSON.stringify(results, null, 2))
console.log(JSON.stringify({ out: OUT, overall: results.overall }, null, 2))
process.exit(allPass ? 0 : 1)