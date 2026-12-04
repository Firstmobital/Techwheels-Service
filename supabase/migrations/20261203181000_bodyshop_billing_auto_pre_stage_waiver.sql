-- When billing is recorded on an active repair card, auto-close stages 1–14 in the
-- worklist projection (same outcome as admin pre-billing waiver) and reconcile the
-- operational pointer so the card appears only in the correct post-floor queue:
--   billing pending  -> stage 15
--   billing complete -> stage 16+ (DO / payment / delivery per billing columns)
--
-- One-time backfill for cards already billed before this migration.

CREATE OR REPLACE FUNCTION public.bodyshop_auto_waive_pre_billing_when_billed()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO public
AS $$
BEGIN
  IF lower(btrim(COALESCE(NEW.overall_status, 'active'))) <> 'active' THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.billed_amount IS NOT DISTINCT FROM OLD.billed_amount
       AND lower(btrim(COALESCE(NEW.parts_entry_status, '')))
         IS NOT DISTINCT FROM lower(btrim(COALESCE(OLD.parts_entry_status, '')))
       AND NEW.pre_billing_stages_waived_at IS NOT DISTINCT FROM OLD.pre_billing_stages_waived_at
    THEN
      RETURN NEW;
    END IF;
  END IF;

  IF NEW.pre_billing_stages_waived_at IS NOT NULL THEN
    RETURN NEW;
  END IF;

  IF NOT public.bodyshop_billing_recorded_for_waiver(NEW.billed_amount, NEW.parts_entry_status) THEN
    RETURN NEW;
  END IF;

  NEW.pre_billing_stages_waived_at := now();
  NEW.pre_billing_stages_waived_by := COALESCE(
    NULLIF(btrim(NEW.pre_billing_stages_waived_by), ''),
    'system:billing_recorded'
  );

  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.bodyshop_auto_waive_pre_billing_when_billed() IS
  'BEFORE trigger: when billing columns show recorded billing, mark stages 1–14 waived so queues match billing-only visibility.';

DROP TRIGGER IF EXISTS trg_bodyshop_auto_pre_billing_waiver ON public.bodyshop_repair_cards;

CREATE TRIGGER trg_bodyshop_auto_pre_billing_waiver
  BEFORE INSERT OR UPDATE OF billed_amount, parts_entry_status, pre_billing_stages_waived_at
  ON public.bodyshop_repair_cards
  FOR EACH ROW
  EXECUTE FUNCTION public.bodyshop_auto_waive_pre_billing_when_billed();

REVOKE ALL ON FUNCTION public.bodyshop_auto_waive_pre_billing_when_billed() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bodyshop_auto_waive_pre_billing_when_billed() TO service_role;

-- Backfill: active cards with settlement invoice number + invoice amount.
WITH inv AS (
  SELECT DISTINCT ON (s.repair_card_id)
    s.repair_card_id,
    s.invoice_amount
  FROM public.bodyshop_settlements s
  WHERE nullif(btrim(s.invoice_number), '') IS NOT NULL
    AND s.invoice_amount IS NOT NULL
    AND s.invoice_amount > 0
  ORDER BY s.repair_card_id, s.updated_at DESC NULLS LAST, s.id DESC
)
UPDATE public.bodyshop_repair_cards c
SET
  pre_billing_stages_waived_at = COALESCE(c.pre_billing_stages_waived_at, now()),
  pre_billing_stages_waived_by = COALESCE(
    NULLIF(btrim(c.pre_billing_stages_waived_by), ''),
    'system:invoice_backfill'
  ),
  billed_amount = COALESCE(c.billed_amount, inv.invoice_amount),
  parts_entry_status = CASE
    WHEN lower(btrim(coalesce(c.parts_entry_status, ''))) = 'billed' THEN c.parts_entry_status
    ELSE 'billed'
  END,
  updated_at = now()
FROM inv
WHERE c.id = inv.repair_card_id
  AND lower(btrim(COALESCE(c.overall_status, 'active'))) = 'active';

DO $$
DECLARE
  v_id integer;
BEGIN
  PERFORM set_config('bodyshop.stage_reconcile_active', '1', true);

  FOR v_id IN
    SELECT DISTINCT c.id
    FROM public.bodyshop_repair_cards c
    INNER JOIN public.bodyshop_settlements s ON s.repair_card_id = c.id
    WHERE lower(btrim(COALESCE(c.overall_status, 'active'))) = 'active'
      AND nullif(btrim(s.invoice_number), '') IS NOT NULL
      AND s.invoice_amount IS NOT NULL
      AND s.invoice_amount > 0
    ORDER BY c.id
  LOOP
    PERFORM public.bodyshop_reconcile_repair_card_current_stage(v_id);
    PERFORM public.recompute_bodyshop_stage_worklist_projection_for_card(v_id, 1, 18, 'invoice_backfill');
  END LOOP;

  PERFORM set_config('bodyshop.stage_reconcile_active', '0', true);
END;
$$;