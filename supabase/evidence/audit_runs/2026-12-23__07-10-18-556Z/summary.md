# Supabase Audit Cycle Summary (2026-12-23T07:10:18.556Z)

- Project ref: jmdndcphkmaljhwgzqxq
- Capture mode: automated_supabase_audit_cycle
- Top query summary: Top query -534437920694868153 calls=72 total_ms=2066926.15 mean_ms=28707.31

## Query Performance (Top 10)

| queryid | calls | total_ms | mean_ms |
|---|---:|---:|---:|
| -534437920694868153 | 72 | 2066926.15 | 28707.31 |
| -2876120296317350531 | 20567 | 928694.11 | 45.15 |
| 1540385275035270324 | 1544 | 288945.22 | 187.14 |
| -2858821438646119233 | 180 | 220648.57 | 1225.83 |
| -6327570512180762919 | 1264 | 214612.50 | 169.79 |
| -4940625610212714371 | 166 | 201729.44 | 1215.24 |
| -3352928404112355420 | 2330 | 186035.71 | 79.84 |
| 8061216058664387170 | 240 | 173928.84 | 724.70 |
| 1540385275035270324 | 679 | 140533.97 | 206.97 |
| 630388026705653856 | 1128 | 139233.62 | 123.43 |

## Platform Logs

- auth: status=ok, count=100
- edge_functions: status=ok, count=100
- realtime: status=ok, count=100
- storage: status=ok, count=100
- database_health: status=ok, count=100

## Run Comparison

- Previous run: 2026-12-23__06-17-19-504Z
- Movement status: regressed
- Delta total_ms sum: 952301.17
- Delta calls sum: 9137

| queryid | delta_calls | delta_total_ms |
|---|---:|---:|
| -2876120296317350531 | 5742 | 274406.42 |
| -517227171600064994 | 3 | 123022.92 |
| -6327570512180762919 | 557 | 99525.79 |
| -2636573293706244744 | 440 | 92205.91 |
| 4439120155027063849 | 172 | 72865.51 |

## Regression Guard

- status: warn_checklist_recommended
- warn_triggered: true
- block_triggered: false
- delta_total_ms_sum: 952301.17
- insurance_drain_mean_ms: 22.79
- insurance_drain_mean_ms_cumulative: 28707.31
- deploy_anchor_utc: 2026-12-23T06:10:00.000Z

### Production health signals

| code | severity | detail |
|---|---|---|
| insurance_drain_cron_healthy | info | pg_cron deferred drain runs are sub-second; cumulative pg_stat mean is legacy pre-0270. |
| invoice_column_errors | historical | occurrences=2010 (rolling_24h) |

## Postgres errors since deploy anchor (fresh)

| # | occurrences | event_message |
|---|---:|---|
| 1 | 30 | null value in column "job_card_id" of relation "pending_drive_uploads" violates not-null constraint |
| 2 | 13 | canceling statement due to statement timeout |
| 3 | 6 | permission denied for table bodyshop_repair_cards |
| 4 | 4 | Session expired. |
| 5 | 2 | permission denied for table service_reception_entries |
| 6 | 2 | permission denied for function list_reception_pickup_due |
| 7 | 2 | permission denied for function get_nav_badges |
| 8 | 2 | permission denied for table employee_master |

## DB Health

- postgres: commits=371177, rollbacks=9561, blks_hit_ratio_pct=99.78, deadlocks=0

## Performance KPIs

- slow_queries_total_time_gt_1000=290, cache_hit_rate_pct=99.76, avg_rows_per_call=1.72

## Connection Snapshot

- total_connections=37, active_connections=3, idle_connections=32, waiting_connections=35, max_connections=60

## Postgres Log Severity (Recent)

- error=8, warning=0, fatal=0, panic=0, total_records=100

## Top Postgres Errors & Warnings (Ranked by Frequency)

| # | occurrences | event_message |
|---|---:|---|
| 1 | 2010 | column c.invoice_number does not exist |
| 2 | 583 | canceling statement due to statement timeout |
| 3 | 222 | null value in column "job_card_id" of relation "pending_drive_uploads" violates not-null constraint |
| 4 | 200 | permission denied for table bodyshop_repair_cards |
| 5 | 141 | permission denied for table service_reception_entries |
| 6 | 99 | Session expired. |
| 7 | 82 | permission denied |
| 8 | 47 | terminating connection due to administrator command |
| 9 | 42 | the database system is shutting down |
| 10 | 26 | permission denied for table technician_assignments |

## Top Edge Function Errors (Ranked by Frequency)

| # | occurrences | event_message |
|---|---:|---|
| 1 | 222 | [universal-drive-upload] pending log write failed: null value in column "job_card_id" of relation "pending_drive_uploads |
| 2 | 157 | POST \| 504 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/rpc/accounts_busy_payment_reconciliation_list \| Mozilla/5. |
| 3 | 146 | POST \| 504 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/rpc/accounts_busy_payment_reconciliation_list \| Mozilla/5. |
| 4 | 109 | POST \| 504 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/rpc/accounts_busy_payment_voucher_flags \| Mozilla/5.0 (Mac |
| 5 | 89 | GET \| 503 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/ai_os_settings?select=*&id=eq.1 \| node |
| 6 | 65 | GET \| 504 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/accounts_busy_payment_ledger_imports?select=id%2Ccreated_at |
| 7 | 46 | GET \| 522 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/ai_os_settings?select=*&id=eq.1 \| node |
| 8 | 40 | POST \| 504 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/rpc/accounts_busy_payment_voucher_flags \| Mozilla/5.0 (Mac |
| 9 | 31 | GET \| 504 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/accounts_busy_payment_ledger_imports?select=id%2Ccreated_at |
| 10 | 29 | POST \| 503 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/rpc/ai_os_runner_claim_tasks \| node |
