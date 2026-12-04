import { useCallback, useEffect, useState } from 'react'
import {
  fetchInsuranceReconIngestHealth,
  ingestStallLikely,
  type InsuranceReconIngestHealth,
} from '../lib/insuranceReconIngestHealth'

function fmtWhen(iso: string | null | undefined) {
  if (!iso) return '—'
  return new Date(iso).toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Kolkata',
  })
}

type Props = {
  active: boolean
  mailboxNeedsAction: number
}

export function InsuranceReconIngestHealthPanel({ active, mailboxNeedsAction }: Props) {
  const [health, setHealth] = useState<InsuranceReconIngestHealth | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      setHealth(await fetchInsuranceReconIngestHealth())
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load ingest health')
      setHealth(null)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (active) void load()
  }, [active, load])

  if (!active) return null

  const stall = health ? ingestStallLikely(health, mailboxNeedsAction) : false
  const oauthOk =
    health?.mcp_oauth_last_refresh_at &&
    (!health.mcp_oauth_last_refresh_failed_at ||
      Date.parse(health.mcp_oauth_last_refresh_at) >=
        Date.parse(health.mcp_oauth_last_refresh_failed_at))

  return (
    <details className="brx-recov-ingest-health" open aria-label="Insurance ingest health">
      <summary className="brx-recov-ingest-health__head">
        <strong>Ingestion health</strong>
        <button
          type="button"
          className="btn btn--sm"
          disabled={loading}
          onClick={(e) => {
            e.preventDefault()
            void load()
          }}
        >
          {loading ? '…' : 'Refresh'}
        </button>
      </summary>
      {error ? <div className="brx-settle-banner is-error">{error}</div> : null}
      {stall ? (
        <div className="brx-settle-banner is-error">
          Ingestion may be stalled — no new events in 30+ minutes while mailbox has open exceptions.
          Check Dot MCP connection and OAuth refresh (W3c).
        </div>
      ) : null}
      {health ? (
        <dl className="brx-recov-ingest-health__grid">
          <dt>MCP OAuth</dt>
          <dd>{oauthOk ? 'Refresh OK (last success recorded)' : 'No recent refresh / check Dot plugin'}</dd>
          <dt>Last token refresh</dt>
          <dd>{fmtWhen(health.mcp_oauth_last_refresh_at)}</dd>
          <dt>Last API ingest</dt>
          <dd>{fmtWhen(health.last_api_ingest_at)}</dd>
          <dt>Latest event id</dt>
          <dd>{health.latest_event_id ?? '—'}</dd>
          <dt>Events today (raw)</dt>
          <dd>{health.events_ingested_today}</dd>
          <dt>Total raw events</dt>
          <dd>{health.total_raw_events}</dd>
          <dt>Claims needing action</dt>
          <dd>{health.unique_claims_needs_action}</dd>
          <dt>Gmail worker</dt>
          <dd>{String(health.gmail_worker?.status ?? 'not_deployed')} (Phase C)</dd>
          <dt>Latest OAuth error</dt>
          <dd>{health.latest_oauth_error_code ?? '—'}</dd>
        </dl>
      ) : (
        !loading && <div className="brx-settle-status">No health data.</div>
      )}
    </details>
  )
}