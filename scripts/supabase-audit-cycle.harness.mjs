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
import {
  buildHostReport,
  buildRestartEffects,
  buildTimeline,
  diagnose,
  healthCheckIssues,
  hostUsage,
  parseHostMetrics,
} from './lib/supabase_health_checks.mjs'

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

const metricsText = (over = {}) => {
  const v = { idle: 1000, user: 500, iowait: 0, steal: 0, avail: 800, swapFree: 900, oom: 0, io: 0, ...over }
  const base = 'supabase_project_ref="x",service_type="db"'
  return [
    '# HELP node_cpu_seconds_total cpu',
    ...['idle', 'user', 'iowait', 'steal'].flatMap((mode) => [0, 1].map((cpu) => `node_cpu_seconds_total{${base},cpu="${cpu}",mode="${mode}"} ${v[mode]}`)),
    `node_memory_MemTotal_bytes{${base}} 2.0e+09`,
    `node_memory_MemAvailable_bytes{${base}} ${v.avail * 1e6}`,
    `node_memory_SwapTotal_bytes{${base}} 1000`,
    `node_memory_SwapFree_bytes{${base}} ${v.swapFree}`,
    `node_vmstat_oom_kill{${base}} ${v.oom}`,
    `node_load5{${base}} 1`,
    `node_disk_io_time_seconds_total{${base},device="nvme0n1"} ${v.io}`,
    `node_filesystem_size_bytes{${base},device="nvme0n1",fstype="ext4",mountpoint="/data"} 100`,
    `node_filesystem_avail_bytes{${base},device="nvme0n1",fstype="ext4",mountpoint="/data"} ${v.disk ?? 60}`,
    'go_goroutines{service_type="gotrue"} 12',
  ].join('\n')
}
const hostCodes = (from, to) => {
  const host = buildHostReport(parseHostMetrics(metricsText(from)), parseHostMetrics(metricsText(to)))
  return healthCheckIssues({ host }, '2026-12-26T00:00:00Z').map((i) => `${i.code}:${i.severity}`)
}
test('host metrics: usage is measured between two readings', () => {
  const usage = hostUsage(parseHostMetrics(metricsText()), parseHostMetrics(metricsText({ idle: 1030, user: 515, iowait: 9, steal: 6, io: 30 })))
  assert.deepEqual(
    [usage.seconds, usage.cpu_busy_pct, usage.cpu_iowait_pct, usage.cpu_steal_pct, usage.disk_busy_pct],
    [60, 35, 15, 10, 50],
  )
  assert.equal(hostUsage(parseHostMetrics(metricsText()), parseHostMetrics(metricsText({ idle: 5, user: 5 }))), null)
  assert.equal(parseHostMetrics('{"message":"Project must be active and healthy"}'), null)
})
test('host alerts fire on their own cause only', () => {
  assert.deepEqual(hostCodes({}, { idle: 1050, user: 510 }), [])
  assert.deepEqual(hostCodes({}, { idle: 1001, user: 559 }), ['cpu_high:block'])
  assert.deepEqual(hostCodes({}, { idle: 1040, user: 505, steal: 15 }), ['cpu_throttled:block'])
  assert.deepEqual(hostCodes({}, { idle: 1050, user: 510, avail: 100 }), ['memory_low:block'])
  assert.deepEqual(hostCodes({}, { idle: 1050, user: 510, oom: 1 }), ['oom_kills:block'])
  assert.deepEqual(hostCodes({}, { idle: 1020, user: 510, iowait: 30 }), ['disk_wait_high:block'])
  assert.deepEqual(hostCodes({}, { idle: 1050, user: 510, disk: 5 }), ['disk_space_low:block'])
})
test('an earlier reading from before a reboot is not used', () => {
  const at = (over, ms) => ({ ...parseHostMetrics(metricsText(over)), read_at_ms: ms })
  const now = at({ idle: 4000, user: 1100 }, 3600000)
  assert.equal(buildHostReport(now, now, at({}, 0)).long_run_scope, 'since the previous run')
  assert.equal(buildHostReport(now, now, at({}, -86400000)).long_run_scope, 'since the server booted')
})

const hour = (h) => new Date(Date.parse('2026-12-25T00:00:00Z') + h * 3600000).toISOString()
const day = (busyFrom, busyTo, requests = () => 1000) => {
  const hours = Array.from({ length: 12 }, (_, h) => h)
  const busy = (h) => h >= busyFrom && h < busyTo
  return buildTimeline(
    hours.map((h) => ({ hour_utc: hour(h).slice(0, 19), requests: requests(h), statement_timeouts: busy(h) ? 100 : 0, http_5xx: busy(h) ? 100 : 0 })),
    hours.map((h) => ({ hour_utc: hour(h), cron_runs: 400, cron_not_started: 0, light_job_avg_s: busy(h) ? '0.6' : '0.04' })),
  )
}
test('restart effect: helped, did not help, and only quieter', () => {
  const now = hour(12)
  assert.equal(buildRestartEffects(day(3, 6), [hour(6)], now)[0].verdict, 'overload stopped at similar traffic')
  assert.equal(buildRestartEffects(day(3, 9), [hour(6)], now)[0].verdict, 'overload continued')
  assert.equal(buildRestartEffects(day(3, 6, (h) => (h < 6 ? 1000 : 100)), [hour(6)], now)[0].verdict, 'overload stopped, but traffic was also lower')
  assert.equal(buildRestartEffects(day(3, 6), [hour(12)], now)[0].after, null)
})
const diagnosed = (health_checks, extra = {}) =>
  diagnose({ health_checks, regression_guard: { health_issues: healthCheckIssues(health_checks, hour(12)) }, ...extra })
test('diagnosis names the cause and the state', () => {
  const past = day(3, 6)
  const d = diagnosed({ timeline: past, restart_effects: buildRestartEffects(past, [hour(6)], hour(12)), recent_commits: [
    { committed_at: hour(1), sha: 'a', subject: 'near' }, { committed_at: hour(8), sha: 'b', subject: 'later' }] })
  assert.equal(d.state, 'healthy now, overloaded earlier')
  assert.equal(d.causes[0].cause, 'Whole server overloaded')
  assert.deepEqual(d.commits_before_overload.map((c) => c.sha), ['a'])
  assert.equal(diagnosed({ timeline: day(9, 12) }).state, 'unhealthy now')
  assert.equal(diagnosed({ timeline: day(3, 6, (h) => (h >= 3 && h < 6 ? 5000 : 1000)) }).causes.some((c) => c.cause === 'Traffic spike'), true)
  assert.equal(diagnosed({ timeline: day(0, 0) }, { check_status: { storage: 'error' } }).state, 'no problem found, but some checks are missing')
  assert.equal(diagnosed({ timeline: day(0, 0) }).state, 'healthy')
})
test('old timeouts and cron failures stop blocking once similar traffic runs clean', () => {
  const severities = (timeline) => {
    const summary = {
      captured_at_utc: hour(12),
      top_postgres_errors_since_anchor: [{ event_message: 'canceling statement due to statement timeout', occurrences: 915 }],
      cron_jobs: [{ jobname: 'j', runs_24h: 1000, failed_24h: 166, startup_timeouts_24h: 166 }],
      health_checks: { timeline },
    }
    const issues = evaluateRegressionGuard(summary, thresholds).health_issues
    return ['statement_timeout_log_spike', 'cron_startup_timeouts'].map((code) => issues.find((i) => i.code === code).severity)
  }
  const cron = (timeline) => ({ ...timeline, hours: timeline.hours.map((h) => ({ ...h, cron_not_started: h.overloaded ? 60 : 0 })) })
  assert.deepEqual(severities(cron(day(3, 6))), ['historical', 'historical'])
  assert.deepEqual(severities(cron(day(3, 6, (h) => (h < 6 ? 1000 : 100)))), ['block', 'block'])
  assert.deepEqual(severities(cron(day(9, 12))), ['block', 'block'])
  assert.deepEqual(severities(undefined), ['block', 'block'])
})
test('the system disk is not reported as the database disk', () => {
  const found = (root, data) => healthCheckIssues({ host: { disk_used_pct: [{ mount: '/', used_pct: root }, { mount: '/data', used_pct: data }] } }, hour(12)).map((i) => `${i.code}:${i.severity}`)
  assert.deepEqual(found(82.9, 22.4), [])
  assert.deepEqual(found(95, 22.4), ['system_disk_space_low:warn'])
  assert.deepEqual(found(50, 91), ['disk_space_low:block'])
})
test('locks, storage and service alerts', () => {
  const found = (checks) => healthCheckIssues(checks, hour(12)).map((i) => `${i.code}:${i.severity}`)
  const storage = { oldest_xid_age: 7e6, freeze_max_age: 2e8, slot_retained_wal_mb: 0, broken_slots: 0, invalid_indexes: 0 }
  assert.deepEqual(found({ storage, read_only: false, project_status: 'ACTIVE_HEALTHY', services: [{ name: 'db', healthy: true, status: 'ACTIVE_HEALTHY' }] }), [])
  assert.deepEqual(found({ storage: { ...storage, oldest_xid_age: 1.3e9, slot_retained_wal_mb: 2000 }, read_only: true }), ['database_read_only:block', 'xid_wraparound:block', 'wal_retained:warn'])
  assert.deepEqual(found({ sessions: { blocked_queries: 12, idle_in_transaction: 1, longest_transaction_s: 10 } }), ['queries_blocked:block', 'idle_in_transaction:warn'])
  assert.deepEqual(found({ project_status: 'ACTIVE_UNHEALTHY', services: [{ name: 'auth', healthy: false, status: 'UNHEALTHY' }] }), ['project_not_healthy:block', 'service_unhealthy:block'])
  assert.deepEqual(found({ cron_minutes: [{ minute_of_hour: 0, avg_jobs_started: '13.0', not_started: 0 }] }), [])
  assert.deepEqual(found({ cron_minutes: [{ minute_of_hour: 0, avg_jobs_started: '13.0', not_started: 13 }] }), ['cron_jobs_collide:warn'])
})

const FAKE_API = `
const now = Date.now()
const ago = (min) => new Date(now - min * 60000).toISOString()
const hourAgo = (h) => new Date(Math.floor(now / 3600000) * 3600000 - h * 3600000).toISOString()
let reads = 0
const metrics = () => { reads += 1; return ${JSON.stringify([metricsText(), metricsText({ idle: 1050, user: 510 })])}[Math.min(reads, 2) - 1] }
const projectState = {
  '': { status: process.env.FAKE_DB_DOWN ? 'ACTIVE_UNHEALTHY' : 'ACTIVE_HEALTHY' },
  '/health': [{ name: 'db', healthy: !process.env.FAKE_DB_DOWN, status: process.env.FAKE_DB_DOWN ? 'UNHEALTHY' : 'ACTIVE_HEALTHY' }],
  '/readonly': { enabled: false },
  '/billing/addons': { selected_addons: [{ type: 'compute_instance', variant: { id: 'ci_small', name: 'Small' } }] },
  '/config/disk/util': { metrics: { fs_size_bytes: 8e9, fs_used_bytes: 2e9 } },
}
const rowsFor = (sql) => {
  if (process.env.FAKE_CRON_DOWN && sql.includes('FROM cron.job j\\nLEFT JOIN')) return null
  if (sql.includes('oldest_xid_age')) return [{ databases_mb: 1430, oldest_xid_age: 7443734, freeze_max_age: 200000000, slot_retained_wal_mb: 0, broken_slots: 0, invalid_indexes: 0 }]
  if (sql.includes('blocked_queries')) return [{ blocked_queries: 0, idle_in_transaction: 0, longest_transaction_s: 0 }]
  if (sql.includes('light_job_avg_s')) return Array.from({ length: 12 }, (_, i) => ({ hour_utc: hourAgo(i), cron_runs: 400, cron_not_started: i > 2 && i < 6 ? 30 : 0, light_job_avg_s: i > 2 && i < 6 ? '0.9' : '0.04' }))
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
  if (process.env.FAKE_FORBIDDEN) return send({ message: 'no' }, 403)
  if (u.pathname.endsWith('/metrics')) {
    if (!process.env.FAKE_DB_DOWN) return new Response(metrics())
    if (u.host === 'api.supabase.com') return send({ message: 'Project must be active and healthy' }, 400)
    const auth = Buffer.from(init.headers.Authorization.split(' ')[1], 'base64').toString()
    return auth === 'service_role:secret-key' ? new Response(metrics()) : send({}, 401)
  }
  const setting = projectState[u.pathname.replace('/v1/projects/fake', '')]
  if (setting) return send(setting)
  if (u.pathname.endsWith('/database/query')) {
    if (process.env.FAKE_DB_DOWN) throw Object.assign(new Error('late'), { name: 'TimeoutError' })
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
    const old = { captured_at_utc: new Date(Date.now() - 86400000).toISOString(), connection_snapshot: [{ max_connections: 60 }], top_queries: [{ queryid: '7', calls: 1, total_ms: 1 }] }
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
    if (extraEnv.FAKE_FORBIDDEN) return { status: run.status, stderr: run.stderr, runs: fs.readdirSync(runsDir).length }
    assert.equal(run.status, 0, run.stderr)
    const dir = path.join(runsDir, fs.readdirSync(runsDir).sort().at(-1))
    const read = (name) => fs.readFileSync(path.join(dir, name), 'utf8')
    const all = fs.readdirSync(dir).map(read).join('\n') + run.stdout
    assert.ok(!all.includes('secret-key') && !all.includes(Buffer.from('service_role:secret-key').toString('base64')), 'key written to a report')
    return { stdout: run.stdout, summary: JSON.parse(read('summary.json')), md: read('summary.md'), checklist: read('fix_checklist.md') }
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
  assert.equal(summary.diagnosis.state, 'healthy now, overloaded earlier')
  assert.equal(summary.health_checks.host.live.cpu_busy_pct, 16.7)
  assert.equal(summary.health_checks.compute_size, 'Small')
  assert.match(md, /## Likely Causes/)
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

test('the normal command reports a database that does not answer', () => {
  // Plan updates are on here: the temp folder has no plan file, so an attempt would fail the run.
  const { summary, md, checklist, stdout } = fullRun({
    FAKE_DB_DOWN: '1', SUPABASE_SERVICE_ROLE_KEY: 'secret-key', SUPABASE_AUDIT_AUTO_UPDATE_PLAN: 'true',
  })
  assert.equal(summary.capture_mode, 'incomplete_no_query_data')
  assert.match(stdout, /Plan not updated/)
  assert.equal(summary.diagnosis.state, 'unhealthy now')
  assert.equal(summary.check_status.storage, 'skipped')
  assert.equal(summary.check_status.host_metrics, 'ok')
  const found = summary.regression_guard.health_issues.map((i) => i.code)
  for (const code of ['database_not_answering', 'project_not_healthy', 'service_unhealthy']) assert.ok(found.includes(code), code)
  assert.match(stdout, /State: unhealthy now/)
  assert.doesNotMatch(md + checklist, /undefined|NaN|\[object/)
})

test('a refused token stops the run without a report', () => {
  const { status, stderr, runs } = fullRun({ FAKE_FORBIDDEN: '1' })
  assert.equal(status, 1)
  assert.equal(runs, 1)
  assert.match(stderr, /SUPABASE_MANAGEMENT_TOKEN/)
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
