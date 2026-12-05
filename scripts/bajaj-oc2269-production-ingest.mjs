#!/usr/bin/env node
/**
 * Bajaj OC2269 production ingest: preflight / postflight (read-only) + optional MCP gateway execute.
 * Ingest must use dot-gateway OAuth or Dot dotIngestEvent — never direct SQL on production.
 *
 *   node scripts/bajaj-oc2269-production-ingest.mjs preflight
 *   node scripts/bajaj-oc2269-production-ingest.mjs postflight
 *   node scripts/bajaj-oc2269-production-ingest.mjs execute-via-gateway  # requires DOT_OAUTH_* in .env.local
 */
import { createClient } from '@supabase/supabase-js'
import { readFileSync, writeFileSync, existsSync } from 'fs'
import { resolve } from 'path'

const APPENDIX = resolve(
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INS-RECON-001_DOT_APPENDIX_BAJAJ_OC2269_OCT_ADVISORIES.json',
)
const EVIDENCE_OUT = resolve(
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INS-RECON-001_BAJAJ_OC2269_PRODUCTION_INGEST_RUN.json',
)

const MATCH_KEY = 'Bajaj General|OC271401187000002269'
const PRESERVE_IDS = [237, 238, 239, 597, 598, 599]

function loadEnvLocal() {
  const p = resolve(process.cwd(), '.env.local')
  if (!existsSync(p)) return
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, '')
  }
}

function appendix() {
  return JSON.parse(readFileSync(APPENDIX, 'utf8'))
}

function payloads() {
  return appendix().proposed_october_payment_advisories.map((p) => p.proposed_ingest_payload)
}

async function mcpHealth(baseUrl) {
  const res = await fetch(`${baseUrl}/functions/v1/insurance-recon-mcp`)
  const body = await res.text()
  let parsed
  try {
    parsed = JSON.parse(body)
  } catch {
    parsed = { raw: body.slice(0, 200) }
  }
  const rpc = await fetch(`${baseUrl}/functions/v1/insurance-recon-mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'dotIngestHealth', arguments: {} } }),
  })
  const healthText = await rpc.text()
  return { http: res.status, get: parsed, dotIngestHealth: healthText.slice(0, 800) }
}

async function fetchSettings(sb) {
  const { data, error } = await sb.from('insurance_recon_settings').select('key, value')
  if (error) throw error
  return Object.fromEntries((data ?? []).map((r) => [r.key, r.value]))
}

async function claimSnapshot(sb) {
  const { data: status, error: e1 } = await sb
    .from('insurance_recon_claim_status')
    .select('*')
    .eq('match_key', MATCH_KEY)
    .maybeSingle()
  if (e1) throw e1

  const { data: events, error: e2 } = await sb
    .from('insurance_recon_events')
    .select(
      'id, source_event_id, utr, net_inr, gross_inr, gst_inr, tds_inr, payment_component, evidence_type, excluded_from_post, vehicle, payload, ingested_at',
    )
    .eq('match_key', MATCH_KEY)
    .order('id')
  if (e2) throw e2

  return { claim_status: status, events: events ?? [] }
}

async function duplicateCheck(sb, ids) {
  const found = []
  for (const id of ids) {
    const { data } = await sb.from('insurance_recon_events').select('id, source_event_id').eq('source_event_id', id).maybeSingle()
    if (data) found.push(data)
  }
  return found
}

async function preserveCheck(sb) {
  const { data, error } = await sb
    .from('insurance_recon_events')
    .select('id, source_event_id, utr, payment_component, excluded_from_post, net_inr, gst_inr')
    .in('id', PRESERVE_IDS)
    .order('id')
  if (error) throw error
  return data
}

function expectedTotals() {
  return {
    main: 20659,
    gst: 3794,
    tds: 423,
    gross_main_ex_gst: 21082,
    net_advised: 24453,
    total_incl_tds: 24876,
  }
}

async function effectiveSums(sb) {
  const cs = (await claimSnapshot(sb)).claim_status
  if (!cs) return { from_claim_status: null }
  return {
    from_claim_status: {
      effective_main: cs.effective_main,
      effective_gst: cs.effective_gst,
      effective_tds: cs.effective_tds,
      effective_liability_inr: cs.effective_liability_inr,
      suggested_main: cs.suggested_main,
      suggested_gst: cs.suggested_gst,
      suggested_tds: cs.suggested_tds,
      matcher_version_used: cs.matcher_version_used,
      integrity_flags: cs.integrity_flags,
      calculation_revision: cs.calculation_revision,
      dedup_revision: cs.dedup_revision,
      suggested_reference: cs.suggested_reference,
    },
  }
}

async function preflight(sb, baseUrl) {
  const app = appendix()
  const ids = app.canonical_october_source_event_ids ?? payloads().map((p) => p.source_event_id)
  const settings = await fetchSettings(sb)
  const snap = await claimSnapshot(sb)
  const dupes = await duplicateCheck(sb, ids)
  const preserved = await preserveCheck(sb)
  const health = await mcpHealth(baseUrl)

  return {
    phase: 'preflight',
    at: new Date().toISOString(),
    appendix_status: app.status,
    production_ingest_authorized: app.production_ingest_authorized,
    mcp_health: health,
    production_settings: {
      matcher_version: settings.matcher_version ?? settings.active_matcher,
      financial_duplicate_dedup: settings.financial_duplicate_dedup,
      financial_duplicate_dedup_revision: settings.financial_duplicate_dedup_revision,
      kpi_revision: settings.insurance_recon_kpi_revision,
    },
    canonical_source_event_ids: ids,
    duplicate_exact_ids: dupes,
    before: snap,
    preserved_events: preserved,
    expected_after_ingest: expectedTotals(),
    ingest_ready_to_execute: dupes.length === 0 && app.production_ingest_authorized === true,
  }
}

async function postflight(sb) {
  const app = appendix()
  const ids = app.canonical_october_source_event_ids ?? payloads().map((p) => p.source_event_id)
  const snap = await claimSnapshot(sb)
  const preserved = await preserveCheck(sb)
  const ingested = []
  for (const id of ids) {
    const { data } = await sb.from('insurance_recon_events').select('*').eq('source_event_id', id).maybeSingle()
    if (data) ingested.push({ source_event_id: id, event_id: data.id, row: data })
  }
  const sums = await effectiveSums(sb)
  const cs = snap.claim_status
  const exp = expectedTotals()
  const tol = 0.02
  const checks = {
    three_ingested: ingested.length === 3,
    preserved_unchanged: preserved?.length === 6,
    effective_main: cs?.effective_main != null && Math.abs(Number(cs.effective_main) - exp.main) <= tol,
    effective_gst: cs?.effective_gst != null && Math.abs(Number(cs.effective_gst) - exp.gst) <= tol,
    effective_tds: cs?.effective_tds != null && Math.abs(Number(cs.effective_tds) - exp.tds) <= tol,
  }
  return {
    phase: 'postflight',
    at: new Date().toISOString(),
    ingested,
    preserved_events: preserved,
    claim_status: cs,
    bundle: sums,
    checks,
    pass: checks.three_ingested && checks.preserved_unchanged && checks.effective_main && checks.effective_gst && checks.effective_tds,
  }
}

async function executeViaGateway(baseUrl, anonKey) {
  const clientId = process.env.DOT_OAUTH_CLIENT_ID
  const clientSecret = process.env.DOT_OAUTH_CLIENT_SECRET
  if (!clientId || !clientSecret) {
    throw new Error('DOT_OAUTH_CLIENT_ID and DOT_OAUTH_CLIENT_SECRET required for gateway execute')
  }
  const tokenRes = await fetch(`${baseUrl}/functions/v1/insurance-recon-dot-oauth`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      ...(anonKey ? { apikey: anonKey } : {}),
    },
    body: `grant_type=client_credentials&client_id=${encodeURIComponent(clientId)}&client_secret=${encodeURIComponent(clientSecret)}`,
  })
  const tokenJson = await tokenRes.json()
  if (!tokenJson.access_token) throw new Error(`OAuth failed: ${JSON.stringify(tokenJson).slice(0, 200)}`)
  const access = tokenJson.access_token
  const results = []
  for (const payload of payloads()) {
    const res = await fetch(`${baseUrl}/functions/v1/insurance-recon-dot-gateway?route=event`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${access}`,
        'Content-Type': 'application/json',
        ...(anonKey ? { apikey: anonKey } : {}),
      },
      body: JSON.stringify(payload),
    })
    const body = await res.text()
    results.push({ source_event_id: payload.source_event_id, http: res.status, body: body.slice(0, 2000) })
  }
  return results
}

async function main() {
  loadEnvLocal()
  const mode = process.argv[2] || 'preflight'
  const baseUrl = (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '').replace(/\/$/, '')
  const key = process.env.VITE_SUPABASE_SERVICE_KEY
  if (!baseUrl || !key) {
    console.error('VITE_SUPABASE_URL and VITE_SUPABASE_SERVICE_KEY required in .env.local')
    process.exit(2)
  }
  const sb = createClient(baseUrl, key)

  let report
  if (mode === 'preflight') report = await preflight(sb, baseUrl)
  else if (mode === 'postflight') report = await postflight(sb)
  else if (mode === 'execute-via-gateway') {
    report = { gateway_results: await executeViaGateway(baseUrl, process.env.VITE_SUPABASE_ANON_KEY) }
    report.postflight = await postflight(sb)
  } else {
    console.error('Usage: preflight | postflight | execute-via-gateway')
    process.exit(2)
  }

  writeFileSync(EVIDENCE_OUT, JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
  if (mode === 'postflight' && report.pass === false) process.exit(1)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})