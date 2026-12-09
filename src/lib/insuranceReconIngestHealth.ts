import { supabase } from './supabase'

export interface InsuranceReconIngestHealth {
  mcp_oauth_last_refresh_at: string | null
  mcp_oauth_last_refresh_failed_at: string | null
  last_api_ingest_at: string | null
  latest_event_id: number | null
  events_ingested_today: number
  events_last_30m?: number
  events_last_1h?: number
  events_last_6h?: number
  events_last_24h?: number
  total_raw_events: number
  unique_claims_needs_action: number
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
  | 'unknown'

export async function fetchInsuranceReconIngestHealth(): Promise<InsuranceReconIngestHealth> {
  const { data, error } = await supabase.rpc('get_insurance_recon_ingest_health')
  if (error) throw error
  const raw = (data ?? {}) as InsuranceReconIngestHealth
  return {
    mcp_oauth_last_refresh_at: raw.mcp_oauth_last_refresh_at ?? null,
    mcp_oauth_last_refresh_failed_at: raw.mcp_oauth_last_refresh_failed_at ?? null,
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

export function ingestOAuthHealthy(health: InsuranceReconIngestHealth): boolean {
  return Boolean(
    health.mcp_oauth_last_refresh_at &&
      (!health.mcp_oauth_last_refresh_failed_at ||
        Date.parse(health.mcp_oauth_last_refresh_at) >=
          Date.parse(health.mcp_oauth_last_refresh_failed_at)),
  )
}

/** Operational ingest state — open mailbox exceptions do NOT imply stalled Dot ingest. */
export function ingestOperationalStatus(health: InsuranceReconIngestHealth): IngestOperationalStatus {
  if (!ingestOAuthHealthy(health) && health.latest_oauth_error_code) {
    return 'oauth_failure'
  }
  const last = health.last_api_ingest_at
  if (!last) return 'unknown'
  const ageMs = Date.now() - Date.parse(last)
  const recent =
    ageMs <= 45 * 60_000 ||
    Number(health.events_last_30m ?? 0) > 0 ||
    Number(health.events_last_1h ?? 0) > 0
  if (recent) return 'recent_activity'
  if (ageMs <= 6 * 60 * 60_000 && ingestOAuthHealthy(health)) return 'idle_oauth_ok'
  if (!ingestOAuthHealthy(health)) return 'oauth_failure'
  return 'idle_oauth_ok'
}

/** @deprecated Use ingestOperationalStatus — stall is not tied to mailbox needs-action count. */
export function ingestStallLikely(
  health: InsuranceReconIngestHealth,
  _pendingNeedsAction?: number,
  stallMinutes = 360,
): boolean {
  const status = ingestOperationalStatus(health)
  if (status === 'oauth_failure') return true
  if (status === 'unknown') return true
  const last = health.last_api_ingest_at
  if (!last) return true
  const ageMs = Date.now() - Date.parse(last)
  return status === 'idle_oauth_ok' && ageMs > stallMinutes * 60_000
}

export function ingestStatusLabel(status: IngestOperationalStatus): string {
  switch (status) {
    case 'recent_activity':
      return 'Dot MCP ingest active — recent evidence accepted'
    case 'idle_oauth_ok':
      return 'No new mail ingested recently — OAuth OK (reconciliation exceptions are separate from ingest)'
    case 'oauth_failure':
      return 'OAuth refresh issue — check Dot MCP / W3c'
    default:
      return 'Ingest status unknown — check Dot MCP health'
  }
}