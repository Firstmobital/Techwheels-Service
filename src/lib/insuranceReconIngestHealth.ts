import { supabase } from './supabase'

/** Matches `DOT_ACCESS_TOKEN_TTL_SEC` / W3c ~15m Dot refresh cadence (health RPC mirrors these). */
export const INGEST_HEALTH_EXPECTED_REFRESH_MIN = 15
export const INGEST_HEALTH_REFRESH_STALE_MIN = 30
export const INGEST_HEALTH_INGEST_RECENT_MIN = 45
export const INGEST_HEALTH_SCHEDULE_STALL_MIN = 30

export type McpOauthSessionState =
  | 'refresh_current'
  | 'newly_authorized_unverified'
  | 'refresh_stale'
  | 'authorization_required'
  | 'multiple_active_sessions'

export type IngestExecutionState =
  | 'ingesting_recently'
  | 'idle_no_recent_ingest'
  | 'schedule_interrupted'
  | 'unknown'

export interface InsuranceReconIngestHealth {
  mcp_oauth_last_refresh_at: string | null
  mcp_oauth_last_refresh_failed_at: string | null
  mcp_oauth_last_token_issued_at?: string | null
  mcp_oauth_last_authorize_at?: string | null
  mcp_oauth_latest_refresh_failed_reason?: string | null
  mcp_oauth_unrevoked_refresh_count?: number
  mcp_oauth_expected_refresh_interval_minutes?: number
  mcp_oauth_refresh_stale_after_minutes?: number
  mcp_oauth_refresh_is_recent?: boolean
  mcp_oauth_session_state?: McpOauthSessionState | string
  mcp_oauth_fail_after_last_refresh?: boolean
  ingest_schedule_stale_after_minutes?: number
  ingest_recent_activity_minutes?: number
  ingest_execution_state?: IngestExecutionState | string
  last_api_ingest_at: string | null
  latest_event_id: number | null
  events_ingested_today: number
  events_last_30m?: number
  events_last_1h?: number
  events_last_6h?: number
  events_last_24h?: number
  total_raw_events: number
  unique_claims_needs_action: number
  mailbox_advice_unvalidated_linked?: number
  mailbox_advice_ok_but_unvalidated?: number
  latest_oauth_error_code: string | null
  ingestion_path?: string
  gmail_worker: { status?: string; phase?: string; note?: string; accounts?: unknown[] }
  email_received_monitoring?: {
    since?: string
    operational_missing_received_at?: number
    precision_instant?: number
    precision_date_only?: number
    note?: string
  }
  email_received_progress?: {
    since?: string
    operational_missing_received_at?: number
    precision_instant?: number
    precision_date_only?: number
    precision_unknown?: number
    payload_marked_enriched?: number
    audit_rows?: number
    last_audit_at?: string | null
  }
}

export type IngestOperationalStatus =
  | 'recent_activity'
  | 'idle_oauth_ok'
  | 'oauth_failure'
  | 'schedule_interrupted'
  | 'newly_authorized'
  | 'unknown'

function refreshStaleAfterMinutes(health: InsuranceReconIngestHealth): number {
  return Number(health.mcp_oauth_refresh_stale_after_minutes ?? INGEST_HEALTH_REFRESH_STALE_MIN)
}

function refreshIsRecent(health: InsuranceReconIngestHealth, nowMs = Date.now()): boolean {
  if (typeof health.mcp_oauth_refresh_is_recent === 'boolean') {
    return health.mcp_oauth_refresh_is_recent
  }
  const last = health.mcp_oauth_last_refresh_at
  if (!last) return false
  const staleMs = refreshStaleAfterMinutes(health) * 60_000
  return nowMs - Date.parse(last) <= staleMs
}

export function ingestOAuthHealthy(health: InsuranceReconIngestHealth, nowMs = Date.now()): boolean {
  const state = health.mcp_oauth_session_state
  if (Number(health.mcp_oauth_unrevoked_refresh_count ?? 0) > 1) return false
  if (state === 'refresh_current') return true
  if (state === 'multiple_active_sessions') return false
  if (state === 'newly_authorized_unverified') return false
  if (state === 'authorization_required' || state === 'refresh_stale') return false
  if (health.mcp_oauth_fail_after_last_refresh) return false
  return refreshIsRecent(health, nowMs)
}

/** Operational ingest state — open mailbox exceptions do NOT imply stalled Dot ingest. */
export function ingestOperationalStatus(
  health: InsuranceReconIngestHealth,
  nowMs = Date.now(),
): IngestOperationalStatus {
  const execution = health.ingest_execution_state
  const oauthState = health.mcp_oauth_session_state

  if (oauthState === 'newly_authorized_unverified') return 'newly_authorized'
  if (!ingestOAuthHealthy(health, nowMs)) return 'oauth_failure'
  if ((health.mailbox_advice_unvalidated_linked ?? 0) > 0) return 'schedule_interrupted'
  if (execution === 'schedule_interrupted') return 'schedule_interrupted'

  const last = health.last_api_ingest_at
  if (!last) return 'unknown'
  const ageMs = nowMs - Date.parse(last)
  const recentMin = Number(health.ingest_recent_activity_minutes ?? INGEST_HEALTH_INGEST_RECENT_MIN)
  const recent =
    ageMs <= recentMin * 60_000 ||
    Number(health.events_last_30m ?? 0) > 0 ||
    Number(health.events_last_1h ?? 0) > 0
  if (recent || execution === 'ingesting_recently') return 'recent_activity'
  if (execution === 'idle_no_recent_ingest' && ingestOAuthHealthy(health, nowMs)) {
    return 'idle_oauth_ok'
  }
  if (ageMs <= 6 * 60 * 60_000 && ingestOAuthHealthy(health, nowMs)) return 'idle_oauth_ok'
  if (!ingestOAuthHealthy(health, nowMs)) return 'oauth_failure'
  return 'schedule_interrupted'
}

/** @deprecated Use ingestOperationalStatus — stall is not tied to mailbox needs-action count. */
export function ingestStallLikely(
  health: InsuranceReconIngestHealth,
  _pendingNeedsAction?: number,
  stallMinutes = 360,
): boolean {
  const status = ingestOperationalStatus(health)
  if (status === 'oauth_failure' || status === 'schedule_interrupted' || status === 'newly_authorized') {
    return true
  }
  if (status === 'unknown') return true
  const last = health.last_api_ingest_at
  if (!last) return true
  const ageMs = Date.now() - Date.parse(last)
  return status === 'idle_oauth_ok' && ageMs > stallMinutes * 60_000
}

export function mcpOauthSessionLabel(state: McpOauthSessionState | string | undefined): string {
  switch (state) {
    case 'refresh_current':
      return 'Automatic refresh current (within W3c window)'
    case 'newly_authorized_unverified':
      return 'Authorized — first automatic refresh not verified yet'
    case 'refresh_stale':
      return 'Refresh stale — authorization or MCP reconnect likely required'
    case 'authorization_required':
      return 'Authorization required — reconnect Dot MCP OAuth'
    case 'multiple_active_sessions':
      return 'Multiple server refresh sessions — stale connector tokens; reconnect once after DBL-0250'
    default:
      return 'OAuth session state unknown'
  }
}

export function ingestExecutionLabel(state: IngestExecutionState | string | undefined): string {
  switch (state) {
    case 'ingesting_recently':
      return 'Dot ingest ran recently (evidence accepted)'
    case 'idle_no_recent_ingest':
      return 'No recent ingest — OAuth OK; may be no new eligible mail (not a failure by itself)'
    case 'schedule_interrupted':
      return 'Scheduled Dot ingest likely interrupted — check 15m task + MCP OAuth'
    case 'unknown':
      return 'Ingest execution unknown'
    default:
      return 'Ingest execution state unknown'
  }
}

export function ingestStatusLabel(status: IngestOperationalStatus): string {
  switch (status) {
    case 'recent_activity':
      return 'Dot MCP ingest active — recent evidence accepted'
    case 'idle_oauth_ok':
      return 'No new mail ingested recently — OAuth refresh current (reconciliation exceptions are separate)'
    case 'oauth_failure':
      return 'OAuth session not healthy — reconnect Techwheels Insurance Recon plugin (W3c)'
    case 'schedule_interrupted':
      return 'Dot schedule / ingest interrupted — resume 15m task; verify MCP OAuth refresh'
    case 'newly_authorized':
      return 'Plugin re-authorized — wait for first automatic refresh or run one Dot ingest smoke'
    default:
      return 'Ingest status unknown — check Dot MCP health'
  }
}

export async function fetchInsuranceReconIngestHealth(): Promise<InsuranceReconIngestHealth> {
  const { data, error } = await supabase.rpc('get_insurance_recon_ingest_health')
  if (error) throw error
  const raw = (data ?? {}) as InsuranceReconIngestHealth
  return {
    mcp_oauth_last_refresh_at: raw.mcp_oauth_last_refresh_at ?? null,
    mcp_oauth_last_refresh_failed_at: raw.mcp_oauth_last_refresh_failed_at ?? null,
    mcp_oauth_last_token_issued_at: raw.mcp_oauth_last_token_issued_at ?? null,
    mcp_oauth_last_authorize_at: raw.mcp_oauth_last_authorize_at ?? null,
    mcp_oauth_latest_refresh_failed_reason: raw.mcp_oauth_latest_refresh_failed_reason ?? null,
    mcp_oauth_unrevoked_refresh_count: Number(raw.mcp_oauth_unrevoked_refresh_count ?? 0),
    mcp_oauth_expected_refresh_interval_minutes: Number(
      raw.mcp_oauth_expected_refresh_interval_minutes ?? INGEST_HEALTH_EXPECTED_REFRESH_MIN,
    ),
    mcp_oauth_refresh_stale_after_minutes: Number(
      raw.mcp_oauth_refresh_stale_after_minutes ?? INGEST_HEALTH_REFRESH_STALE_MIN,
    ),
    mcp_oauth_refresh_is_recent: raw.mcp_oauth_refresh_is_recent,
    mcp_oauth_session_state: raw.mcp_oauth_session_state,
    mcp_oauth_fail_after_last_refresh: Boolean(raw.mcp_oauth_fail_after_last_refresh),
    ingest_schedule_stale_after_minutes: Number(
      raw.ingest_schedule_stale_after_minutes ?? INGEST_HEALTH_SCHEDULE_STALL_MIN,
    ),
    ingest_recent_activity_minutes: Number(
      raw.ingest_recent_activity_minutes ?? INGEST_HEALTH_INGEST_RECENT_MIN,
    ),
    ingest_execution_state: raw.ingest_execution_state,
    last_api_ingest_at: raw.last_api_ingest_at ?? null,
    latest_event_id: raw.latest_event_id ?? null,
    events_ingested_today: Number(raw.events_ingested_today ?? 0),
    events_last_30m: Number(raw.events_last_30m ?? 0),
    events_last_1h: Number(raw.events_last_1h ?? 0),
    events_last_6h: Number(raw.events_last_6h ?? 0),
    events_last_24h: Number(raw.events_last_24h ?? 0),
    total_raw_events: Number(raw.total_raw_events ?? 0),
    unique_claims_needs_action: Number(raw.unique_claims_needs_action ?? 0),
    latest_oauth_error_code: raw.latest_oauth_error_code ?? null,
    ingestion_path: raw.ingestion_path ?? 'dot_mcp',
    gmail_worker: raw.gmail_worker ?? { status: 'unknown' },
    email_received_monitoring: raw.email_received_monitoring ?? undefined,
    email_received_progress: raw.email_received_progress ?? undefined,
  }
}