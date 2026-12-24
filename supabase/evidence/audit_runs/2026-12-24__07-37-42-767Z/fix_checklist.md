# Automated Fix Checklist (2026-12-24T07:37:42.767Z)

## Guard Status

- Status: blocked_requires_checklist
- Delta total_ms sum: 1617.13
- Top single query delta_total_ms: 1579.07
- Warn threshold: 2000
- Block threshold: 5000
- Block single-query threshold: 1500

## Top Regressions

| queryid | delta_calls | delta_total_ms |
|---|---:|---:|
| -6439858680059367393 | 2 | 1579.07 |
| -2876120296317350531 | 5 | 34.48 |
| 7289103154537838031 | 1 | 3.58 |

## Auto-Generated Actions

- Realtime WAL polling increased; reduce duplicate subscriptions and channel fan-out.
- Postgres statement timeouts increased; reduce pg_cron batch sizes and add indexes for hot refresh/sync paths.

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
