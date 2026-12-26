// Health checks for scripts/supabase_audit_cycle.mjs: host metrics, services, storage, locks,
// hourly timeline, restart effect, and a ranked list of likely causes of an unhealthy project.
// Everything here is pure except the SQL text; the audit script does the fetching.

const HOUR_MS = 60 * 60 * 1000

// Reports show India time. The *_utc fields in the JSON files stay ISO instants for the scripts that read them.
export function formatIst(value) {
  const ms = Date.parse(value)
  if (!Number.isFinite(ms)) return String(value ?? 'unknown')
  return `${new Date(ms + 330 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ')} IST`
}
const istMinute = (value) => formatIst(value).slice(0, 16)
const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0)
const round = (value, digits = 1) => Number(num(value).toFixed(digits))
const pct = (part, whole) => (whole > 0 ? round((part / whole) * 100) : null)
const list = (value) => (Array.isArray(value) ? value : [])

export const HEALTH_SQL = {
  storage: `
SELECT
  (SELECT round(sum(pg_database_size(datname)) / 1048576.0) FROM pg_database) AS databases_mb,
  (SELECT max(age(datfrozenxid)) FROM pg_database) AS oldest_xid_age,
  current_setting('autovacuum_freeze_max_age')::bigint AS freeze_max_age,
  (SELECT round(max(pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn)) / 1048576.0) FROM pg_replication_slots) AS slot_retained_wal_mb,
  (SELECT count(*) FROM pg_replication_slots WHERE wal_status IN ('unreserved', 'lost'))::int AS broken_slots,
  (SELECT count(*) FROM pg_index WHERE NOT indisvalid)::int AS invalid_indexes;`.trim(),
  sessions: `
SELECT
  count(*) FILTER (WHERE cardinality(pg_blocking_pids(pid)) > 0)::int AS blocked_queries,
  count(*) FILTER (
    WHERE state LIKE 'idle in transaction%' AND now() - state_change > interval '1 minute'
  )::int AS idle_in_transaction,
  coalesce(round(max(extract(epoch FROM now() - xact_start))), 0)::int AS longest_transaction_s
FROM pg_stat_activity
WHERE backend_type = 'client backend';`.trim(),
  connections_by_app: `
SELECT
  coalesce(usename::text, '-') AS role_name,
  coalesce(nullif(application_name, ''), '-') AS app,
  count(*)::int AS connections,
  count(*) FILTER (WHERE state = 'active')::int AS active
FROM pg_stat_activity
WHERE backend_type = 'client backend'
GROUP BY 1, 2
ORDER BY 3 DESC
LIMIT 10;`.trim(),
  full_scans: `
SELECT
  schemaname || '.' || relname AS table_name,
  round(pg_relation_size(relid) / 1048576.0)::int AS table_mb,
  seq_scan AS full_scans,
  idx_scan AS index_scans,
  round(pg_relation_size(relid) / 1048576.0 * seq_scan)::bigint AS scanned_mb
FROM pg_stat_user_tables
WHERE pg_relation_size(relid) > 8 * 1048576 AND seq_scan > 50
ORDER BY 5 DESC
LIMIT 10;`.trim(),
  vacuum_behind: `
SELECT
  schemaname || '.' || relname AS table_name,
  n_live_tup AS live_rows,
  n_dead_tup AS dead_rows,
  last_autovacuum
FROM pg_stat_user_tables
WHERE n_dead_tup > 10000 AND n_dead_tup > 0.3 * n_live_tup
ORDER BY n_dead_tup DESC
LIMIT 10;`.trim(),
  webhook_queue: `
SELECT
  (SELECT count(*) FROM net.http_request_queue)::int AS queued,
  count(*)::int AS responses,
  count(*) FILTER (WHERE timed_out OR error_msg IS NOT NULL OR status_code >= 500)::int AS failed
FROM net._http_response;`.trim(),
  cron_minutes: `
SELECT
  extract(minute FROM start_time)::int AS minute_of_hour,
  round(count(*)::numeric / 24, 1) AS avg_jobs_started,
  count(*) FILTER (WHERE return_message ILIKE '%startup timeout%')::int AS not_started
FROM cron.job_run_details
WHERE start_time > now() - interval '24 hours'
GROUP BY 1
ORDER BY 2 DESC
LIMIT 60;`.trim(),
  // "Light" jobs normally finish at once. When they get slow, the whole server is slow.
  cron_timeline: `
WITH runs AS (
  SELECT jobid, status, return_message, start_time, extract(epoch FROM (end_time - start_time)) AS run_s
  FROM cron.job_run_details
  WHERE start_time > now() - interval '48 hours'
), light AS (
  SELECT jobid FROM runs WHERE status = 'succeeded' GROUP BY jobid
  HAVING count(*) >= 500 AND percentile_cont(0.5) WITHIN GROUP (ORDER BY run_s) < 0.2
)
SELECT
  to_char(date_trunc('hour', start_time AT TIME ZONE 'Asia/Kolkata') - interval '330 minutes', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS hour_utc,
  count(*)::int AS cron_runs,
  count(*) FILTER (WHERE return_message ILIKE '%startup timeout%')::int AS cron_not_started,
  round(avg(run_s) FILTER (
    WHERE status = 'succeeded' AND jobid IN (SELECT jobid FROM light)
  )::numeric, 3) AS light_job_avg_s
FROM runs
GROUP BY 1
ORDER BY 1;`.trim(),
}

// Hours start on the IST clock (UTC half hours), the same as in the cron query above.
export const TIMELINE_LOG_SQL = `
SELECT
  toStartOfHour(timestamp + INTERVAL 30 MINUTE) - INTERVAL 30 MINUTE AS hour_utc,
  countIf(source = 'edge_logs') AS requests,
  countIf(source = 'edge_logs' AND toInt32OrZero(log_attributes['response.status_code']) >= 500) AS http_5xx,
  countIf(source = 'postgres_logs' AND event_message ILIKE 'canceling statement due to statement timeout%') AS statement_timeouts,
  countIf(source = 'postgres_logs' AND event_message ILIKE '%still waiting for%Lock%') AS lock_waits,
  countIf(source = 'postgres_logs' AND event_message ILIKE 'deadlock detected%') AS deadlocks,
  countIf(source = 'postgres_logs' AND event_message ILIKE 'checkpoints are occurring too frequently%') AS checkpoint_warnings
FROM logs
WHERE source IN ('edge_logs', 'postgres_logs')
GROUP BY hour_utc
ORDER BY hour_utc`.trim()

// ---------------------------------------------------------------- host metrics

// Reads the Prometheus text format of the project metrics endpoint.
export function parseHostMetrics(text) {
  const host = { cpu: {}, cores: 0, disks: {}, filesystems: {}, values: {} }
  const cores = new Set()
  let found = false
  for (const line of String(text ?? '').split('\n')) {
    const match = line.match(/^([a-zA-Z_:][\w:]*)(?:\{(.*)\})?\s+(\S+)/)
    if (!match) continue
    const [, name, rawLabels = '', rawValue] = match
    if (!name.startsWith('node_') && name !== 'pg_up') continue
    const labels = Object.fromEntries([...rawLabels.matchAll(/(\w+)="((?:[^"\\]|\\.)*)"/g)].map((m) => [m[1], m[2]]))
    if (labels.service_type && labels.service_type !== 'db') continue
    const value = Number(rawValue)
    if (!Number.isFinite(value)) continue
    found = true

    if (name === 'node_cpu_seconds_total') {
      cores.add(labels.cpu)
      host.cpu[labels.mode] = (host.cpu[labels.mode] ?? 0) + value
    } else if (name.startsWith('node_disk_')) {
      host.disks[labels.device] ??= {}
      host.disks[labels.device][name] = value
    } else if (name === 'node_filesystem_size_bytes' || name === 'node_filesystem_avail_bytes') {
      host.filesystems[labels.mountpoint] ??= {}
      host.filesystems[labels.mountpoint][name.includes('size') ? 'size' : 'avail'] = value
    } else if (Object.keys(labels).every((key) => key.startsWith('supabase_') || key === 'service_type')) {
      host.values[name] = value
    }
  }
  host.cores = cores.size
  return found ? host : null
}

// Usage between two readings. Counters only grow, so a smaller value means a reboot: no result.
export function hostUsage(from, to) {
  if (!from?.cores || !to?.cores || from.cores !== to.cores) return null
  const delta = {}
  for (const [mode, value] of Object.entries(to.cpu)) delta[mode] = value - num(from.cpu[mode])
  const total = Object.values(delta).reduce((a, b) => a + b, 0)
  if (!(total > 0) || delta.idle < 0 || num(delta.user) < 0) return null
  const seconds = total / to.cores

  const counter = (name) => num(to.values[name]) - num(from.values[name])
  const disks = Object.entries(to.disks).map(([device, now]) => {
    const before = from.disks[device] ?? {}
    const d = (name) => num(now[name]) - num(before[name])
    return {
      device,
      busy_pct: round((d('node_disk_io_time_seconds_total') / seconds) * 100),
      iops: round((d('node_disk_reads_completed_total') + d('node_disk_writes_completed_total')) / seconds),
      mb_per_s: round((d('node_disk_read_bytes_total') + d('node_disk_written_bytes_total')) / seconds / 1048576, 2),
    }
  })
  return {
    seconds: round(seconds, 0),
    cpu_busy_pct: round(((total - num(delta.idle) - num(delta.iowait)) / total) * 100),
    cpu_iowait_pct: round((num(delta.iowait) / total) * 100),
    cpu_steal_pct: round((num(delta.steal) / total) * 100),
    swap_pages_per_s: round((counter('node_vmstat_pswpin') + counter('node_vmstat_pswpout')) / seconds),
    oom_kills: Math.max(0, counter('node_vmstat_oom_kill')),
    disk_busy_pct: disks.length ? Math.max(...disks.map((d) => d.busy_pct)) : null,
    disks,
  }
}

export function buildHostReport(first, second, previousReading) {
  const now = second ?? first
  if (!now) return null
  const v = now.values
  const zero = { ...now, cpu: {}, disks: {}, values: {} }
  // After a reboot the counters cover less time than has passed, so the earlier reading is unusable.
  const elapsed = (num(now.read_at_ms) - num(previousReading?.read_at_ms)) / 1000
  const since = hostUsage(previousReading, now)
  const sincePrevious = since && since.seconds >= 300 && Math.abs(since.seconds - elapsed) <= Math.max(180, elapsed * 0.05) ? since : null
  return {
    cores: now.cores || null,
    load_per_core: now.cores && v.node_load5 != null ? round(v.node_load5 / now.cores, 2) : null,
    memory_total_mb: v.node_memory_MemTotal_bytes ? round(v.node_memory_MemTotal_bytes / 1048576, 0) : null,
    memory_available_pct: pct(v.node_memory_MemAvailable_bytes, v.node_memory_MemTotal_bytes),
    swap_used_pct: pct(num(v.node_memory_SwapTotal_bytes) - num(v.node_memory_SwapFree_bytes), v.node_memory_SwapTotal_bytes),
    disk_used_pct: Object.entries(now.filesystems)
      .filter(([, fs]) => fs.size > 0)
      .map(([mount, fs]) => ({ mount, used_pct: pct(fs.size - num(fs.avail), fs.size), size_gb: round(fs.size / 1073741824) })),
    postgres_up: v.pg_up == null ? null : v.pg_up === 1,
    live: second ? hostUsage(first, second) : null,
    long_run: sincePrevious ?? hostUsage(zero, now),
    long_run_scope: sincePrevious ? 'since the previous run' : 'since the server booted',
    reading: now,
  }
}

// ---------------------------------------------------------------- timeline

export function buildTimeline(logRows, cronRows) {
  const hours = new Map()
  const add = (row, fields) => {
    const raw = String(row.hour_utc ?? '').replace(' ', 'T')
    const ms = Date.parse(/(Z|[+-]\d{2}:\d{2})$/.test(raw) ? raw : `${raw}Z`)
    if (!Number.isFinite(ms)) return
    const key = new Date(ms).toISOString()
    const hour = hours.get(key) ?? { hour_utc: key }
    for (const field of fields) if (row[field] != null) hour[field] = num(hour[field]) + num(row[field])
    hours.set(key, hour)
  }
  for (const row of list(logRows)) {
    add(row, ['requests', 'http_5xx', 'statement_timeouts', 'lock_waits', 'deadlocks', 'checkpoint_warnings'])
  }
  for (const row of list(cronRows)) add(row, ['cron_runs', 'cron_not_started', 'light_job_avg_s'])

  const rows = [...hours.values()].sort((a, b) => a.hour_utc.localeCompare(b.hour_utc))
  const light = rows.map((r) => r.light_job_avg_s).filter((x) => x > 0).sort((a, b) => a - b)
  const lightNormal = light.length >= 4 ? light[Math.floor(light.length / 4)] : null
  for (const row of rows) {
    const signals = []
    if (num(row.statement_timeouts) >= 20) signals.push('timeouts')
    if (num(row.http_5xx) >= 20) signals.push('api errors')
    if (num(row.cron_not_started) >= 10) signals.push('cron not started')
    row.server_slow = Boolean(lightNormal && row.light_job_avg_s >= 3 * lightNormal && row.light_job_avg_s >= 0.15)
    if (row.server_slow) signals.push('whole server slow')
    row.signals = signals
    row.overloaded = signals.length >= 2
  }
  return { light_job_normal_s: lightNormal, hours: rows }
}

// Hours that describe the present. An overload counts as over only after 3 clean hours with
// similar traffic: a quiet night proves nothing.
function currentHours(timeline) {
  const hours = list(timeline?.hours)
  const overloaded = hours.filter((h) => h.overloaded)
  if (overloaded.length === 0) return hours
  const traffic = overloaded.reduce((sum, h) => sum + num(h.requests), 0) / overloaded.length
  const after = hours.slice(hours.lastIndexOf(overloaded.at(-1)) + 1)
  return traffic > 0 && after.filter((h) => num(h.requests) >= 0.7 * traffic).length >= 3 ? after : hours
}

// How much of a longer-window total still describes the present. Without full data the total stands.
export function currentCount(timeline, field, total) {
  const hours = currentHours(timeline)
  if (hours.length === 0 || hours.slice(0, -1).some((h) => h[field] == null)) return total
  return Math.min(total, hours.reduce((sum, h) => sum + num(h[field]), 0))
}

function averages(rows) {
  const total = (field) => rows.reduce((sum, row) => sum + num(row[field]), 0)
  return {
    hours: rows.length,
    requests_per_hour: Math.round(total('requests') / rows.length),
    timeouts_per_hour: round(total('statement_timeouts') / rows.length),
    errors_5xx_per_hour: round(total('http_5xx') / rows.length),
    light_job_avg_s: round(total('light_job_avg_s') / rows.length, 3),
    overloaded_hours: rows.filter((row) => row.overloaded).length,
  }
}

// Compares up to 3 full hours on each side of every restart, never crossing another restart.
export function buildRestartEffects(timeline, restarts, capturedAt) {
  const times = list(restarts).map((t) => Date.parse(t)).sort((a, b) => a - b)
  const end = Date.parse(capturedAt)
  return times.map((time, i) => {
    const from = Math.max(time - 4 * HOUR_MS, times[i - 1] ?? -Infinity)
    const to = Math.min(time + 4 * HOUR_MS, times[i + 1] ?? Infinity, end)
    const full = list(timeline?.hours).map((row) => [Date.parse(row.hour_utc), row])
    const beforeRows = full.filter(([t]) => t >= from && t + HOUR_MS <= time).map(([, row]) => row).slice(-3)
    const afterRows = full.filter(([t]) => t >= time && t + HOUR_MS <= to).map(([, row]) => row).slice(0, 3)
    const result = { restarted_at_utc: new Date(time).toISOString(), before: null, after: null, verdict: 'not enough full hours to compare' }
    if (beforeRows.length === 0 || afterRows.length === 0) return result
    const before = averages(beforeRows)
    const after = averages(afterRows)
    let verdict = 'no overload before the restart'
    if (before.overloaded_hours > 0) {
      if (after.overloaded_hours > 0) verdict = 'overload continued'
      else verdict = after.requests_per_hour >= 0.7 * before.requests_per_hour ? 'overload stopped at similar traffic' : 'overload stopped, but traffic was also lower'
    } else if (after.overloaded_hours > 0) verdict = 'overload started after the restart'
    return { ...result, before, after, verdict }
  })
}

// ---------------------------------------------------------------- alerts

export function healthCheckIssues(checks, capturedAt) {
  if (!checks) return []
  const issues = []
  const add = (code, severity, detail, message) => issues.push({ code, severity, detail, message })
  // Adds a block or warn alert for a value above its limits.
  const over = (code, value, warn, block, detail, message) => {
    if (value == null || value < warn) return
    add(code, value >= block ? 'block' : 'warn', detail, message)
  }

  if (checks.database_answers === false) {
    add('database_not_answering', 'block', checks.database_error, 'The database could not even run SELECT 1.')
  }
  if (checks.project_status && checks.project_status !== 'ACTIVE_HEALTHY') {
    add('project_not_healthy', 'block', `status ${checks.project_status}`, 'Supabase reports the project as not healthy.')
  }
  const down = list(checks.services).filter((s) => s.healthy === false || (s.status && !['ACTIVE_HEALTHY', 'COMING_UP'].includes(s.status)))
  if (down.length > 0) {
    add('service_unhealthy', 'block', down.map((s) => `${s.name}${s.error ? ` (${s.error})` : ''}`).join(', '), 'Supabase reports these services as unhealthy.')
  }

  const host = checks.host
  if (host) {
    const { live, long_run: long } = host
    if (host.postgres_up === false) add('postgres_down', 'block', 'pg_up = 0', 'The server answers but Postgres does not.')
    over('cpu_high', live?.cpu_busy_pct, 80, 95, `${live?.cpu_busy_pct}% busy over ${live?.seconds}s`, 'CPU is close to its limit right now.')
    over('cpu_high_long_run', long?.cpu_busy_pct, 60, 85, `${long?.cpu_busy_pct}% busy ${host.long_run_scope}`, 'CPU has been busy for a long time.')
    const steal = Math.max(num(live?.cpu_steal_pct), num(long?.cpu_steal_pct))
    over('cpu_throttled', steal, 5, 20, `${steal}% of CPU time withheld`, 'The host is holding back CPU time (shared CPU throttling).')
    over('load_high', host.load_per_core, 2, 4, `load ${host.load_per_core} per core`, 'More work is waiting than the CPU can run.')
    if (host.memory_available_pct != null && host.memory_available_pct < 15) {
      add('memory_low', host.memory_available_pct < 7 ? 'block' : 'warn', `${host.memory_available_pct}% of ${host.memory_total_mb} MB available`, 'The server is running out of memory.')
    }
    over('swap_active', live?.swap_pages_per_s, 50, 1000, `${live?.swap_pages_per_s} pages/s`, 'Memory is being moved to and from disk, which slows everything.')
    over('swap_full', host.swap_used_pct, 60, Infinity, `${host.swap_used_pct}% of swap used`, 'Swap is filling up, a sign of memory pressure.')
    over('oom_kills', long?.oom_kills, 1, 1, `${long?.oom_kills} ${host.long_run_scope}`, 'The kernel killed processes because memory ran out.')
    const iowait = Math.max(num(live?.cpu_iowait_pct), num(long?.cpu_iowait_pct))
    over('disk_wait_high', iowait, 20, 40, `${iowait}% of CPU time waiting for disk`, 'The disk is too slow for the load.')
    over('disk_busy', live?.disk_busy_pct, 80, Infinity, `disk busy ${live?.disk_busy_pct}% of the time`, 'The disk is close to its limit right now.')
  }
  // The database lives on /data; / is the system disk, which Supabase manages.
  const systemDisk = list(host?.disk_used_pct).find((d) => d.mount === '/')
  over('system_disk_space_low', systemDisk?.used_pct, 92, Infinity, `/ ${systemDisk?.used_pct}% full`, 'The system disk, not the database disk, is nearly full. Supabase manages it: ask their support.')
  const disks = list(host?.disk_used_pct).filter((d) => d.mount === '/data')
  if (checks.disk?.used_pct != null) disks.push({ mount: 'database disk', used_pct: checks.disk.used_pct })
  const fullest = disks.sort((a, b) => b.used_pct - a.used_pct)[0]
  if (fullest) over('disk_space_low', fullest.used_pct, 80, 90, `${fullest.mount} ${fullest.used_pct}% full`, 'A full disk puts the database into read-only mode.')

  const storage = checks.storage
  if (storage) {
    if (checks.read_only === true) add('database_read_only', 'block', 'read-only mode is on', 'The database accepts no writes, usually because the disk is full.')
    over('xid_wraparound', num(storage.oldest_xid_age), 1.5 * num(storage.freeze_max_age) || Infinity, 1.2e9, `oldest transaction age ${storage.oldest_xid_age}`, 'Vacuum is not keeping up with transaction IDs; Postgres stops writes at about 2 billion.')
    over('wal_retained', num(storage.slot_retained_wal_mb), 1024, 8192, `${storage.slot_retained_wal_mb} MB kept for a replication slot`, 'A slow or dead replication client is filling the disk.')
    over('replication_slot_broken', num(storage.broken_slots), 1, Infinity, `${storage.broken_slots} slot(s)`, 'A replication slot lost its data; Realtime may stop.')
    over('invalid_indexes', num(storage.invalid_indexes), 1, Infinity, `${storage.invalid_indexes} index(es)`, 'Invalid indexes cost writes but are never used.')
  }

  const sessions = checks.sessions
  if (sessions) {
    over('queries_blocked', num(sessions.blocked_queries), 3, 10, `${sessions.blocked_queries} queries blocked by locks`, 'Queries are waiting for each other right now.')
    over('idle_in_transaction', num(sessions.idle_in_transaction), 1, 5, `${sessions.idle_in_transaction} session(s) over 1 minute`, 'Open transactions hold locks and stop vacuum.')
    over('long_transaction', num(sessions.longest_transaction_s), 300, 3600, `${sessions.longest_transaction_s}s`, 'A transaction has been open for a long time.')
  }

  const bad = list(checks.vacuum_behind)
  if (bad.length > 0) add('vacuum_behind', 'warn', bad.map((t) => t.table_name).join(', '), 'These tables have many dead rows, which slows reads.')
  const web = checks.webhook_queue
  if (web) {
    over('webhook_queue_stuck', num(web.queued), 100, 1000, `${web.queued} waiting`, 'Calls from the database to functions are piling up.')
    if (num(web.failed) >= 20 && num(web.failed) >= 0.1 * num(web.responses)) {
      add('webhook_failures', 'warn', `${web.failed} of ${web.responses} failed`, 'Many calls from the database to functions fail.')
    }
  }

  // Many jobs in one minute are only a problem when some of them could not start.
  const minutes = list(checks.cron_minutes).filter((m) => num(m.avg_jobs_started) >= 8 && num(m.not_started) > 0)
  const notStarted = minutes.reduce((total, m) => total + num(m.not_started), 0)
  if (notStarted >= 10) {
    const names = minutes.map((m) => num(m.minute_of_hour)).sort((x, y) => x - y).join(', ')
    add('cron_jobs_collide', 'warn', `${notStarted} job starts failed at minutes ${names}, where 8 or more jobs start together`, 'Too many cron jobs start in the same minute.')
  }

  const hours = list(checks.timeline?.hours)
  const overloaded = hours.filter((h) => h.overloaded)
  if (overloaded.length > 0) {
    const last = Date.parse(overloaded.at(-1).hour_utc) + HOUR_MS
    const recent = Date.parse(capturedAt) - last < 2 * HOUR_MS
    add('overload_hours', recent ? 'block' : 'warn', `${overloaded.length} of ${hours.length} hours, last ${formatIst(overloaded.at(-1).hour_utc)}`, recent ? 'The server is overloaded now or was in the last 2 hours.' : 'The server was overloaded earlier in the last 48 hours.')
  }
  const sum = (field) => hours.reduce((total, h) => total + num(h[field]), 0)
  over('lock_waits', sum('lock_waits'), 20, Infinity, `${sum('lock_waits')} in 48h`, 'Queries waited more than a second for locks.')
  over('deadlocks', sum('deadlocks'), 1, 50, `${sum('deadlocks')} in 48h`, 'Transactions blocked each other and were cancelled.')
  over('checkpoints_too_frequent', sum('checkpoint_warnings'), 5, Infinity, `${sum('checkpoint_warnings')} in 48h`, 'Heavy writes force constant checkpoints.')
  return issues
}

// ---------------------------------------------------------------- likely causes

const CAUSES = [
  ['Memory ran out', ['out_of_memory', 'oom_kills', 'memory_low', 'swap_active', 'swap_full'], 'Reduce heavy queries or move to a compute size with more memory.'],
  ['CPU at its limit or throttled', ['cpu_high', 'cpu_high_long_run', 'cpu_throttled', 'load_high'], 'Cut the top load queries and cron jobs, or move to a larger compute size.'],
  ['Disk too slow', ['disk_wait_high', 'disk_busy', 'checkpoints_too_frequent'], 'Fix the full table scans and spilling queries listed in this report.'],
  ['Disk full or read-only', ['disk_space_low', 'database_read_only', 'wal_retained'], 'Free space or enlarge the disk before anything else.'],
  ['Connections used up', ['connection_slots_exhausted', 'connection_pool_pressure'], 'Check connections by app and use the pooler for short-lived clients.'],
  ['Locks and open transactions', ['queries_blocked', 'idle_in_transaction', 'long_transaction', 'lock_waits', 'deadlocks'], 'Find the blocking query and shorten its transaction.'],
  ['Cron jobs crowd the server', ['cron_startup_timeouts', 'cron_jobs_collide'], 'Spread the schedules over different minutes.'],
  ['Postgres down or crashed', ['server_crash', 'postgres_down', 'database_not_answering'], 'Read the crash lines in raw_server_events.json and contact Supabase support.'],
  ['Vacuum not keeping up', ['xid_wraparound', 'vacuum_behind'], 'Vacuum the listed tables.'],
]

export function diagnose(summary) {
  const checks = summary.health_checks || {}
  const issues = summary.regression_guard?.health_issues ?? []
  const comparison = summary.comparison || {}
  const causes = []
  for (const [cause, codes, action] of CAUSES) {
    const hits = issues.filter((issue) => codes.includes(issue.code))
    if (hits.length === 0) continue
    causes.push({
      cause,
      score: hits.reduce((score, hit) => score + (hit.severity === 'block' ? 3 : 1), 0),
      evidence: hits.map((hit) => `${hit.code}: ${hit.detail ?? hit.message}`),
      action,
    })
  }

  const hours = list(checks.timeline?.hours)
  const overloaded = hours.filter((h) => h.overloaded)
  const slow = overloaded.filter((h) => h.server_slow)
  const resized = list(summary.server_config_changes)
  const helped = list(checks.restart_effects).filter((e) => e.verdict === 'overload stopped at similar traffic')
  if (overloaded.length > 0 && slow.length >= overloaded.length / 2) {
    const evidence = [`${slow.length} of ${overloaded.length} overloaded hours slowed even the lightest cron jobs, so it was the whole server, not one query`]
    if (helped.length > 0) evidence.push(`the overload stopped at similar traffic after the restart at ${helped.map((e) => formatIst(e.restarted_at_utc)).join(', ')}`)
    if (resized.length > 0) evidence.push(`server limits changed since the previous run: ${resized.map((c) => `${c.name} ${c.previous} -> ${c.current}`).join(', ')}`)
    causes.push({
      cause: helped.length > 0 && resized.length > 0 ? 'Server was too small for the load' : 'Whole server overloaded',
      score: 3 + (helped.length > 0 ? 2 : 0) + (helped.length > 0 && resized.length > 0 ? 2 : 0),
      evidence,
      action: 'Check the CPU, memory and disk figures here, cut the queries and cron jobs with the most time, and compare the compute size.',
    })
  }

  // Traffic is a cause only if the overloaded hours were clearly busier than every healthy hour.
  const healthyPeak = Math.max(0, ...hours.filter((h) => !h.overloaded).map((h) => num(h.requests)))
  const overloadAvg = overloaded.length ? Math.round(overloaded.reduce((s, h) => s + num(h.requests), 0) / overloaded.length) : 0
  if (healthyPeak > 0 && overloadAvg > 1.3 * healthyPeak) {
    causes.push({ cause: 'Traffic spike', score: 3, evidence: [`${overloadAvg} requests/hour while overloaded; the busiest healthy hour had ${healthyPeak}`], action: 'Find the client behind the extra requests in the edge logs.' })
  }

  const topQuery = comparison.top_load?.[0]
  const share = pct(topQuery?.delta_total_ms, comparison.interval?.total_ms)
  if (share >= 30) {
    causes.push({ cause: 'One query takes most of the time', score: 3, evidence: [`query ${topQuery.queryid} used ${share}% of query time: ${String(topQuery.current_query_sample ?? '').slice(0, 80)}`], action: 'Optimise this query first.' })
  }
  if (comparison.movement_status === 'regressed') {
    causes.push({ cause: 'Queries became slower', score: 2, evidence: [`average time per call is ${comparison.latency_ratio}x the previous interval`], action: 'See the slowed queries in this report.' })
  }

  const start = overloaded.length ? Date.parse(overloaded[0].hour_utc) : NaN
  const suspects = list(checks.recent_commits).filter((c) => {
    const t = Date.parse(c.committed_at)
    return t >= start - 6 * HOUR_MS && t < start + HOUR_MS
  })

  const nowBad = issues.some(
    (i) => i.severity === 'block' && ['overload_hours', 'project_not_healthy', 'service_unhealthy', 'postgres_down', 'database_not_answering', 'cpu_high', 'memory_low', 'database_read_only', 'disk_space_low', 'connection_pool_pressure', 'queries_blocked'].includes(i.code))
  const missing = Object.entries(summary.check_status || {}).filter(([, status]) => status !== 'ok').map(([name]) => name)
  const notes = []
  if (overloaded.length > 0 && !nowBad && checks.host) notes.push('CPU, memory and disk readings were taken after the overload ended, so they do not show which one ran out. Run this audit during the next overload, before restarting.')
  if (!checks.host) notes.push('CPU, memory, swap and disk speed could not be read, so those causes are not ruled out.')
  if (missing.length > 0) notes.push(`Not checked: ${missing.join(', ')}.`)

  return {
    state: nowBad ? 'unhealthy now' : overloaded.length > 0 ? 'healthy now, overloaded earlier' : causes.length > 0 ? 'working, with warnings' : missing.length > 0 ? 'no problem found, but some checks are missing' : 'healthy',
    overload_started_utc: overloaded[0]?.hour_utc ?? null,
    causes: causes.sort((a, b) => b.score - a.score),
    commits_before_overload: suspects,
    notes,
  }
}

// ---------------------------------------------------------------- report

const cell = (value) => String(value ?? '-').replace(/\s+/g, ' ').replace(/\|/g, '\\|')
function table(headers, rows) {
  return [`| ${headers.join(' | ')} |`, `|${headers.map(() => '---').join('|')}|`, ...rows.map((row) => `| ${row.map(cell).join(' | ')} |`)]
}

export function diagnosisMarkdown(diagnosis) {
  const lines = ['## Likely Causes', '', `- State: **${diagnosis.state}**`]
  if (diagnosis.overload_started_utc) lines.push(`- First overloaded hour in the last 48h: ${formatIst(diagnosis.overload_started_utc)}`)
  lines.push('')
  if (diagnosis.causes.length === 0) lines.push('- No cause found by these checks.')
  diagnosis.causes.forEach((c, i) => {
    lines.push(`${i + 1}. **${c.cause}** (score ${c.score})`)
    c.evidence.forEach((e) => lines.push(`   - ${e}`))
    lines.push(`   - Next step: ${c.action}`)
  })
  if (diagnosis.commits_before_overload.length > 0) {
    lines.push('', 'Commits in the 6 hours before the overload began (to review, not proven causes):', '')
    diagnosis.commits_before_overload.forEach((c) => lines.push(`- ${formatIst(c.committed_at)} ${c.sha} ${c.subject}`))
  }
  if (diagnosis.notes.length > 0) lines.push('', ...diagnosis.notes.map((n) => `- Note: ${n}`))
  lines.push('')
  return lines
}

export function healthChecksMarkdown(checks) {
  const lines = []
  const section = (title, body) => lines.push(`## ${title}`, '', ...(body.length ? body : ['- unavailable']), '')
  const host = checks.host
  const usage = (u) => (u ? `CPU ${u.cpu_busy_pct}%, waiting for disk ${u.cpu_iowait_pct}%, throttled ${u.cpu_steal_pct}%, swap ${u.swap_pages_per_s} pages/s, disk busy ${u.disk_busy_pct ?? '-'}%` : 'unavailable')
  section('CPU, Memory And Disk', host
    ? [
        `- Right now (${host.live?.seconds ?? '-'}s sample): ${usage(host.live)}`,
        `- Average ${host.long_run_scope}: ${usage(host.long_run)}`,
        `- Memory: ${host.memory_available_pct ?? '-'}% of ${host.memory_total_mb ?? '-'} MB available; swap used ${host.swap_used_pct ?? '-'}%`,
        `- Load per core (5 min): ${host.load_per_core ?? '-'} on ${host.cores ?? '-'} cores`,
        ...host.disk_used_pct.map((d) => `- Disk ${d.mount}${{ '/': ' (system)', '/data': ' (database)' }[d.mount] ?? ''}: ${d.used_pct}% of ${d.size_gb} GB used`),
      ]
    : [])
  section('Supabase Services', [
    ...(checks.project_status ? [`- Project: ${checks.project_status}`] : []),
    ...(checks.compute_size ? [`- Compute size: ${checks.compute_size}`] : []),
    ...list(checks.services).map((s) => `- ${s.name}: ${s.status ?? (s.healthy ? 'healthy' : 'unhealthy')}${s.error ? ` (${s.error})` : ''}`),
  ])
  section('Hourly Timeline (IST, last 48h)', list(checks.timeline?.hours).length
    ? table(
        ['hour', 'requests', 'timeouts', '5xx', 'lock waits', 'cron not started', 'light job avg s', 'overload'],
        checks.timeline.hours.map((h) => [istMinute(h.hour_utc), h.requests, h.statement_timeouts, h.http_5xx, h.lock_waits, h.cron_not_started, h.light_job_avg_s, h.overloaded ? `YES: ${h.signals.join(', ')}` : '']),
      )
    : [])
  section('Did Each Restart Help?', list(checks.restart_effects).length
    ? table(
        ['restart (IST)', 'timeouts/h', '5xx/h', 'light job s', 'requests/h', 'verdict'],
        checks.restart_effects.map((e) => {
          const pair = (field) => (e.before ? `${e.before[field]} -> ${e.after[field]}` : '-')
          return [istMinute(e.restarted_at_utc), pair('timeouts_per_hour'), pair('errors_5xx_per_hour'), pair('light_job_avg_s'), pair('requests_per_hour'), e.verdict]
        }),
      )
    : ['- no restarts seen'])
  const s = checks.storage
  const q = checks.sessions
  section('Storage, Locks And Transactions', [
    ...(s ? [`- Databases ${s.databases_mb} MB; WAL kept for replication ${s.slot_retained_wal_mb ?? 0} MB; oldest transaction age ${s.oldest_xid_age}; invalid indexes ${s.invalid_indexes}; read-only ${checks.read_only == null ? 'unknown' : checks.read_only ? 'YES' : 'no'}`] : []),
    ...(q ? [`- Blocked queries ${q.blocked_queries}; idle in transaction ${q.idle_in_transaction}; longest transaction ${q.longest_transaction_s}s`] : []),
    ...(checks.webhook_queue ? [`- Database-to-function calls: ${checks.webhook_queue.queued} queued, ${checks.webhook_queue.failed} of ${checks.webhook_queue.responses} recent calls failed`] : []),
  ])
  section('Tables Read In Full Most Often', list(checks.full_scans).length
    ? table(['table', 'size MB', 'full scans', 'index scans', 'MB scanned'], checks.full_scans.map((t) => [t.table_name, t.table_mb, t.full_scans, t.index_scans, t.scanned_mb]))
    : checks.full_scans ? ['- none'] : [])
  section('Connections By App', list(checks.connections_by_app).length
    ? table(['role', 'app', 'connections', 'active'], checks.connections_by_app.map((c) => [c.role_name, c.app, c.connections, c.active]))
    : [])
  const minutes = list(checks.cron_minutes).slice(0, 6)
  section('Busiest Cron Minutes (last 24h)', minutes.length
    ? table(['minute of the hour', 'jobs started together', 'could not start'], minutes.map((m) => [m.minute_of_hour, m.avg_jobs_started, m.not_started]))
    : [])
  return lines
}
