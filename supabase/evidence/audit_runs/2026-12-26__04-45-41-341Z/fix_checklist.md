# Automated Fix Checklist (2026-12-26T04:45:41.341Z)

## Guard Status

- Status: blocked_requires_checklist
- Delta total_ms sum: 13861944.95
- Top single query delta_total_ms: 3010298.74
- Warn threshold: 2000
- Block threshold: 5000
- Block single-query threshold: 1500

## Top Regressions

| queryid | delta_calls | delta_total_ms |
|---|---:|---:|
| -2723419540261775031 | 2463 | 3010298.74 |
| -2876120296317350531 | 98511 | 2707613.22 |
| -2858821438646119233 | 1133 | 869822.91 |
| -3352928404112355420 | 5923 | 651732.68 |
| 7289103154537838031 | 8878 | 630551.52 |

## OOM Risk — Immediate Actions Required

- **39 OOM/FATAL log events detected.** Review raw_oom_logs.json.
  - Most recent: 2026-12-25T07:35:47 — terminating connection due to administrator command
- **10 queries spilling to disk.** Top: queryid=6547931043395743582 temp_blks_written=124999 mean_ms=1671.93
- **1 queries running > 30s at capture.** Consider pg_cancel_backend on runaways.
  - pid=2402 running=76116.1s state=active

## Auto-Generated Actions

- Realtime WAL polling increased; reduce duplicate subscriptions and channel fan-out.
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
