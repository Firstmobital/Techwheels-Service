# Automated Fix Checklist (2026-12-23T06:08:58.520Z)

## Guard Status

- Status: blocked_requires_checklist
- Delta total_ms sum: 252109.14
- Top single query delta_total_ms: 50509.68
- Warn threshold: 2000
- Block threshold: 5000
- Block single-query threshold: 1500

## Top Regressions

| queryid | delta_calls | delta_total_ms |
|---|---:|---:|
| 4439120155027063849 | 113 | 50509.68 |
| -534437920694868153 | 4 | 50179.06 |
| -2876120296317350531 | 1219 | 46004.51 |
| -2858821438646119233 | 19 | 40944.43 |
| 7289103154537838031 | 139 | 19845.54 |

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
