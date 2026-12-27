-- DBL-0314: Gate In (app). The guard takes a photo of a car, checks the number and EV/PV, and saves it.
-- The gate-in in Tata's Service Buddy app stays manual for now: entries wait as 'pending' until the guard marks them done.
-- New objects only; no existing data changed. The photo itself is not stored.
-- Rollback: supabase/sql_checks/rollback/gate_in_rollback_DBL_0314.sql
BEGIN;

INSERT INTO public.modules (name, label, description, icon, route, sort_order, is_active)
SELECT 'gate_in', 'Gate In', 'App: guard reads the car number from a photo and records the gate-in', 'camera', NULL,
       coalesce((SELECT max(sort_order) FROM public.modules), 0) + 1, true
WHERE NOT EXISTS (SELECT 1 FROM public.modules WHERE name = 'gate_in');

CREATE TABLE IF NOT EXISTS public.gate_in_entries (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  dealer_code text,
  reg_number text NOT NULL CHECK (reg_number ~ '^[A-Z0-9]{4,12}$'),
  ai_reg_number text,                       -- what the AI read; differs from reg_number when the guard corrected it
  vehicle_type text NOT NULL CHECK (vehicle_type IN ('EV', 'PV')),
  model text,
  service_buddy_status text NOT NULL DEFAULT 'pending' CHECK (service_buddy_status IN ('pending', 'done', 'cancelled')),
  service_buddy_at timestamptz,
  service_buddy_by uuid,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_gate_in_entries_created_at ON public.gate_in_entries (created_at DESC);
-- One open entry per car and dealer, even when two devices save together.
CREATE UNIQUE INDEX IF NOT EXISTS uq_gate_in_entries_pending ON public.gate_in_entries (coalesce(dealer_code, ''), reg_number) WHERE service_buddy_status = 'pending';
-- Read and written only through the functions below.
ALTER TABLE public.gate_in_entries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.gate_in_entries FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.gate_in_entries TO service_role;

CREATE OR REPLACE FUNCTION public.gate_in_can_use()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $function$
  SELECT auth.uid() IS NOT NULL AND (public.has_module_modify('gate_in') OR public.has_module_modify('reception'));
$function$;

-- EV or PV for one car. Fuel type first: thousands of EV cars have a model name without "EV" (NEXON, TIAGO).
-- vehicle_type is null when the records do not say or disagree; the guard then chooses.
CREATE OR REPLACE FUNCTION public.gate_in_lookup(p_reg text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  v_reg text := upper(regexp_replace(coalesce(p_reg, ''), '[^A-Za-z0-9]', '', 'g'));
  v_ev boolean; v_pv boolean; v_known boolean; v_model text; v_rec_model text; v_type text;
BEGIN
  IF NOT public.gate_in_can_use() THEN RAISE EXCEPTION 'You do not have access to Gate In.' USING ERRCODE = '42501'; END IF;
  SELECT count(*) > 0, bool_or(upper(btrim(s.powertrain_type)) = 'EV'),
         bool_or(upper(btrim(s.powertrain_type)) IN ('PETROL', 'DIESEL', 'DIESAL', 'CNG')),
         max(nullif(btrim(s.model), ''))
    INTO v_known, v_ev, v_pv, v_model
    FROM public.all_service_data s WHERE upper(btrim(s.vehicle_registration_number)) = v_reg;
  SELECT nullif(btrim(e.model), '') INTO v_rec_model
    FROM public.service_reception_entries e WHERE e.reg_number = v_reg ORDER BY e.created_at DESC LIMIT 1;
  v_known := v_known OR FOUND;
  v_type := CASE
    WHEN coalesce(v_ev, false) AND coalesce(v_pv, false) THEN NULL
    WHEN v_ev THEN 'EV'
    WHEN v_pv THEN 'PV'
    WHEN concat_ws(' ', v_model, v_rec_model) ~* '\mev\M' THEN 'EV'
  END;
  RETURN jsonb_build_object('reg_number', v_reg, 'known', v_known, 'vehicle_type', v_type, 'model', coalesce(v_rec_model, v_model));
END $function$;

-- Saves one gate-in. The same car already waiting returns that entry instead of a second one.
CREATE OR REPLACE FUNCTION public.gate_in_save(p_reg text, p_vehicle_type text, p_ai_reg text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  v_reg text := upper(regexp_replace(coalesce(p_reg, ''), '[^A-Za-z0-9]', '', 'g'));
  v_id bigint;
BEGIN
  IF NOT public.gate_in_can_use() THEN RAISE EXCEPTION 'You do not have access to Gate In.' USING ERRCODE = '42501'; END IF;
  IF v_reg !~ '^[A-Z0-9]{4,12}$' THEN RAISE EXCEPTION 'Check the car number.' USING ERRCODE = '22023'; END IF;
  IF p_vehicle_type IS NULL OR p_vehicle_type NOT IN ('EV', 'PV') THEN RAISE EXCEPTION 'Choose EV or PV.' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.gate_in_entries (dealer_code, reg_number, ai_reg_number, vehicle_type, model, created_by)
  VALUES (public.my_dealer_code(), v_reg, nullif(left(btrim(p_ai_reg), 20), ''), p_vehicle_type,
          public.gate_in_lookup(v_reg)->>'model', auth.uid())
  ON CONFLICT (coalesce(dealer_code, ''), reg_number) WHERE service_buddy_status = 'pending' DO NOTHING
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('id', v_id, 'already_waiting', v_id IS NULL);
END $function$;

-- Waiting entries, and everything from today (India time).
CREATE OR REPLACE FUNCTION public.gate_in_list()
RETURNS TABLE (id bigint, reg_number text, vehicle_type text, model text, service_buddy_status text, created_at timestamptz, service_buddy_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $function$
BEGIN
  IF NOT public.gate_in_can_use() THEN RAISE EXCEPTION 'You do not have access to Gate In.' USING ERRCODE = '42501'; END IF;
  RETURN QUERY
    SELECT g.id, g.reg_number, g.vehicle_type, g.model, g.service_buddy_status, g.created_at, g.service_buddy_at
      FROM public.gate_in_entries g
     WHERE (g.service_buddy_status = 'pending'
            OR (g.created_at AT TIME ZONE 'Asia/Kolkata')::date = (now() AT TIME ZONE 'Asia/Kolkata')::date)
       AND (g.created_by = auth.uid() OR public.is_admin() OR public.dealer_code_in_scope(g.dealer_code))
     ORDER BY (g.service_buddy_status = 'pending') DESC, g.created_at DESC
     LIMIT 200;
END $function$;

-- 'done': the guard did the gate-in in Service Buddy. 'cancelled': saved by mistake.
CREATE OR REPLACE FUNCTION public.gate_in_set_status(p_id bigint, p_status text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
BEGIN
  IF NOT public.gate_in_can_use() THEN RAISE EXCEPTION 'You do not have access to Gate In.' USING ERRCODE = '42501'; END IF;
  IF p_status IS NULL OR p_status NOT IN ('done', 'cancelled') THEN RAISE EXCEPTION 'Unknown status.' USING ERRCODE = '22023'; END IF;
  UPDATE public.gate_in_entries g
     SET service_buddy_status = p_status, service_buddy_at = now(), service_buddy_by = auth.uid()
   WHERE g.id = p_id AND g.service_buddy_status = 'pending'
     AND (g.created_by = auth.uid() OR public.is_admin() OR public.dealer_code_in_scope(g.dealer_code));
  IF NOT FOUND THEN RAISE EXCEPTION 'This car is no longer waiting. Refresh the list.' USING ERRCODE = 'P0002'; END IF;
END $function$;

REVOKE ALL ON FUNCTION public.gate_in_can_use(), public.gate_in_lookup(text), public.gate_in_save(text, text, text),
  public.gate_in_list(), public.gate_in_set_status(bigint, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.gate_in_can_use(), public.gate_in_lookup(text), public.gate_in_save(text, text, text),
  public.gate_in_list(), public.gate_in_set_status(bigint, text) TO authenticated, service_role;

COMMIT;
