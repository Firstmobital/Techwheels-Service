// Verification harness for scripts/supabase_audit_cycle.mjs.
// Checks the comparison and alert rules, then runs the whole script in a temp folder
// against a fake Management API that replays an overload with two restarts and a resize.
// Never contacts Supabase and never touches the real evidence folder.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  buildComparison,
  buildServerConfigChanges,
  detectRestarts,
  evaluateRegressionGuard,
} from './supabase_audit_cycle.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const thresholds = {
  warn_latency_ratio: 1.25,
  block_latency_ratio: 2,
  warn_query_extra_ms: 60000,
  cron_startup_timeouts_warn: 10,
  cron_startup_timeouts_block: 50,
  waiting_connections_warn: 12,
  connections_used_pct_warn: 70,
  connections_used_pct_block: 85,
}
const RESET = '2026-12-20T00:00:00Z'
const codes = (summary) => evaluateRegressionGuard(summary, thresholds).health_issues.map((i) => `${i.code}:${i.severity}`)
const tests = []
const test = (name, fn) => tests.push([name, fn])

// A chain of runs, each comparing with the one before, as the script does.
function runs(...points) {
  let previous = null
  for (const [captured, calls, ms, reset = RESET] of points) {
    const summary = {
      captured_at_utc: captured,
      query_totals: { stats_reset: reset, calls, total_ms: ms },
      top_queries: [{ queryid: '1', calls, total_ms: ms, query_sample: 'select 1' }],
    }
    summary.comparison = buildComparison(summary, previous && { run_dir: 'prev', summary: previous })
    previous = summary
  }
  return previous.comparison
}

test('steady traffic is not a regression although counters grow', () => {
  const c = runs(['2026-12-21T00:00:00Z', 1000, 10000], ['2026-12-22T00:00:00Z', 2000, 20000])
  assert.equal(c.movement_status, 'unchanged')
  assert.equal(c.latency_ratio, 1)
})
test('more traffic at the same speed is not a regression', () => {
  const c = runs(['2026-12-21T00:00:00Z', 1000, 10000], ['2026-12-22T00:00:00Z', 11000, 110000])
  assert.equal(c.movement_status, 'unchanged')
})
test('slower queries are a regression, and block at 2x', () => {
  // The per-query verdict needs two full intervals, so three runs.
  const c = runs(['2026-12-21T00:00:00Z', 1000, 10000], ['2026-12-22T00:00:00Z', 2000, 20000], ['2026-12-23T00:00:00Z', 3000, 50000])
  assert.equal(c.movement_status, 'regressed')
  assert.equal(c.top_regressions[0].latency_ratio, 3)
  assert.equal(evaluateRegressionGuard({ comparison: c }, thresholds).block_triggered, true)
})
test('faster queries are an improvement', () => {
  const c = runs(['2026-12-21T00:00:00Z', 1000, 10000], ['2026-12-22T00:00:00Z', 2000, 12000])
  assert.equal(c.movement_status, 'improved')
})
test('a stats reset between runs starts a new interval', () => {
  const c = runs(
    ['2026-12-21T00:00:00Z', 1000, 10000],
    ['2026-12-22T00:00:00Z', 5000, 50000, '2026-12-21T12:00:00Z'],
  )
  assert.equal(c.interval.counters_restarted, true)
  assert.equal(c.interval.hours, 12)
  assert.equal(c.movement_status, 'unchanged')
})
test('runs minutes apart give no verdict and keep the baseline', () => {
  const c = runs(['2026-12-21T00:00:00Z', 1000, 10000], ['2026-12-21T00:01:00Z', 1010, 90000])
  assert.equal(c.movement_status, 'interval_too_short')
  assert.equal(c.baseline_interval.ms_per_call, 10)
})
test('rows of one queryid under two roles are added up', () => {
  const summary = {
    captured_at_utc: '2026-12-21T00:00:00Z',
    query_totals: { stats_reset: RESET, calls: 300, total_ms: 900 },
    top_queries: [{ queryid: '1', calls: 100, total_ms: 300 }, { queryid: '1', calls: 200, total_ms: 600 }],
  }
  const c = buildComparison(summary, { summary: { captured_at_utc: '2026-12-19T00:00:00Z' } })
  assert.equal(c.top_load[0].delta_calls, 300)
})

const conn = (over) => ({ connection_snapshot: [{ max_connections: 90, total_connections: 34, waiting_connections: 0, ...over }] })
test('connection alert reads the snapshot and fires', () => {
  assert.deepEqual(codes(conn({})), [])
  assert.deepEqual(codes(conn({ waiting_connections: 12 })), ['connection_pool_pressure:warn'])
  assert.deepEqual(codes(conn({ total_connections: 80 })), ['connection_pool_pressure:block'])
})
test('restart log lines are not out-of-memory', () => {
  const events = [{ kind: 'restart', occurrences: 39, first_seen: '2026-12-25T07:35:47', last_seen: '2026-12-25T07:35:48' }]
  assert.deepEqual(codes({ server_events: events, restarts: detectRestarts(events) }), ['server_restarted:warn'])
  assert.deepEqual(codes({ server_events: [{ kind: 'oom', occurrences: 1 }] }), ['out_of_memory:block'])
})
test('a restart older than the log window is still seen', () => {
  assert.equal(detectRestarts([], '2026-12-22 05:30:00+05:30', '2026-12-21T00:00:00Z').length, 1)
  assert.equal(detectRestarts([], '2026-12-20 05:30:00+05:30', '2026-12-21T00:00:00Z').length, 0)
})
test('size change is found against reports from before this check existed', () => {
  const changes = buildServerConfigChanges({ server_config: { max_connections: 90 } }, conn({ max_connections: 60 }))
  assert.deepEqual(changes, [{ name: 'max_connections', previous: 60, current: 90 }])
})
test('cron rules', () => {
  const job = (over) => ({ jobname: 'j', runs_24h: 100, failed_24h: 0, startup_timeouts_24h: 0, runs_prev_7d: 700, failed_prev_7d: 0, avg_run_s_24h: '0.1', avg_run_s_prev_7d: '0.1', ...over })
  assert.deepEqual(codes({ cron_jobs: [job({})] }), [])
  assert.deepEqual(codes({ cron_jobs: [job({ failed_24h: 60, startup_timeouts_24h: 60 })] }), ['cron_startup_timeouts:block'])
  assert.deepEqual(codes({ cron_jobs: [job({ runs_24h: 1, failed_24h: 1, runs_prev_7d: 7, failed_prev_7d: 7 })] }), ['cron_job_always_failing:warn'])
  assert.deepEqual(codes({ cron_jobs: [job({ runs_24h: 1, failed_24h: 1, runs_prev_7d: 7 })] }), ['cron_job_missed:warn'])
  assert.deepEqual(codes({ cron_jobs: [job({ failed_24h: 20 })] }), ['cron_job_failing_often:warn'])
  assert.deepEqual(codes({ cron_jobs: [job({ avg_run_s_24h: '6.8' })] }), ['cron_job_slowed:warn'])
})
test('a check that returned nothing is reported', () => {
  assert.deepEqual(codes({ check_status: { cron_jobs: 'error', server_events: 'ok' } }), ['checks_unavailable:warn'])
})

const FAKE_API = `
const now = Date.now()
const ago = (min) => new Date(now - min * 60000).toISOString()
const rowsFor = (sql) => {
  if (process.env.FAKE_CRON_DOWN && sql.includes('FROM cron.job j\\nLEFT JOIN')) return null
  if (sql.includes('AS query_sample') && sql.includes('LIMIT 25')) return [{ queryid: '7', calls: 5000, total_ms: '50000', mean_ms: '10', query_sample: 'select tick()' }]
  if (sql.includes('sum(calls)::bigint')) return [{ stats_reset: ago(600), total_ms: '90000', calls: 9000 }]
  if (sql.includes("current_setting('shared_buffers')")) return [{ started_at: ago(120), max_connections: 90, shared_buffers: '512MB', effective_cache_size: '1536MB' }]
  if (sql.includes('LEFT JOIN runs')) return [
    { jobid: 1, jobname: 'minute-job', runs_24h: 1439, failed_24h: 60, startup_timeouts_24h: 60, avg_run_s_24h: '0.5', runs_prev_7d: 9000, failed_prev_7d: 10, avg_run_s_prev_7d: '0.5' },
    { jobid: 2, jobname: 'broken-job', runs_24h: 1, failed_24h: 1, startup_timeouts_24h: 0, runs_prev_7d: 7, failed_prev_7d: 7, sample_error: 'ERROR: a | b' }]
  if (sql.includes('AS waiting_connections')) return [{ max_connections: 90, total_connections: 35, active_connections: 1, idle_connections: 34, waiting_connections: 0 }]
  return []
}
globalThis.fetch = async (url, init) => {
  const u = new URL(url)
  const send = (body, status = 200) => new Response(JSON.stringify(body), { status })
  if (u.pathname.endsWith('/database/query')) {
    const rows = rowsFor(JSON.parse(init.body).query)
    return rows ? send(rows) : send({ message: 'boom' }, 500)
  }
  const sql = u.searchParams.get('sql')
  if (sql.includes('AS kind')) return send({ result: [115, 235].map((m) => (
    { kind: 'restart', message: 'terminating connection due to administrator command', occurrences: 20, first_seen: ago(m).slice(0, -1), last_seen: ago(m).slice(0, -1) })) })
  return send({ result: [] })
}
const realTimeout = globalThis.setTimeout
globalThis.setTimeout = (fn, ms, ...rest) => realTimeout(fn, 0, ...rest)
`

function fullRun(extraEnv = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-cycle-'))
  try {
    const runsDir = path.join(root, 'supabase/evidence/audit_runs')
    fs.mkdirSync(path.join(runsDir, '2026-01-01__00-00-00-000Z'), { recursive: true })
    const old = { captured_at_utc: new Date(Date.now() - 86400000).toISOString(), connection_snapshot: [{ max_connections: 60 }], top_queries: [] }
    fs.writeFileSync(path.join(runsDir, '2026-01-01__00-00-00-000Z/summary.json'), JSON.stringify(old))
    fs.writeFileSync(path.join(root, 'fake.mjs'), FAKE_API)
    const run = spawnSync(process.execPath, ['--import', path.join(root, 'fake.mjs'), path.join(HERE, 'supabase_audit_cycle.mjs')], {
      cwd: root,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        SUPABASE_PROJECT_REF: 'fake',
        SUPABASE_MANAGEMENT_TOKEN: 'fake',
        SUPABASE_AUDIT_AUTO_UPDATE_PLAN: 'false',
        SUPABASE_AUDIT_POST_DEPLOY_CONFIRM: 'VERCEL_PROD_DEPLOYED_AND_WAITED_15M',
        ...extraEnv,
      },
    })
    assert.equal(run.status, 0, run.stderr)
    const dir = path.join(runsDir, fs.readdirSync(runsDir).sort().at(-1))
    const read = (name) => fs.readFileSync(path.join(dir, name), 'utf8')
    return { summary: JSON.parse(read('summary.json')), md: read('summary.md'), checklist: read('fix_checklist.md') }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

test('full run reports overload, two restarts and the resize', async () => {
  const { summary, md, checklist } = fullRun()
  const found = summary.regression_guard.health_issues.map((i) => i.code)
  for (const code of ['server_restarted', 'server_size_changed', 'cron_startup_timeouts', 'cron_job_always_failing']) assert.ok(found.includes(code), code)
  for (const code of ['out_of_memory', 'connection_pool_pressure', 'checks_unavailable']) assert.ok(!found.includes(code), code)
  assert.equal(summary.restarts.length, 2)
  assert.equal(summary.comparison.movement_status, 'baseline_established')
  assert.match(md, /max_connections 60 -> 90/)
  assert.match(md, /broken-job .*a \\\| b/)
  assert.match(checklist, /cron_startup_timeouts/)
  assert.doesNotMatch(md + checklist, /undefined|NaN|\[object/)
  const { buildSupabasePlanMutation } = await import('./adapters/supabase_plan_adapter.mjs')
  const block = buildSupabasePlanMutation({ markdown: '', payload: summary }).snapshotAppendBlock
  assert.match(block, /server_restarted \(warn\)/)
  assert.doesNotMatch(block, /undefined|NaN|\[object/)
})
test('full run says so when the cron check fails', () => {
  const { summary } = fullRun({ FAKE_CRON_DOWN: '1' })
  const issue = summary.regression_guard.health_issues.find((i) => i.code === 'checks_unavailable')
  assert.equal(issue.detail, 'not checked: cron_jobs')
})

let failed = 0
for (const [name, fn] of tests) {
  try {
    await fn()
    console.log(`PASS ${name}`)
  } catch (error) {
    failed += 1
    console.error(`FAIL ${name}\n${error.stack}`)
  }
}
console.log(`${tests.length - failed}/${tests.length} passed`)
process.exitCode = failed ? 1 : 0
