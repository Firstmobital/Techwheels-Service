# Supabase Audit Cycle Summary (2026-12-23T06:16:00.698Z)

- Project ref: jmdndcphkmaljhwgzqxq
- Capture mode: automated_supabase_audit_cycle
- Top query summary: Top query -534437920694868153 calls=53 total_ms=2066493.17 mean_ms=38990.44

## Query Performance (Top 10)

| queryid | calls | total_ms | mean_ms |
|---|---:|---:|---:|
| -534437920694868153 | 53 | 2066493.17 | 38990.44 |
| -2876120296317350531 | 14670 | 653307.83 | 44.53 |
| 1540385275035270324 | 1154 | 179561.51 | 155.60 |
| -2858821438646119233 | 114 | 175842.61 | 1542.48 |
| 8061216058664387170 | 240 | 173928.84 | 724.70 |
| -4940625610212714371 | 98 | 152533.34 | 1556.46 |
| -3352928404112355420 | 1394 | 125453.17 | 90.00 |
| -6327570512180762919 | 675 | 110088.69 | 163.09 |
| 4573242354816643163 | 576 | 108161.51 | 187.78 |
| 7289103154537838031 | 1460 | 96917.52 | 66.38 |

## Platform Logs

- auth: status=ok, count=100
- edge_functions: status=ok, count=100
- realtime: status=ok, count=100
- storage: status=ok, count=100
- database_health: status=ok, count=100

## Run Comparison

- Previous run: 2026-12-23__06-14-52-429Z
- Movement status: regressed
- Delta total_ms sum: 20849.67
- Delta calls sum: 164

| queryid | delta_calls | delta_total_ms |
|---|---:|---:|
| -2876120296317350531 | 109 | 13713.66 |
| -6327570512180762919 | 20 | 3496.61 |
| -2310867139244492066 | 4 | 1037.19 |
| 1564721872035833185 | 1 | 889.61 |
| 1540385275035270324 | 2 | 510.17 |

## Regression Guard

- status: blocked_requires_checklist
- warn_triggered: true
- block_triggered: true
- delta_total_ms_sum: 20849.67
- insurance_drain_mean_ms: 38990.44
- insurance_drain_mean_ms_cumulative: 38990.44

### Production health signals

| code | severity | detail |
|---|---|---|
| insurance_drain_cron_healthy | info | pg_cron deferred drain runs are sub-second; cumulative pg_stat mean is legacy pre-0270. |
| invoice_column_errors | historical | occurrences=2010 (rolling_24h) |

## DB Health

- postgres: commits=336397, rollbacks=9419, blks_hit_ratio_pct=99.87, deadlocks=0

## Performance KPIs

- slow_queries_total_time_gt_1000=251, cache_hit_rate_pct=99.87, avg_rows_per_call=1.78

## Connection Snapshot

- total_connections=27, active_connections=3, idle_connections=22, waiting_connections=25, max_connections=60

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
