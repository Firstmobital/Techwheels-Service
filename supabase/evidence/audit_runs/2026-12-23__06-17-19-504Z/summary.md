# Supabase Audit Cycle Summary (2026-12-23T06:17:19.504Z)

- Project ref: jmdndcphkmaljhwgzqxq
- Capture mode: automated_supabase_audit_cycle
- Top query summary: Top query -534437920694868153 calls=53 total_ms=2066493.17 mean_ms=38990.44

## Query Performance (Top 10)

| queryid | calls | total_ms | mean_ms |
|---|---:|---:|---:|
| -534437920694868153 | 53 | 2066493.17 | 38990.44 |
| -2876120296317350531 | 14825 | 654287.69 | 44.13 |
| 1540385275035270324 | 1154 | 179561.51 | 155.60 |
| -2858821438646119233 | 115 | 176078.05 | 1531.11 |
| 8061216058664387170 | 240 | 173928.84 | 724.70 |
| -4940625610212714371 | 98 | 152533.34 | 1556.46 |
| -3352928404112355420 | 1428 | 126722.95 | 88.74 |
| -6327570512180762919 | 707 | 115086.71 | 162.78 |
| 4573242354816643163 | 576 | 108161.51 | 187.78 |
| 7289103154537838031 | 1474 | 96984.18 | 65.80 |

## Platform Logs

- auth: status=ok, count=100
- edge_functions: status=ok, count=100
- realtime: status=ok, count=100
- storage: status=ok, count=100
- database_health: status=ok, count=100

## Run Comparison

- Previous run: 2026-12-23__06-16-38-653Z
- Movement status: regressed
- Delta total_ms sum: 6808.64
- Delta calls sum: 151

| queryid | delta_calls | delta_total_ms |
|---|---:|---:|
| -6327570512180762919 | 32 | 4998.02 |
| -3352928404112355420 | 29 | 1125.21 |
| -2876120296317350531 | 80 | 544.05 |
| 2487335421162510675 | 1 | 57.71 |
| -7519959885126554081 | 1 | 42.85 |

## Regression Guard

- status: warn_checklist_recommended
- warn_triggered: true
- block_triggered: false
- delta_total_ms_sum: 6808.64
- insurance_drain_mean_ms: 38990.44
- insurance_drain_mean_ms_cumulative: 38990.44
- deploy_anchor_utc: 2026-12-23T06:10:00.000Z

### Production health signals

| code | severity | detail |
|---|---|---|
| insurance_drain_cron_healthy | info | pg_cron deferred drain runs are sub-second; cumulative pg_stat mean is legacy pre-0270. |
| invoice_column_errors | historical | occurrences=2010 (rolling_24h) |

## Postgres errors since deploy anchor (fresh)

| # | occurrences | event_message |
|---|---:|---|
| 1 | 1 | no customer due or refund to post against |
| 2 | 1 | column "jobname" does not exist |
| 3 | 1 | permission denied for table bodyshop_repair_cards |
| 4 | 1 | null value in column "job_card_id" of relation "pending_drive_uploads" violates not-null constraint |
| 5 | 1 | permission denied for function accounts_busy_payment_reconciliation_list |

## DB Health

- postgres: commits=337266, rollbacks=9419, blks_hit_ratio_pct=99.84, deadlocks=0

## Performance KPIs

- slow_queries_total_time_gt_1000=252, cache_hit_rate_pct=99.84, avg_rows_per_call=1.78

## Connection Snapshot

- total_connections=29, active_connections=4, idle_connections=23, waiting_connections=28, max_connections=60

## Postgres Log Severity (Recent)

- error=1, warning=0, fatal=0, panic=0, total_records=100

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

| # | occurrences | event_message |
|---|---:|---|
| 1 | 197 | [universal-drive-upload] pending log write failed: null value in column "job_card_id" of relation "pending_drive_uploads |
| 2 | 157 | POST \| 504 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/rpc/accounts_busy_payment_reconciliation_list \| Mozilla/5. |
| 3 | 146 | POST \| 504 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/rpc/accounts_busy_payment_reconciliation_list \| Mozilla/5. |
| 4 | 109 | POST \| 504 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/rpc/accounts_busy_payment_voucher_flags \| Mozilla/5.0 (Mac |
| 5 | 89 | GET \| 503 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/ai_os_settings?select=*&id=eq.1 \| node |
| 6 | 65 | GET \| 504 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/accounts_busy_payment_ledger_imports?select=id%2Ccreated_at |
| 7 | 46 | GET \| 522 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/ai_os_settings?select=*&id=eq.1 \| node |
| 8 | 40 | POST \| 504 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/rpc/accounts_busy_payment_voucher_flags \| Mozilla/5.0 (Mac |
| 9 | 31 | GET \| 504 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/accounts_busy_payment_ledger_imports?select=id%2Ccreated_at |
| 10 | 29 | POST \| 503 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/rpc/ai_os_runner_claim_tasks \| node |
