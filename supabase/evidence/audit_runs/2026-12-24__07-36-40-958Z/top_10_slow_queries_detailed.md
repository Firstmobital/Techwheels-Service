# Top 10 Slow Queries (Detailed) - 2026-12-24T07:36:40.958Z

| queryid | role | calls | mean_time | min_time | max_time | total_time | rows_read | cache_hit_rate | prop_total_time |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| -2858821438646119233 | authenticated | 11 | 1910.493517000000 | 361.893870 | 7466.037860 | 21015.428687 | 11 | 99.930342 | 11.425431 |
| 6342446368213431889 | service_role | 88 | 215.929784193182 | 15.280695 | 5991.264792 | 19001.821009 | 88 | 99.206537 | 10.330695 |
| -2876120296317350531 | supabase_admin | 1289 | 13.588259645462 | 3.303751 | 2233.723146 | 17515.266683 | 1289 | 99.999102 | 9.522502 |
| 1540385275035270324 | anon | 226 | 72.172276181416 | 3.764665 | 375.509150 | 16310.934417 | 226 | 99.987327 | 8.867745 |
| -4247743326902822721 | authenticated | 7 | 1703.803469571430 | 768.917401 | 5030.006665 | 11926.624287 | 7 | 99.160194 | 6.484132 |
| -8361959965449121669 | authenticated | 88 | 102.769256125000 | 20.178913 | 2599.499057 | 9043.694539 | 88 | 99.841966 | 4.916774 |
| 630388026705653856 | anon | 161 | 49.575921118012 | 2.934572 | 868.098195 | 7981.723300 | 161 | 99.998002 | 4.339413 |
| -3352928404112355420 | authenticated | 128 | 60.940524539063 | 28.473523 | 292.360826 | 7800.387141 | 128 | 99.946660 | 4.240826 |
| 1540385275035270324 | service_role | 98 | 73.130036173469 | 3.717769 | 459.909079 | 7166.743545 | 98 | 99.993385 | 3.896334 |
| 7289103154537838031 | authenticated | 130 | 34.783580953846 | 2.955441 | 1481.496859 | 4521.865524 | 130 | 99.677679 | 2.458397 |

## Query Text

### queryid -2858821438646119233

```sql
WITH pgrst_source AS (SELECT "pgrst_call".* FROM "public"."bodyshop_floor_board"() pgrst_call) SELECT $3::bigint AS total_result_set, pg_catalog.count(_postgrest_t) AS page_total, coalesce(json_agg(_postgrest_t), $4) AS body, nullif(current_setting($5, $6), $7) AS response_headers, nullif(current_setting($8, $9), $10) AS response_status, $11 AS response_inserted FROM (SELECT "record".* FROM "pgrst_source" AS "record"   LIMIT $1 OFFSET $2) _postgrest_t
```

### queryid 6342446368213431889

```sql
WITH pgrst_source AS (SELECT "pgrst_call".* FROM (SELECT $1 AS json_data) pgrst_payload, LATERAL (SELECT "p_import_run_id" FROM json_to_record(pgrst_payload.json_data) AS _("p_import_run_id" bigint) LIMIT $4) pgrst_body , LATERAL "public"."process_psf_import_run"("p_import_run_id" := pgrst_body."p_import_run_id") pgrst_call) SELECT $5::bigint AS total_result_set, pg_catalog.count(_postgrest_t) AS page_total, coalesce(json_agg(_postgrest_t), $6) AS body, nullif(current_setting($7, $8), $9) AS response_headers, nullif(current_setting($10, $11), $12) AS response_status, $13 AS response_inserted FROM (SELECT "record".* FROM "pgrst_source" AS "record"   LIMIT $2 OFFSET $3) _postgrest_t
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

### queryid -4247743326902822721

```sql
WITH pgrst_source AS (SELECT pgrst_call.pgrst_scalar FROM (SELECT $1 AS json_data) pgrst_payload, LATERAL (SELECT "p_state", "p_search", "p_limit", "p_offset" FROM json_to_record(pgrst_payload.json_data) AS _("p_state" text, "p_search" text, "p_limit" integer, "p_offset" integer) LIMIT $4) pgrst_body , LATERAL (SELECT "public"."payment_inbox_list_dos"("p_state" := pgrst_body."p_state", "p_search" := pgrst_body."p_search", "p_limit" := pgrst_body."p_limit", "p_offset" := pgrst_body."p_offset") pgrst_scalar) pgrst_call) SELECT $5::bigint AS total_result_set, $6 AS page_total, coalesce(json_agg(_postgrest_t.pgrst_scalar)->$7, $8) AS body, nullif(current_setting($9, $10), $11) AS response_headers, nullif(current_setting($12, $13), $14) AS response_status, $15 AS response_inserted FROM (SELECT "payment_inbox_list_dos".* FROM "pgrst_source" AS "payment_inbox_list_dos"   LIMIT $2 OFFSET $3) _postgrest_t
```

### queryid -8361959965449121669

```sql
WITH pgrst_source AS (SELECT "pgrst_call".* FROM (SELECT $1 AS json_data) pgrst_payload, LATERAL (SELECT "p_branch_slot", "p_source_file_name", "p_rows" FROM json_to_record(pgrst_payload.json_data) AS _("p_branch_slot" text, "p_source_file_name" text, "p_rows" jsonb) LIMIT $4) pgrst_body , LATERAL "public"."enqueue_psf_import_run"("p_branch_slot" := pgrst_body."p_branch_slot", "p_source_file_name" := pgrst_body."p_source_file_name", "p_rows" := pgrst_body."p_rows") pgrst_call) SELECT $5::bigint AS total_result_set, pg_catalog.count(_postgrest_t) AS page_total, coalesce(json_agg(_postgrest_t), $6) AS body, nullif(current_setting($7, $8), $9) AS response_headers, nullif(current_setting($10, $11), $12) AS response_status, $13 AS response_inserted FROM (SELECT "record".* FROM "pgrst_source" AS "record"   LIMIT $2 OFFSET $3) _postgrest_t
```

### queryid 630388026705653856

```sql
WITH pgrst_source AS (SELECT pgrst_call.pgrst_scalar FROM (SELECT $1 AS json_data) pgrst_payload, LATERAL (SELECT "p_session_token", "p_reg_number" FROM json_to_record(pgrst_payload.json_data) AS _("p_session_token" text, "p_reg_number" text) LIMIT $4) pgrst_body , LATERAL (SELECT "public"."customer_get_visit_context"("p_session_token" := pgrst_body."p_session_token", "p_reg_number" := pgrst_body."p_reg_number") pgrst_scalar) pgrst_call) SELECT $5::bigint AS total_result_set, $6 AS page_total, coalesce(json_agg(_postgrest_t.pgrst_scalar)->$7, $8) AS body, nullif(current_setting($9, $10), $11) AS response_headers, nullif(current_setting($12, $13), $14) AS response_status, $15 AS response_inserted FROM (SELECT "customer_get_visit_context".* FROM "pgrst_source" AS "customer_get_visit_context"   LIMIT $2 OFFSET $3) _postgrest_t
```

### queryid -3352928404112355420

```sql
WITH pgrst_source AS (SELECT "pgrst_call".* FROM (SELECT $1 AS json_data) pgrst_payload, LATERAL (SELECT "p_created_at_from", "p_created_at_to", "p_page_size", "p_cursor_created_at", "p_cursor_id", "p_service_types", "p_search_query", "p_require_non_empty_jc" FROM json_to_record(pgrst_payload.json_data) AS _("p_created_at_from" timestamp with time zone, "p_created_at_to" timestamp with time zone, "p_page_size" integer, "p_cursor_created_at" timestamp with time zone, "p_cursor_id" bigint, "p_service_types" text[], "p_search_query" text, "p_require_non_empty_jc" boolean) LIMIT $4) pgrst_body , LATERAL "public"."list_reception_entries_page"("p_created_at_from" := pgrst_body."p_created_at_from", "p_created_at_to" := pgrst_body."p_created_at_to", "p_page_size" := pgrst_body."p_page_size", "p_cursor_created_at" := pgrst_body."p_cursor_created_at", "p_cursor_id" := pgrst_body."p_cursor_id", "p_service_types" := pgrst_body."p_service_types", "p_search_query" := pgrst_body."p_search_query", "p_require_non_empty_jc" := pgrst_body."p_require_non_empty_jc") pgrst_call) SELECT $5::bigint AS total_result_set, pg_catalog.count(_postgrest_t) AS page_total, coalesce(json_agg(_postgrest_t), $6) AS body, nullif(current_setting($7, $8), $9) AS response_headers, nullif(current_setting($10, $11), $12) AS response_status, $13 AS response_inserted FROM (SELECT "service_reception_entries".* FROM "pgrst_source" AS "service_reception_entries"   LIMIT $2 OFFSET $3) _postgrest_t
```

### queryid 1540385275035270324

```sql
WITH pgrst_source AS (SELECT pgrst_call.pgrst_scalar FROM (SELECT $1 AS json_data) pgrst_payload, LATERAL (SELECT "p_session_token", "p_reg_number" FROM json_to_record(pgrst_payload.json_data) AS _("p_session_token" text, "p_reg_number" text) LIMIT 1) pgrst_body , LATERAL (SELECT "public"."customer_get_repair_card"("p_session_token" := pgrst_body."p_session_token", "p_reg_number" := pgrst_body."p_reg_number") pgrst_scalar) pgrst_call) SELECT null::bigint AS total_result_set, 1 AS page_total, coalesce(json_agg(_postgrest_t.pgrst_scalar)->0, 'null') AS body, nullif(current_setting('response.headers', true), '') AS response_headers, nullif(current_setting('response.status', true), '') AS response_status, '' AS response_inserted FROM (SELECT "customer_get_repair_card".* FROM "pgrst_source" AS "customer_get_repair_card"   LIMIT $2 OFFSET $3) _postgrest_t
```

### queryid 7289103154537838031

```sql
WITH pgrst_source AS (SELECT pgrst_call.pgrst_scalar FROM (SELECT "public"."get_nav_badges"() pgrst_scalar) pgrst_call) SELECT $3::bigint AS total_result_set, $4 AS page_total, coalesce(json_agg(_postgrest_t.pgrst_scalar)->$5, $6) AS body, nullif(current_setting($7, $8), $9) AS response_headers, nullif(current_setting($10, $11), $12) AS response_status, $13 AS response_inserted FROM (SELECT "get_nav_badges".* FROM "pgrst_source" AS "get_nav_badges"   LIMIT $1 OFFSET $2) _postgrest_t
```
