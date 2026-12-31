-- DBL-0315: Reception stops a second Accident entry for the same car within 10 days.
-- create_reception_entry (web, app and driver pickup) raises RD001 with the earlier entry in DETAIL.
--   * earlier entry has no job card: open and update it, no second entry.
--   * otherwise "new visit" is allowed with a reason (p_repeat_reason), kept in reception_repeat_visits.
-- Not checked: Excel import (bulk_create_reception_entries) and "Create from DMS" in the Repair Tracker.
-- No existing rows changed. Older web/app versions still work; they show the message only.
-- Rollback: supabase/sql_checks/rollback/reception_accident_duplicate_rollback_DBL_0315.sql
BEGIN;

CREATE TABLE IF NOT EXISTS public.reception_repeat_visits (
  reception_entry_id bigint PRIMARY KEY REFERENCES public.service_reception_entries(id) ON DELETE CASCADE,
  prior_entry_id     bigint REFERENCES public.service_reception_entries(id) ON DELETE SET NULL,
  reason             text NOT NULL CHECK (btrim(reason) <> ''),
  created_by         uuid,
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_reception_repeat_visits_prior ON public.reception_repeat_visits(prior_entry_id);
COMMENT ON TABLE public.reception_repeat_visits IS 'Why Reception made a second Accident entry for a car within 10 days (DBL-0315). Written only by create_reception_entry.';
ALTER TABLE public.reception_repeat_visits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.reception_repeat_visits FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.reception_repeat_visits TO authenticated;
GRANT ALL ON public.reception_repeat_visits TO service_role;
DROP POLICY IF EXISTS reception_repeat_visits_admin_read ON public.reception_repeat_visits;
CREATE POLICY reception_repeat_visits_admin_read ON public.reception_repeat_visits
  FOR SELECT TO authenticated USING ((SELECT public.is_admin()));

-- The earlier Accident entry of this car, or NULL. An entry still waiting for its job card comes first.
-- can_add_new is false only when that entry has no job card, is at the same branch, and the new one brings
-- neither a job card number nor a driver pickup.
CREATE OR REPLACE FUNCTION public.reception_accident_repeat(p_reg text, p_sa_code text, p_jc text, p_pickup boolean)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  e public.service_reception_entries;
  v_jc text; v_same_branch boolean; v_can boolean; v_day text;
BEGIN
  SELECT s.* INTO e FROM public.service_reception_entries s
   WHERE public.customer_norm_reg(s.reg_number) = public.customer_norm_reg(p_reg)
     AND lower(btrim(s.service_type)) = 'accident'
     AND s.created_at > now() - interval '10 days'
   ORDER BY (nullif(btrim(s.jc_number), '') IS NULL) DESC, s.created_at DESC, s.id DESC LIMIT 1;
  IF e.id IS NULL THEN RETURN NULL; END IF;

  v_jc := nullif(btrim(e.jc_number), '');
  v_same_branch := coalesce(public.normalize_employee_location_key(coalesce(e.location, e.branch))
                            = public.reception_sa_location_key(p_sa_code), true);
  v_can := v_jc IS NOT NULL OR NOT v_same_branch OR nullif(btrim(p_jc), '') IS NOT NULL OR coalesce(p_pickup, false);
  v_day := to_char(e.created_at AT TIME ZONE 'Asia/Kolkata', 'DD Mon YYYY');
  RETURN jsonb_build_object(
    'entry_id', e.id, 'entered_on', v_day, 'sa_name', e.sa_name, 'jc_number', v_jc, 'branch', e.branch, 'can_add_new', v_can,
    'message', format('%s is already entered as Accident on %s (SA %s, %s). %s', upper(btrim(p_reg)), v_day, coalesce(e.sa_name, '-'),
      CASE WHEN v_jc IS NULL THEN 'no job card yet' ELSE 'job card ' || v_jc END,
      CASE WHEN v_can THEN 'Open that entry, or save as a new visit with a reason.' ELSE 'Open that entry and update it.' END));
END $$;
REVOKE ALL ON FUNCTION public.reception_accident_repeat(text, text, text, boolean) FROM PUBLIC, anon, authenticated;

-- One extra optional argument; the old signatures go, so a call cannot match two functions.
DROP FUNCTION IF EXISTS public.create_reception_entry(text, text, text, text, text, text, text, integer, text, text, text);
CREATE OR REPLACE FUNCTION public.create_reception_entry(
  p_reg_number text, p_model text, p_service_type text, p_sa_employee_code text,
  p_owner_name text, p_owner_phone text, p_source text,
  p_km_reading integer DEFAULT NULL::integer, p_jc_number text DEFAULT NULL::text,
  p_branch text DEFAULT NULL::text, p_portal text DEFAULT NULL::text,
  p_repeat_reason text DEFAULT NULL::text
) RETURNS SETOF public.service_reception_entries
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
AS $_$
DECLARE
  v_dealer_code  text;
  v_sa_name      text;
  v_sa_code      text;
  v_reg_number   text;
  v_service_type text;
  v_portal       text;
  v_reason       text := NULLIF(btrim(coalesce(p_repeat_reason, '')), '');
  v_prior        jsonb;
  v_entry        public.service_reception_entries;
BEGIN
  v_dealer_code := public.my_dealer_code();

  IF NOT (
    public.is_admin()
    OR (
      public.has_module_modify('reception')
      AND public.dealer_code_in_scope(v_dealer_code)
    )
  ) THEN
    RAISE EXCEPTION 'permission denied: requires reception modify or admin'
      USING ERRCODE = '42501';
  END IF;

  v_reg_number := upper(btrim(coalesce(p_reg_number, '')));
  v_service_type := NULLIF(btrim(coalesce(p_service_type, '')), '');
  v_portal := NULLIF(upper(btrim(coalesce(p_portal, ''))), '');
  v_sa_code := NULLIF(upper(btrim(coalesce(p_sa_employee_code, ''))), '');

  IF v_reg_number = '' THEN
    RAISE EXCEPTION 'registration number is required' USING ERRCODE = '22023';
  END IF;
  IF NULLIF(btrim(coalesce(p_model, '')), '') IS NULL THEN
    RAISE EXCEPTION 'model is required' USING ERRCODE = '22023';
  END IF;
  IF NULLIF(btrim(coalesce(p_owner_name, '')), '') IS NULL THEN
    RAISE EXCEPTION 'owner name is required' USING ERRCODE = '22023';
  END IF;
  IF NULLIF(btrim(coalesce(p_source, '')), '') IS NULL THEN
    RAISE EXCEPTION 'source is required' USING ERRCODE = '22023';
  END IF;
  IF p_owner_phone IS NULL OR btrim(p_owner_phone) !~ '^[0-9]{10}$' THEN
    RAISE EXCEPTION 'owner phone must be exactly 10 digits' USING ERRCODE = '22023';
  END IF;
  IF v_portal IS NOT NULL AND v_portal NOT IN ('EV', 'PV') THEN
    RAISE EXCEPTION 'portal must be EV or PV' USING ERRCODE = '22023';
  END IF;

  -- Auto-allocate the next advisor for Running Repairs when none was chosen.
  IF v_sa_code IS NULL AND v_service_type = 'Running Repairs' THEN
    SELECT r.employee_code INTO v_sa_code
      FROM public.pick_running_repair_sa(p_branch, v_portal, true) r;
    IF v_sa_code IS NULL THEN
      RAISE EXCEPTION 'no eligible service advisor found for auto allocation (location %, portal %)',
        coalesce(p_branch, '-'), coalesce(v_portal, '-')
        USING ERRCODE = 'P0002';
    END IF;
  END IF;

  IF v_sa_code IS NULL THEN
    RAISE EXCEPTION 'sa employee code is required' USING ERRCODE = '22023';
  END IF;

  SELECT em.employee_name
    INTO v_sa_name
    FROM public.employee_master em
   WHERE em.employee_code = v_sa_code;

  IF NOT FOUND OR NULLIF(btrim(coalesce(v_sa_name, '')), '') IS NULL THEN
    RAISE EXCEPTION 'employee code % not found', v_sa_code
      USING ERRCODE = 'P0002';
  END IF;

  -- DBL-0315: the same car already entered as Accident in the last 10 days.
  IF lower(v_service_type) = 'accident' THEN
    PERFORM pg_advisory_xact_lock(hashtext('reception_accident:' || public.customer_norm_reg(v_reg_number)));
    v_prior := public.reception_accident_repeat(
      v_reg_number, v_sa_code, p_jc_number, NULLIF(current_setting('app.reception_trip_id', true), '') IS NOT NULL);
    IF v_prior IS NOT NULL AND (v_reason IS NULL OR NOT (v_prior->>'can_add_new')::boolean) THEN
      RAISE EXCEPTION '%', v_prior->>'message' USING ERRCODE = 'RD001', DETAIL = v_prior::text;
    END IF;
  END IF;

  INSERT INTO public.service_reception_entries (
    reg_number,
    model,
    service_type,
    sa_employee_code,
    sa_name,
    sa_display_name,
    owner_name,
    owner_phone,
    source,
    km_reading,
    jc_number,
    branch,
    portal,
    dealer_code
  ) VALUES (
    v_reg_number,
    NULLIF(btrim(p_model), ''),
    v_service_type,
    v_sa_code,
    v_sa_name,
    v_sa_name,
    NULLIF(btrim(p_owner_name), ''),
    btrim(p_owner_phone),
    NULLIF(btrim(p_source), ''),
    p_km_reading,
    NULLIF(upper(btrim(coalesce(p_jc_number, ''))), ''),
    NULLIF(btrim(coalesce(p_branch, '')), ''),
    v_portal,
    v_dealer_code
  )
  RETURNING * INTO v_entry;

  IF v_prior IS NOT NULL THEN
    INSERT INTO public.reception_repeat_visits(reception_entry_id, prior_entry_id, reason, created_by)
    VALUES (v_entry.id, (v_prior->>'entry_id')::bigint, left(v_reason, 300), auth.uid());
  END IF;
  RETURN NEXT v_entry;
END;
$_$;
REVOKE ALL ON FUNCTION public.create_reception_entry(text, text, text, text, text, text, text, integer, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_reception_entry(text, text, text, text, text, text, text, integer, text, text, text, text) TO authenticated, service_role;

DROP FUNCTION IF EXISTS public.reception_inward_from_trip(bigint, text, text, text, text, text, text, integer, text, text, text);
CREATE OR REPLACE FUNCTION public.reception_inward_from_trip(
  p_trip_id bigint, p_reg_number text, p_model text, p_service_type text, p_sa_employee_code text,
  p_owner_name text, p_owner_phone text, p_km_reading integer DEFAULT NULL,
  p_jc_number text DEFAULT NULL, p_branch text DEFAULT NULL, p_portal text DEFAULT NULL,
  p_repeat_reason text DEFAULT NULL)
RETURNS SETOF public.service_reception_entries
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE
  v_trip  public.driver_trips;
  v_entry public.service_reception_entries;
BEGIN
  SELECT * INTO v_trip FROM public.driver_trips WHERE id = p_trip_id FOR UPDATE;
  IF NOT FOUND OR public.reception_can_inward_trip(v_trip) IS NOT TRUE THEN
    RAISE EXCEPTION 'This pickup is not available at your reception' USING ERRCODE = '42501';
  END IF;
  IF v_trip.reception_entry_id IS NOT NULL THEN
    RAISE EXCEPTION 'Inward of % is already done', v_trip.reg_number USING ERRCODE = '22023';
  END IF;
  IF v_trip.trip_type <> 'pickup' OR v_trip.status NOT IN ('in_transit', 'completed') THEN
    RAISE EXCEPTION 'The vehicle has not been picked up yet' USING ERRCODE = '22023';
  END IF;
  IF nullif(btrim(coalesce(p_service_type, '')), '') IS NULL THEN
    RAISE EXCEPTION 'service type is required' USING ERRCODE = '22023';
  END IF;

  PERFORM set_config('app.reception_trip_id', p_trip_id::text, true);
  -- Permission and field checks are those of a normal reception entry.
  SELECT * INTO v_entry FROM public.create_reception_entry(
    p_reg_number := p_reg_number, p_model := p_model, p_service_type := p_service_type,
    p_sa_employee_code := p_sa_employee_code, p_owner_name := p_owner_name,
    p_owner_phone := p_owner_phone, p_source := 'Driver Pickup',
    p_km_reading := coalesce(p_km_reading, v_trip.odometer_start),
    p_jc_number := p_jc_number, p_branch := p_branch, p_portal := p_portal,
    p_repeat_reason := p_repeat_reason);
  PERFORM set_config('app.reception_trip_id', '', true);

  PERFORM public.driver_trip_log_event(v_trip, 'synced', NULL, NULL, NULL, NULL, NULL,
    jsonb_build_object('source', 'reception', 'inward', true, 'reception_entry_id', v_entry.id));
  RETURN NEXT v_entry;
END;
$$;
REVOKE ALL ON FUNCTION public.reception_inward_from_trip(bigint, text, text, text, text, text, text, integer, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reception_inward_from_trip(bigint, text, text, text, text, text, text, integer, text, text, text, text) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
