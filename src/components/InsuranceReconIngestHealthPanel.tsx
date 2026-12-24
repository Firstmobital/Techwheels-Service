import { useCallback, useEffect, useState } from 'react'
import {
  fetchInsuranceReconIngestHealth,
  ingestExecutionLabel,
  ingestOAuthHealthy,
  ingestOperationalStatus,
  ingestStatusLabel,
  mcpOauthSessionLabel,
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

  const opStatus = health ? ingestOperationalStatus(health) : 'unknown'
  const oauthOk = health ? ingestOAuthHealthy(health) : false
  const stallWarning =
    opStatus === 'oauth_failure' ||
    opStatus === 'unknown' ||
    opStatus === 'schedule_interrupted' ||
    opStatus === 'newly_authorized'

  return (
    <details className="brx-recov-ingest-health" aria-label="Insurance ingest health">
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
      {health ? (
        <div className={stallWarning ? 'brx-settle-banner is-error' : 'brx-settle-banner'}>
          {ingestStatusLabel(opStatus)}
          {mailboxNeedsAction > 0 &&
          opStatus !== 'oauth_failure' &&
          opStatus !== 'schedule_interrupted' ? (
            <span className="brx-recov-recon__sub">
              {' '}
              ({mailboxNeedsAction} reconciliation exceptions — not the same as pending email ingest)
            </span>
          ) : null}
        </div>
      ) : null}
      {health ? (
        <dl className="brx-recov-ingest-health__grid">
          <dt>OAuth session</dt>
          <dd>{mcpOauthSessionLabel(health.mcp_oauth_session_state)}</dd>
          <dt>Dot ingest execution</dt>
          <dd>{ingestExecutionLabel(health.ingest_execution_state)}</dd>
          <dt>MCP OAuth (summary)</dt>
          <dd>
            {oauthOk
              ? 'Session healthy for unattended refresh'
              : 'Not healthy for unattended operation — do not treat last historical refresh alone as OK'}
          </dd>
          <dt>Last manual authorize</dt>
          <dd>{fmtWhen(health.mcp_oauth_last_authorize_at)}</dd>
          <dt>Last auth code (reconnect)</dt>
          <dd>{fmtWhen(health.mcp_oauth_last_token_issued_at)}</dd>
          <dt>Last token refresh</dt>
          <dd>
            {fmtWhen(health.mcp_oauth_last_refresh_at)}
            {health.mcp_oauth_refresh_is_recent === false ? (
              <span className="brx-recov-recon__sub"> · stale (&gt;{health.mcp_oauth_refresh_stale_after_minutes ?? 30}m)</span>
            ) : null}
          </dd>
          <dt>Last refresh failure</dt>
          <dd>
            {fmtWhen(health.mcp_oauth_last_refresh_failed_at)}
            {health.mcp_oauth_latest_refresh_failed_reason ? (
              <span className="brx-recov-recon__sub"> · {health.mcp_oauth_latest_refresh_failed_reason}</span>
            ) : null}
          </dd>
          <dt>Active refresh rows (server)</dt>
          <dd>
            {health.mcp_oauth_unrevoked_refresh_count ?? '—'}
            <span className="brx-recov-recon__sub"> · multiple rows can indicate parallel plugin sessions</span>
          </dd>
          <dt>Ingestion path</dt>
          <dd>{health.ingestion_path === 'dot_mcp' ? 'Dot → MCP (active)' : health.ingestion_path ?? '—'}</dd>
          <dt>Last API ingest</dt>
          <dd>{fmtWhen(health.last_api_ingest_at)}</dd>
          <dt>Events (30m / 1h / 6h / 24h)</dt>
          <dd>
            {health.events_last_30m ?? '—'} / {health.events_last_1h ?? '—'} / {health.events_last_6h ?? '—'} /{' '}
            {health.events_last_24h ?? '—'}
          </dd>
          <dt>Latest event id</dt>
          <dd>{health.latest_event_id ?? '—'}</dd>
          <dt>Events today (raw)</dt>
          <dd>{health.events_ingested_today}</dd>
          <dt>Total raw events</dt>
          <dd>{health.total_raw_events}</dd>
          <dt>Claims needing action</dt>
          <dd>{health.unique_claims_needs_action}</dd>
          <dt>Mailbox advice unvalidated (linked cards)</dt>
          <dd>
            {health.mailbox_advice_unvalidated_linked ?? '—'}
            {(health.mailbox_advice_ok_but_unvalidated ?? 0) > 0 ? (
              <span className="brx-recov-recon__sub">
                {' '}
                · {health.mailbox_advice_ok_but_unvalidated} wrongly showing OK
              </span>
            ) : null}
          </dd>
          <dt>Gmail worker (Phase C)</dt>
          <dd>
            {health.gmail_worker?.status === 'not_required'
              ? 'Not required — Dot reads Gmail'
              : String(health.gmail_worker?.status ?? 'not_deployed')}
            {health.gmail_worker?.note ? (
              <span className="brx-recov-recon__sub" title={health.gmail_worker.note}>
                {' '}
                · optional deferred
              </span>
            ) : null}
          </dd>
          <dt>Latest OAuth error (audit)</dt>
          <dd>{health.latest_oauth_error_code ?? '—'}</dd>
          {health.email_received_monitoring || health.email_received_progress ? (
            <>
              <dt>Email received (since Mar 26)</dt>
              <dd>
                {(health.email_received_progress?.operational_missing_received_at ??
                  health.email_received_monitoring?.operational_missing_received_at) ??
                  '—'}{' '}
                missing ·{' '}
                {(health.email_received_progress?.precision_instant ??
                  health.email_received_monitoring?.precision_instant) ??
                  0}{' '}
                instant /{' '}
                {(health.email_received_progress?.precision_date_only ??
                  health.email_received_monitoring?.precision_date_only) ??
                  0}{' '}
                date-only
                {health.email_received_progress?.audit_rows != null ? (
                  <span className="brx-recov-recon__sub">
                    {' '}
                    · {health.email_received_progress.audit_rows} enrich/correct audits
                    {health.email_received_progress.last_audit_at
                      ? ` (last ${fmtWhen(health.email_received_progress.last_audit_at)})`
                      : ''}
                  </span>
                ) : null}
              </dd>
            </>
          ) : null}
        </dl>
      ) : (
        !loading && <div className="brx-settle-status">No health data.</div>
      )}
    </details>
  )
}