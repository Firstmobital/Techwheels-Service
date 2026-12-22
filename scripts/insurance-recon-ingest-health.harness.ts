/**
 * W3c ingest health interpretation — no credentials, no production calls.
 */
import assert from 'node:assert/strict'
import {
  ingestOAuthHealthy,
  ingestOperationalStatus,
  type InsuranceReconIngestHealth,
} from '../src/lib/insuranceReconIngestHealth.ts'

const NOW = Date.parse('2026-12-17T06:00:00.000Z')

function base(): InsuranceReconIngestHealth {
  return {
    mcp_oauth_last_refresh_at: new Date(NOW - 10 * 60_000).toISOString(),
    mcp_oauth_last_refresh_failed_at: new Date(NOW - 5 * 24 * 60_000).toISOString(),
    mcp_oauth_session_state: 'refresh_current',
    mcp_oauth_refresh_is_recent: true,
    mcp_oauth_fail_after_last_refresh: false,
    ingest_execution_state: 'ingesting_recently',
    last_api_ingest_at: new Date(NOW - 20 * 60_000).toISOString(),
    latest_event_id: 100,
    events_ingested_today: 1,
    events_last_30m: 2,
    events_last_1h: 2,
    total_raw_events: 100,
    unique_claims_needs_action: 1,
    latest_oauth_error_code: null,
    gmail_worker: { status: 'not_required' },
  }
}

assert.equal(ingestOAuthHealthy(base(), NOW), true)
assert.equal(ingestOperationalStatus(base(), NOW), 'recent_activity')

const staleRefresh: InsuranceReconIngestHealth = {
  ...base(),
  mcp_oauth_session_state: 'refresh_stale',
  mcp_oauth_refresh_is_recent: false,
  mcp_oauth_last_refresh_at: new Date(NOW - 3 * 60 * 60_000).toISOString(),
  mcp_oauth_last_refresh_failed_at: new Date(NOW - 4 * 60 * 60_000).toISOString(),
}
assert.equal(ingestOAuthHealthy(staleRefresh, NOW), false)
assert.equal(ingestOperationalStatus(staleRefresh, NOW), 'oauth_failure')

const staleNoRecentFail: InsuranceReconIngestHealth = {
  ...base(),
  mcp_oauth_session_state: 'refresh_stale',
  mcp_oauth_refresh_is_recent: false,
  mcp_oauth_last_refresh_at: new Date(NOW - 2 * 60 * 60_000).toISOString(),
  mcp_oauth_last_refresh_failed_at: new Date(NOW - 10 * 60 * 60_000).toISOString(),
  ingest_execution_state: 'schedule_interrupted',
  last_api_ingest_at: new Date(NOW - 4 * 60 * 60_000).toISOString(),
  events_last_30m: 0,
  events_last_1h: 0,
}
assert.equal(ingestOAuthHealthy(staleNoRecentFail, NOW), false)
assert.equal(ingestOperationalStatus(staleNoRecentFail, NOW), 'oauth_failure')

const recovered: InsuranceReconIngestHealth = {
  ...base(),
  mcp_oauth_last_refresh_failed_at: new Date(NOW - 2 * 60 * 60_000).toISOString(),
  mcp_oauth_last_refresh_at: new Date(NOW - 5 * 60_000).toISOString(),
  mcp_oauth_session_state: 'refresh_current',
}
assert.equal(ingestOAuthHealthy(recovered, NOW), true)

const multiSession: InsuranceReconIngestHealth = {
  ...base(),
  mcp_oauth_unrevoked_refresh_count: 3,
  mcp_oauth_session_state: 'multiple_active_sessions',
}
assert.equal(ingestOAuthHealthy(multiSession, NOW), false)
assert.equal(ingestOperationalStatus(multiSession, NOW), 'oauth_failure')

const newlyAuth: InsuranceReconIngestHealth = {
  ...base(),
  mcp_oauth_session_state: 'newly_authorized_unverified',
  mcp_oauth_refresh_is_recent: false,
  mcp_oauth_last_token_issued_at: new Date(NOW - 5 * 60_000).toISOString(),
  mcp_oauth_last_refresh_at: new Date(NOW - 3 * 24 * 60_000).toISOString(),
}
assert.equal(ingestOAuthHealthy(newlyAuth, NOW), false)
assert.equal(ingestOperationalStatus(newlyAuth, NOW), 'newly_authorized')

const interrupted: InsuranceReconIngestHealth = {
  ...base(),
  mcp_oauth_session_state: 'refresh_stale',
  mcp_oauth_refresh_is_recent: false,
  ingest_execution_state: 'schedule_interrupted',
  last_api_ingest_at: new Date(NOW - 5 * 60 * 60_000).toISOString(),
  events_last_30m: 0,
  events_last_1h: 0,
}
assert.equal(ingestOperationalStatus(interrupted, NOW), 'oauth_failure')

const idleRecentOauth: InsuranceReconIngestHealth = {
  ...base(),
  ingest_execution_state: 'idle_no_recent_ingest',
  last_api_ingest_at: new Date(NOW - 2 * 60 * 60_000).toISOString(),
  events_last_30m: 0,
  events_last_1h: 0,
}
assert.equal(ingestOperationalStatus(idleRecentOauth, NOW), 'idle_oauth_ok')

const zeroNewMailboxOk: InsuranceReconIngestHealth = {
  ...base(),
  ingest_execution_state: 'idle_no_recent_ingest',
  last_api_ingest_at: new Date(NOW - 90 * 60_000).toISOString(),
  events_last_30m: 0,
  events_last_1h: 0,
}
assert.equal(ingestOperationalStatus(zeroNewMailboxOk, NOW), 'idle_oauth_ok')

// OAuth audit meta shape (documentation only — edge logs reason, not secrets)
const sampleAuditMeta = { reason: 'revoked' }
assert.ok(!JSON.stringify(sampleAuditMeta).includes('refresh_token'))
assert.ok(!JSON.stringify(sampleAuditMeta).includes('token_hash'))

console.log('insurance-recon-ingest-health.harness: PASS')