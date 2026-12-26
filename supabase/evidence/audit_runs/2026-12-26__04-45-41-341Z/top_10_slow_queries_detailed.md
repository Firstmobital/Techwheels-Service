# Top 10 Slow Queries (Detailed) - 2026-12-26T04:45:41.341Z

| queryid | role | calls | mean_time | min_time | max_time | total_time | rows_read | cache_hit_rate | prop_total_time |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| -2723419540261775031 | postgres | 2475 | 1216.895982595960 | 3.937216 | 84359.807859 | 3011817.556925 | 2475 | 99.959957 | 12.142160 |
| -2876120296317350531 | supabase_admin | 99918 | 27.291923706960 | 3.397899 | 21295.805127 | 2726954.432952 | 99938 | 99.999974 | 10.993733 |
| 1540385275035270324 | anon | 12377 | 75.828744621233 | 3.745682 | 2718.731740 | 938532.372177 | 12377 | 99.996212 | 3.783699 |
| -2858821438646119233 | authenticated | 1144 | 778.704840043706 | 161.211400 | 7946.817961 | 890838.337010 | 1144 | 99.994623 | 3.591420 |
| -3352928404112355420 | authenticated | 6051 | 108.995714883820 | 6.779940 | 7622.865726 | 659533.070762 | 6051 | 99.989239 | 2.658911 |
| 7289103154537838031 | authenticated | 9011 | 70.479883429919 | 0.122198 | 7569.456818 | 635094.229587 | 9011 | 99.987941 | 2.560386 |
| -4940625610212714371 | authenticated | 1066 | 463.367811542214 | 6.133316 | 7914.307681 | 493950.087104 | 1066 | 99.991476 | 1.991363 |
| 630388026705653856 | anon | 8525 | 54.716072668035 | 2.809698 | 2879.525589 | 466454.519495 | 8525 | 99.997636 | 1.880514 |
| 1540385275035270324 | service_role | 5192 | 82.442578658898 | 3.719619 | 5923.716752 | 428041.868397 | 5192 | 99.996833 | 1.725653 |
| 2689369065503617897 | authenticated | 581 | 729.917712358004 | 108.481305 | 7948.572446 | 424082.190880 | 581 | 99.988800 | 1.709690 |

## Query Text

### queryid -2723419540261775031

```sql
SELECT public.payment_inbox_sync_tick()
```

### queryid -2876120296317350531

```sql
SELECT wal->>$5 as type,
       wal->>$6 as schema,
       wal->>$7 as table,
       COALESCE(wal->>$8, $9) as columns,
       COALESCE(wal->>$10, $11) as record,
       COALESCE(wal->>$12, $13) as old_record,
       wal->>$14 as commit_timestamp,
       subscription_ids,
       errors,
       slot_changes_count
FROM realtime.list_changes($1, $2, $3, $4)
```

### queryid 1540385275035270324

```sql
WITH pgrst_source AS (SELECT pgrst_call.pgrst_scalar FROM (SELECT $1 AS json_data) pgrst_payload, LATERAL (SELECT "p_session_token", "p_reg_number" FROM json_to_record(pgrst_payload.json_data) AS _("p_session_token" text, "p_reg_number" text) LIMIT $4) pgrst_body , LATERAL (SELECT "public"."customer_get_repair_card"("p_session_token" := pgrst_body."p_session_token", "p_reg_number" := pgrst_body."p_reg_number") pgrst_scalar) pgrst_call) SELECT $5::bigint AS total_result_set, $6 AS page_total, coalesce(json_agg(_postgrest_t.pgrst_scalar)->$7, $8) AS body, nullif(current_setting($9, $10), $11) AS response_headers, nullif(current_setting($12, $13), $14) AS response_status, $15 AS response_inserted FROM (SELECT "customer_get_repair_card".* FROM "pgrst_source" AS "customer_get_repair_card"   LIMIT $2 OFFSET $3) _postgrest_t
```

### queryid -2858821438646119233

```sql
WITH pgrst_source AS (SELECT "pgrst_call".* FROM "public"."bodyshop_floor_board"() pgrst_call) SELECT $3::bigint AS total_result_set, pg_catalog.count(_postgrest_t) AS page_total, coalesce(json_agg(_postgrest_t), $4) AS body, nullif(current_setting($5, $6), $7) AS response_headers, nullif(current_setting($8, $9), $10) AS response_status, $11 AS response_inserted FROM (SELECT "record".* FROM "pgrst_source" AS "record"   LIMIT $1 OFFSET $2) _postgrest_t
```

### queryid -3352928404112355420

```sql
WITH pgrst_source AS (SELECT "pgrst_call".* FROM (SELECT $1 AS json_data) pgrst_payload, LATERAL (SELECT "p_created_at_from", "p_created_at_to", "p_page_size", "p_cursor_created_at", "p_cursor_id", "p_service_types", "p_search_query", "p_require_non_empty_jc" FROM json_to_record(pgrst_payload.json_data) AS _("p_created_at_from" timestamp with time zone, "p_created_at_to" timestamp with time zone, "p_page_size" integer, "p_cursor_created_at" timestamp with time zone, "p_cursor_id" bigint, "p_service_types" text[], "p_search_query" text, "p_require_non_empty_jc" boolean) LIMIT $4) pgrst_body , LATERAL "public"."list_reception_entries_page"("p_created_at_from" := pgrst_body."p_created_at_from", "p_created_at_to" := pgrst_body."p_created_at_to", "p_page_size" := pgrst_body."p_page_size", "p_cursor_created_at" := pgrst_body."p_cursor_created_at", "p_cursor_id" := pgrst_body."p_cursor_id", "p_service_types" := pgrst_body."p_service_types", "p_search_query" := pgrst_body."p_search_query", "p_require_non_empty_jc" := pgrst_body."p_require_non_empty_jc") pgrst_call) SELECT $5::bigint AS total_result_set, pg_catalog.count(_postgrest_t) AS page_total, coalesce(json_agg(_postgrest_t), $6) AS body, nullif(current_setting($7, $8), $9) AS response_headers, nullif(current_setting($10, $11), $12) AS response_status, $13 AS response_inserted FROM (SELECT "service_reception_entries".* FROM "pgrst_source" AS "service_reception_entries"   LIMIT $2 OFFSET $3) _postgrest_t
```

### queryid 7289103154537838031

```sql
WITH pgrst_source AS (SELECT pgrst_call.pgrst_scalar FROM (SELECT "public"."get_nav_badges"() pgrst_scalar) pgrst_call) SELECT $3::bigint AS total_result_set, $4 AS page_total, coalesce(json_agg(_postgrest_t.pgrst_scalar)->$5, $6) AS body, nullif(current_setting($7, $8), $9) AS response_headers, nullif(current_setting($10, $11), $12) AS response_status, $13 AS response_inserted FROM (SELECT "get_nav_badges".* FROM "pgrst_source" AS "get_nav_badges"   LIMIT $1 OFFSET $2) _postgrest_t
```

### queryid -4940625610212714371

```sql
WITH pgrst_source AS (SELECT pgrst_call.pgrst_scalar FROM (SELECT $1 AS json_data) pgrst_payload, LATERAL (SELECT "p_card_id", "p_step" FROM json_to_record(pgrst_payload.json_data) AS _("p_card_id" integer, "p_step" integer) LIMIT $4) pgrst_body , LATERAL (SELECT "public"."bodyshop_step_checklist"("p_card_id" := pgrst_body."p_card_id", "p_step" := pgrst_body."p_step") pgrst_scalar) pgrst_call) SELECT $5::bigint AS total_result_set, $6 AS page_total, coalesce(json_agg(_postgrest_t.pgrst_scalar)->$7, $8) AS body, nullif(current_setting($9, $10), $11) AS response_headers, nullif(current_setting($12, $13), $14) AS response_status, $15 AS response_inserted FROM (SELECT "bodyshop_step_checklist".* FROM "pgrst_source" AS "bodyshop_step_checklist"   LIMIT $2 OFFSET $3) _postgrest_t
```

### queryid 630388026705653856

```sql
WITH pgrst_source AS (SELECT pgrst_call.pgrst_scalar FROM (SELECT $1 AS json_data) pgrst_payload, LATERAL (SELECT "p_session_token", "p_reg_number" FROM json_to_record(pgrst_payload.json_data) AS _("p_session_token" text, "p_reg_number" text) LIMIT $4) pgrst_body , LATERAL (SELECT "public"."customer_get_visit_context"("p_session_token" := pgrst_body."p_session_token", "p_reg_number" := pgrst_body."p_reg_number") pgrst_scalar) pgrst_call) SELECT $5::bigint AS total_result_set, $6 AS page_total, coalesce(json_agg(_postgrest_t.pgrst_scalar)->$7, $8) AS body, nullif(current_setting($9, $10), $11) AS response_headers, nullif(current_setting($12, $13), $14) AS response_status, $15 AS response_inserted FROM (SELECT "customer_get_visit_context".* FROM "pgrst_source" AS "customer_get_visit_context"   LIMIT $2 OFFSET $3) _postgrest_t
```

### queryid 1540385275035270324

```sql
WITH pgrst_source AS (SELECT pgrst_call.pgrst_scalar FROM (SELECT $1 AS json_data) pgrst_payload, LATERAL (SELECT "p_session_token", "p_reg_number" FROM json_to_record(pgrst_payload.json_data) AS _("p_session_token" text, "p_reg_number" text) LIMIT 1) pgrst_body , LATERAL (SELECT "public"."customer_get_repair_card"("p_session_token" := pgrst_body."p_session_token", "p_reg_number" := pgrst_body."p_reg_number") pgrst_scalar) pgrst_call) SELECT null::bigint AS total_result_set, 1 AS page_total, coalesce(json_agg(_postgrest_t.pgrst_scalar)->0, 'null') AS body, nullif(current_setting('response.headers', true), '') AS response_headers, nullif(current_setting('response.status', true), '') AS response_status, '' AS response_inserted FROM (SELECT "customer_get_repair_card".* FROM "pgrst_source" AS "customer_get_repair_card"   LIMIT $2 OFFSET $3) _postgrest_t
```

### queryid 2689369065503617897

```sql
WITH pgrst_source AS (SELECT "pgrst_call".* FROM (SELECT $1 AS json_data) pgrst_payload, LATERAL (SELECT "p_branch" FROM json_to_record(pgrst_payload.json_data) AS _("p_branch" text) LIMIT $4) pgrst_body , LATERAL "public"."bodyshop_step_data_problems"("p_branch" := pgrst_body."p_branch") pgrst_call) SELECT $5::bigint AS total_result_set, pg_catalog.count(_postgrest_t) AS page_total, coalesce(json_agg(_postgrest_t), $6) AS body, nullif(current_setting($7, $8), $9) AS response_headers, nullif(current_setting($10, $11), $12) AS response_status, $13 AS response_inserted FROM (SELECT "record".* FROM "pgrst_source" AS "record"   LIMIT $2 OFFSET $3) _postgrest_t
```
