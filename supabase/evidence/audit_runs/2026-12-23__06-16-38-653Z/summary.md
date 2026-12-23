# Supabase Audit Cycle Summary (2026-12-23T06:16:38.653Z)

- Project ref: jmdndcphkmaljhwgzqxq
- Capture mode: automated_supabase_audit_cycle
- Top query summary: Top query -534437920694868153 calls=53 total_ms=2066493.17 mean_ms=38990.44

## Query Performance (Top 10)

| queryid | calls | total_ms | mean_ms |
|---|---:|---:|---:|
| -534437920694868153 | 53 | 2066493.17 | 38990.44 |
| -2876120296317350531 | 14745 | 653743.64 | 44.34 |
| 1540385275035270324 | 1154 | 179561.51 | 155.60 |
| -2858821438646119233 | 115 | 176078.05 | 1531.11 |
| 8061216058664387170 | 240 | 173928.84 | 724.70 |
| -4940625610212714371 | 98 | 152533.34 | 1556.46 |
| -3352928404112355420 | 1399 | 125597.74 | 89.78 |
| -6327570512180762919 | 675 | 110088.69 | 163.09 |
| 4573242354816643163 | 576 | 108161.51 | 187.78 |
| 7289103154537838031 | 1466 | 96943.38 | 66.13 |

## Platform Logs

- auth: status=unavailable, count=0
- edge_functions: status=unavailable, count=0
- realtime: status=ok, count=100
- storage: status=ok, count=100
- database_health: status=unavailable, count=0

## Run Comparison

- Previous run: 2026-12-23__06-16-00-698Z
- Movement status: regressed
- Delta total_ms sum: 845.06
- Delta calls sum: 88

| queryid | delta_calls | delta_total_ms |
|---|---:|---:|
| -2876120296317350531 | 75 | 435.81 |
| -2858821438646119233 | 1 | 235.44 |
| -3352928404112355420 | 5 | 144.57 |
| 7289103154537838031 | 6 | 25.86 |
| 2736689064629338972 | 1 | 3.38 |

## Regression Guard

- status: ok
- warn_triggered: false
- block_triggered: false
- delta_total_ms_sum: 845.06
- insurance_drain_mean_ms: 38990.44
- insurance_drain_mean_ms_cumulative: 38990.44

### Production health signals

| code | severity | detail |
|---|---|---|
| insurance_drain_cron_healthy | info | pg_cron deferred drain runs are sub-second; cumulative pg_stat mean is legacy pre-0270. |
| invoice_column_errors | historical | occurrences=2010 (rolling_24h) |

## DB Health

- postgres: commits=336799, rollbacks=9419, blks_hit_ratio_pct=99.85, deadlocks=0

## Performance KPIs

- slow_queries_total_time_gt_1000=252, cache_hit_rate_pct=99.85, avg_rows_per_call=1.78

## Connection Snapshot

- total_connections=29, active_connections=4, idle_connections=23, waiting_connections=28, max_connections=60

## Postgres Log Severity (Recent)

- error=0, warning=0, fatal=0, panic=0, total_records=0

## Top Postgres Errors & Warnings (Ranked by Frequency)

| # | occurrences | event_message |
|---|---:|---|
| 1 | 2010 | column c.invoice_number does not exist |
| 2 | 582 | canceling statement due to statement timeout |
| 3 | 239 | permission denied for table bodyshop_repair_cards |
| 4 | 197 | null value in column "job_card_id" of relation "pending_drive_uploads" violates not-null constraint |
| 5 | 182 | permission denied for table service_reception_entries |
| 6 | 99 | Session expired. |
| 7 | 85 | permission denied |
| 8 | 47 | terminating connection due to administrator command |
| 9 | 42 | the database system is shutting down |
| 10 | 32 | there is no unique or exclusion constraint matching the ON CONFLICT specification |

## Top Edge Function Errors (Ranked by Frequency)

- No edge function errors captured or log query unavailable.
