# Automated Fix Checklist (2026-12-23T07:10:18.556Z)

## Guard Status

- Status: warn_checklist_recommended
- Delta total_ms sum: 952301.17
- Top single query delta_total_ms: 274406.42
- Warn threshold: 2000
- Block threshold: 5000
- Block single-query threshold: 1500

## Top Regressions

| queryid | delta_calls | delta_total_ms |
|---|---:|---:|
| -2876120296317350531 | 5742 | 274406.42 |
| -517227171600064994 | 3 | 123022.92 |
| -6327570512180762919 | 557 | 99525.79 |
| -2636573293706244744 | 440 | 92205.91 |
| 4439120155027063849 | 172 | 72865.51 |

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
