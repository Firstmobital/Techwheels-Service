-- DBL-0229: list_reception_entries_page speed (same rows, same order, far less work per call).
-- STATUS: draft, NOT applied to production yet (independent equivalence check running).
-- This RPC was the database's biggest load on 14 Dec 2026 (1,520 calls, mean 1.6 s, edge p90 36 s).
-- Rollback: re-run the function from 20261009180000_reception_list_bodyshop_fi_fast_path.sql
-- (production's previous body). Same signature, return type, volatility, SECURITY DEFINER and
-- search_path, so grants are kept. No table, index or data change.
--
-- list_reception_entries_page: same output, far less work per call.
-- Why it was slow (measured on production data, rolled-back transactions):
--  1) Every call: the reception-location lookup ran employee_has_business_role() on all
--     ~257 employee_master rows (non-inlinable SQL function with SET search_path, ~0.3 ms each)
--     before joining to the caller's 1-3 links  -> ~80 ms baseline for every user, even admin.
--  2) Fallback scope (CRM/SM/GM, mixed-permission users, bodyshop/survey users without a
--     floor-incharge link): service_reception_entry_in_summary_scope() ran per row, ~3-9 ms
--     each; with few/no matches the whole date range is scanned -> 7-17 s per call (30 days).
--  3) Floor-incharge scopes called the per-SA scope function for all 257 employees (~250-300 ms).
-- Fix: evaluate permission checks once, join the caller's links first, and evaluate the
-- SA-dependent scope functions once per distinct SA code / (fuel, location) pair instead of
-- per row. The same five OR-ed terms of service_reception_entry_in_summary_scope are kept.
-- No index changes needed. RLS is not involved (SECURITY DEFINER, owner postgres).
CREATE OR REPLACE FUNCTION public.list_reception_entries_page(p_created_at_from timestamp with time zone, p_created_at_to timestamp with time zone, p_page_size integer DEFAULT 100, p_cursor_created_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_cursor_id bigint DEFAULT NULL::bigint, p_service_types text[] DEFAULT NULL::text[], p_search_query text DEFAULT NULL::text, p_require_non_empty_jc boolean DEFAULT false)
 RETURNS SETOF public.service_reception_entries
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid uuid;
  v_search text;
  v_page_size integer;
  v_is_admin boolean;
  v_broad_scope boolean;
  v_hmv_reception boolean;
  v_hmv_sa boolean;
  v_hmm_sa boolean;
  v_hmv_fi boolean;
  v_hmv_bs boolean;
  v_hmm_bs boolean;
  v_linked_service_floor_fi_only boolean;
  v_use_advisor_own_codes boolean;
  v_reception_location_only boolean;
  v_reception_location_key text;
  v_reception_dealer_only boolean;
  v_use_floor_incharge_scope boolean;
  v_linked_bodyshop_floor_fi_only boolean;
  v_use_bodyshop_floor_incharge_scope boolean;
  v_dealer_codes text[];
  v_scope_dealer_keys text[];
  v_my_codes text[];
  v_sa_codes_cd text[];
  v_sa_codes_e text[];
BEGIN
  IF p_created_at_from IS NULL OR p_created_at_to IS NULL THEN
    RAISE EXCEPTION 'created_at range is required'
      USING ERRCODE = '22023';
  END IF;

  v_uid := auth.uid();
  v_search := NULLIF(btrim(coalesce(p_search_query, '')), '');
  v_page_size := least(greatest(coalesce(p_page_size, 100), 1), 100);
  v_is_admin := public.is_admin();
  v_broad_scope := public.user_needs_sa_summary_broad_scope();

  -- Each permission check evaluated once (they are STABLE: same value every call).
  v_hmv_reception := public.has_module_view('reception'::text);
  v_hmv_sa := public.has_module_view('service_advisor'::text);
  v_hmm_sa := public.has_module_modify('service_advisor'::text);
  v_hmv_fi := public.has_module_view('floor_incharge'::text);
  v_hmv_bs := public.has_module_view('bodyshop_floor'::text);
  v_hmm_bs := public.has_module_modify('bodyshop_floor'::text);

  -- Same rows as before, but joins the caller's few links first so the costly
  -- role check runs only on the caller's employee rows (not on all of employee_master).
  WITH my_em AS MATERIALIZED (
    SELECT em.role, em.location
      FROM public.user_employee_links uel
      JOIN public.employee_master em
        ON em.employee_code IS NOT NULL
       AND upper(btrim(coalesce(em.employee_code, ''))) = upper(btrim(uel.employee_code))
     WHERE uel.user_id = v_uid
       AND uel.is_active = true
       AND em.is_active = true
  )
  SELECT CASE
           WHEN count(DISTINCT public.normalize_employee_location_key(m.location)) = 1
             THEN min(public.normalize_employee_location_key(m.location))
           ELSE NULL
         END
    INTO v_reception_location_key
    FROM my_em m
   WHERE public.employee_has_business_role(m.role, 'RECEPTION')
     AND public.normalize_employee_location_key(m.location) IS NOT NULL;

  v_reception_location_only :=
    NOT v_is_admin
    AND NOT v_broad_scope
    AND v_hmv_reception
    AND NOT v_hmv_sa
    AND NOT v_hmm_sa
    AND NOT v_hmv_fi
    AND NOT v_hmv_bs
    AND NOT v_hmm_bs
    AND v_reception_location_key IS NOT NULL;

  SELECT coalesce(
    array_agg(DISTINCT upper(btrim(dc))) FILTER (WHERE btrim(coalesce(dc, '')) <> ''),
    ARRAY[]::text[]
  )
    INTO v_dealer_codes
    FROM unnest(public.my_effective_dealer_codes()) AS dc;

  v_reception_dealer_only :=
    NOT v_is_admin
    AND NOT v_reception_location_only
    AND v_hmv_reception
    AND coalesce(array_length(v_dealer_codes, 1), 0) > 0
    AND NOT v_hmv_fi
    AND NOT v_hmv_bs
    AND NOT v_hmm_bs;

  v_linked_service_floor_fi_only :=
    EXISTS (
      SELECT 1
      FROM public.user_employee_links uel
      JOIN public.employee_master em ON em.employee_code = uel.employee_code
      WHERE uel.user_id = v_uid
        AND uel.is_active = true
        AND public.employee_has_business_role(em.role, 'FLOOR_INCHARGE')
        AND upper(replace(btrim(coalesce(em.department, '')), ' ', '')) = 'SERVICE'
        AND NOT public.employee_has_business_role(em.role, 'SA')
    );

  v_use_advisor_own_codes :=
    NOT v_is_admin
    AND NOT v_reception_location_only
    AND NOT v_broad_scope
    AND NOT v_hmv_bs
    AND NOT v_hmm_bs
    AND NOT v_linked_service_floor_fi_only
    AND EXISTS (
      SELECT 1
      FROM public.user_employee_links uel
      WHERE uel.user_id = v_uid
        AND uel.is_active = true
    );

  v_linked_bodyshop_floor_fi_only :=
    EXISTS (
      SELECT 1
      FROM public.user_employee_links uel
      JOIN public.employee_master em ON em.employee_code = uel.employee_code
      WHERE uel.user_id = v_uid
        AND uel.is_active = true
        AND public.employee_has_business_role(em.role, 'FLOOR_INCHARGE')
        AND upper(replace(btrim(coalesce(em.department, '')), ' ', '')) = 'BODYSHOP'
        AND NOT public.employee_has_business_role(em.role, 'SA')
    );

  v_use_floor_incharge_scope :=
    NOT v_is_admin
    AND NOT v_reception_location_only
    AND NOT v_broad_scope
    AND NOT v_reception_dealer_only
    AND NOT v_use_advisor_own_codes
    AND v_hmv_fi
    AND (
      (NOT v_hmv_bs AND NOT v_hmm_bs)
      OR v_linked_service_floor_fi_only
    );

  v_use_bodyshop_floor_incharge_scope :=
    NOT v_is_admin
    AND NOT v_reception_location_only
    AND NOT v_broad_scope
    AND NOT v_reception_dealer_only
    AND NOT v_use_advisor_own_codes
    AND NOT v_use_floor_incharge_scope
    AND v_linked_bodyshop_floor_fi_only
    AND (v_hmv_bs OR v_hmm_bs);

  IF v_is_admin THEN
    RETURN QUERY
    SELECT r.*
      FROM public.service_reception_entries r
     WHERE r.created_at >= p_created_at_from
       AND r.created_at <= p_created_at_to
       AND (p_service_types IS NULL OR cardinality(p_service_types) = 0 OR r.service_type = ANY (p_service_types))
       AND (NOT coalesce(p_require_non_empty_jc, false) OR NULLIF(btrim(r.jc_number), '') IS NOT NULL)
       AND (
         v_search IS NULL
         OR r.reg_number ILIKE ('%' || v_search || '%')
         OR coalesce(r.model, '') ILIKE ('%' || v_search || '%')
         OR coalesce(r.jc_number, '') ILIKE ('%' || v_search || '%')
         OR coalesce(r.owner_name, '') ILIKE ('%' || v_search || '%')
         OR coalesce(r.owner_phone, '') ILIKE ('%' || v_search || '%')
         OR coalesce(r.sa_name, '') ILIKE ('%' || v_search || '%')
         OR coalesce(r.sa_display_name, '') ILIKE ('%' || v_search || '%')
         OR coalesce(r.source, '') ILIKE ('%' || v_search || '%')
         OR coalesce(r.created_by, '') ILIKE ('%' || v_search || '%')
       )
       AND (p_cursor_created_at IS NULL OR p_cursor_id IS NULL OR (r.created_at, r.id) < (p_cursor_created_at, p_cursor_id))
     ORDER BY r.created_at DESC, r.id DESC
     LIMIT v_page_size;
    RETURN;
  END IF;

  IF v_reception_location_only THEN
    RETURN QUERY
    SELECT r.*
      FROM public.service_reception_entries r
     WHERE r.created_at >= p_created_at_from
       AND r.created_at <= p_created_at_to
       AND COALESCE(
             public.normalize_employee_location_key(r.location),
             public.normalize_employee_location_key(r.branch)
           ) = v_reception_location_key
       AND (p_service_types IS NULL OR cardinality(p_service_types) = 0 OR r.service_type = ANY (p_service_types))
       AND (NOT coalesce(p_require_non_empty_jc, false) OR NULLIF(btrim(r.jc_number), '') IS NOT NULL)
       AND (
         v_search IS NULL
         OR r.reg_number ILIKE ('%' || v_search || '%')
         OR coalesce(r.model, '') ILIKE ('%' || v_search || '%')
         OR coalesce(r.jc_number, '') ILIKE ('%' || v_search || '%')
         OR coalesce(r.owner_name, '') ILIKE ('%' || v_search || '%')
         OR coalesce(r.owner_phone, '') ILIKE ('%' || v_search || '%')
         OR coalesce(r.sa_name, '') ILIKE ('%' || v_search || '%')
         OR coalesce(r.sa_display_name, '') ILIKE ('%' || v_search || '%')
         OR coalesce(r.source, '') ILIKE ('%' || v_search || '%')
         OR coalesce(r.created_by, '') ILIKE ('%' || v_search || '%')
       )
       AND (p_cursor_created_at IS NULL OR p_cursor_id IS NULL OR (r.created_at, r.id) < (p_cursor_created_at, p_cursor_id))
     ORDER BY r.created_at DESC, r.id DESC
     LIMIT v_page_size;
    RETURN;
  END IF;

  IF v_use_advisor_own_codes THEN
    RETURN QUERY
    SELECT r.*
      FROM public.service_reception_entries r
      INNER JOIN public.user_employee_links uel
        ON uel.user_id = v_uid
        AND uel.is_active = true
        AND uel.employee_code = r.sa_employee_code
     WHERE r.created_at >= p_created_at_from
       AND r.created_at <= p_created_at_to
       AND (p_service_types IS NULL OR cardinality(p_service_types) = 0 OR r.service_type = ANY (p_service_types))
       AND (NOT coalesce(p_require_non_empty_jc, false) OR NULLIF(btrim(r.jc_number), '') IS NOT NULL)
       AND (
         v_search IS NULL
         OR r.reg_number ILIKE ('%' || v_search || '%')
         OR coalesce(r.model, '') ILIKE ('%' || v_search || '%')
         OR coalesce(r.jc_number, '') ILIKE ('%' || v_search || '%')
         OR coalesce(r.owner_name, '') ILIKE ('%' || v_search || '%')
         OR coalesce(r.owner_phone, '') ILIKE ('%' || v_search || '%')
         OR coalesce(r.sa_name, '') ILIKE ('%' || v_search || '%')
         OR coalesce(r.sa_display_name, '') ILIKE ('%' || v_search || '%')
         OR coalesce(r.source, '') ILIKE ('%' || v_search || '%')
         OR coalesce(r.created_by, '') ILIKE ('%' || v_search || '%')
       )
       AND (p_cursor_created_at IS NULL OR p_cursor_id IS NULL OR (r.created_at, r.id) < (p_cursor_created_at, p_cursor_id))
     ORDER BY r.created_at DESC, r.id DESC
     LIMIT v_page_size;
    RETURN;
  END IF;

  IF v_reception_dealer_only THEN
    RETURN QUERY
    SELECT r.*
      FROM public.service_reception_entries r
     WHERE r.created_at >= p_created_at_from
       AND r.created_at <= p_created_at_to
       AND upper(btrim(r.dealer_code)) = ANY (v_dealer_codes)
       AND (p_service_types IS NULL OR cardinality(p_service_types) = 0 OR r.service_type = ANY (p_service_types))
       AND (NOT coalesce(p_require_non_empty_jc, false) OR NULLIF(btrim(r.jc_number), '') IS NOT NULL)
       AND (
         v_search IS NULL
         OR r.reg_number ILIKE ('%' || v_search || '%')
         OR coalesce(r.model, '') ILIKE ('%' || v_search || '%')
         OR coalesce(r.jc_number, '') ILIKE ('%' || v_search || '%')
         OR coalesce(r.owner_name, '') ILIKE ('%' || v_search || '%')
         OR coalesce(r.owner_phone, '') ILIKE ('%' || v_search || '%')
         OR coalesce(r.sa_name, '') ILIKE ('%' || v_search || '%')
         OR coalesce(r.sa_display_name, '') ILIKE ('%' || v_search || '%')
         OR coalesce(r.source, '') ILIKE ('%' || v_search || '%')
         OR coalesce(r.created_by, '') ILIKE ('%' || v_search || '%')
       )
       AND (p_cursor_created_at IS NULL OR p_cursor_id IS NULL OR (r.created_at, r.id) < (p_cursor_created_at, p_cursor_id))
     ORDER BY r.created_at DESC, r.id DESC
     LIMIT v_page_size;
    RETURN;
  END IF;

  IF v_use_floor_incharge_scope THEN
    RETURN QUERY
    -- service_floor_incharge_sa_in_scope depends only on (fuel_type, location):
    -- evaluate it once per distinct pair instead of once per employee row.
    WITH fuel_loc AS MATERIALIZED (
      SELECT d.fuel_type, d.location,
             public.service_floor_incharge_sa_in_scope(d.fuel_type, d.location) AS ok
        FROM (SELECT DISTINCT e.fuel_type, e.location FROM public.employee_master e) d
    ),
    allowed_sa AS MATERIALIZED (
      SELECT DISTINCT upper(btrim(sa.employee_code)) AS sa_code
        FROM public.employee_master sa
        JOIN fuel_loc fl
          ON fl.ok
         AND fl.fuel_type IS NOT DISTINCT FROM sa.fuel_type
         AND fl.location IS NOT DISTINCT FROM sa.location
       WHERE btrim(coalesce(sa.employee_code, '')) <> ''
    )
    SELECT r.*
      FROM public.service_reception_entries r
      INNER JOIN allowed_sa a
        ON upper(btrim(r.sa_employee_code)) = a.sa_code
     WHERE r.created_at >= p_created_at_from
       AND r.created_at <= p_created_at_to
       AND (p_service_types IS NULL OR cardinality(p_service_types) = 0 OR r.service_type = ANY (p_service_types))
       AND (NOT coalesce(p_require_non_empty_jc, false) OR NULLIF(btrim(r.jc_number), '') IS NOT NULL)
       AND (
         v_search IS NULL
         OR r.reg_number ILIKE ('%' || v_search || '%')
         OR coalesce(r.model, '') ILIKE ('%' || v_search || '%')
         OR coalesce(r.jc_number, '') ILIKE ('%' || v_search || '%')
         OR coalesce(r.owner_name, '') ILIKE ('%' || v_search || '%')
         OR coalesce(r.owner_phone, '') ILIKE ('%' || v_search || '%')
         OR coalesce(r.sa_name, '') ILIKE ('%' || v_search || '%')
         OR coalesce(r.sa_display_name, '') ILIKE ('%' || v_search || '%')
         OR coalesce(r.source, '') ILIKE ('%' || v_search || '%')
         OR coalesce(r.created_by, '') ILIKE ('%' || v_search || '%')
       )
       AND (p_cursor_created_at IS NULL OR p_cursor_id IS NULL OR (r.created_at, r.id) < (p_cursor_created_at, p_cursor_id))
     ORDER BY r.created_at DESC, r.id DESC
     LIMIT v_page_size;
    RETURN;
  END IF;

  IF v_use_bodyshop_floor_incharge_scope THEN
    RETURN QUERY
    -- Only SA codes that occur in the requested date range can join below, so the
    -- per-code scope check runs for those few codes instead of every employee row.
    WITH range_codes AS MATERIALIZED (
      SELECT DISTINCT upper(btrim(r2.sa_employee_code)) AS code
        FROM public.service_reception_entries r2
       WHERE r2.created_at >= p_created_at_from
         AND r2.created_at <= p_created_at_to
         AND r2.sa_employee_code IS NOT NULL
    ),
    cand AS MATERIALIZED (
      SELECT sa.employee_code
        FROM public.employee_master sa
       WHERE btrim(coalesce(sa.employee_code, '')) <> ''
         AND upper(btrim(sa.employee_code)) IN (SELECT rc.code FROM range_codes rc)
    ),
    allowed_sa AS MATERIALIZED (
      SELECT DISTINCT upper(btrim(c.employee_code)) AS sa_code
        FROM cand c
       WHERE public.user_has_bodyshop_floor_incharge_scope_for_sa_code(c.employee_code)
    )
    SELECT r.*
      FROM public.service_reception_entries r
      INNER JOIN allowed_sa a
        ON upper(btrim(r.sa_employee_code)) = a.sa_code
     WHERE r.created_at >= p_created_at_from
       AND r.created_at <= p_created_at_to
       AND (p_service_types IS NULL OR cardinality(p_service_types) = 0 OR r.service_type = ANY (p_service_types))
       AND (NOT coalesce(p_require_non_empty_jc, false) OR NULLIF(btrim(r.jc_number), '') IS NOT NULL)
       AND (
         v_search IS NULL
         OR r.reg_number ILIKE ('%' || v_search || '%')
         OR coalesce(r.model, '') ILIKE ('%' || v_search || '%')
         OR coalesce(r.jc_number, '') ILIKE ('%' || v_search || '%')
         OR coalesce(r.owner_name, '') ILIKE ('%' || v_search || '%')
         OR coalesce(r.owner_phone, '') ILIKE ('%' || v_search || '%')
         OR coalesce(r.sa_name, '') ILIKE ('%' || v_search || '%')
         OR coalesce(r.sa_display_name, '') ILIKE ('%' || v_search || '%')
         OR coalesce(r.source, '') ILIKE ('%' || v_search || '%')
         OR coalesce(r.created_by, '') ILIKE ('%' || v_search || '%')
       )
       AND (p_cursor_created_at IS NULL OR p_cursor_id IS NULL OR (r.created_at, r.id) < (p_cursor_created_at, p_cursor_id))
     ORDER BY r.created_at DESC, r.id DESC
     LIMIT v_page_size;
    RETURN;
  END IF;

  IF v_linked_bodyshop_floor_fi_only
     AND (v_hmv_bs OR v_hmm_bs)
     AND NOT v_linked_service_floor_fi_only
  THEN
    RETURN;
  END IF;

  -- Fallback: service_reception_entry_in_summary_scope(dealer, sa, type) used to run
  -- per row (~3-9 ms each). It is decomposed into exactly the same five OR-ed terms:
  --   A reception view AND dealer in my dealer codes        -> precomputed key array
  --   B SA view/modify AND sa in my active employee codes   -> precomputed array
  --   C SA view AND (CRM or SM/GM for that SA's dealer)     -> evaluated once per distinct SA code in range
  --   D floor_incharge view AND service FI scope for SA     -> evaluated once per distinct SA code in range
  --   E Accident AND bodyshop view/modify AND bodyshop scope -> evaluated once per distinct SA code in range
  SELECT ARRAY(
           SELECT upper(btrim(coalesce(dc.code, '')))
             FROM unnest(public.my_effective_dealer_codes()) AS dc(code)
         ),
         ARRAY(SELECT c FROM public.my_active_employee_codes() AS c)
    INTO v_scope_dealer_keys, v_my_codes;

  IF v_hmv_sa OR v_hmv_fi OR v_hmv_bs OR v_hmm_bs THEN
    WITH range_sa AS MATERIALIZED (
      SELECT DISTINCT r2.sa_employee_code AS code
        FROM public.service_reception_entries r2
       WHERE r2.created_at >= p_created_at_from
         AND r2.created_at <= p_created_at_to
         AND r2.sa_employee_code IS NOT NULL
    ),
    evaluated AS MATERIALIZED (
      SELECT rs.code,
             (
               (v_hmv_sa AND (
                  public.user_is_crm_for_dealer_sa(rs.code)
                  OR public.user_is_sm_gm_for_dealer_sa(rs.code)
               ))
               OR (v_hmv_fi AND public.user_has_service_floor_incharge_scope_for_sa_code(rs.code))
             ) AS ok_cd,
             (
               (v_hmv_bs OR v_hmm_bs)
               AND public.user_has_bodyshop_floor_incharge_scope_for_sa_code(rs.code)
             ) AS ok_e
        FROM range_sa rs
    )
    SELECT coalesce(array_agg(e.code) FILTER (WHERE e.ok_cd), ARRAY[]::text[]),
           coalesce(array_agg(e.code) FILTER (WHERE e.ok_e), ARRAY[]::text[])
      INTO v_sa_codes_cd, v_sa_codes_e
      FROM evaluated e;
  ELSE
    v_sa_codes_cd := ARRAY[]::text[];
    v_sa_codes_e := ARRAY[]::text[];
  END IF;

  RETURN QUERY
  SELECT r.*
    FROM public.service_reception_entries r
   WHERE r.created_at >= p_created_at_from
     AND r.created_at <= p_created_at_to
     AND (
       coalesce(array_length(v_dealer_codes, 1), 0) = 0
       OR upper(btrim(r.dealer_code)) = ANY (v_dealer_codes)
     )
     AND (
       (v_hmv_reception AND upper(btrim(coalesce(r.dealer_code, ''))) = ANY (v_scope_dealer_keys))
       OR (
         r.sa_employee_code IS NOT NULL
         AND (
           ((v_hmv_sa OR v_hmm_sa) AND r.sa_employee_code = ANY (v_my_codes))
           OR r.sa_employee_code = ANY (v_sa_codes_cd)
           OR (coalesce(r.service_type, ''::text) = 'Accident'::text AND r.sa_employee_code = ANY (v_sa_codes_e))
         )
       )
     )
     AND (p_service_types IS NULL OR cardinality(p_service_types) = 0 OR r.service_type = ANY (p_service_types))
     AND (NOT coalesce(p_require_non_empty_jc, false) OR NULLIF(btrim(r.jc_number), '') IS NOT NULL)
     AND (
       v_search IS NULL
       OR r.reg_number ILIKE ('%' || v_search || '%')
       OR coalesce(r.model, '') ILIKE ('%' || v_search || '%')
       OR coalesce(r.jc_number, '') ILIKE ('%' || v_search || '%')
       OR coalesce(r.owner_name, '') ILIKE ('%' || v_search || '%')
       OR coalesce(r.owner_phone, '') ILIKE ('%' || v_search || '%')
       OR coalesce(r.sa_name, '') ILIKE ('%' || v_search || '%')
       OR coalesce(r.sa_display_name, '') ILIKE ('%' || v_search || '%')
       OR coalesce(r.source, '') ILIKE ('%' || v_search || '%')
       OR coalesce(r.created_by, '') ILIKE ('%' || v_search || '%')
     )
     AND (p_cursor_created_at IS NULL OR p_cursor_id IS NULL OR (r.created_at, r.id) < (p_cursor_created_at, p_cursor_id))
   ORDER BY r.created_at DESC, r.id DESC
   LIMIT v_page_size;
END;
$function$;
