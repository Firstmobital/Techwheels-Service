/**
 * supabase_audit_cycle.mjs
 *
 * Supabase performance audit script for Techwheels-Service.
 *
 * What it does:
 * 1. Validates a manual post-deploy confirmation gate (prevents cold-data runs).
 * 2. Fires parallel SQL queries against pg_stat_statements and pg_stat_* views.
 * 3. Collects Supabase platform logs via ClickHouse `/analytics/endpoints/logs` (24h ranked digests; 6h tails for samples).
 * 4. Collects ranked postgres_logs / edge_logs error frequency (analytics SQL, with throttle retry).
 *    Also: infra log tails (postgREST, poolers, functions), OOM indicators, and work_mem spillers (TECHWHEELS-WEB parity).
 * 5. Compares results against the previous run stored in supabase/evidence/audit_runs/.
 * 6. Evaluates a regression guard with configurable thresholds.
 * 7. Writes all artifacts (JSON + Markdown) to a timestamped run directory.
 * 8. Auto-updates SUPABASE-001_PRODUCTION_HARDENING_MASTER_PLAN.md via supabase_plan_autoupdate.mjs.
 *
 * Usage:
 *   npm run supabase:audit:cycle            # dry-run safe test (will fail at gate)
 *   npm run supabase:audit:cycle:postdeploy # real run after Vercel deploy + 15m wait
 *
 * Required env vars (typically in .env.local):
 *   SUPABASE_PROJECT_REF      — project ref (e.g. jmdndcphkmaljhwgzqxq)
 *   SUPABASE_MANAGEMENT_TOKEN — personal access token from supabase.com/dashboard/account/tokens
 *                               (NOT the service role key)
 *
 * Optional env vars:
 *   SUPABASE_AUDIT_AUTO_UPDATE_PLAN=false
 *   SUPABASE_AUDIT_ALLOW_REGRESSION=true
 *   SUPABASE_AUDIT_WARN_DELTA_TOTAL_MS_SUM=2000
 *   SUPABASE_AUDIT_BLOCK_DELTA_TOTAL_MS_SUM=5000
 *   SUPABASE_AUDIT_BLOCK_SINGLE_QUERY_DELTA_MS=1500
 *   SUPABASE_AUDIT_DEPLOY_ANCHOR_UTC=ISO (optional; default: production_stability_anchors.json)
 */

import fs from 'fs/promises'
import { readFileSync } from 'fs'
import path from 'path'
import updateMasterPlanFromSummary from './supabase_plan_autoupdate.mjs'

const API_BASE = 'https://api.supabase.com'
const RUNS_DIR = 'supabase/evidence/audit_runs'
const STABILITY_ANCHORS_PATH = 'supabase/evidence/production_stability_anchors.json'
const STABILITY_ANCHOR_KEYS = ['DBL_0276', 'DBL_0270']

function primaryStabilityAnchorKey(anchors) {
  for (const key of STABILITY_ANCHOR_KEYS) {
    if (anchors?.[key]) return key
  }
  return STABILITY_ANCHOR_KEYS[STABILITY_ANCHOR_KEYS.length - 1]
}

function normalizeProjectRef(value) {
  const raw = String(value ?? '').trim()
  if (!raw) return ''

  const projectMatch = raw.match(/\/project\/([a-z0-9]+)/i)
  if (projectMatch && projectMatch[1]) return projectMatch[1]

  const hostMatch = raw.match(/^https?:\/\/([a-z0-9]+)\.supabase\.co/i)
  if (hostMatch && hostMatch[1]) return hostMatch[1]

  return raw
}

function parseDotenv(content) {
  const out = {}
  for (const line of String(content ?? '').split('\n')) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const idx = trimmed.indexOf('=')
    if (idx <= 0) continue

    const key = trimmed.slice(0, idx).trim()
    let value = trimmed.slice(idx + 1).trim()
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1)
    }
    out[key] = value
  }
  return out
}

async function loadLocalEnv(repoRoot) {
  const files = ['.env.local', '.env']
  const merged = {}

  for (const rel of files) {
    try {
      const abs = path.resolve(repoRoot, rel)
      const raw = await fs.readFile(abs, 'utf8')
      Object.assign(merged, parseDotenv(raw))
    } catch {
      // Optional env files.
    }
  }

  return merged
}

function isoNow() {
  return new Date().toISOString()
}

function dateOnly(iso) {
  return String(iso || '').slice(0, 10)
}

function ensureEnv(projectRef, managementToken) {
  const missing = []
  if (!projectRef) missing.push('SUPABASE_PROJECT_REF')
  if (!managementToken) missing.push('SUPABASE_MANAGEMENT_TOKEN')

  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variables: ${missing.join(', ')}\n` +
        `SUPABASE_MANAGEMENT_TOKEN must be a personal access token from:\n` +
        `  https://supabase.com/dashboard/account/tokens\n` +
        `(This is NOT your service role key.)\n` +
        `Add it to .env.local as: SUPABASE_MANAGEMENT_TOKEN=sbp_xxxx...`,
    )
  }
}

function enforceTopQueriesGate(topQueriesResult) {
  const rows = Array.isArray(topQueriesResult?.rows) ? topQueriesResult.rows : []
  if (rows.length > 0) return

  const errorPayload = topQueriesResult?.error
  const errorText = errorPayload ? ` Details: ${JSON.stringify(errorPayload)}` : ''
  throw new Error(
    `Validation gate failed: top_queries is empty. Aborting audit cycle to avoid weak artifacts and plan updates.${errorText}`,
  )
}

async function callManagementApi({ method = 'GET', pathName, token, body }) {
  const url = `${API_BASE}${pathName}`
  const response = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  })

  const text = await response.text()
  let parsed
  try {
    parsed = text ? JSON.parse(text) : null
  } catch {
    parsed = { raw: text }
  }

  return {
    ok: response.ok,
    status: response.status,
    data: parsed,
  }
}

async function runSql(projectRef, token, sql, label) {
  const result = await callManagementApi({
    method: 'POST',
    pathName: `/v1/projects/${projectRef}/database/query`,
    token,
    body: { query: sql, read_only: true },
  })

  if (!result.ok) {
    return {
      status: 'error',
      label,
      error: result.data,
      rows: [],
    }
  }

  const rows = Array.isArray(result.data)
    ? result.data
    : Array.isArray(result.data?.result)
      ? result.data.result
      : []
  return {
    status: 'ok',
    label,
    rows,
  }
}

function getLogsTimeRangeIso(hoursBack = 24) {
  const end = new Date()
  const start = new Date(end.getTime() - hoursBack * 60 * 60 * 1000)
  return {
    iso_timestamp_start: start.toISOString(),
    iso_timestamp_end: end.toISOString(),
  }
}

function extractLogRecords(data) {
  if (Array.isArray(data?.result)) return data.result
  if (Array.isArray(data?.data)) return data.data
  if (Array.isArray(data)) return data
  return []
}

function checkLogApiError(response) {
  return response.data?.error ?? null
}

function errIsThrottle(err) {
  const msg = typeof err === 'string' ? err : err?.message ?? JSON.stringify(err ?? '')
  return String(msg).includes('ThrottlerException')
}

function isThrottled(response) {
  return errIsThrottle(response.data?.error)
}

async function callAnalyticsWithRetry(endpoint, token, maxRetries = 4) {
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (attempt > 0) {
      await new Promise((r) => setTimeout(r, 3000 * attempt))
    }
    const response = await callManagementApi({ method: 'GET', pathName: endpoint, token })
    if (!response.ok) {
      if (errIsThrottle(response.data)) continue
      return response
    }
    const apiErr = checkLogApiError(response)
    if (!apiErr) return response
    if (errIsThrottle(apiErr)) continue
    return response
  }
  return { ok: false, data: { error: 'ThrottlerException: all retries exhausted' } }
}

function analyticsLogsEndpoint(projectRef, sql, timeRange) {
  const { iso_timestamp_start, iso_timestamp_end } = timeRange
  const params = new URLSearchParams({
    sql,
    iso_timestamp_start: iso_timestamp_start.replace(/\.\d+Z$/, 'Z'),
    iso_timestamp_end: iso_timestamp_end.replace(/\.\d+Z$/, 'Z'),
  })
  return `/v1/projects/${projectRef}/analytics/endpoints/logs?${params.toString()}`
}

async function queryAnalyticsLogs(projectRef, token, sql, timeRange) {
  const range = timeRange || getLogsTimeRangeIso(24)
  const endpoint = analyticsLogsEndpoint(projectRef, sql, range)
  const response = await callAnalyticsWithRetry(endpoint, token)

  if (!response.ok) {
    return {
      ok: false,
      endpoint,
      records: [],
      error: response.data,
    }
  }

  const apiErr = checkLogApiError(response)
  if (apiErr) {
    return {
      ok: false,
      endpoint,
      records: [],
      error: apiErr,
    }
  }

  return {
    ok: true,
    endpoint,
    records: extractLogRecords(response.data),
  }
}

async function promiseChunked(factories, chunkSize = 5, delayMs = 400) {
  const results = []
  for (let i = 0; i < factories.length; i += chunkSize) {
    if (i > 0) await new Promise((r) => setTimeout(r, delayMs))
    const chunk = factories.slice(i, i + chunkSize)
    const chunkResults = await Promise.all(chunk.map((fn) => fn()))
    results.push(...chunkResults)
  }
  return results
}

function buildErrorFrequency(records, filterFn = null, limit = 15) {
  const filtered = filterFn ? records.filter(filterFn) : records
  const freq = new Map()
  for (const rec of filtered) {
    const msg = String(rec.event_message || '').trim()
    if (!msg) continue
    freq.set(msg, (freq.get(msg) || 0) + 1)
  }
  return Array.from(freq.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([event_message, occurrences]) => ({ event_message, occurrences }))
}

async function collectPlatformLogs(projectRef, token, sourceName, limit = 100, hoursBack = 6) {
  const selectCols =
    sourceName === 'postgres_logs'
      ? `timestamp, event_message, log_attributes['error_severity'] AS error_severity`
      : `timestamp, event_message`
  const sql = `SELECT ${selectCols} FROM logs WHERE source = '${sourceName}' ORDER BY timestamp DESC LIMIT ${Number(limit)}`
  const result = await queryAnalyticsLogs(projectRef, token, sql, getLogsTimeRangeIso(hoursBack))

  if (!result.ok) {
    return {
      status: 'unavailable',
      source: sourceName,
      endpoint: result.endpoint,
      count: 0,
      records: [],
      error: result.error,
    }
  }

  return {
    status: 'ok',
    source: sourceName,
    endpoint: result.endpoint,
    count: result.records.length,
    records: result.records,
  }
}

async function discoverLogSources(projectRef, token) {
  const sql = `SELECT source, count() AS cnt FROM logs GROUP BY source ORDER BY cnt DESC LIMIT 30`
  const result = await queryAnalyticsLogs(projectRef, token, sql, getLogsTimeRangeIso(24))
  if (!result.ok) return { status: 'unavailable', records: [], error: result.error }
  return { status: 'ok', records: result.records }
}

async function collectOomLogs(projectRef, token) {
  const sql = `
    SELECT
      timestamp,
      event_message,
      log_attributes['error_severity'] AS error_severity
    FROM logs
    WHERE source = 'postgres_logs'
      AND (
        event_message ILIKE '%out of memory%'
        OR event_message ILIKE '%could not allocate%'
        OR event_message ILIKE '%terminating connection due to administrator command%'
        OR event_message ILIKE '%server process was terminated abnormally%'
        OR event_message ILIKE '%OOM%'
        OR event_message ILIKE '%oom-kill%'
        OR log_attributes['error_severity'] IN ('FATAL', 'PANIC')
      )
    ORDER BY timestamp DESC
    LIMIT 50
  `.trim()
  const result = await queryAnalyticsLogs(projectRef, token, sql, getLogsTimeRangeIso(24))
  if (!result.ok) {
    return { status: 'unavailable', records: [], error: result.error }
  }
  return { status: 'ok', records: result.records, count: result.records.length }
}

const SQL_BG_WRITER_PG17 = `
SELECT
  c.num_timed      AS checkpoints_timed,
  c.num_requested  AS checkpoints_req,
  c.buffers_written AS buffers_checkpoint,
  b.buffers_clean,
  b.maxwritten_clean,
  b.buffers_alloc
FROM pg_stat_bgwriter b, pg_stat_checkpointer c;`.trim()

const SQL_BG_WRITER_PG15 = `
SELECT
  checkpoints_timed,
  checkpoints_req,
  buffers_checkpoint,
  buffers_clean,
  maxwritten_clean,
  buffers_alloc
FROM pg_stat_bgwriter;`.trim()

async function runBgWriterStats(projectRef, token) {
  const pg17 = await runSql(projectRef, token, SQL_BG_WRITER_PG17, 'bg_writer_stats')
  if (pg17.status === 'ok') return pg17
  return runSql(projectRef, token, SQL_BG_WRITER_PG15, 'bg_writer_stats')
}

async function collectTopPostgresErrors(projectRef, token, timeRange) {
  const sql = `
    select
      event_message,
      count() as occurrences
    from logs
    where source = 'postgres_logs'
      and match(severity_text, '(?i)ERROR|FATAL|PANIC|WARNING')
    group by event_message
    order by occurrences desc
    limit 15
  `.trim()
  const result = await queryAnalyticsLogs(projectRef, token, sql, timeRange)
  if (!result.ok) {
    return { status: 'unavailable', records: [], error: result.error, sql }
  }
  return { status: 'ok', records: result.records, sql, window: timeRange || null }
}

async function collectTopPostgresErrorsSince(projectRef, token, isoStart) {
  const end = new Date().toISOString()
  const timeRange = { iso_timestamp_start: isoStart, iso_timestamp_end: end }
  const sql = `
    select
      event_message,
      count() as occurrences
    from logs
    where source = 'postgres_logs'
      and timestamp >= parseDateTimeBestEffort('${isoStart.replace(/'/g, "''")}')
      and match(severity_text, '(?i)ERROR|FATAL|PANIC|WARNING')
    group by event_message
    order by occurrences desc
    limit 15
  `.trim()
  const result = await queryAnalyticsLogs(projectRef, token, sql, timeRange)
  if (!result.ok) {
    return { status: 'unavailable', records: [], error: result.error, sql, window: timeRange }
  }
  return { status: 'ok', records: result.records, sql, window: timeRange }
}

async function collectEdgeFunctionErrors(projectRef, token, timeRange) {
  const sql = `
    select event_message, sum(occurrences) as occurrences
    from (
      select
        event_message,
        count() as occurrences
      from logs
      where source = 'edge_logs'
        and toInt32OrZero(log_attributes['response.status_code']) >= 500
      group by event_message

      union all

      select
        event_message,
        count() as occurrences
      from logs
      where source = 'function_logs'
        and match(coalesce(severity_text, log_attributes['metadata.level'], ''), '(?i)error|warning')
      group by event_message
    )
    group by event_message
    order by occurrences desc
    limit 10
  `.trim()
  const result = await queryAnalyticsLogs(projectRef, token, sql, timeRange)
  if (!result.ok) {
    return { status: 'unavailable', records: [], error: result.error, sql }
  }
  return { status: 'ok', records: result.records, sql, window: timeRange || null }
}

async function collectEdgeFunctionErrorsSince(projectRef, token, isoStart) {
  const end = new Date().toISOString()
  const timeRange = { iso_timestamp_start: isoStart, iso_timestamp_end: end }
  const sql = `
    select event_message, sum(occurrences) as occurrences
    from (
      select
        event_message,
        count() as occurrences
      from logs
      where source = 'edge_logs'
        and timestamp >= parseDateTimeBestEffort('${isoStart.replace(/'/g, "''")}')
        and toInt32OrZero(log_attributes['response.status_code']) >= 500
      group by event_message
    )
    group by event_message
    order by occurrences desc
    limit 10
  `.trim()
  const result = await queryAnalyticsLogs(projectRef, token, sql, timeRange)
  if (!result.ok) {
    return { status: 'unavailable', records: [], error: result.error, sql, window: timeRange }
  }
  return { status: 'ok', records: result.records, sql, window: timeRange }
}

async function loadStabilityAnchors(repoRoot) {
  const abs = path.resolve(repoRoot, STABILITY_ANCHORS_PATH)
  try {
    const raw = await fs.readFile(abs, 'utf8')
    return JSON.parse(raw)
  } catch (error) {
    console.warn(`Stability anchors not loaded (${STABILITY_ANCHORS_PATH}): ${error.message}`)
    return {}
  }
}

async function saveStabilityAnchors(repoRoot, anchors) {
  const abs = path.resolve(repoRoot, STABILITY_ANCHORS_PATH)
  await fs.writeFile(abs, `${JSON.stringify(anchors, null, 2)}\n`, 'utf8')
}

function resolveDeployAnchorUtc(anchors, envFileVars, repoRoot) {
  const fromEnv = String(process.env.SUPABASE_AUDIT_DEPLOY_ANCHOR_UTC || envFileVars.SUPABASE_AUDIT_DEPLOY_ANCHOR_UTC || '').trim()
  if (fromEnv) return fromEnv

  let merged = anchors
  if (!STABILITY_ANCHOR_KEYS.some((key) => merged?.[key]) && repoRoot) {
    try {
      merged = JSON.parse(readFileSync(path.resolve(repoRoot, STABILITY_ANCHORS_PATH), 'utf8'))
    } catch {
      // optional anchors file
    }
  }

  for (const key of STABILITY_ANCHOR_KEYS) {
    const entry = merged?.[key]
    if (entry?.web_deploy_anchor_utc || entry?.applied_at_utc) {
      return entry.web_deploy_anchor_utc || entry.applied_at_utc
    }
  }
  return null
}

function drainRowForAnchor(topQueries) {
  return (Array.isArray(topQueries) ? topQueries : []).find((row) =>
    String(row.query_sample || '').includes('insurance_recon_drain_deferred_card_sync'),
  )
}

function computeDrainIncremental(topQueries, anchors) {
  const drainRow = drainRowForAnchor(topQueries)
  const baseline =
    anchors?.DBL_0270?.pg_stat_baseline?.insurance_recon_drain_deferred_card_sync ||
    anchors?.[primaryStabilityAnchorKey(anchors)]?.pg_stat_baseline?.insurance_recon_drain_deferred_card_sync
  if (!drainRow || !baseline) return null

  const currentCalls = toNumber(drainRow.calls)
  const currentTotalMs = toNumber(drainRow.total_ms)
  const baseCalls = toNumber(baseline.calls)
  const baseTotalMs = toNumber(baseline.total_ms)
  const deltaCalls = currentCalls - baseCalls
  const deltaTotalMs = currentTotalMs - baseTotalMs

  if (deltaCalls <= 0) {
    return {
      delta_calls: deltaCalls,
      mean_ms: null,
      note: 'baseline_reset_or_no_new_calls',
      baseline_captured_at_utc: baseline.captured_at_utc || null,
    }
  }

  return {
    delta_calls: deltaCalls,
    delta_total_ms: Number(deltaTotalMs.toFixed(2)),
    mean_ms: Number((deltaTotalMs / deltaCalls).toFixed(2)),
    baseline_captured_at_utc: baseline.captured_at_utc || null,
  }
}

function summarizeTopQuery(topRows) {
  if (!Array.isArray(topRows) || topRows.length === 0) return 'Top query unavailable'
  const top = topRows[0]
  return `Top query ${top.queryid} calls=${top.calls} total_ms=${top.total_ms} mean_ms=${top.mean_ms}`
}

function toSafeJson(value) {
  return JSON.stringify(value, null, 2)
}

function toBoolEnv(value, defaultValue = false) {
  const raw = String(value ?? '').trim().toLowerCase()
  if (!raw) return defaultValue
  return raw === '1' || raw === 'true' || raw === 'yes' || raw === 'on'
}

function toNumber(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}

function enforceManualPostDeployAuditGate(repoRoot, envFileVars) {
  const confirmation = String(
    process.env.SUPABASE_AUDIT_POST_DEPLOY_CONFIRM ||
      envFileVars.SUPABASE_AUDIT_POST_DEPLOY_CONFIRM ||
      '',
  )
    .trim()
    .toUpperCase()

  const requiredToken = 'VERCEL_PROD_DEPLOYED_AND_WAITED_15M'
  if (confirmation === requiredToken) return

  const commandHint =
    'SUPABASE_AUDIT_POST_DEPLOY_CONFIRM=VERCEL_PROD_DEPLOYED_AND_WAITED_15M npm run supabase:audit:cycle:postdeploy'

  const message = [
    'Audit execution blocked by manual post-deploy guard.',
    'Do not run audit immediately after local edits.',
    'Required preconditions:',
    '1) Vercel production deploy is complete.',
    '2) Wait 10-15 minutes after deploy.',
    '3) Real traffic has hit updated paths.',
    `To run intentionally, execute: ${commandHint}`,
    `Repo: ${repoRoot}`,
  ].join('\n')

  throw new Error(message)
}

function mapByQueryId(rows) {
  const map = new Map()
  for (const row of Array.isArray(rows) ? rows : []) {
    const key = String(row.queryid)
    if (!key) continue
    map.set(key, row)
  }
  return map
}

async function loadPreviousSummary(repoRoot) {
  const root = path.resolve(repoRoot, RUNS_DIR)
  let entries = []
  try {
    entries = await fs.readdir(root, { withFileTypes: true })
  } catch {
    return null
  }

  const runDirs = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()

  if (runDirs.length === 0) return null

  const latestDir = runDirs[runDirs.length - 1]
  const summaryPath = path.resolve(root, latestDir, 'summary.json')
  try {
    const raw = await fs.readFile(summaryPath, 'utf8')
    return {
      run_dir: latestDir,
      summary: JSON.parse(raw),
      summary_path: summaryPath,
    }
  } catch {
    return null
  }
}

function buildComparison(currentSummary, previousSummaryEnvelope) {
  if (!previousSummaryEnvelope?.summary) {
    return {
      compared: false,
      reason: 'no_previous_run',
      movement_status: 'baseline_established',
      recommended_actions: [
        'Use this run as baseline and compare against the next run for interval deltas.',
      ],
      top_regressions: [],
      top_improvements: [],
      totals: {
        delta_calls_sum: 0,
        delta_total_ms_sum: 0,
      },
    }
  }

  const previousSummary = previousSummaryEnvelope.summary
  const currentMap = mapByQueryId(currentSummary.top_queries)
  const previousMap = mapByQueryId(previousSummary.top_queries)
  const queryIds = new Set([...currentMap.keys(), ...previousMap.keys()])

  const deltas = []
  for (const queryId of queryIds) {
    const curr = currentMap.get(queryId) || {}
    const prev = previousMap.get(queryId) || {}

    const currentCalls = toNumber(curr.calls)
    const previousCalls = toNumber(prev.calls)
    const currentTotalMs = toNumber(curr.total_ms)
    const previousTotalMs = toNumber(prev.total_ms)

    const deltaCalls = currentCalls - previousCalls
    const deltaTotalMs = Number((currentTotalMs - previousTotalMs).toFixed(2))

    deltas.push({
      queryid: queryId,
      delta_calls: deltaCalls,
      delta_total_ms: deltaTotalMs,
      previous_calls: previousCalls,
      current_calls: currentCalls,
      previous_total_ms: previousTotalMs,
      current_total_ms: currentTotalMs,
      current_query_sample: curr.query_sample || null,
    })
  }

  const regressions = deltas
    .filter((row) => row.delta_total_ms > 0)
    .sort((a, b) => b.delta_total_ms - a.delta_total_ms)
    .slice(0, 5)

  const improvements = deltas
    .filter((row) => row.delta_total_ms < 0)
    .sort((a, b) => a.delta_total_ms - b.delta_total_ms)
    .slice(0, 5)

  const deltaCallsSum = deltas.reduce((sum, row) => sum + row.delta_calls, 0)
  const deltaTotalMsSum = Number(deltas.reduce((sum, row) => sum + row.delta_total_ms, 0).toFixed(2))

  let movementStatus = 'unchanged'
  if (deltaTotalMsSum > 0) movementStatus = 'regressed'
  if (deltaTotalMsSum < 0) movementStatus = 'improved'

  const recommendedActions = []
  if (movementStatus === 'unchanged') {
    recommendedActions.push('No measurable movement detected; run controlled traffic for 10-15 minutes and compare again.')
  }

  if (regressions.some((row) => String(row.current_query_sample || '').includes('pgrst_source_count'))) {
    recommendedActions.push('Count CTE patterns increased; prioritize removing default exact-count usage on reception/list endpoints.')
  }

  if (regressions.some((row) => String(row.current_query_sample || '').includes('OFFSET'))) {
    recommendedActions.push('OFFSET-heavy queries increased; prioritize keyset pagination on list endpoints still using range/offset.')
  }

  if (regressions.some((row) => String(row.current_query_sample || '').includes('process_refresh_queue'))) {
    recommendedActions.push('process_refresh_queue() load increased; review cron cadence and scope controls.')
  }

  if (
    regressions.some((row) => String(row.current_query_sample || '').includes('process_all_service_history_sync_queue'))
  ) {
    recommendedActions.push(
      'process_all_service_history_sync_queue load increased; reduce pg_cron batch size and index chassis lookups on service history tables.',
    )
  }

  if (regressions.some((row) => row.queryid === '-2876120296317350531')) {
    recommendedActions.push('Realtime WAL polling increased; reduce duplicate subscriptions and channel fan-out.')
  }

  if (recommendedActions.length === 0) {
    recommendedActions.push('Continue monitoring and prioritize top delta_total_ms queryids in next patch batch.')
  }

  return {
    compared: true,
    previous_run_dir: previousSummaryEnvelope.run_dir,
    previous_captured_at_utc: previousSummary.captured_at_utc || null,
    movement_status: movementStatus,
    totals: {
      delta_calls_sum: deltaCallsSum,
      delta_total_ms_sum: deltaTotalMsSum,
    },
    top_regressions: regressions,
    top_improvements: improvements,
    recommended_actions: recommendedActions,
    deltas,
  }
}

function appendPostgresLogRecommendedActions(summary) {
  const comparison = summary.comparison
  if (!comparison || !Array.isArray(comparison.recommended_actions)) return

  const pgErrors = Array.isArray(summary.top_postgres_errors) ? summary.top_postgres_errors : []
  const hasTimeout = pgErrors.some((row) =>
    String(row.event_message || '').toLowerCase().includes('statement timeout'),
  )
  if (
    hasTimeout &&
    !comparison.recommended_actions.some((item) => String(item).toLowerCase().includes('statement timeout'))
  ) {
    comparison.recommended_actions.push(
      'Postgres statement timeouts increased; reduce pg_cron batch sizes and add indexes for hot refresh/sync paths.',
    )
  }

  const hasMissingRelation = pgErrors.some((row) =>
    String(row.event_message || '').includes('does not exist'),
  )
  if (
    hasMissingRelation &&
    !comparison.recommended_actions.some((item) => String(item).includes('does not exist'))
  ) {
    comparison.recommended_actions.push(
      'Postgres missing-relation errors in logs; verify function/table identifiers match live schema (quoted vs lowercase names).',
    )
  }
}

function evaluateRegressionGuard(summary, thresholds) {
  const comparison = summary.comparison || {}
  const topRegressions = Array.isArray(comparison.top_regressions) ? comparison.top_regressions : []
  const deltaTotalMsSum = toNumber(comparison.totals?.delta_total_ms_sum)
  const topSingleDeltaMs = topRegressions.length > 0 ? toNumber(topRegressions[0].delta_total_ms) : 0

  const isRegressed = comparison.movement_status === 'regressed'
  const deltaWarnTriggered =
    isRegressed &&
    (deltaTotalMsSum >= thresholds.warn_delta_total_ms_sum || topSingleDeltaMs >= thresholds.block_single_query_delta_ms)

  const deltaBlockTriggered =
    isRegressed &&
    (deltaTotalMsSum >= thresholds.block_delta_total_ms_sum || topSingleDeltaMs >= thresholds.block_single_query_delta_ms)

  const healthIssues = []
  const capturedMs = Date.parse(summary.captured_at_utc || '')
  const previousMs = Date.parse(comparison.previous_captured_at_utc || '')
  const staleBaselineDays = toNumber(
    thresholds.stale_baseline_days || process.env.SUPABASE_AUDIT_STALE_BASELINE_DAYS || '14',
  )

  if (comparison.compared && Number.isFinite(capturedMs) && Number.isFinite(previousMs)) {
    const gapDays = (capturedMs - previousMs) / (24 * 60 * 60 * 1000)
    if (gapDays > staleBaselineDays) {
      healthIssues.push({
        code: 'stale_baseline',
        severity: 'warn',
        gap_days: Number(gapDays.toFixed(2)),
        message: `Comparison baseline is ${gapDays.toFixed(1)} days old; pg_stat deltas are unreliable.`,
      })
    }
  }

  const topQueries = Array.isArray(summary.top_queries) ? summary.top_queries : []
  const drainRow = topQueries.find((row) =>
    String(row.query_sample || '').includes('insurance_recon_drain_deferred_card_sync'),
  )
  const drainMeanMsCumulative = drainRow ? toNumber(drainRow.mean_ms) : 0
  const drainIncremental = summary.insurance_drain_incremental || null
  const drainMeanMs =
    drainIncremental && drainIncremental.mean_ms != null && toNumber(drainIncremental.delta_calls) >= 3
      ? toNumber(drainIncremental.mean_ms)
      : drainMeanMsCumulative
  const drainUsesIncremental =
    Boolean(drainIncremental && drainIncremental.mean_ms != null && toNumber(drainIncremental.delta_calls) >= 3)

  const drainMeanWarn = toNumber(thresholds.drain_mean_ms_warn || '5000')
  const drainMeanBlock = toNumber(thresholds.drain_mean_ms_block || '15000')
  const cronDrain = summary.insurance_drain_cron_stats || {}
  const cronAvgRunS = toNumber(cronDrain.avg_run_s)
  const cronSamples = toNumber(cronDrain.samples)
  const cronVerifiesHealthy = cronSamples >= 2 && cronAvgRunS > 0 && cronAvgRunS < 2

  if (cronVerifiesHealthy) {
    healthIssues.push({
      code: 'insurance_drain_cron_healthy',
      severity: 'info',
      avg_run_s: cronAvgRunS,
      samples: cronSamples,
      scope: 'cron_job_run_details_3h',
      message: 'pg_cron deferred drain runs are sub-second; cumulative pg_stat mean is legacy pre-0270.',
    })
  } else if (drainMeanMs >= drainMeanBlock) {
    healthIssues.push({
      code: 'insurance_drain_mean_ms_high',
      severity: 'block',
      mean_ms: drainMeanMs,
      scope: drainUsesIncremental ? 'since_anchor' : 'cumulative',
      message: 'Deferred insurance-recon drain mean latency is critically high.',
    })
  } else if (drainMeanMs >= drainMeanWarn) {
    healthIssues.push({
      code: 'insurance_drain_mean_ms_high',
      severity: 'warn',
      mean_ms: drainMeanMs,
      scope: drainUsesIncremental ? 'since_anchor' : 'cumulative',
      message: 'Deferred insurance-recon drain mean latency is elevated.',
    })
  }

  const pgErrorsSince = Array.isArray(summary.top_postgres_errors_since_anchor)
    ? summary.top_postgres_errors_since_anchor
    : []
  const pgErrors24h = Array.isArray(summary.top_postgres_errors) ? summary.top_postgres_errors : []

  const invoiceErrFresh = pgErrorsSince.find((row) => String(row.event_message || '').includes('c.invoice_number'))
  if (invoiceErrFresh && toNumber(invoiceErrFresh.occurrences) > 0) {
    healthIssues.push({
      code: 'invoice_column_errors',
      severity: 'block',
      occurrences: toNumber(invoiceErrFresh.occurrences),
      scope: 'since_anchor',
      message: 'Fresh postgres logs report column c.invoice_number does not exist after deploy anchor.',
    })
  }

  const invoiceErrHist = pgErrors24h.find((row) => String(row.event_message || '').includes('c.invoice_number'))
  if (!invoiceErrFresh && invoiceErrHist && toNumber(invoiceErrHist.occurrences) > 10) {
    healthIssues.push({
      code: 'invoice_column_errors',
      severity: 'historical',
      occurrences: toNumber(invoiceErrHist.occurrences),
      scope: 'rolling_24h',
      message: 'Rolling 24h logs include pre-fix invoice_column errors (not counted as fresh regression).',
    })
  }

  const timeoutErrFresh = pgErrorsSince.find((row) =>
    String(row.event_message || '').toLowerCase().includes('statement timeout'),
  )
  const timeoutWarnFresh = toNumber(thresholds.postgres_timeout_occurrences_fresh_warn || '25')
  const timeoutBlockFresh = toNumber(thresholds.postgres_timeout_occurrences_fresh_block || '80')
  if (timeoutErrFresh && toNumber(timeoutErrFresh.occurrences) >= timeoutWarnFresh) {
    healthIssues.push({
      code: 'statement_timeout_log_spike',
      severity: toNumber(timeoutErrFresh.occurrences) >= timeoutBlockFresh ? 'block' : 'warn',
      occurrences: toNumber(timeoutErrFresh.occurrences),
      scope: 'since_anchor',
      message: 'Postgres statement timeouts since deploy anchor are elevated.',
    })
  }

  const edgeErrorsSince = Array.isArray(summary.top_edge_errors_since_anchor)
    ? summary.top_edge_errors_since_anchor
    : []
  const busy504Fresh = edgeErrorsSince
    .filter(
      (row) =>
        String(row.event_message || '').includes('accounts_busy_payment') &&
        String(row.event_message || '').includes('504'),
    )
    .reduce((sum, row) => sum + toNumber(row.occurrences), 0)
  const busy504WarnFresh = toNumber(thresholds.busy_recon_504_fresh_warn || '5')
  const busy504BlockFresh = toNumber(thresholds.busy_recon_504_fresh_block || '20')
  if (busy504Fresh >= busy504WarnFresh) {
    healthIssues.push({
      code: 'accounts_busy_recon_504',
      severity: busy504Fresh >= busy504BlockFresh ? 'block' : 'warn',
      occurrences: busy504Fresh,
      scope: 'since_anchor',
      message: 'Edge logs show 504s on accounts_busy_payment RPCs since deploy anchor.',
    })
  }

  const waitingConns = toNumber(summary.connection_snapshot?.waiting_connections)
  const waitingWarn = toNumber(thresholds.waiting_connections_warn || '12')
  if (waitingConns >= waitingWarn) {
    healthIssues.push({
      code: 'connection_pool_pressure',
      severity: waitingConns >= waitingWarn * 2 ? 'block' : 'warn',
      waiting_connections: waitingConns,
      message: 'Many connections are waiting (pool pressure).',
    })
  }

  const oomLogs = Array.isArray(summary.oom_logs) ? summary.oom_logs : []
  if (oomLogs.length > 0) {
    healthIssues.push({
      code: 'oom_or_fatal_log_events',
      severity: oomLogs.length >= 3 ? 'block' : 'warn',
      count: oomLogs.length,
      message: 'Postgres logs contain OOM/FATAL/PANIC signals in the last 24h.',
    })
  }

  const spillers = Array.isArray(summary.work_mem_spillers) ? summary.work_mem_spillers : []
  const topSpiller = spillers[0]
  if (topSpiller && toNumber(topSpiller.temp_blks_written) > 10000) {
    healthIssues.push({
      code: 'work_mem_spill_heavy',
      severity: 'warn',
      temp_blks_written: toNumber(topSpiller.temp_blks_written),
      queryid: topSpiller.queryid,
      message: 'A query is spilling heavily to disk (work_mem pressure).',
    })
  }

  const longRunning = Array.isArray(summary.long_running_now) ? summary.long_running_now : []
  if (longRunning.length >= 3) {
    healthIssues.push({
      code: 'long_running_queries',
      severity: 'warn',
      count: longRunning.length,
      message: 'Multiple queries were still running > 30s at audit capture time.',
    })
  }

  const healthBlock = healthIssues.some((issue) => issue.severity === 'block')
  const healthWarn = healthIssues.some((issue) => issue.severity === 'warn')

  const warnTriggered = deltaWarnTriggered || healthWarn
  const blockTriggered =
    healthBlock || (deltaBlockTriggered && !cronVerifiesHealthy)

  let status = 'ok'
  if (blockTriggered) status = 'blocked_requires_checklist'
  else if (warnTriggered) status = 'warn_checklist_recommended'

  return {
    enabled: true,
    warn_triggered: warnTriggered,
    block_triggered: blockTriggered,
    delta_warn_triggered: deltaWarnTriggered,
    delta_block_triggered: deltaBlockTriggered,
    health_issues: healthIssues,
    delta_total_ms_sum: deltaTotalMsSum,
    top_single_query_delta_ms: topSingleDeltaMs,
    insurance_drain_mean_ms: drainMeanMs,
    insurance_drain_mean_ms_cumulative: drainMeanMsCumulative,
    insurance_drain_incremental: drainIncremental,
    deploy_anchor_utc: summary.deploy_anchor_utc || null,
    thresholds,
    status,
  }
}

function buildFixChecklistMarkdown(summary, guard) {
  const lines = []
  lines.push(`# Automated Fix Checklist (${summary.captured_at_utc})`)
  lines.push('')
  lines.push('## Guard Status')
  lines.push('')
  lines.push(`- Status: ${guard.status}`)
  lines.push(`- Delta total_ms sum: ${guard.delta_total_ms_sum}`)
  lines.push(`- Top single query delta_total_ms: ${guard.top_single_query_delta_ms}`)
  lines.push(`- Warn threshold: ${guard.thresholds.warn_delta_total_ms_sum}`)
  lines.push(`- Block threshold: ${guard.thresholds.block_delta_total_ms_sum}`)
  lines.push(`- Block single-query threshold: ${guard.thresholds.block_single_query_delta_ms}`)
  lines.push('')
  lines.push('## Top Regressions')
  lines.push('')
  lines.push('| queryid | delta_calls | delta_total_ms |')
  lines.push('|---|---:|---:|')
  for (const row of (summary.comparison?.top_regressions ?? []).slice(0, 10)) {
    lines.push(`| ${row.queryid} | ${row.delta_calls} | ${row.delta_total_ms} |`)
  }
  lines.push('')

  const oomLogs = Array.isArray(summary.oom_logs) ? summary.oom_logs : []
  const spillers = Array.isArray(summary.work_mem_spillers) ? summary.work_mem_spillers : []
  const longRunning = Array.isArray(summary.long_running_now) ? summary.long_running_now : []
  if (oomLogs.length > 0 || spillers.length > 0 || longRunning.length > 0) {
    lines.push('## OOM Risk — Immediate Actions Required')
    lines.push('')
    if (oomLogs.length > 0) {
      lines.push(`- **${oomLogs.length} OOM/FATAL log events detected.** Review raw_oom_logs.json.`)
      const firstOom = oomLogs[0]
      lines.push(
        `  - Most recent: ${String(firstOom?.timestamp || '').slice(0, 19)} — ${String(firstOom?.event_message || '').slice(0, 120)}`,
      )
    }
    if (spillers.length > 0) {
      lines.push(
        `- **${spillers.length} queries spilling to disk.** Top: queryid=${spillers[0].queryid} temp_blks_written=${spillers[0].temp_blks_written} mean_ms=${spillers[0].mean_ms}`,
      )
    }
    if (longRunning.length > 0) {
      lines.push(`- **${longRunning.length} queries running > 30s at capture.** Consider pg_cancel_backend on runaways.`)
      longRunning.slice(0, 3).forEach((r) => {
        lines.push(`  - pid=${r.pid} running=${r.running_seconds}s state=${r.state}`)
      })
    }
    lines.push('')
  }

  lines.push('## Auto-Generated Actions')
  lines.push('')
  const actions = Array.isArray(summary.comparison?.recommended_actions) ? summary.comparison.recommended_actions : []
  if (actions.length === 0) {
    lines.push('- Continue monitoring and patch by highest delta_total_ms query families.')
  } else {
    actions.forEach((action) => lines.push(`- ${action}`))
  }
  lines.push('')
  lines.push('## Validation SQL')
  lines.push('')
  lines.push('```sql')
  lines.push('SELECT')
  lines.push('  queryid,')
  lines.push('  calls,')
  lines.push('  round(total_exec_time::numeric, 2) AS total_ms,')
  lines.push('  round(mean_exec_time::numeric, 2) AS mean_ms')
  lines.push('FROM extensions.pg_stat_statements')
  lines.push('ORDER BY total_exec_time DESC')
  lines.push('LIMIT 25;')
  lines.push('```')
  lines.push('')
  return lines.join('\n')
}

function makeMarkdownSummary(summary) {
  const lines = []
  lines.push(`# Supabase Audit Cycle Summary (${summary.captured_at_utc})`)
  lines.push('')
  lines.push(`- Project ref: ${summary.project_ref}`)
  lines.push(`- Capture mode: ${summary.capture_mode}`)
  lines.push(`- Top query summary: ${summary.top_query_summary}`)
  lines.push('')
  lines.push('## Query Performance (Top 10)')
  lines.push('')
  lines.push('| queryid | calls | total_ms | mean_ms |')
  lines.push('|---|---:|---:|---:|')
  for (const row of summary.top_queries.slice(0, 10)) {
    lines.push(`| ${row.queryid} | ${row.calls} | ${row.total_ms} | ${row.mean_ms} |`)
  }
  lines.push('')
  lines.push('## Platform Logs')
  lines.push('')
  for (const [service, info] of Object.entries(summary.platform_logs)) {
    lines.push(`- ${service}: status=${info.status}, count=${info.count}`)
  }
  lines.push('')
  lines.push('## Run Comparison')
  lines.push('')
  if (!summary.comparison?.compared) {
    lines.push('- No previous run available; baseline established.')
  } else {
    lines.push(`- Previous run: ${summary.comparison.previous_run_dir}`)
    lines.push(`- Movement status: ${summary.comparison.movement_status}`)
    lines.push(`- Delta total_ms sum: ${summary.comparison.totals.delta_total_ms_sum}`)
    lines.push(`- Delta calls sum: ${summary.comparison.totals.delta_calls_sum}`)
    lines.push('')
    lines.push('| queryid | delta_calls | delta_total_ms |')
    lines.push('|---|---:|---:|')
    for (const row of summary.comparison.top_regressions.slice(0, 5)) {
      lines.push(`| ${row.queryid} | ${row.delta_calls} | ${row.delta_total_ms} |`)
    }
  }
  lines.push('')
  lines.push('## Regression Guard')
  lines.push('')
  if (summary.regression_guard) {
    lines.push(`- status: ${summary.regression_guard.status}`)
    lines.push(`- warn_triggered: ${summary.regression_guard.warn_triggered}`)
    lines.push(`- block_triggered: ${summary.regression_guard.block_triggered}`)
    lines.push(`- delta_total_ms_sum: ${summary.regression_guard.delta_total_ms_sum}`)
    if (summary.regression_guard.insurance_drain_mean_ms != null) {
      lines.push(`- insurance_drain_mean_ms: ${summary.regression_guard.insurance_drain_mean_ms}`)
    }
    if (summary.regression_guard.insurance_drain_mean_ms_cumulative != null) {
      lines.push(`- insurance_drain_mean_ms_cumulative: ${summary.regression_guard.insurance_drain_mean_ms_cumulative}`)
    }
    if (summary.deploy_anchor_utc) {
      lines.push(`- deploy_anchor_utc: ${summary.deploy_anchor_utc}`)
    }
    const healthIssues = Array.isArray(summary.regression_guard.health_issues)
      ? summary.regression_guard.health_issues
      : []
    if (healthIssues.length > 0) {
      lines.push('')
      lines.push('### Production health signals')
      lines.push('')
      lines.push('| code | severity | detail |')
      lines.push('|---|---|---|')
      for (const issue of healthIssues) {
        const detail =
          issue.occurrences != null
            ? `occurrences=${issue.occurrences}${issue.scope ? ` (${issue.scope})` : ''}`
            : issue.mean_ms != null
              ? `mean_ms=${issue.mean_ms}${issue.scope ? ` (${issue.scope})` : ''}`
              : issue.gap_days != null
                ? `gap_days=${issue.gap_days}`
                : issue.waiting_connections != null
                  ? `waiting=${issue.waiting_connections}`
                  : issue.message || ''
        lines.push(`| ${issue.code} | ${issue.severity} | ${detail} |`)
      }
    }
    const freshPg = Array.isArray(summary.top_postgres_errors_since_anchor) ? summary.top_postgres_errors_since_anchor : []
    if (freshPg.length > 0) {
      lines.push('')
      lines.push('## Postgres errors since deploy anchor (fresh)')
      lines.push('')
      lines.push('| # | occurrences | event_message |')
      lines.push('|---|---:|---|')
      freshPg.slice(0, 8).forEach((row, idx) => {
        lines.push(`| ${idx + 1} | ${row.occurrences} | ${String(row.event_message || '').slice(0, 120)} |`)
      })
    }
    if (summary.regression_guard.fix_checklist_path) {
      lines.push(`- fix_checklist: ${summary.regression_guard.fix_checklist_path}`)
    }
  } else {
    lines.push('- unavailable')
  }
  lines.push('')
  lines.push('## DB Health')
  lines.push('')
  if (summary.db_health.length === 0) {
    lines.push('- unavailable')
  } else {
    for (const row of summary.db_health) {
      lines.push(`- ${row.db_name}: commits=${row.commits}, rollbacks=${row.rollbacks}, blks_hit_ratio_pct=${row.blks_hit_ratio_pct}, deadlocks=${row.deadlocks}`)
    }
  }
  lines.push('')
  lines.push('## Performance KPIs')
  lines.push('')
  if (summary.performance_kpis.length === 0) {
    lines.push('- unavailable')
  } else {
    for (const row of summary.performance_kpis) {
      lines.push(`- slow_queries_total_time_gt_1000=${row.slow_queries_total_time_gt_1000}, cache_hit_rate_pct=${row.cache_hit_rate_pct}, avg_rows_per_call=${row.avg_rows_per_call}`)
    }
  }
  lines.push('')
  lines.push('## Connection Snapshot')
  lines.push('')
  if (summary.connection_snapshot.length === 0) {
    lines.push('- unavailable')
  } else {
    for (const row of summary.connection_snapshot) {
      lines.push(`- total_connections=${row.total_connections}, active_connections=${row.active_connections}, idle_connections=${row.idle_connections}, waiting_connections=${row.waiting_connections}, max_connections=${row.max_connections}`)
    }
  }
  lines.push('')
  lines.push('## Postgres Log Severity (Recent)')
  lines.push('')
  const sev = summary.postgres_log_severity || {}
  lines.push(`- error=${sev.error ?? 0}, warning=${sev.warning ?? 0}, fatal=${sev.fatal ?? 0}, panic=${sev.panic ?? 0}, total_records=${sev.total_records ?? 0}`)
  lines.push('')
  lines.push('## Top Postgres Errors & Warnings (Ranked by Frequency)')
  lines.push('')
  const pgErrors = Array.isArray(summary.top_postgres_errors) ? summary.top_postgres_errors : []
  if (pgErrors.length === 0) {
    lines.push('- No errors/warnings captured or log query unavailable.')
  } else {
    lines.push('| # | occurrences | event_message |')
    lines.push('|---|---:|---|')
    pgErrors.slice(0, 10).forEach((row, i) => {
      const msg = String(row.event_message || '').slice(0, 120).replace(/\|/g, '\\|')
      lines.push(`| ${i + 1} | ${row.occurrences} | ${msg} |`)
    })
  }
  lines.push('')
  const renderServiceErrors = (label, errors) => {
    lines.push(`## Top ${label} Errors (Ranked by Frequency)`)
    lines.push('')
    if (!Array.isArray(errors) || errors.length === 0) {
      lines.push(`- No ${label} errors captured or log query unavailable.`)
    } else {
      lines.push('| # | occurrences | event_message |')
      lines.push('|---|---:|---|')
      errors.slice(0, 10).forEach((row, i) => {
        const msg = String(row.event_message || '').slice(0, 120).replace(/\|/g, '\\|')
        lines.push(`| ${i + 1} | ${row.occurrences} | ${msg} |`)
      })
    }
    lines.push('')
  }

  renderServiceErrors('Edge Proxy / CDN', summary.top_edge_errors)
  renderServiceErrors('Edge Function Execution', summary.top_function_errors)
  renderServiceErrors('PostgREST (API Layer)', summary.top_postgrest_errors)
  renderServiceErrors('Supavisor (Connection Pooler)', summary.top_supavisor_errors)
  renderServiceErrors('PgBouncer (Connection Pooler)', summary.top_pgbouncer_errors)

  lines.push('## OOM Risk Indicators')
  lines.push('')
  const oomRow = Array.isArray(summary.oom_indicators) ? summary.oom_indicators[0] : null
  if (oomRow) {
    lines.push(`- DB last start: ${oomRow.last_start_time ?? 'unknown'}`)
    const tempFiles = toNumber(oomRow.total_temp_files_since_start)
    const tempBytes = toNumber(oomRow.total_temp_bytes_since_start)
    const tempMb = tempBytes > 0 ? (tempBytes / (1024 * 1024)).toFixed(1) : '0'
    lines.push(`- Temp files since restart: ${tempFiles} (${tempMb} MB)${tempFiles > 100 ? ' — HIGH' : ''}`)
    lines.push(`- Active queries now: ${oomRow.active_queries_now ?? 0}`)
    lines.push(`- Lock waiters now: ${oomRow.lock_waiters_now ?? 0}`)
  } else {
    lines.push('- oom_indicators unavailable')
  }
  const oomLogs = Array.isArray(summary.oom_logs) ? summary.oom_logs : []
  if (oomLogs.length > 0) {
    lines.push('')
    lines.push(`OOM / FATAL log events (24h): **${oomLogs.length}** — see raw_oom_logs.json`)
  }
  lines.push('')
  return lines.join('\n')
}

function makeTopSlowQueriesMarkdown(rows, capturedAt) {
  const lines = []
  lines.push(`# Top 10 Slow Queries (Detailed) - ${capturedAt}`)
  lines.push('')
  lines.push('| queryid | role | calls | mean_time | min_time | max_time | total_time | rows_read | cache_hit_rate | prop_total_time |')
  lines.push('|---|---|---:|---:|---:|---:|---:|---:|---:|---:|')
  for (const row of Array.isArray(rows) ? rows : []) {
    lines.push(`| ${row.queryid} | ${row.rolname ?? 'unknown'} | ${row.calls} | ${row.mean_time} | ${row.min_time} | ${row.max_time} | ${row.total_time} | ${row.rows_read} | ${row.cache_hit_rate} | ${row.prop_total_time} |`)
  }
  lines.push('')
  lines.push('## Query Text')
  lines.push('')
  for (const row of Array.isArray(rows) ? rows : []) {
    lines.push(`### queryid ${row.queryid}`)
    lines.push('')
    lines.push('```sql')
    lines.push(String(row.query || '').trim())
    lines.push('```')
    lines.push('')
  }
  return lines.join('\n')
}

function summarizePostgresLogSeverity(records) {
  const out = {
    error: 0,
    warning: 0,
    fatal: 0,
    panic: 0,
    total_records: Array.isArray(records) ? records.length : 0,
  }

  for (const row of Array.isArray(records) ? records : []) {
    const text = String(row?.event_message ?? '')
    const upper = text.toUpperCase()
    if (!text) continue
    if (upper.includes('PANIC:') || upper.startsWith('PANIC') || upper.includes(' PANIC ')) out.panic += 1
    else if (upper.includes('FATAL:') || upper.startsWith('FATAL') || upper.includes(' FATAL ')) out.fatal += 1
    else if (
      upper.includes('ERROR:') ||
      upper.startsWith('ERROR') ||
      upper.includes(' ERROR ') ||
      text.toLowerCase().includes('canceling statement due to statement timeout') ||
      text.toLowerCase().includes('does not exist')
    ) {
      out.error += 1
    } else if (upper.includes('WARNING:') || upper.startsWith('WARNING') || upper.includes(' WARNING ')) out.warning += 1
  }

  return out
}

async function writeArtifacts(repoRoot, runTimestamp, payloads) {
  const runDir = path.resolve(repoRoot, RUNS_DIR, runTimestamp)
  await fs.mkdir(runDir, { recursive: true })

  for (const [name, content] of Object.entries(payloads)) {
    const filePath = path.resolve(runDir, name)
    await fs.writeFile(filePath, content, 'utf8')
  }

  return runDir
}

async function main() {
  const repoRoot = process.cwd()
  const envFileVars = await loadLocalEnv(repoRoot)
  enforceManualPostDeployAuditGate(repoRoot, envFileVars)
  const previousSummaryEnvelope = await loadPreviousSummary(repoRoot)

  const projectRef = normalizeProjectRef(
    process.env.SUPABASE_PROJECT_REF || process.env.SUPABASE_PROJECT_ID || envFileVars.SUPABASE_PROJECT_REF || envFileVars.SUPABASE_PROJECT_ID || '',
  )

  const managementToken =
    process.env.SUPABASE_MANAGEMENT_TOKEN || envFileVars.SUPABASE_MANAGEMENT_TOKEN || ''

  const autoUpdatePlan = (
    process.env.SUPABASE_AUDIT_AUTO_UPDATE_PLAN || envFileVars.SUPABASE_AUDIT_AUTO_UPDATE_PLAN || 'true'
  ).toLowerCase() !== 'false'
  const allowRegressionPlanUpdate = toBoolEnv(
    process.env.SUPABASE_AUDIT_ALLOW_REGRESSION || envFileVars.SUPABASE_AUDIT_ALLOW_REGRESSION,
    false,
  )

  const thresholds = {
    warn_delta_total_ms_sum: toNumber(process.env.SUPABASE_AUDIT_WARN_DELTA_TOTAL_MS_SUM || envFileVars.SUPABASE_AUDIT_WARN_DELTA_TOTAL_MS_SUM || '2000'),
    block_delta_total_ms_sum: toNumber(process.env.SUPABASE_AUDIT_BLOCK_DELTA_TOTAL_MS_SUM || envFileVars.SUPABASE_AUDIT_BLOCK_DELTA_TOTAL_MS_SUM || '5000'),
    block_single_query_delta_ms: toNumber(process.env.SUPABASE_AUDIT_BLOCK_SINGLE_QUERY_DELTA_MS || envFileVars.SUPABASE_AUDIT_BLOCK_SINGLE_QUERY_DELTA_MS || '1500'),
  }

  ensureEnv(projectRef, managementToken)

  const capturedAt = isoNow()
  const runTimestamp = capturedAt.replace(/[:.]/g, '-').replace('T', '__').replace('Z', 'Z')

  console.log(`Starting audit cycle for project ${projectRef} at ${capturedAt}`)

  const sqlTopQueries = `
SELECT
  queryid,
  calls,
  round(total_exec_time::numeric, 2) AS total_ms,
  round(mean_exec_time::numeric, 2) AS mean_ms,
  rows,
  shared_blks_read,
  shared_blks_hit,
  temp_blks_read,
  temp_blks_written,
  left(query, 200) AS query_sample
FROM extensions.pg_stat_statements
ORDER BY total_exec_time DESC
LIMIT 25;
  `.trim()

  const sqlTopSlowQueriesDetailed = `
SELECT
  s.query,
  r.rolname,
  s.calls,
  round(s.mean_exec_time::numeric, 12) AS mean_time,
  round(s.min_exec_time::numeric, 6) AS min_time,
  round(s.max_exec_time::numeric, 6) AS max_time,
  round(s.total_exec_time::numeric, 6) AS total_time,
  s.rows AS rows_read,
  round((s.shared_blks_hit::numeric / nullif(s.shared_blks_hit + s.shared_blks_read, 0)) * 100, 6) AS cache_hit_rate,
  round((((s.total_exec_time / nullif(sum(s.total_exec_time) OVER (), 0)) * 100)::numeric), 6) AS prop_total_time,
  s.queryid
FROM extensions.pg_stat_statements s
LEFT JOIN pg_roles r ON r.oid = s.userid
ORDER BY s.total_exec_time DESC
LIMIT 10;
  `.trim()

  const sqlTrackedQueries = `
SELECT
  queryid,
  calls,
  round(total_exec_time::numeric, 2) AS total_ms,
  round(mean_exec_time::numeric, 2) AS mean_ms,
  left(query, 200) AS query_sample
FROM extensions.pg_stat_statements
WHERE query ILIKE '%process_refresh_queue%'
   OR query ILIKE '%process_all_service_history_sync_queue%'
   OR query ILIKE '%refresh_all_service_data_from_service_history%'
   OR query ILIKE '%booking_child_vc_family_lookup%'
   OR query ILIKE '%vna_stock_logic_v%'
   OR query ILIKE '%matched_stock_customers_logic_v%'
   OR query ILIKE '%service_reception_entries%'
   OR query ILIKE '%technician_assignments%'
ORDER BY total_exec_time DESC
LIMIT 20;
  `.trim()

  const sqlTableScanRatios = `
SELECT
  relname AS table_name,
  seq_scan,
  idx_scan,
  round((seq_scan::numeric / nullif(seq_scan + idx_scan, 0)) * 100, 2) AS seq_scan_pct
FROM pg_stat_user_tables
WHERE relname IN (
  'service_reception_entries',
  'technician_assignments',
  'service_vas_jc_data',
  'booking_child_vc_family_lookup',
  'matched_stock_refresh_queue',
  'vna_stock_refresh_queue',
  'all_service_history_sync_queue',
  'ev_service_history_test',
  'pv_service_history_test'
)
ORDER BY seq_scan_pct DESC NULLS LAST;
  `.trim()

  const sqlDbHealth = `
SELECT
  datname AS db_name,
  xact_commit AS commits,
  xact_rollback AS rollbacks,
  blks_read,
  blks_hit,
  round((blks_hit::numeric / nullif(blks_hit + blks_read, 0)) * 100, 2) AS blks_hit_ratio_pct,
  deadlocks,
  temp_files,
  temp_bytes
FROM pg_stat_database
WHERE datname = current_database();
  `.trim()

  const sqlAuthRecent = `
SELECT
  date_trunc('minute', created_at) AS minute_bucket,
  count(*) AS event_count
FROM auth.audit_log_entries
WHERE created_at >= now() - interval '60 minutes'
GROUP BY 1
ORDER BY 1 DESC
LIMIT 60;
  `.trim()

  const sqlPerformanceKpis = `
WITH base AS (
  SELECT
    total_exec_time,
    shared_blks_hit,
    shared_blks_read,
    rows,
    calls
  FROM extensions.pg_stat_statements
)
SELECT
  count(*) FILTER (WHERE total_exec_time > 1000) AS slow_queries_total_time_gt_1000,
  round((sum(shared_blks_hit)::numeric / nullif(sum(shared_blks_hit) + sum(shared_blks_read), 0)) * 100, 2) AS cache_hit_rate_pct,
  round((sum(rows)::numeric / nullif(sum(calls), 0)), 2) AS avg_rows_per_call
FROM base;
  `.trim()

  const sqlConnectionSnapshot = `
SELECT
  (SELECT setting::int FROM pg_settings WHERE name = 'max_connections') AS max_connections,
  count(*) AS total_connections,
  count(*) FILTER (WHERE state = 'active') AS active_connections,
  count(*) FILTER (WHERE state = 'idle') AS idle_connections,
  count(*) FILTER (WHERE wait_event_type IS NOT NULL) AS waiting_connections
FROM pg_stat_activity
WHERE datname = current_database();
  `.trim()

  const sqlInsuranceDrainCronStats = `
SELECT
  round(avg(extract(epoch FROM (d.end_time - d.start_time)))::numeric, 4) AS avg_run_s,
  count(*)::int AS samples,
  round(max(extract(epoch FROM (d.end_time - d.start_time)))::numeric, 4) AS max_run_s
FROM cron.job_run_details d
JOIN cron.job j ON j.jobid = d.jobid
WHERE j.jobname = 'insurance-recon-deferred-card-sync-ist'
  AND d.end_time > now() - interval '3 hours'
  AND d.status = 'succeeded';
  `.trim()

  const sqlInsuranceMaintenanceCronStats = `
SELECT
  round(avg(extract(epoch FROM (d.end_time - d.start_time)))::numeric, 4) AS avg_run_s,
  count(*)::int AS samples,
  round(max(extract(epoch FROM (d.end_time - d.start_time)))::numeric, 4) AS max_run_s
FROM cron.job_run_details d
JOIN cron.job j ON j.jobid = d.jobid
WHERE j.jobname = 'insurance-recon-auto-apply-maintenance-ist'
  AND d.end_time > now() - interval '24 hours'
  AND d.status = 'succeeded';
  `.trim()

  const sqlTableIoHotspots = `
SELECT
  relname AS table_name,
  heap_blks_read,
  heap_blks_hit,
  idx_blks_read,
  idx_blks_hit,
  toast_blks_read,
  toast_blks_hit,
  round((heap_blks_hit::numeric / nullif(heap_blks_hit + heap_blks_read, 0)) * 100, 2) AS heap_cache_hit_rate_pct,
  (coalesce(heap_blks_read, 0) + coalesce(idx_blks_read, 0) + coalesce(toast_blks_read, 0)) AS total_read_blocks
FROM pg_statio_user_tables
ORDER BY total_read_blocks DESC
LIMIT 20;
  `.trim()

  const sqlOomIndicators = `
SELECT
  pg_postmaster_start_time() AS last_start_time,
  (SELECT sum(temp_files)::bigint FROM pg_stat_database) AS total_temp_files_since_start,
  (SELECT sum(temp_bytes)::bigint FROM pg_stat_database) AS total_temp_bytes_since_start,
  (SELECT sum(deadlocks)::bigint FROM pg_stat_database) AS total_deadlocks_since_start,
  (SELECT count(*) FROM pg_stat_activity WHERE state != 'idle' AND datname = current_database()) AS active_queries_now,
  (SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND datname = current_database()) AS lock_waiters_now;
  `.trim()

  const sqlWorkMemSpillers = `
SELECT
  s.queryid,
  s.calls,
  s.temp_blks_written,
  s.temp_blks_read,
  round(s.mean_exec_time::numeric, 2) AS mean_ms,
  round(s.total_exec_time::numeric, 2) AS total_ms,
  left(s.query, 600) AS query_sample
FROM extensions.pg_stat_statements s
WHERE s.temp_blks_written > 0
ORDER BY s.temp_blks_written DESC
LIMIT 10;
  `.trim()

  const sqlLongRunningNow = `
SELECT
  pid,
  state,
  wait_event_type,
  wait_event,
  round(extract(epoch FROM (now() - query_start))::numeric, 1) AS running_seconds,
  left(query, 300) AS query_sample
FROM pg_stat_activity
WHERE state != 'idle'
  AND query_start IS NOT NULL
  AND (now() - query_start) > interval '30 seconds'
  AND datname = current_database()
ORDER BY query_start ASC
LIMIT 10;
  `.trim()

  const [
    topQueries,
    topSlowQueriesDetailed,
    trackedQueries,
    tableScans,
    dbHealth,
    authRecent,
    performanceKpis,
    connectionSnapshot,
    tableIoHotspots,
    insuranceDrainCronStats,
    insuranceMaintenanceCronStats,
    oomIndicators,
    workMemSpillers,
    longRunningNow,
    bgWriterStats,
  ] = await Promise.all([
    runSql(projectRef, managementToken, sqlTopQueries, 'top_queries'),
    runSql(projectRef, managementToken, sqlTopSlowQueriesDetailed, 'top_slow_queries_detailed'),
    runSql(projectRef, managementToken, sqlTrackedQueries, 'tracked_queries'),
    runSql(projectRef, managementToken, sqlTableScanRatios, 'table_scan_ratios'),
    runSql(projectRef, managementToken, sqlDbHealth, 'db_health'),
    runSql(projectRef, managementToken, sqlAuthRecent, 'auth_recent_events'),
    runSql(projectRef, managementToken, sqlPerformanceKpis, 'performance_kpis'),
    runSql(projectRef, managementToken, sqlConnectionSnapshot, 'connection_snapshot'),
    runSql(projectRef, managementToken, sqlTableIoHotspots, 'table_io_hotspots'),
    runSql(projectRef, managementToken, sqlInsuranceDrainCronStats, 'insurance_drain_cron_stats'),
    runSql(projectRef, managementToken, sqlInsuranceMaintenanceCronStats, 'insurance_maintenance_cron_stats'),
    runSql(projectRef, managementToken, sqlOomIndicators, 'oom_indicators'),
    runSql(projectRef, managementToken, sqlWorkMemSpillers, 'work_mem_spillers'),
    runSql(projectRef, managementToken, sqlLongRunningNow, 'long_running_now'),
    runBgWriterStats(projectRef, managementToken),
  ])

  enforceTopQueriesGate(topQueries)

  const stabilityAnchors = await loadStabilityAnchors(repoRoot)
  const deployAnchorUtc = resolveDeployAnchorUtc(stabilityAnchors, envFileVars, repoRoot)

  const PG_ERROR_LEVELS = new Set(['ERROR', 'WARNING', 'FATAL', 'PANIC'])

  const [topPostgresErrors, topEdgeErrors, topPostgresErrorsSinceAnchor, topEdgeErrorsSinceAnchor] =
    await promiseChunked(
      [
        () => collectTopPostgresErrors(projectRef, managementToken),
        () => collectEdgeFunctionErrors(projectRef, managementToken),
        () =>
          deployAnchorUtc
            ? collectTopPostgresErrorsSince(projectRef, managementToken, deployAnchorUtc)
            : Promise.resolve({ status: 'skipped', records: [], window: null }),
        () =>
          deployAnchorUtc
            ? collectEdgeFunctionErrorsSince(projectRef, managementToken, deployAnchorUtc)
            : Promise.resolve({ status: 'skipped', records: [], window: null }),
      ],
      2,
      1200,
    )

  await new Promise((r) => setTimeout(r, 1200))

  const [dbHealthLogs, authLogs, functionLogs, postgrestLogs, supavisorLogs, pgbouncerLogs] =
    await promiseChunked(
      [
        () => collectPlatformLogs(projectRef, managementToken, 'postgres_logs'),
        () => collectPlatformLogs(projectRef, managementToken, 'auth_logs'),
        () => collectPlatformLogs(projectRef, managementToken, 'function_logs'),
        () => collectPlatformLogs(projectRef, managementToken, 'postgrest_logs'),
        () => collectPlatformLogs(projectRef, managementToken, 'supavisor_logs'),
        () => collectPlatformLogs(projectRef, managementToken, 'pgbouncer_logs'),
      ],
      5,
      800,
    )

  await new Promise((r) => setTimeout(r, 1200))
  const edgeLogs = await collectPlatformLogs(projectRef, managementToken, 'edge_logs')
  await new Promise((r) => setTimeout(r, 800))
  const realtimeLogs = await collectPlatformLogs(projectRef, managementToken, 'realtime_logs')
  await new Promise((r) => setTimeout(r, 800))
  const storageLogs = await collectPlatformLogs(projectRef, managementToken, 'storage_logs')

  await new Promise((r) => setTimeout(r, 2000))
  const logSources = await discoverLogSources(projectRef, managementToken)
  await new Promise((r) => setTimeout(r, 1000))
  const oomLogs = await collectOomLogs(projectRef, managementToken)

  const topFunctionErrors = {
    status: 'ok',
    records: buildErrorFrequency(functionLogs.records),
    source: 'function_logs',
  }
  const topPostgrestErrors = {
    status: 'ok',
    records: buildErrorFrequency(postgrestLogs.records),
    source: 'postgrest_logs',
  }
  const topSupavisorErrors = {
    status: 'ok',
    records: buildErrorFrequency(supavisorLogs.records),
    source: 'supavisor_logs',
  }
  const topPgbouncerErrors = {
    status: 'ok',
    records: buildErrorFrequency(pgbouncerLogs.records),
    source: 'pgbouncer_logs',
  }

  let postgresErrorsRanked = topPostgresErrors.status === 'ok' ? topPostgresErrors.records : []
  if (postgresErrorsRanked.length === 0) {
    postgresErrorsRanked = buildErrorFrequency(dbHealthLogs.records, (r) =>
      PG_ERROR_LEVELS.has(String(r.error_severity || '').toUpperCase()),
    )
  }

  let edgeErrorsRanked = topEdgeErrors.status === 'ok' ? topEdgeErrors.records : []
  if (edgeErrorsRanked.length === 0) {
    edgeErrorsRanked = buildErrorFrequency(edgeLogs.records)
  }

  const summary = {
    project_ref: projectRef,
    captured_at_utc: capturedAt,
    capture_date: dateOnly(capturedAt),
    capture_mode: 'automated_supabase_audit_cycle',
    top_queries: topQueries.rows,
    tracked_queries: trackedQueries.rows,
    table_scan_ratios: tableScans.rows,
    db_health: dbHealth.rows,
    auth_recent_events: authRecent.rows,
    top_10_slow_queries_detailed: topSlowQueriesDetailed.rows,
    performance_kpis: performanceKpis.rows,
    connection_snapshot: connectionSnapshot.rows,
    table_io_hotspots: tableIoHotspots.rows,
    platform_logs: {
      auth: { status: authLogs.status, count: authLogs.count, endpoint: authLogs.endpoint || null },
      edge_functions: { status: functionLogs.status, count: functionLogs.count, endpoint: functionLogs.endpoint || null },
      edge_proxy: { status: edgeLogs.status, count: edgeLogs.count, endpoint: edgeLogs.endpoint || null },
      postgrest: { status: postgrestLogs.status, count: postgrestLogs.count, endpoint: postgrestLogs.endpoint || null },
      supavisor: { status: supavisorLogs.status, count: supavisorLogs.count, endpoint: supavisorLogs.endpoint || null },
      pgbouncer: { status: pgbouncerLogs.status, count: pgbouncerLogs.count, endpoint: pgbouncerLogs.endpoint || null },
      realtime: { status: realtimeLogs.status, count: realtimeLogs.count, endpoint: realtimeLogs.endpoint || null },
      storage: { status: storageLogs.status, count: storageLogs.count, endpoint: storageLogs.endpoint || null },
      database_health: { status: dbHealthLogs.status, count: dbHealthLogs.count, endpoint: dbHealthLogs.endpoint || null },
    },
    postgres_log_severity: summarizePostgresLogSeverity(dbHealthLogs.records),
    top_postgres_errors: postgresErrorsRanked,
    top_edge_errors: edgeErrorsRanked,
    top_function_errors: topFunctionErrors.records,
    top_postgrest_errors: topPostgrestErrors.records,
    top_supavisor_errors: topSupavisorErrors.records,
    top_pgbouncer_errors: topPgbouncerErrors.records,
    oom_indicators: oomIndicators.rows,
    work_mem_spillers: workMemSpillers.rows,
    long_running_now: longRunningNow.rows,
    bg_writer_stats: bgWriterStats.rows,
    oom_logs: oomLogs.records,
    deploy_anchor_utc: deployAnchorUtc,
    top_postgres_errors_since_anchor: topPostgresErrorsSinceAnchor.records,
    top_edge_errors_since_anchor: topEdgeErrorsSinceAnchor.records,
    log_windows: {
      rolling_24h: getLogsTimeRangeIso(24),
      log_tails: getLogsTimeRangeIso(6),
      since_anchor: topPostgresErrorsSinceAnchor.window || null,
    },
    insurance_drain_incremental: computeDrainIncremental(topQueries.rows, stabilityAnchors),
    insurance_drain_cron_stats: insuranceDrainCronStats.rows?.[0] || null,
    insurance_maintenance_cron_stats: insuranceMaintenanceCronStats.rows?.[0] || null,
    notes: summarizeTopQuery(topQueries.rows),
    top_query_summary: summarizeTopQuery(topQueries.rows),
    errors: {
      top_queries: topQueries.status === 'error' ? topQueries.error : null,
      tracked_queries: trackedQueries.status === 'error' ? trackedQueries.error : null,
      top_slow_queries_detailed: topSlowQueriesDetailed.status === 'error' ? topSlowQueriesDetailed.error : null,
      table_scan_ratios: tableScans.status === 'error' ? tableScans.error : null,
      db_health: dbHealth.status === 'error' ? dbHealth.error : null,
      auth_recent_events: authRecent.status === 'error' ? authRecent.error : null,
      performance_kpis: performanceKpis.status === 'error' ? performanceKpis.error : null,
      connection_snapshot: connectionSnapshot.status === 'error' ? connectionSnapshot.error : null,
      table_io_hotspots: tableIoHotspots.status === 'error' ? tableIoHotspots.error : null,
      oom_indicators: oomIndicators.status === 'error' ? oomIndicators.error : null,
      work_mem_spillers: workMemSpillers.status === 'error' ? workMemSpillers.error : null,
      long_running_now: longRunningNow.status === 'error' ? longRunningNow.error : null,
      bg_writer_stats: bgWriterStats.status === 'error' ? bgWriterStats.error : null,
    },
  }

  summary.comparison = buildComparison(summary, previousSummaryEnvelope)
  appendPostgresLogRecommendedActions(summary)
  if (summary.comparison?.compared) {
    summary.notes = `${summary.top_query_summary}; comparison=${summary.comparison.movement_status}; delta_total_ms_sum=${summary.comparison.totals.delta_total_ms_sum}`
  }

  summary.regression_guard = evaluateRegressionGuard(summary, thresholds)

  const markdown = makeMarkdownSummary(summary)
  const detailedTop10Markdown = makeTopSlowQueriesMarkdown(summary.top_10_slow_queries_detailed, capturedAt)

  let fixChecklist = null
  let fixChecklistPathRel = null
  if (summary.regression_guard.warn_triggered || summary.regression_guard.block_triggered) {
    fixChecklist = buildFixChecklistMarkdown(summary, summary.regression_guard)
    fixChecklistPathRel = path.posix.join(RUNS_DIR, runTimestamp, 'fix_checklist.md')
    summary.regression_guard.fix_checklist_path = fixChecklistPathRel
  }

  const artifacts = {
    'summary.json': toSafeJson(summary),
    'summary.md': markdown,
    'raw_top_queries.json': toSafeJson(topQueries),
    'raw_top_slow_queries_detailed.json': toSafeJson(topSlowQueriesDetailed),
    'raw_tracked_queries.json': toSafeJson(trackedQueries),
    'raw_table_scan_ratios.json': toSafeJson(tableScans),
    'raw_db_health.json': toSafeJson(dbHealth),
    'raw_auth_recent_events.json': toSafeJson(authRecent),
    'raw_performance_kpis.json': toSafeJson(performanceKpis),
    'raw_connection_snapshot.json': toSafeJson(connectionSnapshot),
    'raw_table_io_hotspots.json': toSafeJson(tableIoHotspots),
    'raw_platform_auth_logs.json': toSafeJson(authLogs),
    'raw_platform_edge_logs.json': toSafeJson(edgeLogs),
    'raw_platform_function_logs.json': toSafeJson(functionLogs),
    'raw_platform_postgrest_logs.json': toSafeJson(postgrestLogs),
    'raw_platform_supavisor_logs.json': toSafeJson(supavisorLogs),
    'raw_platform_pgbouncer_logs.json': toSafeJson(pgbouncerLogs),
    'raw_platform_realtime_logs.json': toSafeJson(realtimeLogs),
    'raw_platform_storage_logs.json': toSafeJson(storageLogs),
    'raw_platform_postgres_logs.json': toSafeJson(dbHealthLogs),
    'raw_top_postgres_errors.json': toSafeJson(topPostgresErrors),
    'raw_top_postgres_errors_since_anchor.json': toSafeJson(topPostgresErrorsSinceAnchor),
    'raw_top_edge_errors.json': toSafeJson(topEdgeErrors),
    'raw_top_edge_errors_since_anchor.json': toSafeJson(topEdgeErrorsSinceAnchor),
    'raw_top_function_errors.json': toSafeJson(topFunctionErrors),
    'raw_top_postgrest_errors.json': toSafeJson(topPostgrestErrors),
    'raw_top_supavisor_errors.json': toSafeJson(topSupavisorErrors),
    'raw_top_pgbouncer_errors.json': toSafeJson(topPgbouncerErrors),
    'raw_log_sources_discovery.json': toSafeJson(logSources),
    'raw_oom_indicators.json': toSafeJson(oomIndicators),
    'raw_work_mem_spillers.json': toSafeJson(workMemSpillers),
    'raw_long_running_now.json': toSafeJson(longRunningNow),
    'raw_bg_writer_stats.json': toSafeJson(bgWriterStats),
    'raw_oom_logs.json': toSafeJson(oomLogs),
    'comparison.json': toSafeJson(summary.comparison),
    'regression_guard.json': toSafeJson(summary.regression_guard),
    'top_10_slow_queries_detailed.md': detailedTop10Markdown,
    'performance_snapshot.json': toSafeJson({
      performance_kpis: summary.performance_kpis,
      connection_snapshot: summary.connection_snapshot,
      table_io_hotspots: summary.table_io_hotspots,
      postgres_log_severity: summary.postgres_log_severity,
      platform_logs_status: summary.platform_logs,
    }),
  }

  if (fixChecklist) {
    artifacts['fix_checklist.md'] = fixChecklist
  }

  const runDir = await writeArtifacts(repoRoot, runTimestamp, artifacts)

  const checklistGenerated = Boolean(fixChecklist)
  if (summary.regression_guard.block_triggered && !checklistGenerated) {
    throw new Error('Regression guard blocked run: severe regression detected and fix checklist was not generated.')
  }

  let planUpdateResult = null
  const shouldBlockPlanUpdate =
    summary.regression_guard.block_triggered && !allowRegressionPlanUpdate && !checklistGenerated

  if (autoUpdatePlan && !shouldBlockPlanUpdate) {
    planUpdateResult = await updateMasterPlanFromSummary(summary, { repoRoot })
  }

  console.log('Supabase audit cycle completed.')
  console.log(`Artifacts: ${runDir}`)
  if (fixChecklistPathRel) {
    console.log(`Fix checklist: ${path.resolve(repoRoot, fixChecklistPathRel)}`)
  }
  const stabilityKey = primaryStabilityAnchorKey(stabilityAnchors || {})
  if (drainRowForAnchor(topQueries.rows) && stabilityAnchors?.[stabilityKey]) {
    const row = drainRowForAnchor(topQueries.rows)
    const anchorEntry = stabilityAnchors[stabilityKey]
    anchorEntry.pg_stat_baseline = anchorEntry.pg_stat_baseline || {}
    anchorEntry.pg_stat_baseline.insurance_recon_drain_deferred_card_sync = {
      captured_at_utc: capturedAt,
      queryid: String(row.queryid || ''),
      calls: toNumber(row.calls),
      total_ms: toNumber(row.total_ms),
    }
    anchorEntry.last_audit_at_utc = capturedAt
    await saveStabilityAnchors(repoRoot, stabilityAnchors)
  }

  if (planUpdateResult) {
    console.log(`Plan updated: ${planUpdateResult.planPath} (snapshot 14.${planUpdateResult.snapshotNumber})`)
  } else if (shouldBlockPlanUpdate) {
    console.log('Plan update blocked by regression guard (set SUPABASE_AUDIT_ALLOW_REGRESSION=true to override).')
  } else if (!autoUpdatePlan) {
    console.log('Plan auto-update skipped (SUPABASE_AUDIT_AUTO_UPDATE_PLAN=false).')
  }
}

main().catch((error) => {
  console.error('supabase_audit_cycle failed:', error.message)
  process.exitCode = 1
})
