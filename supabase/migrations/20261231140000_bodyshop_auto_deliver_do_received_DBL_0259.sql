-- =============================================================================
-- DBL-0259 — Repair Tracker: a car at step 9 whose customer has paid and whose DO is confirmed
-- (received) also leaves step 9 as Delivered, even while the insurer's DO money is still to come.
--
-- Owner's request (22 Dec 2026): "cases where the customer's payment has come and only the DO
-- payment is pending, but the DO confirmation has come — remove those entries from here too."
-- Builds on DBL-0257 (fully paid cars close as Delivered).
--
-- "Ready to close" = the settlement row has
--   invoice_amount > 0                                  (billed)
--   customer_remaining_amount is set and <= 0           (customer paid; negative = overpaid)
--   and either the DBL-0257 fully paid rule holds,
--   or do_status = 'received' with do_amount set         (DO confirmed; insurer money may be pending)
-- Cars whose DO is not confirmed, or whose customer still owes, stay at step 9.
--
-- The insurer's money is still collected as before: Accounts desk and Recovery list delivered
-- cards (they skip only cancelled ones), and the settlement keeps its insurance due.
--
-- What it does
--   * New column bodyshop_repair_cards.auto_delivered_reason: 'fully_paid' (DBL-0257) or
--     'do_received_customer_paid' (this rule). The 48 DBL-0257 cards are marked 'fully_paid'.
--   * bodyshop_settlement_ready_to_deliver(s): the rule above.
--   * bodyshop_auto_deliver_if_paid and bodyshop_auto_deliver_paid_sweep now use it.
--   * New deferred trigger trg_bodyshop_auto_deliver_do_received on bodyshop_settlements (fires when
--     the customer's money or the DO changes and the rule holds). The DBL-0257 triggers stay.
--   * Closes the cars that already match. delivered_at = the latest of the customer's last payment
--     date, the invoice date and the day the car last reached step 9. Like DBL-0257 they get
--     closed_by_migration_at, so manager control and the "Delivered this month" tile do not count
--     them as deliveries (they were handed over earlier, the date is not known).
--
-- Undo (only this rule's closes):
--   SELECT set_config('bodyshop.bypass_operational_write_guard', '1', true);
--   UPDATE public.bodyshop_repair_cards
--      SET overall_status = 'active', delivered_at = NULL, auto_delivered_paid_at = NULL,
--          auto_delivered_reason = NULL, closed_by_migration_at = NULL
--    WHERE auto_delivered_reason = 'do_received_customer_paid' AND overall_status = 'delivered';
--   ALTER TABLE public.bodyshop_settlements DISABLE TRIGGER trg_bodyshop_auto_deliver_do_received;
--   and put back the DBL-0257 bodies of bodyshop_auto_deliver_if_paid / bodyshop_auto_deliver_paid_sweep.
-- =============================================================================

SET LOCAL lock_timeout = '10s';

ALTER TABLE public.bodyshop_repair_cards
  ADD COLUMN IF NOT EXISTS auto_delivered_reason text;

COMMENT ON COLUMN public.bodyshop_repair_cards.auto_delivered_reason IS
  'Why the card was closed as Delivered automatically at step 9: fully_paid (DBL-0257) or do_received_customer_paid (DBL-0259, insurer DO money may still be due).';

-- The 48 DBL-0257 closes.
DO $do$
BEGIN
  PERFORM set_config('bodyshop.bypass_operational_write_guard', '1', true);
  UPDATE public.bodyshop_repair_cards
     SET auto_delivered_reason = 'fully_paid'
   WHERE auto_delivered_paid_at IS NOT NULL AND auto_delivered_reason IS NULL;
  PERFORM set_config('bodyshop.bypass_operational_write_guard', '0', true);
END
$do$;

CREATE OR REPLACE FUNCTION public.bodyshop_settlement_ready_to_deliver(s public.bodyshop_settlements)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $function$
  SELECT public.bodyshop_settlement_fully_paid(s)
      OR (coalesce(s.invoice_amount, 0) > 0
          AND s.customer_remaining_amount IS NOT NULL AND s.customer_remaining_amount <= 0
          AND s.do_amount IS NOT NULL AND s.do_status = 'received');
$function$;

GRANT EXECUTE ON FUNCTION public.bodyshop_settlement_ready_to_deliver(public.bodyshop_settlements) TO authenticated;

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
  v_prev_sync text;
  v_full boolean;
BEGIN
  SELECT * INTO k FROM public.bodyshop_repair_cards WHERE id = p_card_id FOR UPDATE;
  IF NOT FOUND OR k.overall_status <> 'active' OR k.step IS DISTINCT FROM 9::smallint THEN
    RETURN false;
  END IF;
  SELECT * INTO s FROM public.bodyshop_settlements WHERE repair_card_id = p_card_id;
  IF NOT FOUND OR NOT public.bodyshop_settlement_ready_to_deliver(s) THEN
    RETURN false;
  END IF;
  v_full := public.bodyshop_settlement_fully_paid(s);

  -- The status change fires the DMS invoice / insurance-recon re-check, which takes this card's
  -- recon lock. Don't wait for it (another session holding it could deadlock with us): skip now,
  -- the 15-minute sweep closes the car later.
  IF NOT pg_try_advisory_xact_lock(883421, p_card_id) THEN
    RETURN false;
  END IF;

  -- Only overall_status / delivered_at / updated_at / the auto_delivered_* columns change; the
  -- stage write guard allows these, the bypass is a safety net. The recon auto sync is not needed
  -- for a status change to Delivered and could be slow inside a payment request. Both settings are
  -- put back straight after.
  v_prev := coalesce(current_setting('bodyshop.bypass_operational_write_guard', true), '0');
  v_prev_sync := coalesce(current_setting('bodyshop.insurance_recon_skip_auto_sync', true), '');
  PERFORM set_config('bodyshop.bypass_operational_write_guard', '1', true);
  PERFORM set_config('bodyshop.insurance_recon_skip_auto_sync', '1', true);
  UPDATE public.bodyshop_repair_cards
     SET overall_status = 'delivered',
         delivered_at = coalesce(delivered_at, p_delivered_at, now()),
         auto_delivered_paid_at = now(),
         auto_delivered_reason = CASE WHEN v_full THEN 'fully_paid' ELSE 'do_received_customer_paid' END,
         updated_at = now()
   WHERE id = p_card_id;
  PERFORM set_config('bodyshop.bypass_operational_write_guard', v_prev, true);
  PERFORM set_config('bodyshop.insurance_recon_skip_auto_sync', v_prev_sync, true);

  INSERT INTO public.bodyshop_step_moves (repair_card_id, from_step, to_step, direction, reason, source)
  VALUES (p_card_id, 9, 9, 'forward',
          CASE WHEN v_full
               THEN 'Delivered automatically: fully paid (DO received, customer paid, nothing left to collect)'
               ELSE 'Delivered automatically: customer paid, DO confirmed (insurer payment still with Accounts)' END,
          'automation');
  RETURN true;
END;
$function$;

REVOKE ALL ON FUNCTION public.bodyshop_auto_deliver_if_paid(integer, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.bodyshop_auto_deliver_if_paid(integer, timestamptz) FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.bodyshop_auto_deliver_paid_sweep()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  r record;
  n integer := 0;
BEGIN
  FOR r IN
    SELECT b.id
      FROM public.bodyshop_repair_cards b
      JOIN public.bodyshop_settlements s ON s.repair_card_id = b.id
     WHERE b.overall_status = 'active' AND b.step = 9
       AND public.bodyshop_settlement_ready_to_deliver(s)
     ORDER BY b.id
     LIMIT 50
  LOOP
    BEGIN
      IF public.bodyshop_auto_deliver_if_paid(r.id) THEN n := n + 1; END IF;
    EXCEPTION WHEN others THEN
      RAISE WARNING 'bodyshop_auto_deliver_paid_sweep: card % skipped: %', r.id, SQLERRM;
    END;
  END LOOP;
  RETURN n;
END;
$function$;

REVOKE ALL ON FUNCTION public.bodyshop_auto_deliver_paid_sweep() FROM PUBLIC, anon, authenticated;

DO $do$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_bodyshop_auto_deliver_do_received'
                   AND tgrelid = 'public.bodyshop_settlements'::regclass) THEN
    -- Deferred to commit, like the DBL-0257 money trigger: never in the middle of a recalc.
    CREATE CONSTRAINT TRIGGER trg_bodyshop_auto_deliver_do_received
      AFTER INSERT OR UPDATE OF invoice_amount, customer_remaining_amount, do_amount, do_status
      ON public.bodyshop_settlements
      DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW
      WHEN (coalesce(NEW.invoice_amount, 0) > 0
            AND NEW.customer_remaining_amount IS NOT NULL AND NEW.customer_remaining_amount <= 0
            AND NEW.do_amount IS NOT NULL AND NEW.do_status = 'received')
      EXECUTE FUNCTION public.trg_bodyshop_auto_deliver_paid_settlement();
  END IF;
END
$do$;

-- Cars that already match: delivered on the latest of last customer payment, invoice date and step 9 entry.
-- The DMS invoice re-check trigger is switched off for this one batch only, as in DBL-0257.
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
           -- never before the car reached step 9 (customers often pay at or before invoicing)
           (SELECT max(d) FROM (VALUES
              ((SELECT max(l.txn_date) FROM public.bodyshop_settlement_lines l
                 WHERE l.settlement_id = s.id AND NOT l.is_reversed
                   AND l.party = 'customer' AND l.line_type = 'receipt')),
              (s.invoice_date),
              ((SELECT max((m.created_at AT TIME ZONE 'Asia/Kolkata')::date) FROM public.bodyshop_step_moves m
                 WHERE m.repair_card_id = b.id AND m.to_step = 9 AND m.from_step IS DISTINCT FROM 9))
            ) v(d)) AS paid_on
      FROM public.bodyshop_repair_cards b
      JOIN public.bodyshop_settlements s ON s.repair_card_id = b.id
     WHERE b.overall_status = 'active' AND b.step = 9
       AND public.bodyshop_settlement_ready_to_deliver(s)
     ORDER BY b.id
  LOOP
    IF public.bodyshop_auto_deliver_if_paid(
         r.id,
         CASE WHEN r.paid_on IS NULL THEN NULL
              ELSE (r.paid_on + time '18:00') AT TIME ZONE 'Asia/Kolkata' END) THEN
      n := n + 1;
    END IF;
  END LOOP;

  PERFORM set_config('bodyshop.bypass_operational_write_guard', '1', true);
  UPDATE public.bodyshop_repair_cards
     SET closed_by_migration_at = now()
   WHERE auto_delivered_paid_at = now() AND closed_by_migration_at IS NULL;
  PERFORM set_config('bodyshop.bypass_operational_write_guard', '0', true);

  IF v_recheck THEN
    EXECUTE 'ALTER TABLE public.bodyshop_repair_cards ENABLE TRIGGER trg_reconcile_bodyshop_invoice_on_repair_card_jc';
  END IF;
  RAISE NOTICE 'DBL-0259: % step 9 cars (customer paid, DO confirmed) closed as Delivered', n;
END
$do$;
