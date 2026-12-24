# Supabase Audit Cycle Summary (2026-12-24T07:28:38.763Z)

- Project ref: jmdndcphkmaljhwgzqxq
- Capture mode: automated_supabase_audit_cycle
- Top query summary: Top query -7726440967385220442 calls=3 total_ms=3126.55 mean_ms=1042.18

## Query Performance (Top 10)

| queryid | calls | total_ms | mean_ms |
|---|---:|---:|---:|
| -7726440967385220442 | 3 | 3126.55 | 1042.18 |
| 1540385275035270324 | 44 | 3098.40 | 70.42 |
| -2876120296317350531 | 357 | 3073.95 | 8.61 |
| 6122073263884814292 | 2 | 2104.74 | 1052.37 |
| -3870254262842948165 | 2 | 2089.04 | 1044.52 |
| -4247743326902822721 | 2 | 1977.69 | 988.85 |
| -5708723254081763768 | 1 | 1818.91 | 1818.91 |
| 1540385275035270324 | 21 | 1497.87 | 71.33 |
| 630388026705653856 | 31 | 1488.00 | 48.00 |
| -3352928404112355420 | 32 | 1463.36 | 45.73 |

## Platform Logs

- auth: status=ok, count=100
- edge_functions: status=ok, count=100
- realtime: status=ok, count=100
- storage: status=ok, count=100
- database_health: status=ok, count=100

## Run Comparison

- Previous run: 2026-12-23__07-10-18-556Z
- Movement status: improved
- Delta total_ms sum: -5602138.49
- Delta calls sum: -32212

| queryid | delta_calls | delta_total_ms |
|---|---:|---:|
| -7726440967385220442 | 3 | 3126.55 |
| 6122073263884814292 | 2 | 2104.74 |
| -3870254262842948165 | 2 | 2089.04 |
| -4247743326902822721 | 2 | 1977.69 |
| -5708723254081763768 | 1 | 1818.91 |

## Regression Guard

- status: blocked_requires_checklist
- warn_triggered: false
- block_triggered: true
- delta_total_ms_sum: -5602138.49
- insurance_drain_mean_ms: 0
- insurance_drain_mean_ms_cumulative: 0
- deploy_anchor_utc: 2026-12-23T06:10:00.000Z

### Production health signals

| code | severity | detail |
|---|---|---|
| statement_timeout_log_spike | block | occurrences=495 (since_anchor) |

## Postgres errors since deploy anchor (fresh)

| # | occurrences | event_message |
|---|---:|---|
| 1 | 495 | canceling statement due to statement timeout |
| 2 | 274 | null value in column "job_card_id" of relation "pending_drive_uploads" violates not-null constraint |
| 3 | 218 | permission denied for table bodyshop_repair_cards |
| 4 | 192 | permission denied for table service_reception_entries |
| 5 | 77 | Session expired. |
| 6 | 77 | permission denied |
| 7 | 44 | permission denied for function customer_norm_reg |
| 8 | 20 | permission denied for function get_nav_badges |

## DB Health

- postgres: commits=2277, rollbacks=17, blks_hit_ratio_pct=99.04, deadlocks=0

## Performance KPIs

- slow_queries_total_time_gt_1000=12, cache_hit_rate_pct=97.45, avg_rows_per_call=3.58

## Connection Snapshot

- total_connections=30, active_connections=5, idle_connections=23, waiting_connections=29, max_connections=60

## Postgres Log Severity (Recent)

- error=3, warning=0, fatal=0, panic=0, total_records=100

## Top Postgres Errors & Warnings (Ranked by Frequency)

| # | occurrences | event_message |
|---|---:|---|
| 1 | 508 | canceling statement due to statement timeout |
| 2 | 244 | null value in column "job_card_id" of relation "pending_drive_uploads" violates not-null constraint |
| 3 | 210 | permission denied for table bodyshop_repair_cards |
| 4 | 189 | permission denied for table service_reception_entries |
| 5 | 97 | permission denied |
| 6 | 80 | Session expired. |
| 7 | 44 | permission denied for function customer_norm_reg |
| 8 | 19 | permission denied for function get_nav_badges |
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
| 9 | 13 | POST \| 500 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/rpc/payment_inbox_list_dos \| Mozilla/5.0 (Windows NT 10.0; |
| 10 | 13 | POST \| 504 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/rpc/get_nav_badges \| Mozilla/5.0 (Windows NT 10.0; Win64;  |
