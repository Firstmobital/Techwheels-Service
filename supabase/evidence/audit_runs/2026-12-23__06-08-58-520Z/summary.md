# Supabase Audit Cycle Summary (2026-12-23T06:08:58.520Z)

- Project ref: jmdndcphkmaljhwgzqxq
- Capture mode: automated_supabase_audit_cycle
- Top query summary: Top query -534437920694868153 calls=49 total_ms=2066458.74 mean_ms=42172.63

## Query Performance (Top 10)

| queryid | calls | total_ms | mean_ms |
|---|---:|---:|---:|
| -534437920694868153 | 49 | 2066458.74 | 42172.63 |
| -2876120296317350531 | 13868 | 634802.98 | 45.77 |
| 1540385275035270324 | 1144 | 176897.08 | 154.63 |
| -2858821438646119233 | 113 | 175580.41 | 1553.81 |
| 8061216058664387170 | 240 | 173928.84 | 724.70 |
| -4940625610212714371 | 94 | 151071.85 | 1607.15 |
| -3352928404112355420 | 1332 | 122471.19 | 91.95 |
| 4573242354816643163 | 576 | 108161.51 | 187.78 |
| -6327570512180762919 | 615 | 100978.14 | 164.19 |
| 7289103154537838031 | 1364 | 96038.16 | 70.41 |

## Platform Logs

- auth: status=ok, count=100
- edge_functions: status=ok, count=100
- realtime: status=ok, count=100
- storage: status=ok, count=100
- database_health: status=ok, count=100

## Run Comparison

- Previous run: 2026-12-23__05-57-43-962Z
- Movement status: regressed
- Delta total_ms sum: 252109.14
- Delta calls sum: 1815

| queryid | delta_calls | delta_total_ms |
|---|---:|---:|
| 4439120155027063849 | 113 | 50509.68 |
| -534437920694868153 | 4 | 50179.06 |
| -2876120296317350531 | 1219 | 46004.51 |
| -2858821438646119233 | 19 | 40944.43 |
| 7289103154537838031 | 139 | 19845.54 |

## Regression Guard

- status: blocked_requires_checklist
- warn_triggered: true
- block_triggered: true
- delta_total_ms_sum: 252109.14
- insurance_drain_mean_ms: 42172.63

### Production health signals

| code | severity | detail |
|---|---|---|
| insurance_drain_mean_ms_high | block | mean_ms=42172.63 |
| invoice_column_errors | block | occurrences=2010 |
| statement_timeout_log_spike | block | occurrences=582 |
| accounts_busy_recon_504 | block | occurrences=548 |

## DB Health

- postgres: commits=331775, rollbacks=9408, blks_hit_ratio_pct=99.88, deadlocks=0

## Performance KPIs

- slow_queries_total_time_gt_1000=250, cache_hit_rate_pct=99.88, avg_rows_per_call=1.78

## Connection Snapshot

- total_connections=27, active_connections=2, idle_connections=23, waiting_connections=26, max_connections=60

## Postgres Log Severity (Recent)

- error=32, warning=0, fatal=0, panic=0, total_records=100

## Top Postgres Errors & Warnings (Ranked by Frequency)

| # | occurrences | event_message |
|---|---:|---|
| 1 | 2010 | column c.invoice_number does not exist |
| 2 | 582 | canceling statement due to statement timeout |
| 3 | 238 | permission denied for table bodyshop_repair_cards |
| 4 | 196 | null value in column "job_card_id" of relation "pending_drive_uploads" violates not-null constraint |
| 5 | 182 | permission denied for table service_reception_entries |
| 6 | 99 | Session expired. |
| 7 | 85 | permission denied |
| 8 | 47 | terminating connection due to administrator command |
| 9 | 42 | the database system is shutting down |
| 10 | 32 | there is no unique or exclusion constraint matching the ON CONFLICT specification |

## Top Edge Function Errors (Ranked by Frequency)

| # | occurrences | event_message |
|---|---:|---|
| 1 | 196 | [universal-drive-upload] pending log write failed: null value in column "job_card_id" of relation "pending_drive_uploads |
| 2 | 157 | POST \| 504 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/rpc/accounts_busy_payment_reconciliation_list \| Mozilla/5. |
| 3 | 146 | POST \| 504 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/rpc/accounts_busy_payment_reconciliation_list \| Mozilla/5. |
| 4 | 109 | POST \| 504 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/rpc/accounts_busy_payment_voucher_flags \| Mozilla/5.0 (Mac |
| 5 | 89 | GET \| 503 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/ai_os_settings?select=*&id=eq.1 \| node |
| 6 | 65 | GET \| 504 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/accounts_busy_payment_ledger_imports?select=id%2Ccreated_at |
| 7 | 46 | GET \| 522 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/ai_os_settings?select=*&id=eq.1 \| node |
| 8 | 40 | POST \| 504 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/rpc/accounts_busy_payment_voucher_flags \| Mozilla/5.0 (Mac |
| 9 | 31 | GET \| 504 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/accounts_busy_payment_ledger_imports?select=id%2Ccreated_at |
| 10 | 29 | POST \| 503 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/rpc/ai_os_runner_claim_tasks \| node |
