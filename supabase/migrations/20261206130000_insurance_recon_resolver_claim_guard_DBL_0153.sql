-- DBL-0153: Enforce repair-card claim uniqueness for mailbox match.
-- Business rule: one VRN may have many claims / many repair cards over time; one repair card (JC) has at most one claim.
-- Matcher: link mail → card only on invoice, exact claim match (+ optional VRN), or VRN+insurer when card claim is still blank.
-- Never auto-link when the card already has a different claim (regression: TP20029045 → JC with TP20043980).

CREATE OR REPLACE FUNCTION public.insurance_recon_repair_card_claim_compatible(
  p_card_id integer,
  p_claim_norm text
)
RETURNS boolean
LANGUAGE sql
STABLE
PARALLEL SAFE
SET search_path TO 'public'
AS $$
  SELECT CASE
    WHEN p_card_id IS NULL OR p_card_id <= 0 THEN false
    WHEN nullif(btrim(p_claim_norm), '') IS NULL THEN true
    ELSE COALESCE((
      SELECT
        nullif(btrim(c.claim_intimation_no), '') IS NULL
        OR public.normalize_insurance_claim_no(c.claim_intimation_no) = btrim(p_claim_norm)
      FROM public.bodyshop_repair_cards c
      WHERE c.id = p_card_id
    ), false)
  END;
$$;

CREATE OR REPLACE FUNCTION public.resolve_bodyshop_card_for_recon(
  p_insurer text,
  p_claim_norm text,
  p_reg text DEFAULT NULL,
  p_invoice text DEFAULT NULL
)
RETURNS integer
LANGUAGE plpgsql
STABLE
SET search_path TO 'public'
AS $$
DECLARE
  v_id integer;
  v_reg_norm text;
  v_insurer_canon text;
BEGIN
  IF nullif(btrim(p_invoice), '') IS NOT NULL THEN
    SELECT s.repair_card_id INTO v_id
    FROM public.bodyshop_settlements s
    WHERE upper(btrim(s.invoice_number)) = upper(btrim(p_invoice))
    ORDER BY s.updated_at DESC
    LIMIT 1;
    IF v_id IS NOT NULL
      AND public.insurance_recon_repair_card_claim_compatible(v_id, p_claim_norm) THEN
      RETURN v_id;
    END IF;
  END IF;

  IF nullif(btrim(p_claim_norm), '') IS NULL THEN
    RETURN NULL;
  END IF;

  v_reg_norm := public._recon_reg_norm(p_reg);
  v_insurer_canon := public.normalize_insurer_for_recon(p_insurer);

  SELECT c.id INTO v_id
  FROM public.bodyshop_repair_cards c
  LEFT JOIN public.bodyshop_settlements s ON s.repair_card_id = c.id
  WHERE public.normalize_insurance_claim_no(c.claim_intimation_no) = btrim(p_claim_norm)
    AND (
      v_reg_norm = ''
      OR public._recon_reg_norm(c.reg_number) = v_reg_norm
    )
  ORDER BY
    CASE WHEN s.id IS NOT NULL THEN 0 ELSE 1 END,
    c.updated_at DESC NULLS LAST
  LIMIT 1;

  IF v_id IS NOT NULL THEN RETURN v_id; END IF;

  -- VRN + insurer hint: only when the card has no claim yet (manual claim entry expected).
  IF v_reg_norm <> '' AND v_insurer_canon IS NOT NULL THEN
    SELECT c.id INTO v_id
    FROM public.bodyshop_repair_cards c
    INNER JOIN public.bodyshop_settlements s ON s.repair_card_id = c.id
    WHERE public._recon_reg_norm(c.reg_number) = v_reg_norm
      AND (
        public.normalize_insurer_for_recon(c.insurance_company) = v_insurer_canon
        OR public.normalize_insurer_for_recon(s.invoice_account) = v_insurer_canon
      )
      AND nullif(btrim(c.claim_intimation_no), '') IS NULL
    ORDER BY s.invoice_date DESC NULLS LAST, c.updated_at DESC
    LIMIT 1;
  END IF;

  RETURN v_id;
END;
$$;

COMMENT ON FUNCTION public.resolve_bodyshop_card_for_recon(text, text, text, text) IS
  'BODYSHOP-INS-RECON-001: invoice → exact claim (+ optional VRN) → VRN+insurer only if card claim empty. DBL-0153 blocks same-VRN wrong-claim link.';

COMMENT ON FUNCTION public.insurance_recon_repair_card_claim_compatible(integer, text) IS
  'True when card has no claim or normalized claim matches mail claim_norm.';