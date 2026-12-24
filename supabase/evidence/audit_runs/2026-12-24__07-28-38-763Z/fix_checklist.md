# Automated Fix Checklist (2026-12-24T07:28:38.763Z)

## Guard Status

- Status: blocked_requires_checklist
- Delta total_ms sum: -5602138.49
- Top single query delta_total_ms: 3126.55
- Warn threshold: 2000
- Block threshold: 5000
- Block single-query threshold: 1500

## Top Regressions

| queryid | delta_calls | delta_total_ms |
|---|---:|---:|
| -7726440967385220442 | 3 | 3126.55 |
| 6122073263884814292 | 2 | 2104.74 |
| -3870254262842948165 | 2 | 2089.04 |
| -4247743326902822721 | 2 | 1977.69 |
| -5708723254081763768 | 1 | 1818.91 |

## Auto-Generated Actions

- Continue monitoring and prioritize top delta_total_ms queryids in next patch batch.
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
