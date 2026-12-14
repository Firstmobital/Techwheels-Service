-- DBL-0217: Repair Tracker board speed.
-- bodyshop_step_board called bodyshop_step_timing(card_id) once per card. That function is SECURITY
-- INVOKER and re-selects the card, so the card's row-level security policy (module checks, dealer
-- scope, reception entry lookup) ran again for every card: ~3.3 s for 284 active cards as a staff
-- user (0.2 s as the database owner).
-- Now the board passes the card row it already read (under RLS, so visibility is unchanged) to
-- bodyshop_step_timing_for_card, which computes the same timing without re-reading the card, the same
-- pattern as bodyshop_step_missing_for_card. Measured on production as a staff user: 3.3 s → 1.6 s,
-- identical rows. bodyshop_step_timing(card_id) (car screen) is unchanged.
-- No table or data change.

CREATE OR REPLACE FUNCTION public.bodyshop_step_timing_for_card(k public.bodyshop_repair_cards, p_now timestamptz DEFAULT now())
RETURNS TABLE(step smallint, limit_minutes integer, used_minutes integer, held_minutes integer, on_hold boolean,
              status text, due_at timestamptz, day_minutes integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  c public.bodyshop_step_config;
  v_limit integer;
  v_worked integer;
  v_held integer := 0;
  v_used integer;
BEGIN
  -- same body as bodyshop_step_timing, minus the card lookup (the caller passes the row it read)
  IF k.id IS NULL OR k.step IS NULL THEN RETURN; END IF;
  SELECT * INTO c FROM public.bodyshop_step_config WHERE id = 1;
  SELECT s.limit_minutes INTO v_limit FROM public.bodyshop_step_settings s WHERE s.step = k.step;
  v_worked := public.bodyshop_working_minutes(k.step_started_at, p_now);
  IF c.pause_on_hold THEN
    v_held := public.bodyshop_card_held_working_minutes(k.id, k.step_started_at, p_now);
  END IF;
  v_used := greatest(v_worked - v_held, 0);
  step := k.step;
  limit_minutes := v_limit;
  used_minutes := v_used;
  held_minutes := v_held;
  on_hold := k.hold_reason_code IS NOT NULL;
  day_minutes := c.close_minute - c.open_minute;
  IF k.overall_status <> 'active' OR v_limit IS NULL THEN
    status := NULL;
    due_at := NULL;
  ELSE
    status := CASE
      WHEN v_used >= v_limit THEN 'overdue'
      WHEN v_used * 100 >= v_limit * c.due_soon_pct THEN 'due_soon'
      ELSE 'on_time' END;
    due_at := public.bodyshop_add_working_minutes(k.step_started_at, v_limit + v_held);
  END IF;
  RETURN NEXT;
END $$;

REVOKE ALL ON FUNCTION public.bodyshop_step_timing_for_card(public.bodyshop_repair_cards, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bodyshop_step_timing_for_card(public.bodyshop_repair_cards, timestamptz) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.bodyshop_step_board(p_card_ids integer[])
RETURNS TABLE(repair_card_id integer, step smallint, missing jsonb, limit_minutes integer, used_minutes integer,
              held_minutes integer, status text, due_at timestamptz)
LANGUAGE sql STABLE SET search_path TO 'public' AS $$   -- card RLS applies
  SELECT b.id, b.step, public.bodyshop_step_missing_for_card(b, b.step),
         t.limit_minutes, t.used_minutes, t.held_minutes, t.status, t.due_at
  FROM public.bodyshop_repair_cards b
  LEFT JOIN LATERAL public.bodyshop_step_timing_for_card(b) t ON true
  WHERE b.id = ANY ((p_card_ids)[1:1000]) AND b.step IS NOT NULL
$$;
