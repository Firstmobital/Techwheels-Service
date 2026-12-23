# Automated Fix Checklist (2026-12-23T06:14:52.429Z)

## Guard Status

- Status: blocked_requires_checklist
- Delta total_ms sum: 27684.05
- Top single query delta_total_ms: 50794.83
- Warn threshold: 2000
- Block threshold: 5000
- Block single-query threshold: 1500

## Top Regressions

| queryid | delta_calls | delta_total_ms |
|---|---:|---:|
| 2736689064629338972 | 120 | 50794.83 |
| -6327570512180762919 | 40 | 5613.94 |
| -2876120296317350531 | 693 | 4791.19 |
| 1564721872035833185 | 3 | 3397.83 |
| -3352928404112355420 | 61 | 2969.45 |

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
