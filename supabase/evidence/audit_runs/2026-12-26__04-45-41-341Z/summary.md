# Supabase Audit Cycle Summary (2026-12-26T04:45:41.341Z)

- Project ref: jmdndcphkmaljhwgzqxq
- Capture mode: automated_supabase_audit_cycle
- Top query summary: Top query -2723419540261775031 calls=2475 total_ms=3011817.56 mean_ms=1216.90

## Query Performance (Top 10)

| queryid | calls | total_ms | mean_ms |
|---|---:|---:|---:|
| -2723419540261775031 | 2475 | 3011817.56 | 1216.90 |
| -2876120296317350531 | 99918 | 2726954.43 | 27.29 |
| 1540385275035270324 | 12377 | 938532.37 | 75.83 |
| -2858821438646119233 | 1144 | 890838.34 | 778.70 |
| -3352928404112355420 | 6051 | 659533.07 | 109.00 |
| 7289103154537838031 | 9011 | 635094.23 | 70.48 |
| -4940625610212714371 | 1066 | 493950.09 | 463.37 |
| 630388026705653856 | 8525 | 466454.52 | 54.72 |
| 1540385275035270324 | 5192 | 428041.87 | 82.44 |
| 2689369065503617897 | 581 | 424082.19 | 729.92 |

## Platform Logs

- auth: status=ok, count=100
- edge_functions: status=ok, count=100
- edge_proxy: status=unavailable, count=0
- postgrest: status=ok, count=100
- supavisor: status=ok, count=0
- pgbouncer: status=ok, count=100
- realtime: status=ok, count=6
- storage: status=ok, count=100
- database_health: status=ok, count=100

## Run Comparison

- Previous run: 2026-12-24__07-37-42-767Z
- Movement status: regressed
- Delta total_ms sum: 13861944.95
- Delta calls sum: 206521

| queryid | delta_calls | delta_total_ms |
|---|---:|---:|
| -2723419540261775031 | 2463 | 3010298.74 |
| -2876120296317350531 | 98511 | 2707613.22 |
| -2858821438646119233 | 1133 | 869822.91 |
| -3352928404112355420 | 5923 | 651732.68 |
| 7289103154537838031 | 8878 | 630551.52 |

## Regression Guard

- status: blocked_requires_checklist
- warn_triggered: true
- block_triggered: true
- delta_total_ms_sum: 13861944.95
- insurance_drain_mean_ms: 0
- insurance_drain_mean_ms_cumulative: 0
- deploy_anchor_utc: 2026-12-24T07:33:30.000Z

### Production health signals

| code | severity | detail |
|---|---|---|
| statement_timeout_log_spike | block | occurrences=915 (since_anchor) |
| oom_or_fatal_log_events | block | Postgres logs contain OOM/FATAL/PANIC signals in the last 24h. |
| work_mem_spill_heavy | warn | A query is spilling heavily to disk (work_mem pressure). |

## Postgres errors since deploy anchor (fresh)

| # | occurrences | event_message |
|---|---:|---|
| 1 | 915 | canceling statement due to statement timeout |
| 2 | 227 | duplicate key value violates unique constraint "idx_objects_current_version" |
| 3 | 142 | null value in column "job_card_id" of relation "pending_drive_uploads" violates not-null constraint |
| 4 | 83 | permission denied for table bodyshop_repair_cards |
| 5 | 65 | permission denied for function customer_norm_reg |
| 6 | 65 | Session expired. |
| 7 | 56 | there is no unique or exclusion constraint matching the ON CONFLICT specification |
| 8 | 41 | terms_acceptance_required |

## DB Health

- postgres: commits=942089, rollbacks=35386, blks_hit_ratio_pct=99.68, deadlocks=0

## Performance KPIs

- slow_queries_total_time_gt_1000=546, cache_hit_rate_pct=99.64, avg_rows_per_call=1.21

## Connection Snapshot

- total_connections=35, active_connections=2, idle_connections=31, waiting_connections=34, max_connections=90

## Postgres Log Severity (Recent)

- error=0, warning=0, fatal=0, panic=0, total_records=100

## Top Postgres Errors & Warnings (Ranked by Frequency)

| # | occurrences | event_message |
|---|---:|---|
| 1 | 560 | canceling statement due to statement timeout |
| 2 | 276 | duplicate key value violates unique constraint "idx_objects_current_version" |
| 3 | 231 | permission denied for table bodyshop_repair_cards |
| 4 | 203 | permission denied for table service_reception_entries |
| 5 | 168 | column service_reception_entries.billed_amount does not exist |
| 6 | 159 | null value in column "job_card_id" of relation "pending_drive_uploads" violates not-null constraint |
| 7 | 122 | terms_acceptance_required |
| 8 | 93 | Session expired. |
| 9 | 80 | permission denied for function customer_norm_reg |
| 10 | 39 | terminating connection due to administrator command |

## Top Edge Proxy / CDN Errors (Ranked by Frequency)

| # | occurrences | event_message |
|---|---:|---|
| 1 | 159 | [universal-drive-upload] pending log write failed: null value in column "job_card_id" of relation "pending_drive_uploads |
| 2 | 37 | POST \| 500 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/rpc/bodyshop_floor_board \| okhttp/4.12.0 |
| 3 | 23 | POST \| 500 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/rpc/bodyshop_step_data_problems \| Mozilla/5.0 (Windows NT  |
| 4 | 22 | POST \| 500 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/rpc/payment_inbox_list_disbursements \| Mozilla/5.0 (Window |
| 5 | 18 | POST \| 500 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/rpc/branch_desk_bills \| Mozilla/5.0 (Windows NT 10.0; Win6 |
| 6 | 17 | GET \| 521 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/ai_os_settings?select=*&id=eq.1 \| node |
| 7 | 13 | POST \| 500 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/rpc/bodyshop_step_checklist \| Mozilla/5.0 (Windows NT 10.0 |
| 8 | 13 | POST \| 521 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/rpc/ai_os_runner_claim_tasks \| node |
| 9 | 12 | GET \| 521 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/service_bookings?select=*&booking_date=gte.2026-11-30&booki |
| 10 | 9 | POST \| 500 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/rpc/customer_get_repair_card \| okhttp/4.12.0 |

## Top Edge Function Execution Errors (Ranked by Frequency)

| # | occurrences | event_message |
|---|---:|---|
| 1 | 49 | shutdown |
| 2 | 4 | booted (time: 32ms) |
| 3 | 4 | booted (time: 31ms) |
| 4 | 4 | booted (time: 36ms) |
| 5 | 3 | booted (time: 23ms) |
| 6 | 3 | booted (time: 26ms) |
| 7 | 3 | booted (time: 29ms) |
| 8 | 2 | booted (time: 24ms) |
| 9 | 2 | booted (time: 43ms) |
| 10 | 1 | booted (time: 142ms) |

## Top PostgREST (API Layer) Errors (Ranked by Frequency)

| # | occurrences | event_message |
|---|---:|---|
| 1 | 95 | Warp server error: Thread killed by timeout manager |
| 2 | 2 | Warp server error: Thread killed by timeout manager26/Dec/2026:04:04:10 +0000: Warp server error: Thread killed by timeo |
| 3 | 1 | Warp server error: Thread killed by timeout manager26/Dec/2026:04:26:10 +0000: Warp server error: Thread killed by timeo |
| 4 | 1 | Warp server error: Thread killed by timeout manager26/Dec/2026:04:19:10 +0000: Warp server error: Thread killed by timeo |
| 5 | 1 | Warp server error: Thread killed by timeout manager26/Dec/2026:04:09:40 +0000: Warp server error: Thread killed by timeo |

## Top Supavisor (Connection Pooler) Errors (Ranked by Frequency)

- No Supavisor (Connection Pooler) errors captured or log query unavailable.

## Top PgBouncer (Connection Pooler) Errors (Ranked by Frequency)

| # | occurrences | event_message |
|---|---:|---|
| 1 | 3 | S-0xc111c0a58c80: postgres/supabase_storage_admin@[::1]:5432 SSL established: TLSv1.3/TLS_AES_256_GCM_SHA384 |
| 2 | 3 | S-0xc111c0a58998: postgres/pgbouncer@127.0.0.1:5432 SSL established: TLSv1.3/TLS_AES_256_GCM_SHA384 |
| 3 | 2 | S-0xc111c0a58998: postgres/supabase_storage_admin@[::1]:5432 SSL established: TLSv1.3/TLS_AES_256_GCM_SHA384 |
| 4 | 2 | S-0xc111c0a58c80: postgres/pgbouncer@127.0.0.1:5432 SSL established: TLSv1.3/TLS_AES_256_GCM_SHA384 |
| 5 | 1 | C-0xc111c0a37bd8: postgres/supabase_storage_admin@[2406:da1a:6b0:f601:87ae:74df:eaf5:5ccf]:24340 closing because: client |
| 6 | 1 | C-0xc111c0a36a68: postgres/supabase_storage_admin@[2406:da1a:6b0:f601:9f19:e42b:ffcd:b046]:40678 closing because: client |
| 7 | 1 | C-0xc111c0a37608: postgres/supabase_storage_admin@[2406:da1a:6b0:f601:dc2e:7f8a:ab1:9662]:20388 closing because: client  |
| 8 | 1 | C-0xc111c0a35ec8: postgres/supabase_storage_admin@[2406:da1a:6b0:f602:71fe:e340:b962:8b6d]:57764 closing because: client |
| 9 | 1 | C-0xc111c0a37bd8: postgres/supabase_storage_admin@[2406:da1a:6b0:f601:87ae:74df:eaf5:5ccf]:24340 login attempt: db=postg |
| 10 | 1 | C-0xc111c0a36a68: postgres/supabase_storage_admin@[2406:da1a:6b0:f601:9f19:e42b:ffcd:b046]:40678 login attempt: db=postg |

## OOM Risk Indicators

- DB last start: 2026-12-25 13:06:19.31429+05:30
- Temp files since restart: 566 (3261.2 MB) — HIGH
- Active queries now: 2
- Lock waiters now: 0

OOM / FATAL log events (24h): **39** — see raw_oom_logs.json
