# Automated Fix Checklist (2026-12-24T07:36:40.958Z)

## Guard Status

- Status: blocked_requires_checklist
- Delta total_ms sum: 111167.03
- Top single query delta_total_ms: 20583.09
- Warn threshold: 2000
- Block threshold: 5000
- Block single-query threshold: 1500

## Top Regressions

| queryid | delta_calls | delta_total_ms |
|---|---:|---:|
| -2858821438646119233 | 10 | 20583.09 |
| 6342446368213431889 | 87 | 18976.3 |
| -2876120296317350531 | 931 | 14398.65 |
| -4247743326902822721 | 5 | 9948.93 |
| -8361959965449121669 | 88 | 9043.69 |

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
