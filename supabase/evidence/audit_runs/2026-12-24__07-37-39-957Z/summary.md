# Supabase Audit Cycle Summary (2026-12-24T07:37:39.957Z)

- Project ref: jmdndcphkmaljhwgzqxq
- Capture mode: automated_supabase_audit_cycle
- Top query summary: Top query 6342446368213431889 calls=95 total_ms=27191.50 mean_ms=286.23

## Query Performance (Top 10)

| queryid | calls | total_ms | mean_ms |
|---|---:|---:|---:|
| 6342446368213431889 | 95 | 27191.50 | 286.23 |
| -2858821438646119233 | 11 | 21015.43 | 1910.49 |
| -2876120296317350531 | 1402 | 19306.73 | 13.77 |
| 1540385275035270324 | 226 | 16310.93 | 72.17 |
| -4247743326902822721 | 7 | 11926.62 | 1703.80 |
| -8361959965449121669 | 95 | 9204.96 | 96.89 |
| 630388026705653856 | 161 | 7981.72 | 49.58 |
| -3352928404112355420 | 128 | 7800.39 | 60.94 |
| 1540385275035270324 | 98 | 7166.74 | 73.13 |
| -6439858680059367393 | 6 | 4995.64 | 832.61 |

## Platform Logs

- auth: status=unavailable, count=0
- edge_functions: status=unavailable, count=0
- realtime: status=unavailable, count=0
- storage: status=unavailable, count=0
- database_health: status=unavailable, count=0

## Run Comparison

- Previous run: 2026-12-24__07-37-13-400Z
- Movement status: regressed
- Delta total_ms sum: 2972.38
- Delta calls sum: 59

| queryid | delta_calls | delta_total_ms |
|---|---:|---:|
| -6439858680059367393 | 2 | 1582.23 |
| -7726440967385220442 | 1 | 814.32 |
| -2876120296317350531 | 53 | 335.59 |
| -8856799461280935852 | 1 | 222.98 |
| 7289103154537838031 | 2 | 17.26 |

## Regression Guard

- status: blocked_requires_checklist
- warn_triggered: true
- block_triggered: true
- delta_total_ms_sum: 2972.38
- insurance_drain_mean_ms: 0
- insurance_drain_mean_ms_cumulative: 0
- deploy_anchor_utc: 2026-12-24T07:33:30.000Z

## DB Health

- postgres: commits=8925, rollbacks=37, blks_hit_ratio_pct=97.79, deadlocks=0

## Performance KPIs

- slow_queries_total_time_gt_1000=28, cache_hit_rate_pct=97.13, avg_rows_per_call=2.09

## Connection Snapshot

- total_connections=22, active_connections=2, idle_connections=18, waiting_connections=21, max_connections=60

## Postgres Log Severity (Recent)

- error=0, warning=0, fatal=0, panic=0, total_records=0

## Top Postgres Errors & Warnings (Ranked by Frequency)

- No errors/warnings captured or log query unavailable.

## Top Edge Function Errors (Ranked by Frequency)

- No edge function errors captured or log query unavailable.
