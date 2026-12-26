# Supabase Audit Cycle Summary (2026-12-26T05:38:05.502Z)

- Project ref: jmdndcphkmaljhwgzqxq
- Capture mode: automated_supabase_audit_cycle
- Top query summary: Top query -2723419540261775031 calls=2528 total_ms=3015310.79 mean_ms=1192.77

## Likely Causes

- State: **healthy now, overloaded earlier**
- First overloaded hour in the last 48h: 2026-12-24T06:00:00.000Z

1. **Whole server overloaded** (score 5)
   - 10 of 11 overloaded hours slowed even the lightest cron jobs, so it was the whole server, not one query
   - the overload stopped at similar traffic after the restart at 2026-12-25T07:35:47.841Z
   - Next step: Check the CPU, memory and disk figures here, cut the queries and cron jobs with the most time, and compare the compute size.
2. **Cron jobs crowd the server** (score 4)
   - cron_startup_timeouts: 166 cron runs could not start in 24h
   - cron_jobs_collide: 76 job starts failed at minutes 0, 10, 20, 22, 25, 35, 38, 50, 55, where 8 or more jobs start together
   - Next step: Spread the schedules over different minutes.
3. **Locks and open transactions** (score 2)
   - lock_waits: 140 in 48h
   - deadlocks: 3 in 48h
   - Next step: Find the blocking query and shorten its transaction.
4. **Disk full or read-only** (score 1)
   - disk_space_low: / 82.9% full
   - Next step: Free space or enlarge the disk before anything else.

Commits in the 6 hours before the overload began (to review, not proven causes):

- 2026-12-24T11:50:41+05:30 143c361b Changes by Vinod
- 2026-12-24T10:56:06+05:30 7c26b27f Changes by Sohan

- Note: CPU, memory and disk readings were taken after the overload ended, so they do not show which one ran out. Run this audit during the next overload, before restarting.

## CPU, Memory And Disk

- Right now (106s sample): CPU 3.7%, waiting for disk 0.6%, throttled 0.3%, swap 21.4 pages/s, disk busy 0.9%
- Average since the server booted: CPU 5%, waiting for disk 0.4%, throttled 0.6%, swap 22.2 pages/s, disk busy 0.7%
- Memory: 46.8% of 1835 MB available; swap used 48.1%
- Load per core (5 min): 0.1 on 2 cores
- Disk /: 82.9% of 9.6 GB used
- Disk /data: 22.4% of 7.8 GB used

## Supabase Services

- Project: ACTIVE_HEALTHY
- Compute size: Small
- db: ACTIVE_HEALTHY
- auth: ACTIVE_HEALTHY
- rest: ACTIVE_HEALTHY
- realtime: ACTIVE_HEALTHY
- storage: ACTIVE_HEALTHY
- pooler: ACTIVE_HEALTHY

## Hourly Timeline (UTC, last 48h)

| hour | requests | timeouts | 5xx | lock waits | cron not started | light job avg s | overload |
|---|---|---|---|---|---|---|---|
| 2026-12-24T05:00 | 8187 | 0 | 2 | 2 | 0 | 0.093 |  |
| 2026-12-24T06:00 | 27775 | 46 | 38 | 25 | 24 | 0.237 | YES: timeouts, api errors, cron not started, whole server slow |
| 2026-12-24T07:00 | 26676 | 4 | 105 | 4 | 11 | 0.076 | YES: api errors, cron not started |
| 2026-12-24T08:00 | 23222 | 59 | 53 | 9 | 29 | 0.322 | YES: timeouts, api errors, cron not started, whole server slow |
| 2026-12-24T09:00 | 30741 | 69 | 66 | 3 | 65 | 0.23 | YES: timeouts, api errors, cron not started, whole server slow |
| 2026-12-24T10:00 | 26794 | 51 | 193 | 3 | 48 | 0.326 | YES: timeouts, api errors, cron not started, whole server slow |
| 2026-12-24T11:00 | 24951 | 25 | 24 | 13 | 10 | 0.373 | YES: timeouts, api errors, cron not started, whole server slow |
| 2026-12-24T12:00 | 25605 | 85 | 70 | 16 | 33 | 0.272 | YES: timeouts, api errors, cron not started, whole server slow |
| 2026-12-24T13:00 | 24431 | 11 | 9 | 0 | 11 | 0.064 |  |
| 2026-12-24T14:00 | 20590 | 7 | 7 | 0 | 0 | 0.053 |  |
| 2026-12-24T15:00 | 16522 | 0 | 1 | 0 | 0 | 0.043 |  |
| 2026-12-24T16:00 | 17596 | 1 | 1 | 1 | 0 | 0.044 |  |
| 2026-12-24T17:00 | 18170 | 0 | 0 | 0 | 0 | 0.042 |  |
| 2026-12-24T18:00 | 15957 | 1 | 0 | 0 | 0 | 0.039 |  |
| 2026-12-24T19:00 | 15945 | 0 | 0 | 0 | 0 | 0.038 |  |
| 2026-12-24T20:00 | 16206 | 0 | 0 | 0 | 0 | 0.041 |  |
| 2026-12-24T21:00 | 15837 | 0 | 0 | 0 | 0 | 0.037 |  |
| 2026-12-24T22:00 | 15813 | 0 | 0 | 0 | 0 | 0.039 |  |
| 2026-12-24T23:00 | 15827 | 0 | 0 | 0 | 0 | 0.039 |  |
| 2026-12-25T00:00 | 17107 | 0 | 0 | 0 | 0 | 0.045 |  |
| 2026-12-25T01:00 | 17008 | 1 | 1 | 0 | 0 | 0.039 |  |
| 2026-12-25T02:00 | 17330 | 0 | 0 | 0 | 0 | 0.049 |  |
| 2026-12-25T03:00 | 17378 | 0 | 0 | 1 | 0 | 0.043 |  |
| 2026-12-25T04:00 | 26866 | 72 | 69 | 15 | 23 | 0.607 | YES: timeouts, api errors, cron not started, whole server slow |
| 2026-12-25T05:00 | 26148 | 236 | 394 | 5 | 96 | 1.191 | YES: timeouts, api errors, cron not started, whole server slow |
| 2026-12-25T06:00 | 28663 | 183 | 159 | 25 | 72 | 0.575 | YES: timeouts, api errors, cron not started, whole server slow |
| 2026-12-25T07:00 | 26043 | 118 | 221 | 4 | 65 | 0.598 | YES: timeouts, api errors, cron not started, whole server slow |
| 2026-12-25T08:00 | 28758 | 0 | 1 | 6 | 0 | 0.056 |  |
| 2026-12-25T09:00 | 34327 | 0 | 0 | 1 | 0 | 0.053 |  |
| 2026-12-25T10:00 | 27679 | 1 | 1 | 1 | 0 | 0.062 |  |
| 2026-12-25T11:00 | 29550 | 0 | 0 | 3 | 0 | 0.06 |  |
| 2026-12-25T12:00 | 28156 | 0 | 0 | 0 | 0 | 0.051 |  |
| 2026-12-25T13:00 | 9910 | 0 | 0 | 3 | 0 | 0.049 |  |
| 2026-12-25T14:00 | 3997 | 0 | 0 | 0 | 0 | 0.045 |  |
| 2026-12-25T15:00 | 4365 | 0 | 0 | 0 | 0 | 0.048 |  |
| 2026-12-25T16:00 | 1955 | 0 | 0 | 0 | 0 | 0.047 |  |
| 2026-12-25T17:00 | 2655 | 0 | 0 | 0 | 0 | 0.048 |  |
| 2026-12-25T18:00 | 1780 | 1 | 0 | 0 | 0 | 0.048 |  |
| 2026-12-25T19:00 | 1139 | 0 | 0 | 0 | 0 | 0.046 |  |
| 2026-12-25T20:00 | 1480 | 0 | 0 | 0 | 0 | 0.046 |  |
| 2026-12-25T21:00 | 1293 | 0 | 0 | 0 | 0 | 0.048 |  |
| 2026-12-25T22:00 | 1227 | 0 | 0 | 0 | 0 | 0.043 |  |
| 2026-12-25T23:00 | 1222 | 0 | 0 | 0 | 0 | 0.044 |  |
| 2026-12-26T00:00 | 1536 | 0 | 0 | 0 | 0 | 0.052 |  |
| 2026-12-26T01:00 | 3259 | 0 | 0 | 0 | 0 | 0.044 |  |
| 2026-12-26T02:00 | 2646 | 0 | 0 | 0 | 0 | 0.044 |  |
| 2026-12-26T03:00 | 3040 | 0 | 0 | 0 | 0 | 0.042 |  |
| 2026-12-26T04:00 | 11335 | 0 | 0 | 0 | 0 | 0.047 |  |
| 2026-12-26T05:00 | 10080 | 0 | 0 | 0 | 0 | 0.058 |  |

## Did Each Restart Help?

| restart (UTC) | timeouts/h | 5xx/h | light job s | requests/h | verdict |
|---|---|---|---|---|---|
| 2026-12-25T05:40 | 24 -> 183 | 23 -> 159 | 0.233 -> 0.575 | 20525 -> 28663 | overload continued |
| 2026-12-25T07:35 | 183 -> 0.3 | 159 -> 0.7 | 0.575 -> 0.057 | 28663 -> 30255 | overload stopped at similar traffic |

## Storage, Locks And Transactions

- Databases 1431 MB; WAL kept for replication 0 MB; oldest transaction age 7446503; invalid indexes 0; read-only no
- Blocked queries 0; idle in transaction 0; longest transaction 0s
- Database-to-function calls: 0 queued, 4 of 929 recent calls failed

## Tables Read In Full Most Often

| table | size MB | full scans | index scans | MB scanned |
|---|---|---|---|---|
| public.all_service_data | 37 | 3866 | 214199 | 143314 |
| public.insurance_recon_events | 20 | 3577 | 353531 | 70059 |
| public.psf_revenue_dms | 10 | 6213 | 62987 | 59849 |
| public.job_card_closed_data | 12 | 3305 | 44900 | 38679 |
| public.back_order_cp_stock_data | 104 | 140 | 0 | 14543 |
| cron.job_run_details | 162 | 72 | 34296 | 11634 |
| public.rto_idspay | 16 | 195 | 0 | 3085 |

## Connections By App

| role | app | connections | active |
|---|---|---|---|
| authenticator | PostgREST 14.5 | 16 | 0 |
| supabase_admin | realtime_subscription_manager_pub | 4 | 0 |
| supabase_read_only_user | mgmt-api | 3 | 2 |
| supabase_admin | realtime_connect | 2 | 0 |
| supabase_admin | realtime_rls | 1 | 0 |
| supabase_admin | realtime_subscription_manager | 1 | 0 |
| supabase_auth_admin | - | 1 | 0 |
| supabase_storage_admin | Supabase Storage API 1.112.1-node-26.15.1 | 1 | 0 |
| pgbouncer | - | 1 | 0 |
| supabase_admin | - | 1 | 0 |

## Busiest Cron Minutes (last 24h)

| minute of the hour | jobs started together | could not start |
|---|---|---|
| 30 | 13.3 | 0 |
| 0 | 13.0 | 13 |
| 40 | 12.8 | 0 |
| 20 | 12.7 | 12 |
| 50 | 12.7 | 12 |
| 10 | 12.7 | 1 |

## Query Performance (Top 10)

| queryid | calls | total_ms | mean_ms |
|---|---:|---:|---:|
| -2723419540261775031 | 2528 | 3015310.79 | 1192.77 |
| -2876120296317350531 | 106079 | 2787443.86 | 26.28 |
| 1540385275035270324 | 12766 | 1053342.37 | 82.51 |
| -2858821438646119233 | 1189 | 902467.11 | 759.01 |
| -3352928404112355420 | 6870 | 707029.03 | 102.92 |
| 7289103154537838031 | 9554 | 637136.77 | 66.69 |
| 630388026705653856 | 8794 | 504833.08 | 57.41 |
| -4940625610212714371 | 1194 | 504514.57 | 422.54 |
| 1540385275035270324 | 5344 | 467194.24 | 87.42 |
| 2689369065503617897 | 597 | 428474.88 | 717.71 |

## Platform Logs

- auth: status=ok, count=100
- edge_functions: status=ok, count=100
- edge_proxy: status=unavailable, count=0
- postgrest: status=ok, count=100
- supavisor: status=ok, count=0
- pgbouncer: status=ok, count=100
- realtime: status=ok, count=7
- storage: status=ok, count=100
- database_health: status=ok, count=100

## Run Comparison

- Previous run: 2026-12-26__04-45-41-341Z
- Movement status: baseline_established
- Interval: unknownh from unknown
- Avg time per call: unknown ms
- Database load: unknown ms of query time per hour

Most time used in this interval:

| queryid | calls in interval | time in interval (ms) | avg ms now | avg ms before |
|---|---:|---:|---:|---:|
| 1540385275035270324 | 541 | 153962.37 | 284.59 | - |
| -2876120296317350531 | 6161 | 60489.43 | 9.82 | - |
| -3352928404112355420 | 819 | 47495.96 | 57.99 | - |
| 630388026705653856 | 269 | 38378.56 | 142.67 | - |
| 5950996179605814391 | 152 | 22655.21 | 149.05 | - |

Slowed down vs the previous interval:

- none measured

## Regression Guard

- status: blocked_requires_checklist
- warn_triggered: true
- block_triggered: true
- insurance_drain_mean_ms: 0
- insurance_drain_mean_ms_cumulative: 0
- deploy_anchor_utc: 2026-12-24T07:33:30.000Z

### Production health signals

| code | severity | detail |
|---|---|---|
| statement_timeout_log_spike | block | occurrences=915 (since_anchor) |
| server_restarted | warn | 2 restart(s): 2026-12-25T05:40:12.950Z, 2026-12-25T07:35:47.841Z |
| cron_startup_timeouts | block | 166 cron runs could not start in 24h |
| cron_job_always_failing | warn | no success in 8 days: all-service-data-closed-job-winner-sync-daily-ist, booking-source-sync-daily-ist-plus1h |
| cron_job_missed | warn | no success in 24h: ew-renewal-reminder-daily-ist |
| disk_space_low | warn | / 82.9% full |
| cron_jobs_collide | warn | 76 job starts failed at minutes 0, 10, 20, 22, 25, 35, 38, 50, 55, where 8 or more jobs start together |
| overload_hours | warn | 11 of 49 hours, last 2026-12-25T07:00:00.000Z |
| lock_waits | warn | 140 in 48h |
| deadlocks | warn | 3 in 48h |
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

## Server Restarts And Size

- Running since: 2026-12-25 13:06:19.31429+05:30
- Limits: max_connections=90, shared_buffers=512MB, effective_cache_size=1536MB
- Restarts seen (last 24h or since the previous run): 2026-12-25T05:40:12.950Z, 2026-12-25T07:35:47.841Z
- Limit changes since the previous run: none

## Cron Jobs (last 24h, compared with the 7 days before)

- 33 jobs checked; listing those with failures and the first 10.

| job | runs | failed | could not start | avg s | max s | avg s before | error |
|---|---:|---:|---:|---:|---:|---:|---|
| payment-inbox-sync | 1439 | 23 | 22 | 0.90 | 103.97 | 2.07 | server restarted |
| ai-os-runner-tick | 1439 | 21 | 21 | 0.43 | 94.36 | 0.81 |  |
| send-chat-push | 1439 | 22 | 22 | 0.43 | 98.36 | 0.55 |  |
| payment-inbox-recon | 1439 | 21 | 21 | 0.42 | 125.87 | 0.95 |  |
| insurance-renewal-rc-fetch-worker | 719 | 15 | 15 | 0.63 | 116.46 | 0.67 |  |
| psf-import-queue-worker-v1 | 719 | 12 | 12 | 0.56 | 81.87 | 1.39 |  |
| all-service-history-sync-queue-worker | 720 | 10 | 10 | 0.52 | 147.79 | 1.23 |  |
| psf-revenue-dms-downstream-drain-ist | 719 | 12 | 12 | 0.49 | 90.18 | 0.61 |  |
| bodyshop-invoice-mail-tick | 288 | 7 | 7 | 0.62 | 48.15 | 0.51 |  |
| driver-route-distance-sweep | 288 | 6 | 6 | 0.48 | 51.28 | 1.72 |  |
| bodyshop-automation-tick | 144 | 3 | 3 | 0.92 | 21.57 | 1.89 |  |
| driver-trip-notify-sweep | 288 | 6 | 6 | 0.46 | 49.40 | 0.92 |  |
| driver-voice-transcribe-sweep | 288 | 6 | 6 | 0.43 | 40.49 | 1.62 |  |
| all-service-data-closed-job-winner-sync-daily-ist | 1 | 1 | 0 | 120.02 | 120.02 | 120.01 | ERROR: canceling statement due to statement timeout CONTEXT: SQL statement "with source_base as ( select j.id as source_ |
| bodyshop-auto-deliver-paid-sweep | 96 | 2 | 2 | 1.20 | 90.63 | 1.19 |  |
| ew-renewal-reminder-daily-ist | 1 | 1 | 1 | 11.84 | 11.84 | 2.26 |  |
| booking-source-sync-daily-ist-plus1h | 1 | 1 | 0 | 0.05 | 0.05 | 0.03 | ERROR: invoke_booking_source_sync_incremental_daily: Vault secret 'booking_source_sync_cron_secret' not found or empty.  |

## DB Health

- postgres: commits=964047, rollbacks=35774, blks_hit_ratio_pct=99.66, deadlocks=0

## Performance KPIs

- slow_queries_total_time_gt_1000=549, cache_hit_rate_pct=99.61, avg_rows_per_call=1.20

## Connection Snapshot

- total_connections=31, active_connections=1, idle_connections=30, waiting_connections=0, max_connections=90

## Postgres Log Severity (Recent)

- error=0, warning=0, fatal=0, panic=0, total_records=100

## Top Postgres Errors & Warnings (Ranked by Frequency)

| # | occurrences | event_message |
|---|---:|---|
| 1 | 382 | canceling statement due to statement timeout |
| 2 | 287 | duplicate key value violates unique constraint "idx_objects_current_version" |
| 3 | 218 | permission denied for table bodyshop_repair_cards |
| 4 | 202 | permission denied for table service_reception_entries |
| 5 | 168 | column service_reception_entries.billed_amount does not exist |
| 6 | 154 | null value in column "job_card_id" of relation "pending_drive_uploads" violates not-null constraint |
| 7 | 136 | permission denied for function customer_norm_reg |
| 8 | 121 | terms_acceptance_required |
| 9 | 88 | Session expired. |
| 10 | 39 | terminating connection due to administrator command |

## Top Edge Proxy / CDN Errors (Ranked by Frequency)

| # | occurrences | event_message |
|---|---:|---|
| 1 | 154 | [universal-drive-upload] pending log write failed: null value in column "job_card_id" of relation "pending_drive_uploads |
| 2 | 20 | POST \| 500 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/rpc/bodyshop_floor_board \| okhttp/4.12.0 |
| 3 | 18 | POST \| 500 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/rpc/branch_desk_bills \| Mozilla/5.0 (Windows NT 10.0; Win6 |
| 4 | 17 | POST \| 500 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/rpc/bodyshop_step_data_problems \| Mozilla/5.0 (Windows NT  |
| 5 | 17 | GET \| 521 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/ai_os_settings?select=*&id=eq.1 \| node |
| 6 | 13 | POST \| 521 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/rpc/ai_os_runner_claim_tasks \| node |
| 7 | 12 | GET \| 521 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/service_bookings?select=*&booking_date=gte.2026-11-30&booki |
| 8 | 10 | POST \| 500 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/rpc/bodyshop_step_checklist \| Mozilla/5.0 (Windows NT 10.0 |
| 9 | 9 | POST \| 500 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/rpc/payment_inbox_list_disbursements \| Mozilla/5.0 (Window |
| 10 | 8 | POST \| 500 \| https://jmdndcphkmaljhwgzqxq.supabase.co/rest/v1/rpc/bodyshop_step_data_problems \| Mozilla/5.0 (Macintosh;  |

## Top Edge Function Execution Errors (Ranked by Frequency)

| # | occurrences | event_message |
|---|---:|---|
| 1 | 42 | shutdown |
| 2 | 4 | booted (time: 24ms) |
| 3 | 4 | booted (time: 25ms) |
| 4 | 2 | booted (time: 27ms) |
| 5 | 2 | booted (time: 31ms) |
| 6 | 2 | booted (time: 30ms) |
| 7 | 2 | booted (time: 33ms) |
| 8 | 1 | booted (time: 144ms) |
| 9 | 1 | booted (time: 62ms) |
| 10 | 1 | booted (time: 191ms) |

## Top PostgREST (API Layer) Errors (Ranked by Frequency)

| # | occurrences | event_message |
|---|---:|---|
| 1 | 84 | Warp server error: Thread killed by timeout manager |
| 2 | 5 | Warp server error: Thread killed by timeout manager26/Dec/2026:05:34:10 +0000: Warp server error: Thread killed by timeo |
| 3 | 1 | Warp server error: Thread killed by timeout manager26/Dec/2026:05:35:40 +0000: Warp server error: Thread killed by timeo |
| 4 | 1 | Warp server error: Thread killed by timeout manager26/Dec/2026:05:29:10 +0000: Warp server error: Thread killed by timeo |
| 5 | 1 | Warp server error: Thread killed by timeout manager26/Dec/2026:05:25:40 +0000: Warp server error: Thread killed by timeo |
| 6 | 1 | Warp server error: Thread killed by timeout manager26/Dec/2026:05:25:40 +0000: Warp server error: Thread killed by timeo |
| 7 | 1 | Warp server error: Thread killed by timeout manager26/Dec/2026:05:24:10 +0000: Warp server error: Thread killed by timeo |
| 8 | 1 | Warp server error: Thread killed by timeout manager26/Dec/2026:05:23:10 +0000: Warp server error: Thread killed by timeo |
| 9 | 1 | Warp server error: Thread killed by timeout manager26/Dec/2026:05:18:10 +0000: Warp server error: Thread killed by timeo |
| 10 | 1 | Warp server error: Thread killed by timeout manager26/Dec/2026:05:18:10 +0000: Warp server error: Thread killed by timeo |

## Top Supavisor (Connection Pooler) Errors (Ranked by Frequency)

- No Supavisor (Connection Pooler) errors captured or log query unavailable.

## Top PgBouncer (Connection Pooler) Errors (Ranked by Frequency)

| # | occurrences | event_message |
|---|---:|---|
| 1 | 1 | C-0xc111c0a34d58: postgres/supabase_storage_admin@[2406:da1a:6b0:f601:9f19:e42b:ffcd:b046]:44182 login attempt: db=postg |
| 2 | 1 | C-0xc111c0a34d58: postgres/supabase_storage_admin@[2406:da1a:6b0:f602:21ac:4c6b:fb00:13bb]:4704 closing because: client  |
| 3 | 1 | C-0xc111c0a34d58: postgres/supabase_storage_admin@[2406:da1a:6b0:f602:21ac:4c6b:fb00:13bb]:4704 login attempt: db=postgr |
| 4 | 1 | C-0xc111c0a34d58: postgres/supabase_storage_admin@[2406:da1a:6b0:f600:4866:43e8:548d:a895]:58168 closing because: client |
| 5 | 1 | C-0xc111c0a36a68: postgres/supabase_storage_admin@[2406:da1a:6b0:f600:132a:940c:bcfb:add1]:47526 closing because: client |
| 6 | 1 | C-0xc111c0a358f8: postgres/supabase_storage_admin@[2406:da1a:6b0:f602:e79c:19e9:1b65:1042]:36582 closing because: client |
| 7 | 1 | C-0xc111c0a34d58: postgres/supabase_storage_admin@[2406:da1a:6b0:f600:4866:43e8:548d:a895]:58168 login attempt: db=postg |
| 8 | 1 | C-0xc111c0a36a68: postgres/supabase_storage_admin@[2406:da1a:6b0:f600:132a:940c:bcfb:add1]:47526 login attempt: db=postg |
| 9 | 1 | C-0xc111c0a358f8: postgres/supabase_storage_admin@[2406:da1a:6b0:f602:e79c:19e9:1b65:1042]:36582 login attempt: db=postg |
| 10 | 1 | C-0xc111c0a358f8: postgres/supabase_storage_admin@[2406:da1a:6b0:f602:71fe:e340:b962:8b6d]:55488 closing because: client |

## OOM Risk Indicators

- DB last start: 2026-12-25 13:06:19.31429+05:30
- Temp files since restart: 567 (3263.4 MB) — HIGH
- Active queries now: 2
- Lock waiters now: 0
- Out-of-memory or crash log events (24h): 0
