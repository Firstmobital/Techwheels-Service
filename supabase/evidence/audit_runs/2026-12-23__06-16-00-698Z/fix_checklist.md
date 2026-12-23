# Automated Fix Checklist (2026-12-23T06:16:00.698Z)

## Guard Status

- Status: blocked_requires_checklist
- Delta total_ms sum: 20849.67
- Top single query delta_total_ms: 13713.66
- Warn threshold: 2000
- Block threshold: 5000
- Block single-query threshold: 1500

## Top Regressions

| queryid | delta_calls | delta_total_ms |
|---|---:|---:|
| -2876120296317350531 | 109 | 13713.66 |
| -6327570512180762919 | 20 | 3496.61 |
| -2310867139244492066 | 4 | 1037.19 |
| 1564721872035833185 | 1 | 889.61 |
| 1540385275035270324 | 2 | 510.17 |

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
