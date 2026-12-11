-- DBL-0192b: Align weak identity window with audited ±45d (evidence baseline §1/§6).

CREATE OR REPLACE FUNCTION public.insurance_recon_resolve_repair_card_for_match_key(p_match_key text)
RETURNS integer
LANGUAGE plpgsql
STABLE
SET search_path TO 'public'
AS $$
DECLARE
  v_key text;
  v_prev integer;
  v_insurer text;
  v_claim_norm text;
  v_vehicle text;
  v_invoice text;
  v_card integer;
BEGIN
  v_key := nullif(btrim(p_match_key), '');
  IF v_key IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT cs.repair_card_id INTO v_prev
  FROM public.insurance_recon_claim_status cs
  WHERE cs.match_key = v_key;

  SELECT i.insurer, i.claim_norm, i.vehicle, i.invoice
  INTO v_insurer, v_claim_norm, v_vehicle, v_invoice
  FROM public.insurance_recon_resolve_match_identity(v_key) i;

  v_card := public.insurance_recon_match_repair_card_id(
    v_insurer, v_claim_norm, v_vehicle, v_invoice, NULL, 45, v_key
  );

  IF v_card IS NULL
     AND v_prev IS NOT NULL
     AND public.insurance_recon_repair_card_claim_compatible(v_prev, v_claim_norm) THEN
    RETURN v_prev;
  END IF;

  RETURN v_card;
END;
$$;

COMMENT ON FUNCTION public.insurance_recon_resolve_repair_card_for_match_key(text) IS
  'DBL-0192b: identity resolver uses 45-day invoice window for weak fallbacks (audit baseline).';