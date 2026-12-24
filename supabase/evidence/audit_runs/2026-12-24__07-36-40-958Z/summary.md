# Supabase Audit Cycle Summary (2026-12-24T07:36:40.958Z)

- Project ref: jmdndcphkmaljhwgzqxq
- Capture mode: automated_supabase_audit_cycle
- Top query summary: Top query -2858821438646119233 calls=11 total_ms=21015.43 mean_ms=1910.49

## Query Performance (Top 10)

| queryid | calls | total_ms | mean_ms |
|---|---:|---:|---:|
| -2858821438646119233 | 11 | 21015.43 | 1910.49 |
| 6342446368213431889 | 87 | 18976.30 | 218.12 |
| -2876120296317350531 | 1288 | 17472.60 | 13.57 |
| 1540385275035270324 | 226 | 16310.93 | 72.17 |
| -4247743326902822721 | 7 | 11926.62 | 1703.80 |
| -8361959965449121669 | 88 | 9043.69 | 102.77 |
| 630388026705653856 | 161 | 7981.72 | 49.58 |
| -3352928404112355420 | 128 | 7800.39 | 60.94 |
| 1540385275035270324 | 98 | 7166.74 | 73.13 |
| 7289103154537838031 | 130 | 4521.87 | 34.78 |

## Platform Logs

- auth: status=ok, count=100
- edge_functions: status=ok, count=100
- realtime: status=ok, count=100
- storage: status=ok, count=100
- database_health: status=ok, count=100

## Run Comparison

- Previous run: 2026-12-24__07-28-38-763Z
- Movement status: regressed
- Delta total_ms sum: 111167.03
- Delta calls sum: 1583

| queryid | delta_calls | delta_total_ms |
|---|---:|---:|
| -2858821438646119233 | 10 | 20583.09 |
| 6342446368213431889 | 87 | 18976.3 |
| -2876120296317350531 | 931 | 14398.65 |
| -4247743326902822721 | 5 | 9948.93 |
| -8361959965449121669 | 88 | 9043.69 |

## Regression Guard

- status: blocked_requires_checklist
- warn_triggered: true
- block_triggered: true
- delta_total_ms_sum: 111167.03
- insurance_drain_mean_ms: 0
- insurance_drain_mean_ms_cumulative: 0
- deploy_anchor_utc: 2026-12-24T07:45:00.000Z

## DB Health

- postgres: commits=8396, rollbacks=34, blks_hit_ratio_pct=98.89, deadlocks=0

## Performance KPIs

- slow_queries_total_time_gt_1000=27, cache_hit_rate_pct=98.32, avg_rows_per_call=1.93

## Connection Snapshot

- total_connections=28, active_connections=5, idle_connections=21, waiting_connections=26, max_connections=60

## Postgres Log Severity (Recent)

- error=2, warning=1, fatal=0, panic=0, total_records=100

## Top Postgres Errors & Warnings (Ranked by Frequency)

| # | occurrences | event_message |
|---|---:|---|
| 1 | 510 | canceling statement due to statement timeout |
| 2 | 244 | null value in column "job_card_id" of relation "pending_drive_uploads" violates not-null constraint |
| 3 | 210 | permission denied for table bodyshop_repair_cards |
| 4 | 189 | permission denied for table service_reception_entries |
| 5 | 97 | permission denied |
| 6 | 82 | Session expired. |
| 7 | 44 | permission denied for function customer_norm_reg |
| 8 | 20 | permission denied for function get_nav_badges |
| 9 | 18 | terms_acceptance_required |
| 10 | 18 | permission denied for table technician_assignments |

## Top Edge Function Errors (Ranked by Frequency)

| # | occurrences | event_message |
|---|---:|---|
| 1 | 244 | [universal-drive-upload] pending log write failed: null value in column "job_card_id" of relation "pending_drive_uploads |
| 2 | 51 | Meta creds not set
 |
| 3 | 40 | GET \| 522 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/wa_agent_config?select=*&id=eq.1&limit=1 \| Deno/2.1.4 (vari |
| 4 | 21 | POST \| 520 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/rpc/get_nav_badges \| Mozilla/5.0 (Windows NT 10.0; Win64;  |
| 5 | 18 | GET \| 504 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/ai_os_settings?select=*&id=eq.1 \| node |
| 6 | 17 | POST \| 500 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/rpc/reconcile_bodyshop_invoice_from_dms_for_card \| Mozilla |
| 7 | 15 | POST \| 500 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/rpc/bodyshop_step_checklist \| Mozilla/5.0 (Windows NT 10.0 |
| 8 | 14 | POST \| 500 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/rpc/bodyshop_mailbox_do \| Mozilla/5.0 (Windows NT 10.0; Wi |
| 9 | 13 | POST \| 500 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/rpc/customer_get_repair_card \| okhttp/4.12.0 |
| 10 | 13 | POST \| 500 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/rpc/payment_inbox_list_dos \| Mozilla/5.0 (Windows NT 10.0; |
