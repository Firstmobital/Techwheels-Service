# Top 10 Slow Queries (Detailed) - 2026-12-23T07:10:18.556Z

| queryid | role | calls | mean_time | min_time | max_time | total_time | rows_read | cache_hit_rate | prop_total_time |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| -534437920694868153 | postgres | 72 | 28707.307640013900 | 1.677453 | 50173.187918 | 2066926.150081 | 72 | 99.997866 | 23.770583 |
| -2876120296317350531 | supabase_admin | 20567 | 45.154573367822 | 3.379241 | 13830.813561 | 928694.110456 | 20743 | 99.999965 | 10.680401 |
| 1540385275035270324 | anon | 1544 | 187.140685209844 | 84.090268 | 2974.096784 | 288945.217964 | 1544 | 99.988499 | 3.323000 |
| -2858821438646119233 | authenticated | 180 | 1225.825367955560 | 160.804964 | 7530.755507 | 220648.566232 | 180 | 99.948971 | 2.537558 |
| -6327570512180762919 | authenticated | 1264 | 169.788371785601 | 6.300112 | 3176.980962 | 214612.501937 | 1264 | 99.994391 | 2.468141 |
| -4940625610212714371 | authenticated | 166 | 1215.237616765060 | 18.603188 | 7476.838998 | 201729.444383 | 166 | 99.996046 | 2.319980 |
| -3352928404112355420 | authenticated | 2330 | 79.843653963949 | 4.721090 | 4939.255617 | 186035.713736 | 2330 | 99.977346 | 2.139495 |
| 8061216058664387170 | authenticated | 240 | 724.703513337500 | 584.140734 | 7975.092616 | 173928.843201 | 240 | 99.998160 | 2.000260 |
| 1540385275035270324 | service_role | 679 | 206.971968621502 | 84.532446 | 3495.137263 | 140533.966694 | 679 | 99.983356 | 1.616204 |
| 630388026705653856 | anon | 1128 | 123.434062597518 | 45.199532 | 2485.673453 | 139233.622610 | 1128 | 99.993369 | 1.601249 |

## Query Text

### queryid -534437920694868153

```sql
SELECT public.insurance_recon_drain_deferred_card_sync($1, $2)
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

### queryid -6327570512180762919

```sql
WITH pgrst_source AS ( SELECT "public"."technician_assignments".* FROM "public"."technician_assignments" WHERE  "public"."technician_assignments"."job_card_number" = ANY ($1)   ORDER BY "public"."technician_assignments"."id" DESC  LIMIT $2 OFFSET $3 )  SELECT $4::bigint AS total_result_set, pg_catalog.count(_postgrest_t) AS page_total, coalesce(json_agg(_postgrest_t), $5) AS body, nullif(current_setting($6, $7), $8) AS response_headers, nullif(current_setting($9, $10), $11) AS response_status, $12 AS response_inserted FROM ( SELECT * FROM pgrst_source ) _postgrest_t
```

### queryid -4940625610212714371

```sql
WITH pgrst_source AS (SELECT pgrst_call.pgrst_scalar FROM (SELECT $1 AS json_data) pgrst_payload, LATERAL (SELECT "p_card_id", "p_step" FROM json_to_record(pgrst_payload.json_data) AS _("p_card_id" integer, "p_step" integer) LIMIT $4) pgrst_body , LATERAL (SELECT "public"."bodyshop_step_checklist"("p_card_id" := pgrst_body."p_card_id", "p_step" := pgrst_body."p_step") pgrst_scalar) pgrst_call) SELECT $5::bigint AS total_result_set, $6 AS page_total, coalesce(json_agg(_postgrest_t.pgrst_scalar)->$7, $8) AS body, nullif(current_setting($9, $10), $11) AS response_headers, nullif(current_setting($12, $13), $14) AS response_status, $15 AS response_inserted FROM (SELECT "bodyshop_step_checklist".* FROM "pgrst_source" AS "bodyshop_step_checklist"   LIMIT $2 OFFSET $3) _postgrest_t
```

### queryid -3352928404112355420

```sql
WITH pgrst_source AS (SELECT "pgrst_call".* FROM (SELECT $1 AS json_data) pgrst_payload, LATERAL (SELECT "p_created_at_from", "p_created_at_to", "p_page_size", "p_cursor_created_at", "p_cursor_id", "p_service_types", "p_search_query", "p_require_non_empty_jc" FROM json_to_record(pgrst_payload.json_data) AS _("p_created_at_from" timestamp with time zone, "p_created_at_to" timestamp with time zone, "p_page_size" integer, "p_cursor_created_at" timestamp with time zone, "p_cursor_id" bigint, "p_service_types" text[], "p_search_query" text, "p_require_non_empty_jc" boolean) LIMIT $4) pgrst_body , LATERAL "public"."list_reception_entries_page"("p_created_at_from" := pgrst_body."p_created_at_from", "p_created_at_to" := pgrst_body."p_created_at_to", "p_page_size" := pgrst_body."p_page_size", "p_cursor_created_at" := pgrst_body."p_cursor_created_at", "p_cursor_id" := pgrst_body."p_cursor_id", "p_service_types" := pgrst_body."p_service_types", "p_search_query" := pgrst_body."p_search_query", "p_require_non_empty_jc" := pgrst_body."p_require_non_empty_jc") pgrst_call) SELECT $5::bigint AS total_result_set, pg_catalog.count(_postgrest_t) AS page_total, coalesce(json_agg(_postgrest_t), $6) AS body, nullif(current_setting($7, $8), $9) AS response_headers, nullif(current_setting($10, $11), $12) AS response_status, $13 AS response_inserted FROM (SELECT "service_reception_entries".* FROM "pgrst_source" AS "service_reception_entries"   LIMIT $2 OFFSET $3) _postgrest_t
```

### queryid 8061216058664387170

```sql
WITH pgrst_source AS (SELECT pgrst_call.pgrst_scalar FROM (SELECT $1 AS json_data) pgrst_payload, LATERAL (SELECT "p_limit", "p_max_ms" FROM json_to_record(pgrst_payload.json_data) AS _("p_limit" integer, "p_max_ms" integer) LIMIT $4) pgrst_body , LATERAL (SELECT "public"."psf_revenue_dms_drain_downstream_queue"("p_limit" := pgrst_body."p_limit", "p_max_ms" := pgrst_body."p_max_ms") pgrst_scalar) pgrst_call) SELECT $5::bigint AS total_result_set, $6 AS page_total, coalesce(json_agg(_postgrest_t.pgrst_scalar)->$7, $8) AS body, nullif(current_setting($9, $10), $11) AS response_headers, nullif(current_setting($12, $13), $14) AS response_status, $15 AS response_inserted FROM (SELECT "psf_revenue_dms_drain_downstream_queue".* FROM "pgrst_source" AS "psf_revenue_dms_drain_downstream_queue"   LIMIT $2 OFFSET $3) _postgrest_t
```

### queryid 1540385275035270324

```sql
WITH pgrst_source AS (SELECT pgrst_call.pgrst_scalar FROM (SELECT $1 AS json_data) pgrst_payload, LATERAL (SELECT "p_session_token", "p_reg_number" FROM json_to_record(pgrst_payload.json_data) AS _("p_session_token" text, "p_reg_number" text) LIMIT $4) pgrst_body , LATERAL (SELECT "public"."customer_get_repair_card"("p_session_token" := pgrst_body."p_session_token", "p_reg_number" := pgrst_body."p_reg_number") pgrst_scalar) pgrst_call) SELECT $5::bigint AS total_result_set, $6 AS page_total, coalesce(json_agg(_postgrest_t.pgrst_scalar)->$7, $8) AS body, nullif(current_setting($9, $10), $11) AS response_headers, nullif(current_setting($12, $13), $14) AS response_status, $15 AS response_inserted FROM (SELECT "customer_get_repair_card".* FROM "pgrst_source" AS "customer_get_repair_card"   LIMIT $2 OFFSET $3) _postgrest_t
```

### queryid 630388026705653856

```sql
WITH pgrst_source AS (SELECT pgrst_call.pgrst_scalar FROM (SELECT $1 AS json_data) pgrst_payload, LATERAL (SELECT "p_session_token", "p_reg_number" FROM json_to_record(pgrst_payload.json_data) AS _("p_session_token" text, "p_reg_number" text) LIMIT $4) pgrst_body , LATERAL (SELECT "public"."customer_get_visit_context"("p_session_token" := pgrst_body."p_session_token", "p_reg_number" := pgrst_body."p_reg_number") pgrst_scalar) pgrst_call) SELECT $5::bigint AS total_result_set, $6 AS page_total, coalesce(json_agg(_postgrest_t.pgrst_scalar)->$7, $8) AS body, nullif(current_setting($9, $10), $11) AS response_headers, nullif(current_setting($12, $13), $14) AS response_status, $15 AS response_inserted FROM (SELECT "customer_get_visit_context".* FROM "pgrst_source" AS "customer_get_visit_context"   LIMIT $2 OFFSET $3) _postgrest_t
```
