-- Repair Tracker rollout mode (gates_enforced = false): the step followed the old stage on
-- every card save, so a step moved by hand in the tracker (bodyshop_move_step) was undone by
-- the next unrelated save (claim no., photo, ...). Now the old stage moves the step only when
-- that save actually changed the old stage. Strict mode (gates_enforced = true) is unchanged.

CREATE OR REPLACE FUNCTION public.trg_bodyshop_step_sync()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  c public.bodyshop_step_config;
  v_manual boolean := coalesce(current_setting('bodyshop.step_manual', true), '0') = '1';
  v_candidate integer;
  v_step integer;
  v_next integer;
BEGIN
  SELECT * INTO c FROM public.bodyshop_step_config WHERE id = 1;

  IF TG_OP = 'INSERT' THEN
    NEW.step := coalesce(NEW.step, public.bodyshop_step_for_stage(coalesce(NEW.operational_stage, NEW.current_stage), NEW.payment_type));
    NEW.step_started_at := coalesce(NEW.step_started_at, NEW.received_at, now());
    RETURN NEW;
  END IF;

  -- Moves through bodyshop_move_step() (or migration) are trusted.
  IF v_manual THEN
    IF NEW.step IS DISTINCT FROM OLD.step THEN
      NEW.step_started_at := now();
      NEW.step_status := NULL;
      NEW.step_due_at := NULL;
    END IF;
    RETURN NEW;
  END IF;

  -- Nobody writes step directly.
  NEW.step := OLD.step;
  IF coalesce(NEW.overall_status, 'active') <> 'active' THEN RETURN NEW; END IF;

  v_candidate := public.bodyshop_step_for_stage(coalesce(NEW.operational_stage, NEW.current_stage), NEW.payment_type);
  v_step := coalesce(OLD.step, 1);

  IF NOT c.gates_enforced THEN
    -- rollout mode: follow the old stage, but only when this save changed it, so a step
    -- set by hand in the tracker is not undone by an unrelated save
    IF coalesce(NEW.operational_stage, NEW.current_stage) IS DISTINCT FROM coalesce(OLD.operational_stage, OLD.current_stage) THEN
      v_step := v_candidate;
    END IF;
  ELSE
    -- automation may only move forward, one complete gate at a time, never back
    WHILE v_step < v_candidate LOOP
      EXIT WHEN jsonb_array_length(public.bodyshop_step_missing_for_card(NEW, v_step)) > 0;
      v_next := public.bodyshop_step_neighbour(v_step, NEW.payment_type, 1);
      EXIT WHEN v_next IS NULL OR v_next > v_candidate;
      v_step := v_next;
    END LOOP;
  END IF;

  -- Payment type changed so this step no longer applies → next step that does.
  IF NOT public.bodyshop_step_applies(v_step, NEW.payment_type) THEN
    v_step := coalesce(public.bodyshop_step_neighbour(v_step, NEW.payment_type, 1), v_step);
  END IF;

  IF v_step IS DISTINCT FROM OLD.step THEN
    NEW.step := v_step;
    NEW.step_started_at := now();
    NEW.step_status := NULL;
    NEW.step_due_at := NULL;
  END IF;
  RETURN NEW;
END $function$;
