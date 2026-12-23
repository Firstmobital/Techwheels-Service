# Top 10 Slow Queries (Detailed) - 2026-12-23T05:57:43.962Z

| queryid | role | calls | mean_time | min_time | max_time | total_time | rows_read | cache_hit_rate | prop_total_time |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| -534437920694868153 | postgres | 45 | 44806.215124222200 | 32858.723696 | 49929.467446 | 2016279.680590 | 45 | 99.998470 | 31.226125 |
| -2876120296317350531 | supabase_admin | 12649 | 46.549013292276 | 3.391669 | 13830.813561 | 588798.469134 | 12825 | 99.999948 | 9.118722 |
| 8061216058664387170 | authenticated | 240 | 724.703513337500 | 584.140734 | 7975.092616 | 173928.843201 | 240 | 99.998160 | 2.693636 |
| 1540385275035270324 | anon | 1031 | 155.687469722599 | 84.090268 | 2749.823548 | 160513.781284 | 1031 | 99.984832 | 2.485877 |
| -2858821438646119233 | authenticated | 94 | 1432.297707819150 | 160.804964 | 7530.755507 | 134635.984535 | 94 | 99.913210 | 2.085108 |
| -4940625610212714371 | authenticated | 86 | 1558.129335802330 | 126.305583 | 7476.838998 | 133999.122879 | 86 | 99.995477 | 2.075244 |
| -3352928404112355420 | authenticated | 1229 | 91.123482782750 | 5.902976 | 4939.255617 | 111990.760340 | 1229 | 99.967884 | 1.734401 |
| 4573242354816643163 | authenticated | 576 | 187.780398138889 | 2.689544 | 4842.100378 | 108161.509328 | 576 | 99.697503 | 1.675097 |
| -6327570512180762919 | authenticated | 551 | 160.437640805808 | 6.300112 | 2313.156466 | 88401.140084 | 551 | 99.992658 | 1.369069 |
| -7519959885126554081 | authenticated | 180 | 450.984791777778 | 17.046112 | 7668.740928 | 81177.262520 | 180 | 99.910778 | 1.257192 |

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

### queryid 8061216058664387170

```sql
WITH pgrst_source AS (SELECT pgrst_call.pgrst_scalar FROM (SELECT $1 AS json_data) pgrst_payload, LATERAL (SELECT "p_limit", "p_max_ms" FROM json_to_record(pgrst_payload.json_data) AS _("p_limit" integer, "p_max_ms" integer) LIMIT $4) pgrst_body , LATERAL (SELECT "public"."psf_revenue_dms_drain_downstream_queue"("p_limit" := pgrst_body."p_limit", "p_max_ms" := pgrst_body."p_max_ms") pgrst_scalar) pgrst_call) SELECT $5::bigint AS total_result_set, $6 AS page_total, coalesce(json_agg(_postgrest_t.pgrst_scalar)->$7, $8) AS body, nullif(current_setting($9, $10), $11) AS response_headers, nullif(current_setting($12, $13), $14) AS response_status, $15 AS response_inserted FROM (SELECT "psf_revenue_dms_drain_downstream_queue".* FROM "pgrst_source" AS "psf_revenue_dms_drain_downstream_queue"   LIMIT $2 OFFSET $3) _postgrest_t
```

### queryid 1540385275035270324

```sql
WITH pgrst_source AS (SELECT pgrst_call.pgrst_scalar FROM (SELECT $1 AS json_data) pgrst_payload, LATERAL (SELECT "p_session_token", "p_reg_number" FROM json_to_record(pgrst_payload.json_data) AS _("p_session_token" text, "p_reg_number" text) LIMIT $4) pgrst_body , LATERAL (SELECT "public"."customer_get_repair_card"("p_session_token" := pgrst_body."p_session_token", "p_reg_number" := pgrst_body."p_reg_number") pgrst_scalar) pgrst_call) SELECT $5::bigint AS total_result_set, $6 AS page_total, coalesce(json_agg(_postgrest_t.pgrst_scalar)->$7, $8) AS body, nullif(current_setting($9, $10), $11) AS response_headers, nullif(current_setting($12, $13), $14) AS response_status, $15 AS response_inserted FROM (SELECT "customer_get_repair_card".* FROM "pgrst_source" AS "customer_get_repair_card"   LIMIT $2 OFFSET $3) _postgrest_t
```

### queryid -2858821438646119233

```sql
WITH pgrst_source AS (SELECT "pgrst_call".* FROM "public"."bodyshop_floor_board"() pgrst_call) SELECT $3::bigint AS total_result_set, pg_catalog.count(_postgrest_t) AS page_total, coalesce(json_agg(_postgrest_t), $4) AS body, nullif(current_setting($5, $6), $7) AS response_headers, nullif(current_setting($8, $9), $10) AS response_status, $11 AS response_inserted FROM (SELECT "record".* FROM "pgrst_source" AS "record"   LIMIT $1 OFFSET $2) _postgrest_t
```

### queryid -4940625610212714371

```sql
WITH pgrst_source AS (SELECT pgrst_call.pgrst_scalar FROM (SELECT $1 AS json_data) pgrst_payload, LATERAL (SELECT "p_card_id", "p_step" FROM json_to_record(pgrst_payload.json_data) AS _("p_card_id" integer, "p_step" integer) LIMIT $4) pgrst_body , LATERAL (SELECT "public"."bodyshop_step_checklist"("p_card_id" := pgrst_body."p_card_id", "p_step" := pgrst_body."p_step") pgrst_scalar) pgrst_call) SELECT $5::bigint AS total_result_set, $6 AS page_total, coalesce(json_agg(_postgrest_t.pgrst_scalar)->$7, $8) AS body, nullif(current_setting($9, $10), $11) AS response_headers, nullif(current_setting($12, $13), $14) AS response_status, $15 AS response_inserted FROM (SELECT "bodyshop_step_checklist".* FROM "pgrst_source" AS "bodyshop_step_checklist"   LIMIT $2 OFFSET $3) _postgrest_t
```

### queryid -3352928404112355420

```sql
WITH pgrst_source AS (SELECT "pgrst_call".* FROM (SELECT $1 AS json_data) pgrst_payload, LATERAL (SELECT "p_created_at_from", "p_created_at_to", "p_page_size", "p_cursor_created_at", "p_cursor_id", "p_service_types", "p_search_query", "p_require_non_empty_jc" FROM json_to_record(pgrst_payload.json_data) AS _("p_created_at_from" timestamp with time zone, "p_created_at_to" timestamp with time zone, "p_page_size" integer, "p_cursor_created_at" timestamp with time zone, "p_cursor_id" bigint, "p_service_types" text[], "p_search_query" text, "p_require_non_empty_jc" boolean) LIMIT $4) pgrst_body , LATERAL "public"."list_reception_entries_page"("p_created_at_from" := pgrst_body."p_created_at_from", "p_created_at_to" := pgrst_body."p_created_at_to", "p_page_size" := pgrst_body."p_page_size", "p_cursor_created_at" := pgrst_body."p_cursor_created_at", "p_cursor_id" := pgrst_body."p_cursor_id", "p_service_types" := pgrst_body."p_service_types", "p_search_query" := pgrst_body."p_search_query", "p_require_non_empty_jc" := pgrst_body."p_require_non_empty_jc") pgrst_call) SELECT $5::bigint AS total_result_set, pg_catalog.count(_postgrest_t) AS page_total, coalesce(json_agg(_postgrest_t), $6) AS body, nullif(current_setting($7, $8), $9) AS response_headers, nullif(current_setting($10, $11), $12) AS response_status, $13 AS response_inserted FROM (SELECT "service_reception_entries".* FROM "pgrst_source" AS "service_reception_entries"   LIMIT $2 OFFSET $3) _postgrest_t
```

### queryid 4573242354816643163

```sql
WITH pgrst_source AS ( SELECT "public"."parts_requests".* FROM "public"."parts_requests"  ORDER BY "public"."parts_requests"."created_at" DESC  LIMIT $1 OFFSET $2 )  SELECT $3::bigint AS total_result_set, pg_catalog.count(_postgrest_t) AS page_total, coalesce(json_agg(_postgrest_t), $4) AS body, nullif(current_setting($5, $6), $7) AS response_headers, nullif(current_setting($8, $9), $10) AS response_status, $11 AS response_inserted FROM ( SELECT * FROM pgrst_source ) _postgrest_t
```

### queryid -6327570512180762919

```sql
WITH pgrst_source AS ( SELECT "public"."technician_assignments".* FROM "public"."technician_assignments" WHERE  "public"."technician_assignments"."job_card_number" = ANY ($1)   ORDER BY "public"."technician_assignments"."id" DESC  LIMIT $2 OFFSET $3 )  SELECT $4::bigint AS total_result_set, pg_catalog.count(_postgrest_t) AS page_total, coalesce(json_agg(_postgrest_t), $5) AS body, nullif(current_setting($6, $7), $8) AS response_headers, nullif(current_setting($9, $10), $11) AS response_status, $12 AS response_inserted FROM ( SELECT * FROM pgrst_source ) _postgrest_t
```

### queryid -7519959885126554081

```sql
WITH pgrst_source AS (SELECT pgrst_call.pgrst_scalar FROM (SELECT $1 AS json_data) pgrst_payload, LATERAL (SELECT "p_from", "p_to", "p_status", "p_sa", "p_search", "p_limit", "p_offset", "p_date_basis", "p_payment_mode", "p_desk_status" FROM json_to_record(pgrst_payload.json_data) AS _("p_from" timestamp with time zone, "p_to" timestamp with time zone, "p_status" text[], "p_sa" text, "p_search" text, "p_limit" integer, "p_offset" integer, "p_date_basis" text, "p_payment_mode" text, "p_desk_status" text[]) LIMIT $4) pgrst_body , LATERAL (SELECT "public"."list_accounts_mechanical_cases_v2"("p_from" := pgrst_body."p_from", "p_to" := pgrst_body."p_to", "p_status" := pgrst_body."p_status", "p_sa" := pgrst_body."p_sa", "p_search" := pgrst_body."p_search", "p_limit" := pgrst_body."p_limit", "p_offset" := pgrst_body."p_offset", "p_date_basis" := pgrst_body."p_date_basis", "p_payment_mode" := pgrst_body."p_payment_mode", "p_desk_status" := pgrst_body."p_desk_status") pgrst_scalar) pgrst_call) SELECT $5::bigint AS total_result_set, $6 AS page_total, coalesce(json_agg(_postgrest_t.pgrst_scalar)->$7, $8) AS body, nullif(current_setting($9, $10), $11) AS response_headers, nullif(current_setting($12, $13), $14) AS response_status, $15 AS response_inserted FROM (SELECT "list_accounts_mechanical_cases_v2".* FROM "pgrst_source" AS "list_accounts_mechanical_cases_v2"   LIMIT $2 OFFSET $3) _postgrest_t
```
