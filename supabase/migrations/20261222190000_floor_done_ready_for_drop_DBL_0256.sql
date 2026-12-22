-- SUPERSEDED, DO NOT APPLY: run on production by mistake on 2026-12-22, undone by DBL-0257. 20261222190000_driver_board_rules_DBL_0256.sql
-- (live 2026-12-22) releases the drop from the floor already.
-- DBL-0256: a car completed on the mechanical floor makes its drop trip ready by itself.
-- technician_assignments.work_status -> 'completed' does what the "Ready for drop" button does,
-- only for cars that already have a drop trip. Work opened again takes the mark back, as long as
-- the floor set it and the driver has not started with the car.
BEGIN;

CREATE OR REPLACE FUNCTION public.driver_floor_set_drop(p_job_card text, p_done boolean, p_at timestamptz DEFAULT now())
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_entry public.service_reception_entries;
  v_trip  public.driver_trips;
  v_from  text;
BEGIN
  IF p_job_card ~ '^RECEPTION-[0-9]{1,15}$' THEN
    SELECT * INTO v_entry FROM public.service_reception_entries WHERE id = substring(p_job_card FROM 11)::bigint;
  ELSE
    SELECT * INTO v_entry FROM public.service_reception_entries WHERE jc_number = p_job_card ORDER BY id DESC LIMIT 1;
  END IF;
  IF v_entry.id IS NULL THEN RETURN NULL; END IF;

  SELECT * INTO v_trip FROM public.driver_trips
   WHERE trip_type = 'drop' AND status <> 'cancelled' AND reception_entry_id = v_entry.id
   ORDER BY id DESC LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  v_from := v_trip.status;

  IF p_done THEN
    -- Gate pass issued: the car has already left.
    IF v_trip.ready_for_drop_at IS NOT NULL OR v_trip.status <> 'pending' OR coalesce(v_entry.gate_pass_issued, false) THEN
      RETURN NULL;
    END IF;
    UPDATE public.driver_trips
       SET ready_for_drop_at = coalesce(p_at, now()), ready_for_drop_by = 'mechanical_floor',
           status = CASE WHEN driver_employee_code IS NOT NULL THEN 'assigned' ELSE status END
     WHERE id = v_trip.id RETURNING * INTO v_trip;
    PERFORM public.driver_trip_log_event(v_trip, 'ready_for_drop', v_from, v_trip.status, NULL, NULL, NULL,
      jsonb_build_object('source', 'mechanical_floor'));
  ELSE
    IF v_trip.ready_for_drop_by IS DISTINCT FROM 'mechanical_floor'
       OR v_trip.status NOT IN ('pending', 'assigned', 'accepted') THEN
      RETURN NULL;
    END IF;
    UPDATE public.driver_trips
       SET ready_for_drop_at = NULL, ready_for_drop_by = NULL, status = 'pending'
     WHERE id = v_trip.id RETURNING * INTO v_trip;
    PERFORM public.driver_trip_log_event(v_trip, 'note', v_from, 'pending', NULL, NULL, NULL,
      jsonb_build_object('source', 'mechanical_floor', 'work_opened_again', true));
  END IF;
  RETURN v_trip.id;
END $$;
REVOKE ALL ON FUNCTION public.driver_floor_set_drop(text, boolean, timestamptz) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.trg_floor_done_ready_for_drop()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NEW.work_status = 'completed' THEN
    PERFORM public.driver_floor_set_drop(NEW.job_card_number, true);
  ELSIF TG_OP = 'UPDATE' AND OLD.work_status = 'completed' THEN
    PERFORM public.driver_floor_set_drop(NEW.job_card_number, false);
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  -- A driver trip problem must never block the floor.
  RAISE WARNING 'ready for drop from floor failed for %: %', NEW.job_card_number, SQLERRM;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.trg_floor_done_ready_for_drop() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_technician_assignments_ready_for_drop_ins ON public.technician_assignments;
CREATE TRIGGER trg_technician_assignments_ready_for_drop_ins
  AFTER INSERT ON public.technician_assignments
  FOR EACH ROW WHEN (NEW.work_status = 'completed')
  EXECUTE FUNCTION public.trg_floor_done_ready_for_drop();
DROP TRIGGER IF EXISTS trg_technician_assignments_ready_for_drop_upd ON public.technician_assignments;
CREATE TRIGGER trg_technician_assignments_ready_for_drop_upd
  AFTER UPDATE ON public.technician_assignments
  FOR EACH ROW WHEN (NEW.work_status IS DISTINCT FROM OLD.work_status)
  EXECUTE FUNCTION public.trg_floor_done_ready_for_drop();

-- A car that Reception has already taken in no longer needs a pickup.
CREATE OR REPLACE FUNCTION public.driver_trip_is_open(t public.driver_trips)
RETURNS boolean LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT t.status = 'pending'
     AND t.driver_employee_code IS NULL
     AND CASE WHEN t.trip_type = 'pickup' THEN t.booking_id IS NOT NULL AND t.reception_entry_id IS NULL
              ELSE t.ready_for_drop_at IS NOT NULL END
     AND greatest(t.scheduled_at, t.ready_for_drop_at, t.created_at) >= now() - interval '3 days'
$$;

-- Cars completed in the last 3 days that are still here. Older ones stay with the coordinator.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT a.job_card_number, a.out_ts
      FROM public.driver_trips t
      JOIN public.service_reception_entries e ON e.id = t.reception_entry_id
      JOIN public.technician_assignments a ON a.job_card_number = e.jc_number
     WHERE t.trip_type = 'drop' AND t.status = 'pending' AND t.ready_for_drop_at IS NULL
       AND a.work_status = 'completed' AND a.out_ts >= now() - interval '3 days'
       AND NOT coalesce(e.gate_pass_issued, false)
  LOOP
    PERFORM public.driver_floor_set_drop(r.job_card_number, true, r.out_ts);
  END LOOP;
END $$;

COMMIT;
