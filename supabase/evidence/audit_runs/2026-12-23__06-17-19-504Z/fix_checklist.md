# Automated Fix Checklist (2026-12-23T06:17:19.504Z)

## Guard Status

- Status: warn_checklist_recommended
- Delta total_ms sum: 6808.64
- Top single query delta_total_ms: 4998.02
- Warn threshold: 2000
- Block threshold: 5000
- Block single-query threshold: 1500

## Top Regressions

| queryid | delta_calls | delta_total_ms |
|---|---:|---:|
| -6327570512180762919 | 32 | 4998.02 |
| -3352928404112355420 | 29 | 1125.21 |
| -2876120296317350531 | 80 | 544.05 |
| 2487335421162510675 | 1 | 57.71 |
| -7519959885126554081 | 1 | 42.85 |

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
