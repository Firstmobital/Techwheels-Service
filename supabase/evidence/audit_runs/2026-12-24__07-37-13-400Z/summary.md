# Supabase Audit Cycle Summary (2026-12-24T07:37:13.400Z)

- Project ref: jmdndcphkmaljhwgzqxq
- Capture mode: automated_supabase_audit_cycle
- Top query summary: Top query 6342446368213431889 calls=95 total_ms=27191.50 mean_ms=286.23

## Query Performance (Top 10)

| queryid | calls | total_ms | mean_ms |
|---|---:|---:|---:|
| 6342446368213431889 | 95 | 27191.50 | 286.23 |
| -2858821438646119233 | 11 | 21015.43 | 1910.49 |
| -2876120296317350531 | 1349 | 18971.14 | 14.06 |
| 1540385275035270324 | 226 | 16310.93 | 72.17 |
| -4247743326902822721 | 7 | 11926.62 | 1703.80 |
| -8361959965449121669 | 95 | 9204.96 | 96.89 |
| 630388026705653856 | 161 | 7981.72 | 49.58 |
| -3352928404112355420 | 128 | 7800.39 | 60.94 |
| 1540385275035270324 | 98 | 7166.74 | 73.13 |
| 7289103154537838031 | 130 | 4521.87 | 34.78 |

## Platform Logs

- auth: status=unavailable, count=0
- edge_functions: status=unavailable, count=0
- realtime: status=unavailable, count=0
- storage: status=unavailable, count=0
- database_health: status=unavailable, count=0

## Run Comparison

- Previous run: 2026-12-24__07-36-40-958Z
- Movement status: regressed
- Delta total_ms sum: 12127.75
- Delta calls sum: 79

| queryid | delta_calls | delta_total_ms |
|---|---:|---:|
| 6342446368213431889 | 8 | 8215.2 |
| -6439858680059367393 | 2 | 1806.53 |
| -2723419540261775031 | 12 | 1518.82 |
| -2876120296317350531 | 61 | 1498.54 |
| -8361959965449121669 | 7 | 161.27 |

## Regression Guard

- status: blocked_requires_checklist
- warn_triggered: true
- block_triggered: true
- delta_total_ms_sum: 12127.75
- insurance_drain_mean_ms: 0
- insurance_drain_mean_ms_cumulative: 0
- deploy_anchor_utc: 2026-12-24T07:33:30.000Z

## Postgres errors since deploy anchor (fresh)

| # | occurrences | event_message |
|---|---:|---|
| 1 | 5 | INSERT is not allowed in a non-volatile function |
| 2 | 2 | Session expired. |
| 3 | 2 | canceling statement due to statement timeout |
| 4 | 1 | Invalid mobile number. |
| 5 | 1 | permission denied for function list_reception_pickup_due |
| 6 | 1 | missing FROM-clause entry for table "cron" |
| 7 | 1 | permission denied for function get_nav_badges |
| 8 | 1 | function public.payment_inbox_list_dos(p_state => text, p_search => text, p_limit => integer, p_offset => integer) is no |

## DB Health

- postgres: commits=8689, rollbacks=35, blks_hit_ratio_pct=98.35, deadlocks=0

## Performance KPIs

- slow_queries_total_time_gt_1000=28, cache_hit_rate_pct=97.76, avg_rows_per_call=1.90

## Connection Snapshot

- total_connections=25, active_connections=4, idle_connections=19, waiting_connections=23, max_connections=60

## Postgres Log Severity (Recent)

- error=0, warning=0, fatal=0, panic=0, total_records=0

## Top Postgres Errors & Warnings (Ranked by Frequency)

- No errors/warnings captured or log query unavailable.

## Top Edge Function Errors (Ranked by Frequency)

- No edge function errors captured or log query unavailable.
