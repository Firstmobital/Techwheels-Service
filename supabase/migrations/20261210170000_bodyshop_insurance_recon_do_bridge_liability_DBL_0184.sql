-- DBL-0184: DO bridge excess = MAIN+GST vs mail DO (TDS is withholding, not additive liability).

CREATE OR REPLACE FUNCTION public.insurance_recon_do_bridge_revision()
RETURNS text
LANGUAGE sql
IMMUTABLE PARALLEL SAFE
SET search_path TO 'public'
AS $$
  SELECT '20261210-dbl-0184';
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_partial_do_bridge_excess_inr(p_match_key text)
RETURNS numeric
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  WITH adv AS (
    SELECT
      public.bodyshop_recon_scoped_advice_target(p_match_key, 'MAIN') AS main_tgt,
      public.bodyshop_recon_scoped_advice_target(p_match_key, 'GST') AS gst_tgt,
      public._insurance_recon_effective_mail_do(p_match_key) AS mail_do
  )
  SELECT round(
    coalesce(a.main_tgt, 0) + coalesce(a.gst_tgt, 0) - coalesce(a.mail_do, 0),
    2
  )
  FROM adv a
  WHERE coalesce(a.mail_do, 0) > 0.01;
$$;

COMMENT ON FUNCTION public.insurance_recon_partial_do_bridge_excess_inr(text) IS
  'MAIN+GST advised minus mail DO. TDS excluded from liability bridge (DBL-0184).';

CREATE OR REPLACE FUNCTION public.insurance_recon_cash_bridge_excess_inr(p_match_key text)
RETURNS numeric
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  WITH adv AS (
    SELECT
      public.bodyshop_recon_scoped_advice_target(p_match_key, 'MAIN') AS main_tgt,
      public.bodyshop_recon_scoped_advice_target(p_match_key, 'GST') AS gst_tgt,
      public.bodyshop_recon_scoped_advice_target(p_match_key, 'TDS') AS tds_tgt,
      public._insurance_recon_effective_mail_do(p_match_key) AS mail_do
  )
  SELECT round(
    coalesce(a.main_tgt, 0) + coalesce(a.gst_tgt, 0) + coalesce(a.tds_tgt, 0) - coalesce(a.mail_do, 0),
    2
  )
  FROM adv a
  WHERE coalesce(a.mail_do, 0) > 0.01;
$$;

COMMENT ON FUNCTION public.insurance_recon_cash_bridge_excess_inr(text) IS
  'Diagnostic: MAIN+GST+TDS vs mail DO (expect ~TDS when MAIN is net-of-TDS). Not used for auto-apply guards.';

CREATE OR REPLACE FUNCTION public.insurance_recon_finalize_main_component_inr(
  p_match_key text,
  p_candidate_main numeric,
  p_net_inr numeric,
  p_net_advised_inr numeric,
  p_tds_inr numeric,
  p_gst_inr numeric,
  p_evidence_type text,
  p_payment_notes text,
  p_gmail text
)
RETURNS numeric
LANGUAGE plpgsql
STABLE
SET search_path TO 'public'
AS $$
DECLARE
  v_mail_do numeric;
  v_net numeric;
  v_gross_base numeric;
  v_main numeric;
  v_gst numeric;
BEGIN
  IF p_candidate_main IS NULL OR p_candidate_main <= 0.01 THEN
    RETURN NULL;
  END IF;

  v_gross_base := public.insurance_recon_partial_gross_base_main_inr(
    p_net_inr, p_net_advised_inr, p_tds_inr, p_gst_inr,
    p_evidence_type, p_payment_notes, p_gmail
  );
  IF v_gross_base IS NOT NULL THEN
    RETURN v_gross_base;
  END IF;

  v_mail_do := public._insurance_recon_effective_mail_do(p_match_key);
  v_net := coalesce(nullif(p_net_inr, 0), p_candidate_main);
  v_main := coalesce(p_candidate_main, 0);
  v_gst := coalesce(p_gst_inr, 0);

  IF coalesce(p_tds_inr, 0) > 0.01 AND coalesce(v_mail_do, 0) > 0.01 THEN
    IF coalesce(p_gst_inr, 0) <= 0.01
      AND abs(v_net - v_mail_do) <= 1.00 THEN
      RETURN round(v_net - p_tds_inr, 2);
    END IF;
    IF v_gst > 0.01 AND abs((v_net + v_gst) - v_mail_do) <= 1.00 THEN
      RETURN round(v_net - p_tds_inr, 2);
    END IF;
    IF v_gst > 0.01 AND abs((v_main + v_gst + p_tds_inr) - v_mail_do) <= 1.00 THEN
      RETURN round(v_main - p_tds_inr, 2);
    END IF;
  END IF;

  RETURN round(p_candidate_main, 2);
END;
$$;