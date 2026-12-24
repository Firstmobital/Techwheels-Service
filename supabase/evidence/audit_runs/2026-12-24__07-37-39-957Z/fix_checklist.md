# Automated Fix Checklist (2026-12-24T07:37:39.957Z)

## Guard Status

- Status: blocked_requires_checklist
- Delta total_ms sum: 2972.38
- Top single query delta_total_ms: 1582.23
- Warn threshold: 2000
- Block threshold: 5000
- Block single-query threshold: 1500

## Top Regressions

| queryid | delta_calls | delta_total_ms |
|---|---:|---:|
| -6439858680059367393 | 2 | 1582.23 |
| -7726440967385220442 | 1 | 814.32 |
| -2876120296317350531 | 53 | 335.59 |
| -8856799461280935852 | 1 | 222.98 |
| 7289103154537838031 | 2 | 17.26 |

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
