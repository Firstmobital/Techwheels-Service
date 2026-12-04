-- DBL-0119 — Tracker DO = captured only when do_status received/captured and amount > 0 (billing stage 16).

CREATE OR REPLACE FUNCTION public._insurance_recon_internal_do_amount(p_repair_card_id integer)
RETURNS numeric
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  SELECT CASE
    WHEN lower(btrim(coalesce(s.do_status, c.do_status, ''))) IN ('received', 'captured')
      AND coalesce(s.do_amount, c.do_amount) IS NOT NULL
      AND coalesce(s.do_amount, c.do_amount) > 0
    THEN coalesce(s.do_amount, c.do_amount)
    ELSE NULL
  END
  FROM public.bodyshop_repair_cards c
  LEFT JOIN public.bodyshop_settlements s ON s.repair_card_id = c.id
  WHERE c.id = p_repair_card_id;
$$;

COMMENT ON FUNCTION public._insurance_recon_internal_do_amount(integer) IS
  'Insurance recon: tracker DO counts only when billing marks DO received with positive amount.';