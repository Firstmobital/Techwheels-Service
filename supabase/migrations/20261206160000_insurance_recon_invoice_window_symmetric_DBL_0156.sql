-- DBL-0156: Billing invoice ±N days (default 15) applies ONLY when choosing which repair card links to a claim
-- (VRN+insurer weak fallback + manual candidate hints). UTR is NOT used for card matching.
-- After link: all mails on that match_key count for advised/effective totals — any date.

CREATE OR REPLACE FUNCTION public.insurance_recon_mail_date_within_invoice_window(
  p_mail_date date,
  p_invoice_date date,
  p_window_days integer DEFAULT 15
)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path TO 'public'
AS $$
  WITH w AS (
    SELECT GREATEST(1, LEAST(COALESCE(p_window_days, 15), 45))::integer AS days
  )
  SELECT CASE
    WHEN p_mail_date IS NULL OR p_invoice_date IS NULL THEN false
    ELSE
      p_mail_date >= (p_invoice_date - make_interval(days => (SELECT days FROM w)))
      AND p_mail_date <= (p_invoice_date + make_interval(days => (SELECT days FROM w)))
  END;
$$;

COMMENT ON FUNCTION public.insurance_recon_mail_date_within_invoice_window(date, date, integer) IS
  'Card-link helper only: mail anchor date within ±window of settlement invoice_date. Not used for UTR or per-event financial rollups.';

-- Auto-matcher weak fallback (extends DBL-0155).
CREATE OR REPLACE FUNCTION public.resolve_bodyshop_card_for_recon(
  p_insurer text,
  p_claim_norm text,
  p_reg text DEFAULT NULL,
  p_invoice text DEFAULT NULL,
  p_mail_date date DEFAULT NULL,
  p_window_days integer DEFAULT 15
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
  v_window integer;
BEGIN
  v_window := GREATEST(1, LEAST(COALESCE(p_window_days, 15), 45));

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

  IF v_reg_norm <> '' AND v_insurer_canon IS NOT NULL AND p_mail_date IS NOT NULL THEN
    SELECT c.id INTO v_id
    FROM public.bodyshop_repair_cards c
    INNER JOIN public.bodyshop_settlements s ON s.repair_card_id = c.id
    WHERE public._recon_reg_norm(c.reg_number) = v_reg_norm
      AND (
        public.normalize_insurer_for_recon(c.insurance_company) = v_insurer_canon
        OR public.normalize_insurer_for_recon(s.invoice_account) = v_insurer_canon
      )
      AND nullif(btrim(c.claim_intimation_no), '') IS NULL
      AND public.insurance_recon_mail_date_within_invoice_window(p_mail_date, s.invoice_date, v_window)
    ORDER BY s.invoice_date DESC NULLS LAST, c.updated_at DESC
    LIMIT 1;
  END IF;

  RETURN v_id;
END;
$$;CREATE OR REPLACE FUNCTION public.resolve_bodyshop_recon_candidates(
  p_insurer text,
  p_claim_norm text,
  p_reg text,
  p_mail_date date,
  p_window_days integer DEFAULT 15
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_reg_norm text;
  v_insurer_canon text;
  v_window integer;
BEGIN
  IF NOT public.insurance_recon_can_view() AND current_user NOT IN ('postgres', 'service_role') THEN
    RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501';
  END IF;

  v_reg_norm := public._recon_reg_norm(p_reg);
  v_insurer_canon := public.normalize_insurer_for_recon(p_insurer);
  v_window := GREATEST(1, LEAST(COALESCE(p_window_days, 15), 45));

  RETURN COALESCE((
    SELECT jsonb_agg(to_jsonb(r) ORDER BY r.score DESC, r.invoice_date DESC NULLS LAST)
    FROM (
      SELECT
        c.id AS repair_card_id,
        c.job_card_no,
        c.reg_number,
        c.claim_intimation_no,
        c.insurance_company,
        s.invoice_number,
        s.invoice_date,
        s.invoice_account,
        s.insurance_due_amount,
        (
          CASE
            WHEN nullif(btrim(p_claim_norm), '') IS NOT NULL
              AND public.normalize_insurance_claim_no(c.claim_intimation_no) = btrim(p_claim_norm)
            THEN 45
            WHEN nullif(btrim(p_claim_norm), '') IS NOT NULL
              AND nullif(btrim(c.claim_intimation_no), '') IS NULL
            THEN 0
            ELSE 0
          END
          + CASE
            WHEN v_reg_norm <> ''
              AND public._recon_reg_norm(c.reg_number) = v_reg_norm
            THEN 30
            ELSE 0
          END
          + CASE
            WHEN v_insurer_canon IS NOT NULL
              AND (
                public.normalize_insurer_for_recon(c.insurance_company) = v_insurer_canon
                OR public.normalize_insurer_for_recon(s.invoice_account) = v_insurer_canon
              )
            THEN 15
            ELSE 0
          END
          + CASE
            WHEN p_mail_date IS NOT NULL
              AND s.invoice_date IS NOT NULL
              AND public.insurance_recon_mail_date_within_invoice_window(p_mail_date, s.invoice_date, v_window)
            THEN 25
            ELSE 0
          END
          + CASE
            WHEN nullif(btrim(p_claim_norm), '') IS NOT NULL
              AND nullif(btrim(c.claim_intimation_no), '') IS NOT NULL
              AND public.normalize_insurance_claim_no(c.claim_intimation_no) <> btrim(p_claim_norm)
            THEN -20
            ELSE 0
          END
        )::smallint AS score,
        array_remove(ARRAY[
          CASE
            WHEN nullif(btrim(p_claim_norm), '') IS NOT NULL
              AND public.normalize_insurance_claim_no(c.claim_intimation_no) = btrim(p_claim_norm)
            THEN 'claim intimation matches mail'
          END,
          CASE
            WHEN nullif(btrim(p_claim_norm), '') IS NOT NULL
              AND nullif(btrim(c.claim_intimation_no), '') IS NULL
            THEN 'card claim empty — add from mail'
          END,
          CASE
            WHEN nullif(btrim(p_claim_norm), '') IS NOT NULL
              AND nullif(btrim(c.claim_intimation_no), '') IS NOT NULL
              AND public.normalize_insurance_claim_no(c.claim_intimation_no) <> btrim(p_claim_norm)
            THEN 'claim on card differs from mail'
          END,
          CASE
            WHEN v_reg_norm <> ''
              AND public._recon_reg_norm(c.reg_number) = v_reg_norm
            THEN 'VRN matches mail'
          END,
          CASE
            WHEN v_insurer_canon IS NOT NULL
              AND public.normalize_insurer_for_recon(c.insurance_company) = v_insurer_canon
            THEN 'insurer on policy matches'
          END,
          CASE
            WHEN v_insurer_canon IS NOT NULL
              AND public.normalize_insurer_for_recon(s.invoice_account) = v_insurer_canon
            THEN 'DMS bill-to matches insurer'
          END,
          CASE
            WHEN p_mail_date IS NOT NULL
              AND s.invoice_date IS NOT NULL
              AND public.insurance_recon_mail_date_within_invoice_window(p_mail_date, s.invoice_date, v_window)
            THEN format(
              'mail date %s within ±%s days of invoice %s',
              p_mail_date,
              v_window,
              s.invoice_date
            )
          END
        ], NULL) AS reasons
      FROM public.bodyshop_repair_cards c
      INNER JOIN public.bodyshop_settlements s ON s.repair_card_id = c.id
      WHERE s.invoice_date IS NOT NULL
        AND (
          (
            nullif(btrim(p_claim_norm), '') IS NOT NULL
            AND public.normalize_insurance_claim_no(c.claim_intimation_no) = btrim(p_claim_norm)
          )
          OR (
            v_reg_norm <> ''
            AND public._recon_reg_norm(c.reg_number) = v_reg_norm
          )
        )
    ) r
    WHERE r.score >= 35
    LIMIT 8
  ), '[]'::jsonb);
END;
$$;