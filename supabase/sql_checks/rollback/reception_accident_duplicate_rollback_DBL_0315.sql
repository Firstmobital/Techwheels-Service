-- Rollback of DBL-0315: functions as before. The saved reasons are dropped with the table; export them first if needed.
BEGIN;
DROP FUNCTION IF EXISTS public.reception_inward_from_trip(bigint, text, text, text, text, text, text, integer, text, text, text, text);
DROP FUNCTION IF EXISTS public.create_reception_entry(text, text, text, text, text, text, text, integer, text, text, text, text);
DROP FUNCTION IF EXISTS public.reception_accident_repeat(text, text, text, boolean);
CREATE OR REPLACE FUNCTION public.create_reception_entry(
  p_reg_number text, p_model text, p_service_type text, p_sa_employee_code text,
  p_owner_name text, p_owner_phone text, p_source text,
  p_km_reading integer DEFAULT NULL::integer, p_jc_number text DEFAULT NULL::text,
  p_branch text DEFAULT NULL::text, p_portal text DEFAULT NULL::text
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

  RETURN QUERY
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
  RETURNING *;
END;
$_$;
GRANT EXECUTE ON FUNCTION public.create_reception_entry(text, text, text, text, text, text, text, integer, text, text, text) TO anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION public.reception_inward_from_trip(
  p_trip_id bigint, p_reg_number text, p_model text, p_service_type text, p_sa_employee_code text,
  p_owner_name text, p_owner_phone text, p_km_reading integer DEFAULT NULL,
  p_jc_number text DEFAULT NULL, p_branch text DEFAULT NULL, p_portal text DEFAULT NULL)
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
    p_jc_number := p_jc_number, p_branch := p_branch, p_portal := p_portal);
  PERFORM set_config('app.reception_trip_id', '', true);

  PERFORM public.driver_trip_log_event(v_trip, 'synced', NULL, NULL, NULL, NULL, NULL,
    jsonb_build_object('source', 'reception', 'inward', true, 'reception_entry_id', v_entry.id));
  RETURN NEXT v_entry;
END;
$$;
REVOKE ALL ON FUNCTION public.reception_inward_from_trip(bigint, text, text, text, text, text, text, integer, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reception_inward_from_trip(bigint, text, text, text, text, text, text, integer, text, text, text) TO authenticated, service_role;
DROP TABLE IF EXISTS public.reception_repeat_visits;
NOTIFY pgrst, 'reload schema';
COMMIT;
