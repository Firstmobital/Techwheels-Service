-- DBL-0304: quality check Pass needs a name in "5. EDP (estimate update)".
-- Owner request 25 Dec: the floor quality check incharge enters his name in point 5 (EDP estimate update)
-- before the car can pass the quality check. Until a person is in the EDP slot, QC cannot be set to pass,
-- from any screen (floor car page, staff app, classic floor page), because the check runs on the card itself.
-- "Not needed" does not count: a person's name is required. QC fail is not affected. Cars that already passed QC are not touched.
-- Rollback: supabase/sql_checks/rollback/bodyshop_qc_pass_needs_edp_name_rollback_DBL_0304.sql
SET LOCAL lock_timeout = '10s';

-- true when the car's floor assignment has a real person in the EDP slot
CREATE OR REPLACE FUNCTION public.bodyshop_card_edp_named(p_card public.bodyshop_repair_cards)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_ba public.bodyshop_assignments;
BEGIN
  v_ba := public.bodyshop_floor_assignment_for(p_card);
  IF v_ba.id IS NULL THEN RETURN false; END IF;
  RETURN public._bodyshop_floor_role_slot_active(v_ba.edp_employee_code)
     AND lower(btrim(coalesce(v_ba.edp_work_status, ''))) <> 'not_required';
END $$;

REVOKE ALL ON FUNCTION public.bodyshop_card_edp_named(public.bodyshop_repair_cards) FROM PUBLIC, anon;
-- only the trigger below (running as owner) and the service role call it; signed-in users do not need it directly
REVOKE ALL ON FUNCTION public.bodyshop_card_edp_named(public.bodyshop_repair_cards) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.bodyshop_card_edp_named(public.bodyshop_repair_cards) TO service_role;

CREATE OR REPLACE FUNCTION public.trg_bodyshop_qc_pass_needs_edp()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF lower(btrim(coalesce(NEW.qc_status, ''))) = 'pass'
     AND lower(btrim(coalesce(OLD.qc_status, ''))) IS DISTINCT FROM 'pass'
     AND NOT public.bodyshop_card_edp_named(NEW) THEN
    RAISE EXCEPTION 'Enter the name in "5. EDP (estimate update)" before passing the quality check.'
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public.trg_bodyshop_qc_pass_needs_edp() FROM PUBLIC, anon;

CREATE OR REPLACE TRIGGER bodyshop_repair_cards_qc_pass_needs_edp_trg
  BEFORE UPDATE OF qc_status ON public.bodyshop_repair_cards
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_bodyshop_qc_pass_needs_edp();
