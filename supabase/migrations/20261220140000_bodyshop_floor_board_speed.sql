-- =============================================================================
-- Floor board speed fix (DBL-0214). Needs DBL-0210.
--
-- Applied to production 2026-12-13 (bodyshop_floor_board_speed_DBL_0214).
--
-- bodyshop_floor_board() selected each car's status in a subquery and then filtered on it twice.
-- Postgres flattened the subquery, so bodyshop_floor_status_of ran up to three times per car:
-- ~6.3 s for a floor incharge with 95 cars, close to the 8 s statement timeout for signed-in users.
-- OFFSET 0 keeps the subquery, so the status is worked out once: ~1.6 s, same rows and statuses
-- (checked against production in a rolled-back transaction). Same signature, rights and output.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.bodyshop_floor_board(p_now timestamptz DEFAULT now())
RETURNS TABLE (
  repair_card_id integer, reception_entry_id bigint, reg_number text, job_card_no text, customer_name text,
  sa_name text, payment_type text, bodyshop_floor text, branch text, location text, received_at timestamptz,
  promised_delivery_at timestamptz, step smallint, status jsonb
) LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path TO 'public' AS $$
#variable_conflict use_column
DECLARE v_day timestamptz := public.bodyshop_floor_day_start(p_now);
BEGIN
  IF NOT public.bodyshop_floor_can_view() THEN RETURN; END IF;
  RETURN QUERY
  SELECT x.id, x.reception_entry_id, x.reg_number, x.job_card_no, x.customer_name, x.sa_name, x.payment_type,
         x.bodyshop_floor, x.branch, x.location, x.received_at, x.promised_delivery_at, x.step, x.st
    FROM (
      SELECT k.*, public.bodyshop_floor_status_of(k, public.bodyshop_floor_assignment_for(k), p_now) AS st
        FROM public.bodyshop_repair_cards k
       WHERE k.overall_status = 'active'
         AND (k.step = 5
              OR (k.step > 5 AND EXISTS (SELECT 1 FROM public.bodyshop_step_moves m
                                          WHERE m.repair_card_id = k.id AND m.from_step = 5 AND m.to_step > 5
                                            AND m.created_at >= v_day)))
      OFFSET 0   -- keep the subquery: work out each car's status once, not once per use below
    ) x
   WHERE NOT coalesce((x.st->>'floor_done')::boolean, false)
      OR coalesce((x.st->>'left_floor_at')::timestamptz, p_now) >= v_day
   ORDER BY x.id;
END $$;
