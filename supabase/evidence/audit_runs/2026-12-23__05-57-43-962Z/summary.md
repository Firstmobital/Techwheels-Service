# Supabase Audit Cycle Summary (2026-12-23T05:57:43.962Z)

- Project ref: jmdndcphkmaljhwgzqxq
- Capture mode: automated_supabase_audit_cycle
- Top query summary: Top query -534437920694868153 calls=45 total_ms=2016279.68 mean_ms=44806.22

## Query Performance (Top 10)

| queryid | calls | total_ms | mean_ms |
|---|---:|---:|---:|
| -534437920694868153 | 45 | 2016279.68 | 44806.22 |
| -2876120296317350531 | 12649 | 588798.47 | 46.55 |
| 8061216058664387170 | 240 | 173928.84 | 724.70 |
| 1540385275035270324 | 1031 | 160513.78 | 155.69 |
| -2858821438646119233 | 94 | 134635.98 | 1432.30 |
| -4940625610212714371 | 86 | 133999.12 | 1558.13 |
| -3352928404112355420 | 1229 | 111990.76 | 91.12 |
| 4573242354816643163 | 576 | 108161.51 | 187.78 |
| -6327570512180762919 | 551 | 88401.14 | 160.44 |
| -7519959885126554081 | 180 | 81177.26 | 450.98 |

## Platform Logs

- auth: status=ok, count=100
- edge_functions: status=ok, count=100
- realtime: status=ok, count=100
- storage: status=ok, count=100
- database_health: status=ok, count=100

## Run Comparison

- Previous run: 2026-08-27__04-13-07-586Z
- Movement status: improved
- Delta total_ms sum: -161094798.85
- Delta calls sum: -3556049

| queryid | delta_calls | delta_total_ms |
|---|---:|---:|
| -534437920694868153 | 45 | 2016279.68 |
| 8061216058664387170 | 240 | 173928.84 |
| -2858821438646119233 | 94 | 134635.98 |
| -4940625610212714371 | 86 | 133999.12 |
| -3352928404112355420 | 1229 | 111990.76 |

## Regression Guard

- status: ok
- warn_triggered: false
- block_triggered: false
- delta_total_ms_sum: -161094798.85

## DB Health

- postgres: commits=323571, rollbacks=9356, blks_hit_ratio_pct=99.88, deadlocks=0

## Performance KPIs

- slow_queries_total_time_gt_1000=241, cache_hit_rate_pct=99.88, avg_rows_per_call=1.79

## Connection Snapshot

- total_connections=29, active_connections=15, idle_connections=12, waiting_connections=18, max_connections=60

## Postgres Log Severity (Recent)

- error=10, warning=1, fatal=0, panic=0, total_records=100

## Top Postgres Errors & Warnings (Ranked by Frequency)

| # | occurrences | event_message |
|---|---:|---|
| 1 | 2010 | column c.invoice_number does not exist |
| 2 | 548 | canceling statement due to statement timeout |
| 3 | 240 | permission denied for table bodyshop_repair_cards |
| 4 | 194 | null value in column "job_card_id" of relation "pending_drive_uploads" violates not-null constraint |
| 5 | 181 | permission denied for table service_reception_entries |
| 6 | 97 | Session expired. |
| 7 | 81 | permission denied |
| 8 | 40 | terminating connection due to administrator command |
| 9 | 39 | the database system is shutting down |
| 10 | 32 | there is no unique or exclusion constraint matching the ON CONFLICT specification |

## Top Edge Function Errors (Ranked by Frequency)

| # | occurrences | event_message |
|---|---:|---|
| 1 | 194 | [universal-drive-upload] pending log write failed: null value in column "job_card_id" of relation "pending_drive_uploads |
| 2 | 157 | POST \| 504 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/rpc/accounts_busy_payment_reconciliation_list \| Mozilla/5. |
| 3 | 146 | POST \| 504 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/rpc/accounts_busy_payment_reconciliation_list \| Mozilla/5. |
| 4 | 109 | POST \| 504 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/rpc/accounts_busy_payment_voucher_flags \| Mozilla/5.0 (Mac |
| 5 | 87 | GET \| 503 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/ai_os_settings?select=*&id=eq.1 \| node |
| 6 | 65 | GET \| 504 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/accounts_busy_payment_ledger_imports?select=id%2Ccreated_at |
| 7 | 43 | GET \| 522 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/ai_os_settings?select=*&id=eq.1 \| node |
| 8 | 40 | POST \| 504 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/rpc/accounts_busy_payment_voucher_flags \| Mozilla/5.0 (Mac |
| 9 | 31 | GET \| 504 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/accounts_busy_payment_ledger_imports?select=id%2Ccreated_at |
| 10 | 29 | POST \| 503 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/rpc/ai_os_runner_claim_tasks \| node |
