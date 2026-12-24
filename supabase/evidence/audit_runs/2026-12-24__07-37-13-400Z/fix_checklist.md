# Automated Fix Checklist (2026-12-24T07:37:13.400Z)

## Guard Status

- Status: blocked_requires_checklist
- Delta total_ms sum: 12127.75
- Top single query delta_total_ms: 8215.2
- Warn threshold: 2000
- Block threshold: 5000
- Block single-query threshold: 1500

## Top Regressions

| queryid | delta_calls | delta_total_ms |
|---|---:|---:|
| 6342446368213431889 | 8 | 8215.2 |
| -6439858680059367393 | 2 | 1806.53 |
| -2723419540261775031 | 12 | 1518.82 |
| -2876120296317350531 | 61 | 1498.54 |
| -8361959965449121669 | 7 | 161.27 |

## Auto-Generated Actions

- Realtime WAL polling increased; reduce duplicate subscriptions and channel fan-out.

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
