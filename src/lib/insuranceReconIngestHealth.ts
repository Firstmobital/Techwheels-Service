import { supabase } from './supabase'

export interface InsuranceReconIngestHealth {
  mcp_oauth_last_refresh_at: string | null
  mcp_oauth_last_refresh_failed_at: string | null
  last_api_ingest_at: string | null
  latest_event_id: number | null
  events_ingested_today: number
  total_raw_events: number
  unique_claims_needs_action: number
  latest_oauth_error_code: string | null
  gmail_worker: { status?: string; accounts?: unknown[] }
}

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
    total_raw_events: Number(raw.total_raw_events ?? 0),
    unique_claims_needs_action: Number(raw.unique_claims_needs_action ?? 0),
    latest_oauth_error_code: raw.latest_oauth_error_code ?? null,
    gmail_worker: raw.gmail_worker ?? { status: 'unknown' },
  }
}

export function ingestStallLikely(
  health: InsuranceReconIngestHealth,
  pendingNeedsAction: number,
  stallMinutes = 30,
): boolean {
  if (pendingNeedsAction <= 0) return false
  const last = health.last_api_ingest_at
  if (!last) return true
  const ageMs = Date.now() - Date.parse(last)
  return ageMs > stallMinutes * 60_000
}