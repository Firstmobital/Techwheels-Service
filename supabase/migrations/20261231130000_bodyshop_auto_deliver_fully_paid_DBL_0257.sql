-- =============================================================================
-- DBL-0257 — Repair Tracker: fully paid cars at step 9 are closed as Delivered automatically.
--
-- Owner's decision (22 Dec 2026): at step 9 "Collect payment & deliver", a car whose money is
-- fully settled (DO received, customer paid, nothing left to collect) leaves the step: it is
-- marked Delivered. Overpaid cars (customer paid more, DO posted twice) count as settled too.
--
-- "Fully paid" = the car's settlement row (public.bodyshop_settlements, one per card) has
--   invoice_amount > 0                                     (billed)
--   insurance_due_amount is set and <= 0                   (DO received; NULL = DO not entered yet)
--   customer_remaining_amount is set and <= 0              (customer paid; negative = overpaid)
--   outstanding_amount <= 0
-- A DO residual (e.g. ₹0.45 still due) keeps the car at step 9 until it is written off.
--
-- What it does
--   * New column bodyshop_repair_cards.auto_delivered_paid_at (when the rule closed the card).
--   * bodyshop_auto_deliver_if_paid(card): if the card is active, at step 9 and fully paid,
--     sets overall_status = 'delivered', delivered_at (kept if already set) and the new column,
--     and logs a step move (source 'automation'). Internal: no client can call it.
--   * Runs by itself when the settlement money changes (every payment, DO, write-off and
--     invoice change goes through recalc_bodyshop_settlement's UPDATE) and when a card reaches
--     step 9. A failure here never blocks the payment or the step move: it only logs a warning.
--   * Closes the cars that already match (48 on 22 Dec 2026). Their delivered_at is the last
--     money date (customer receipt / DO / write-off txn_date, else the invoice date), so
--     "delivered this month" counts are not inflated.
--
-- Not changed: Accounts desk, Recovery and gate pass still show delivered cards (they only skip
-- cancelled ones). Nothing is sent to the customer. If money is reversed later the card stays
-- Delivered; Accounts still sees the amount due.
--
-- Undo (all automatic closes):
--   SELECT set_config('bodyshop.bypass_operational_write_guard', '1', true);
--   UPDATE public.bodyshop_repair_cards
--      SET overall_status = 'active', delivered_at = NULL, auto_delivered_paid_at = NULL
--    WHERE auto_delivered_paid_at IS NOT NULL AND overall_status = 'delivered';
--   then remove the two triggers below (trg_bodyshop_auto_deliver_paid_settlement,
--   trg_bodyshop_auto_deliver_paid_card).
-- =============================================================================

-- Give up instead of queueing everyone behind the table lock if the table is busy.
SET LOCAL lock_timeout = '10s';

ALTER TABLE public.bodyshop_repair_cards
  ADD COLUMN IF NOT EXISTS auto_delivered_paid_at timestamptz;

COMMENT ON COLUMN public.bodyshop_repair_cards.auto_delivered_paid_at IS
  'DBL-0257: set when the card was closed as Delivered automatically because it was fully paid at step 9 (DO received, customer paid, nothing left to collect).';

CREATE OR REPLACE FUNCTION public.bodyshop_settlement_fully_paid(s public.bodyshop_settlements)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $function$
  SELECT coalesce(s.invoice_amount, 0) > 0
     AND s.insurance_due_amount IS NOT NULL AND s.insurance_due_amount <= 0
     AND s.customer_remaining_amount IS NOT NULL AND s.customer_remaining_amount <= 0
     AND coalesce(s.outstanding_amount, 0) <= 0;
$function$;

CREATE OR REPLACE FUNCTION public.bodyshop_auto_deliver_if_paid(
  p_card_id integer,
  p_delivered_at timestamptz DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  k public.bodyshop_repair_cards;
  s public.bodyshop_settlements;
  v_prev text;
BEGIN
  SELECT * INTO k FROM public.bodyshop_repair_cards WHERE id = p_card_id FOR UPDATE;
  IF NOT FOUND OR k.overall_status <> 'active' OR k.step IS DISTINCT FROM 9::smallint THEN
    RETURN false;
  END IF;
  SELECT * INTO s FROM public.bodyshop_settlements WHERE repair_card_id = p_card_id;
  IF NOT FOUND OR NOT public.bodyshop_settlement_fully_paid(s) THEN
    RETURN false;
  END IF;

  -- Only overall_status / delivered_at / updated_at / the new column change; the stage write
  -- guard allows these, the bypass is a safety net and is put back straight after.
  v_prev := coalesce(current_setting('bodyshop.bypass_operational_write_guard', true), '0');
  PERFORM set_config('bodyshop.bypass_operational_write_guard', '1', true);
  UPDATE public.bodyshop_repair_cards
     SET overall_status = 'delivered',
         delivered_at = coalesce(delivered_at, p_delivered_at, now()),
         auto_delivered_paid_at = now(),
         updated_at = now()
   WHERE id = p_card_id;
  PERFORM set_config('bodyshop.bypass_operational_write_guard', v_prev, true);

  INSERT INTO public.bodyshop_step_moves (repair_card_id, from_step, to_step, direction, reason, source)
  VALUES (p_card_id, 9, 9, 'forward',
          'Delivered automatically: fully paid (DO received, customer paid, nothing left to collect)',
          'automation');
  RETURN true;
END;
$function$;

REVOKE ALL ON FUNCTION public.bodyshop_auto_deliver_if_paid(integer, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.bodyshop_auto_deliver_if_paid(integer, timestamptz) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bodyshop_settlement_fully_paid(public.bodyshop_settlements) TO authenticated;

-- Settlement money changed → close the card if it is now fully paid.
CREATE OR REPLACE FUNCTION public.trg_bodyshop_auto_deliver_paid_settlement()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  BEGIN
    PERFORM public.bodyshop_auto_deliver_if_paid(NEW.repair_card_id);
  EXCEPTION WHEN others THEN
    RAISE WARNING 'bodyshop_auto_deliver_if_paid(%) skipped: %', NEW.repair_card_id, SQLERRM;
  END;
  RETURN NULL;
END;
$function$;

-- Card reached step 9 → close it if the money is already settled.
CREATE OR REPLACE FUNCTION public.trg_bodyshop_auto_deliver_paid_card()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  BEGIN
    PERFORM public.bodyshop_auto_deliver_if_paid(NEW.id);
  EXCEPTION WHEN others THEN
    RAISE WARNING 'bodyshop_auto_deliver_if_paid(%) skipped: %', NEW.id, SQLERRM;
  END;
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.trg_bodyshop_auto_deliver_paid_settlement() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.trg_bodyshop_auto_deliver_paid_card() FROM PUBLIC, anon, authenticated;

DO $do$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_bodyshop_auto_deliver_paid_settlement'
                   AND tgrelid = 'public.bodyshop_settlements'::regclass) THEN
    CREATE TRIGGER trg_bodyshop_auto_deliver_paid_settlement
      AFTER INSERT OR UPDATE OF invoice_amount, insurance_due_amount, customer_remaining_amount, outstanding_amount
      ON public.bodyshop_settlements
      FOR EACH ROW
      WHEN (coalesce(NEW.invoice_amount, 0) > 0
            AND NEW.insurance_due_amount IS NOT NULL AND NEW.insurance_due_amount <= 0
            AND NEW.customer_remaining_amount IS NOT NULL AND NEW.customer_remaining_amount <= 0
            AND coalesce(NEW.outstanding_amount, 0) <= 0)
      EXECUTE FUNCTION public.trg_bodyshop_auto_deliver_paid_settlement();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_bodyshop_auto_deliver_paid_card'
                   AND tgrelid = 'public.bodyshop_repair_cards'::regclass) THEN
    -- Not "UPDATE OF step": a step set by the stage sync (BEFORE trigger) is not in the
    -- statement's column list, so a column trigger would miss it. WHEN sees the final row.
    CREATE TRIGGER trg_bodyshop_auto_deliver_paid_card
      AFTER UPDATE ON public.bodyshop_repair_cards
      FOR EACH ROW
      WHEN (NEW.step = 9 AND OLD.step IS DISTINCT FROM NEW.step AND NEW.overall_status = 'active')
      EXECUTE FUNCTION public.trg_bodyshop_auto_deliver_paid_card();
  END IF;
END
$do$;

-- Cars that already match: delivered on their last money date.
-- The DMS invoice re-check trigger (trg_reconcile_bodyshop_invoice_on_repair_card_jc) fires on
-- every status change and costs ~0.6 s a card; these cars are already invoiced and fully paid,
-- so it is switched off for this one batch only (same transaction) and switched back on.
DO $do$
DECLARE
  r record;
  n integer := 0;
  v_recheck boolean;
BEGIN
  SELECT true INTO v_recheck FROM pg_trigger
   WHERE tgname = 'trg_reconcile_bodyshop_invoice_on_repair_card_jc'
     AND tgrelid = 'public.bodyshop_repair_cards'::regclass AND tgenabled <> 'D';
  IF v_recheck THEN
    EXECUTE 'ALTER TABLE public.bodyshop_repair_cards DISABLE TRIGGER trg_reconcile_bodyshop_invoice_on_repair_card_jc';
  END IF;

  FOR r IN
    SELECT b.id,
           coalesce(
             (SELECT max(l.txn_date) FROM public.bodyshop_settlement_lines l
               WHERE l.settlement_id = s.id AND NOT l.is_reversed
                 AND ((l.party = 'customer' AND l.line_type = 'receipt')
                   OR (l.party = 'insurance' AND l.line_type IN ('do_component', 'waiver')))),
             s.invoice_date) AS paid_on
      FROM public.bodyshop_repair_cards b
      JOIN public.bodyshop_settlements s ON s.repair_card_id = b.id
     WHERE b.overall_status = 'active' AND b.step = 9
       AND public.bodyshop_settlement_fully_paid(s)
     ORDER BY b.id
  LOOP
    IF public.bodyshop_auto_deliver_if_paid(
         r.id,
         CASE WHEN r.paid_on IS NULL THEN NULL
              ELSE (r.paid_on + time '18:00') AT TIME ZONE 'Asia/Kolkata' END) THEN
      n := n + 1;
    END IF;
  END LOOP;

  IF v_recheck THEN
    EXECUTE 'ALTER TABLE public.bodyshop_repair_cards ENABLE TRIGGER trg_reconcile_bodyshop_invoice_on_repair_card_jc';
  END IF;
  RAISE NOTICE 'DBL-0257: % fully paid step 9 cars closed as Delivered', n;
END
$do$;
