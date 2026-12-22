#!/usr/bin/env node
/**
 * W3c Phase B production monitor — OAuth audit + operational ingest (smoke excluded).
 * Usage: node scripts/w3c-phase-b-monitor.mjs
 * Requires VITE_SUPABASE_URL + VITE_SUPABASE_SERVICE_KEY in env (.env.local).
 */
import { createClient } from '@supabase/supabase-js'
import { readFileSync, existsSync } from 'fs'
import { resolve } from 'path'

// DBL-0250: restarted 72h window after OAuth session-reset + rotation-grace fix (2026-12-21).
const PHASE_B_START_IST = process.env.W3C_PHASE_B_START_IST ?? '2026-12-21T15:40:00+05:30'
const PHASE_B_END_IST = process.env.W3C_PHASE_B_END_IST ?? '2026-12-24T15:40:00+05:30'
const STALL_WINDOW_MIN = 30

function loadEnvLocal() {
  const p = resolve(process.cwd(), '.env.local')
  if (!existsSync(p)) return
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, '')
  }
}

function isOperational(sourceEventId) {
  if (!sourceEventId) return false
  if (sourceEventId.startsWith('w1-smoke')) return false
  if (sourceEventId.startsWith('w2-edge-smoke')) return false
  if (sourceEventId.startsWith('mcp-smoke')) return false
  if (sourceEventId.startsWith('w3c-')) return false
  return true
}

loadEnvLocal()
const url = process.env.VITE_SUPABASE_URL
const key = process.env.VITE_SUPABASE_SERVICE_KEY
if (!url || !key) {
  console.error('Missing VITE_SUPABASE_URL or VITE_SUPABASE_SERVICE_KEY')
  process.exit(1)
}

const sb = createClient(url, key)
const phaseBStart = Date.parse(PHASE_B_START_IST)

const { data: healthRpc } = await sb.rpc('get_insurance_recon_ingest_health')

const { data: audit } = await sb
  .from('insurance_recon_oauth_audit')
  .select('created_at, event, grant_type, error_code, meta, client_id')
  .gte('created_at', PHASE_B_START_IST)
  .order('created_at', { ascending: false })

const refreshes = (audit ?? []).filter((a) => a.event === 'token_refreshed')
const refreshFails = (audit ?? []).filter((a) => a.event === 'refresh_failed')

const { data: events } = await sb
  .from('insurance_recon_events')
  .select('id, source_event_id, ingested_at, insurer, source_system')
  .gte('ingested_at', PHASE_B_START_IST)
  .order('id', { ascending: false })

const operational = (events ?? []).filter((e) => isOperational(e.source_event_id))
const { data: latestOp } = await sb
  .from('insurance_recon_events')
  .select('id, ingested_at, source_event_id')
  .order('id', { ascending: false })
  .limit(20)

let maxOp = null
for (const row of latestOp ?? []) {
  if (isOperational(row.source_event_id)) {
    maxOp = row
    break
  }
}

const lastIngestMs = maxOp?.ingested_at ? Date.parse(maxOp.ingested_at) : 0
const stallLikely =
  Date.now() > phaseBStart + STALL_WINDOW_MIN * 60_000 &&
  lastIngestMs > 0 &&
  Date.now() - lastIngestMs > STALL_WINDOW_MIN * 60_000

const oauthSession = healthRpc?.mcp_oauth_session_state ?? null
const ingestExecution = healthRpc?.ingest_execution_state ?? null
const refreshRecent = healthRpc?.mcp_oauth_refresh_is_recent ?? null

const report = {
  phase_b_start_ist: PHASE_B_START_IST,
  phase_b_end_ist: PHASE_B_END_IST,
  w3c_resolved: false,
  ingest_health_operational: healthRpc ?? null,
  baseline: {
    event_id: 158,
    source_event_id: '1a2400a4ffad6cca:1a2400a4ffad6cca:claim-row-1',
    ingested_at_ist: '2026-12-04T13:25:38+05:30',
    insurer: 'Bajaj General',
    source_system: 'chatgpt_dot',
  },
  acceptance: {
    b1_refreshes_since_start: refreshes.length,
    b1_refreshes_required_24h: 3,
    b1_first_automatic_refresh: refreshes.length > 0 ? refreshes[refreshes.length - 1]?.created_at : null,
    b2_post_expiry_ingest_verified: operational.length > 1 ? 'partial_check_events' : 'pending_second_genuine_event',
    b4_manual_reconnect_required: null,
    b5_backfill_progress: 'track_via_dot_reports_and_new_event_ids',
  },
  oauth_audit_since_start: audit ?? [],
  operational_events_since_start: operational,
  latest_operational_event: maxOp,
  alerts: {
    stall_no_operational_ingest_30m: stallLikely,
    refresh_failures_since_start: refreshFails.length,
    mcp_oauth_session_not_current:
      oauthSession != null && oauthSession !== 'refresh_current',
    mcp_oauth_multiple_active_sessions:
      Number(healthRpc?.mcp_oauth_unrevoked_refresh_count ?? 0) > 1 ||
      oauthSession === 'multiple_active_sessions',
    ingest_execution_interrupted: ingestExecution === 'schedule_interrupted',
    mcp_oauth_refresh_not_recent: refreshRecent === false,
  },
  generated_at: new Date().toISOString(),
}

console.log(JSON.stringify(report, null, 2))
const healthAlert =
  report.alerts.mcp_oauth_session_not_current ||
  report.alerts.ingest_execution_interrupted ||
  report.alerts.mcp_oauth_refresh_not_recent
if (stallLikely || refreshFails.length > 0 || healthAlert) process.exit(2)