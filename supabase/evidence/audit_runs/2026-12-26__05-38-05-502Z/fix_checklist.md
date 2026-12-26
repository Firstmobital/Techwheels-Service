# Automated Fix Checklist (2026-12-26T05:38:05.502Z)

## Guard Status

- Status: blocked_requires_checklist
- Avg time per call vs previous interval: not comparable yet
- Warn / block ratio: 1.25x / 2x
- Extra time from the most slowed query: 0 ms

## Likely Causes

- State: **healthy now, overloaded earlier**
- First overloaded hour in the last 48h: 2026-12-24T06:00:00.000Z

1. **Whole server overloaded** (score 5)
   - 10 of 11 overloaded hours slowed even the lightest cron jobs, so it was the whole server, not one query
   - the overload stopped at similar traffic after the restart at 2026-12-25T07:35:47.841Z
   - Next step: Check the CPU, memory and disk figures here, cut the queries and cron jobs with the most time, and compare the compute size.
2. **Cron jobs crowd the server** (score 4)
   - cron_startup_timeouts: 166 cron runs could not start in 24h
   - cron_jobs_collide: 76 job starts failed at minutes 0, 10, 20, 22, 25, 35, 38, 50, 55, where 8 or more jobs start together
   - Next step: Spread the schedules over different minutes.
3. **Locks and open transactions** (score 2)
   - lock_waits: 140 in 48h
   - deadlocks: 3 in 48h
   - Next step: Find the blocking query and shorten its transaction.
4. **Disk full or read-only** (score 1)
   - disk_space_low: / 82.9% full
   - Next step: Free space or enlarge the disk before anything else.

Commits in the 6 hours before the overload began (to review, not proven causes):

- 2026-12-24T11:50:41+05:30 143c361b Changes by Vinod
- 2026-12-24T10:56:06+05:30 7c26b27f Changes by Sohan

- Note: CPU, memory and disk readings were taken after the overload ended, so they do not show which one ran out. Run this audit during the next overload, before restarting.

## Health Signals To Fix

- **statement_timeout_log_spike** (block): Postgres statement timeouts since deploy anchor are elevated.
- **server_restarted** (warn): The database server restarted. 2 restart(s): 2026-12-25T05:40:12.950Z, 2026-12-25T07:35:47.841Z
- **cron_startup_timeouts** (block): pg_cron could not start jobs in time; the server was overloaded. 166 cron runs could not start in 24h
- **cron_job_always_failing** (warn): These cron jobs failed on every run in the last 8 days. no success in 8 days: all-service-data-closed-job-winner-sync-daily-ist, booking-source-sync-daily-ist-plus1h
- **cron_job_missed** (warn): These cron jobs failed on every run in the last 24 hours. no success in 24h: ew-renewal-reminder-daily-ist
- **disk_space_low** (warn): A full disk puts the database into read-only mode. / 82.9% full
- **cron_jobs_collide** (warn): Too many cron jobs start in the same minute. 76 job starts failed at minutes 0, 10, 20, 22, 25, 35, 38, 50, 55, where 8 or more jobs start together
- **overload_hours** (warn): The server was overloaded earlier in the last 48 hours. 11 of 49 hours, last 2026-12-25T07:00:00.000Z
- **lock_waits** (warn): Queries waited more than a second for locks. 140 in 48h
- **deadlocks** (warn): Transactions blocked each other and were cancelled. 3 in 48h
- **work_mem_spill_heavy** (warn): A query is spilling heavily to disk (work_mem pressure).

## Slowed Queries

- none measured

## Memory And Long-Running Queries

- **10 queries spilling to disk.** Top: queryid=6547931043395743582 temp_blks_written=124999 mean_ms=1671.93

## Auto-Generated Actions

- No comparable earlier interval yet; the next run will show whether latency moved.
- Postgres statement timeouts increased; reduce pg_cron batch sizes and add indexes for hot refresh/sync paths.
- Postgres missing-relation errors in logs; verify function/table identifiers match live schema (quoted vs lowercase names).

## Validation SQL

```sql
SELECT
  queryid,
  calls,
  round(total_exec_time::numeric, 2) AS total_ms,
  round(mean_exec_time::numeric, 2) AS mean_ms
FROM extensions.pg_stat_statements
ORDER BY total_exec_time DESC
LIMIT 25;
```
