# Top 10 Slow Queries (Detailed) - 2026-12-24T07:28:38.763Z

| queryid | role | calls | mean_time | min_time | max_time | total_time | rows_read | cache_hit_rate | prop_total_time |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| -7726440967385220442 | authenticator | 3 | 1042.184846666670 | 836.239458 | 1420.226871 | 3126.554540 | 3588 | null | 8.886871 |
| 1540385275035270324 | anon | 44 | 70.418203500000 | 3.797965 | 182.597999 | 3098.400954 | 44 | 99.985233 | 8.806848 |
| -2876120296317350531 | supabase_admin | 357 | 8.610493809524 | 3.403267 | 186.845022 | 3073.946290 | 357 | 99.996713 | 8.737338 |
| 6122073263884814292 | authenticated | 2 | 1052.371301500000 | 764.264647 | 1340.477956 | 2104.742603 | 2 | 93.899909 | 5.982489 |
| -3870254262842948165 | authenticated | 2 | 1044.517816000000 | 1004.082780 | 1084.952852 | 2089.035632 | 2 | 100.000000 | 5.937843 |
| -4247743326902822721 | authenticated | 2 | 988.845397500000 | 880.763089 | 1096.927706 | 1977.690795 | 2 | 97.007095 | 5.621358 |
| -5708723254081763768 | postgres | 1 | 1818.911778000000 | 1818.911778 | 1818.911778 | 1818.911778 | 267 | null | 5.170047 |
| 1540385275035270324 | service_role | 21 | 71.327196238095 | 3.717769 | 117.376616 | 1497.871121 | 21 | 100.000000 | 4.257526 |
| 630388026705653856 | anon | 31 | 47.999936967742 | 3.304904 | 121.650723 | 1487.998046 | 31 | 99.997718 | 4.229463 |
| -3352928404112355420 | authenticated | 32 | 45.730036656250 | 29.285143 | 112.876832 | 1463.361173 | 32 | 99.807342 | 4.159436 |

## Query Text

### queryid -7726440967385220442

```sql
SELECT name FROM pg_timezone_names
```

### queryid 1540385275035270324

```sql
WITH pgrst_source AS (SELECT pgrst_call.pgrst_scalar FROM (SELECT $1 AS json_data) pgrst_payload, LATERAL (SELECT "p_session_token", "p_reg_number" FROM json_to_record(pgrst_payload.json_data) AS _("p_session_token" text, "p_reg_number" text) LIMIT $4) pgrst_body , LATERAL (SELECT "public"."customer_get_repair_card"("p_session_token" := pgrst_body."p_session_token", "p_reg_number" := pgrst_body."p_reg_number") pgrst_scalar) pgrst_call) SELECT $5::bigint AS total_result_set, $6 AS page_total, coalesce(json_agg(_postgrest_t.pgrst_scalar)->$7, $8) AS body, nullif(current_setting($9, $10), $11) AS response_headers, nullif(current_setting($12, $13), $14) AS response_status, $15 AS response_inserted FROM (SELECT "customer_get_repair_card".* FROM "pgrst_source" AS "customer_get_repair_card"   LIMIT $2 OFFSET $3) _postgrest_t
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

### queryid 6122073263884814292

```sql
WITH pgrst_source AS (SELECT pgrst_call.pgrst_scalar FROM (SELECT $1 AS json_data) pgrst_payload, LATERAL (SELECT "p_repair_card_id" FROM json_to_record(pgrst_payload.json_data) AS _("p_repair_card_id" integer) LIMIT $4) pgrst_body , LATERAL (SELECT "public"."reconcile_bodyshop_invoice_from_dms_for_card"("p_repair_card_id" := pgrst_body."p_repair_card_id") pgrst_scalar) pgrst_call) SELECT $5::bigint AS total_result_set, $6 AS page_total, coalesce(json_agg(_postgrest_t.pgrst_scalar)->$7, $8) AS body, nullif(current_setting($9, $10), $11) AS response_headers, nullif(current_setting($12, $13), $14) AS response_status, $15 AS response_inserted FROM (SELECT "reconcile_bodyshop_invoice_from_dms_for_card".* FROM "pgrst_source" AS "reconcile_bodyshop_invoice_from_dms_for_card"   LIMIT $2 OFFSET $3) _postgrest_t
```

### queryid -3870254262842948165

```sql
WITH pgrst_source AS (SELECT pgrst_call.pgrst_scalar FROM (SELECT $1 AS json_data) pgrst_payload, LATERAL (SELECT "p_repair_card_id", "p_dry_run", "p_refresh_first" FROM json_to_record(pgrst_payload.json_data) AS _("p_repair_card_id" integer, "p_dry_run" boolean, "p_refresh_first" boolean) LIMIT $4) pgrst_body , LATERAL (SELECT "public"."sync_bodyshop_insurance_recon_for_card"("p_repair_card_id" := pgrst_body."p_repair_card_id", "p_dry_run" := pgrst_body."p_dry_run", "p_refresh_first" := pgrst_body."p_refresh_first") pgrst_scalar) pgrst_call) SELECT $5::bigint AS total_result_set, $6 AS page_total, coalesce(json_agg(_postgrest_t.pgrst_scalar)->$7, $8) AS body, nullif(current_setting($9, $10), $11) AS response_headers, nullif(current_setting($12, $13), $14) AS response_status, $15 AS response_inserted FROM (SELECT "sync_bodyshop_insurance_recon_for_card".* FROM "pgrst_source" AS "sync_bodyshop_insurance_recon_for_card"   LIMIT $2 OFFSET $3) _postgrest_t
```

### queryid -4247743326902822721

```sql
WITH pgrst_source AS (SELECT pgrst_call.pgrst_scalar FROM (SELECT $1 AS json_data) pgrst_payload, LATERAL (SELECT "p_state", "p_search", "p_limit", "p_offset" FROM json_to_record(pgrst_payload.json_data) AS _("p_state" text, "p_search" text, "p_limit" integer, "p_offset" integer) LIMIT $4) pgrst_body , LATERAL (SELECT "public"."payment_inbox_list_dos"("p_state" := pgrst_body."p_state", "p_search" := pgrst_body."p_search", "p_limit" := pgrst_body."p_limit", "p_offset" := pgrst_body."p_offset") pgrst_scalar) pgrst_call) SELECT $5::bigint AS total_result_set, $6 AS page_total, coalesce(json_agg(_postgrest_t.pgrst_scalar)->$7, $8) AS body, nullif(current_setting($9, $10), $11) AS response_headers, nullif(current_setting($12, $13), $14) AS response_status, $15 AS response_inserted FROM (SELECT "payment_inbox_list_dos".* FROM "pgrst_source" AS "payment_inbox_list_dos"   LIMIT $2 OFFSET $3) _postgrest_t
```

### queryid -5708723254081763768

```sql
select
      m->>$1 as version,
      m->>$2 as name,
      case
        when pg_catalog.jsonb_typeof(m->$3) = $4
        then array(select pg_catalog.jsonb_array_elements_text(m->$5))
        else $6
      end as statements
    from pg_catalog.jsonb_array_elements(
      coalesce(
        nullif(pg_catalog.current_setting($7, $8), $9)::pg_catalog.jsonb,
        $10::pg_catalog.jsonb
      )
    ) as m
    order by m->>'version' desc
  

-- source: dashboard
-- user: session:82dd2089-a0f5-48ef-8a45-06798c35a4ae
-- date: 2026-12-24T07:27:39.746Z
```

### queryid 1540385275035270324

```sql
WITH pgrst_source AS (SELECT pgrst_call.pgrst_scalar FROM (SELECT $1 AS json_data) pgrst_payload, LATERAL (SELECT "p_session_token", "p_reg_number" FROM json_to_record(pgrst_payload.json_data) AS _("p_session_token" text, "p_reg_number" text) LIMIT 1) pgrst_body , LATERAL (SELECT "public"."customer_get_repair_card"("p_session_token" := pgrst_body."p_session_token", "p_reg_number" := pgrst_body."p_reg_number") pgrst_scalar) pgrst_call) SELECT null::bigint AS total_result_set, 1 AS page_total, coalesce(json_agg(_postgrest_t.pgrst_scalar)->0, 'null') AS body, nullif(current_setting('response.headers', true), '') AS response_headers, nullif(current_setting('response.status', true), '') AS response_status, '' AS response_inserted FROM (SELECT "customer_get_repair_card".* FROM "pgrst_source" AS "customer_get_repair_card"   LIMIT $2 OFFSET $3) _postgrest_t
```

### queryid 630388026705653856

```sql
WITH pgrst_source AS (SELECT pgrst_call.pgrst_scalar FROM (SELECT $1 AS json_data) pgrst_payload, LATERAL (SELECT "p_session_token", "p_reg_number" FROM json_to_record(pgrst_payload.json_data) AS _("p_session_token" text, "p_reg_number" text) LIMIT $4) pgrst_body , LATERAL (SELECT "public"."customer_get_visit_context"("p_session_token" := pgrst_body."p_session_token", "p_reg_number" := pgrst_body."p_reg_number") pgrst_scalar) pgrst_call) SELECT $5::bigint AS total_result_set, $6 AS page_total, coalesce(json_agg(_postgrest_t.pgrst_scalar)->$7, $8) AS body, nullif(current_setting($9, $10), $11) AS response_headers, nullif(current_setting($12, $13), $14) AS response_status, $15 AS response_inserted FROM (SELECT "customer_get_visit_context".* FROM "pgrst_source" AS "customer_get_visit_context"   LIMIT $2 OFFSET $3) _postgrest_t
```

### queryid -3352928404112355420

```sql
WITH pgrst_source AS (SELECT "pgrst_call".* FROM (SELECT $1 AS json_data) pgrst_payload, LATERAL (SELECT "p_created_at_from", "p_created_at_to", "p_page_size", "p_cursor_created_at", "p_cursor_id", "p_service_types", "p_search_query", "p_require_non_empty_jc" FROM json_to_record(pgrst_payload.json_data) AS _("p_created_at_from" timestamp with time zone, "p_created_at_to" timestamp with time zone, "p_page_size" integer, "p_cursor_created_at" timestamp with time zone, "p_cursor_id" bigint, "p_service_types" text[], "p_search_query" text, "p_require_non_empty_jc" boolean) LIMIT $4) pgrst_body , LATERAL "public"."list_reception_entries_page"("p_created_at_from" := pgrst_body."p_created_at_from", "p_created_at_to" := pgrst_body."p_created_at_to", "p_page_size" := pgrst_body."p_page_size", "p_cursor_created_at" := pgrst_body."p_cursor_created_at", "p_cursor_id" := pgrst_body."p_cursor_id", "p_service_types" := pgrst_body."p_service_types", "p_search_query" := pgrst_body."p_search_query", "p_require_non_empty_jc" := pgrst_body."p_require_non_empty_jc") pgrst_call) SELECT $5::bigint AS total_result_set, pg_catalog.count(_postgrest_t) AS page_total, coalesce(json_agg(_postgrest_t), $6) AS body, nullif(current_setting($7, $8), $9) AS response_headers, nullif(current_setting($10, $11), $12) AS response_status, $13 AS response_inserted FROM (SELECT "service_reception_entries".* FROM "pgrst_source" AS "service_reception_entries"   LIMIT $2 OFFSET $3) _postgrest_t
```
