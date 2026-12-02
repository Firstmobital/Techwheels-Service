-- BODYSHOP-INS-RECON-001 W5.1 / DBL-0110 — ranked repair-card candidates for mailbox recon (manual verify; no auto-link).

CREATE OR REPLACE FUNCTION public._recon_reg_norm(p_reg text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path TO 'public'
AS $$
  SELECT upper(regexp_replace(COALESCE(p_reg, ''), '[^0-9A-Za-z]', '', 'g'));
$$;

CREATE OR REPLACE FUNCTION public.resolve_bodyshop_recon_candidates(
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
              AND p_mail_date >= s.invoice_date
              AND p_mail_date <= (s.invoice_date + make_interval(days => v_window))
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
              AND p_mail_date >= s.invoice_date
              AND p_mail_date <= (s.invoice_date + make_interval(days => v_window))
            THEN format(
              'mail date %s within %s days after invoice %s',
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

CREATE OR REPLACE FUNCTION public._insurance_recon_latest_mail_context(p_match_key text)
RETURNS TABLE (
  insurer text,
  claim_norm text,
  reg text,
  mail_date date,
  claim_raw text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
  SELECT
    e.insurer,
    e.claim_norm,
    e.vehicle,
    COALESCE(
      e.payment_date,
      e.email_date_ist,
      (timezone('Asia/Kolkata', e.ingested_at))::date
    ) AS mail_date,
    e.claim_raw
  FROM public.insurance_recon_events e
  WHERE e.match_key = p_match_key
    AND e.source_event_id NOT ILIKE 'w1-smoke%'
    AND e.source_event_id NOT ILIKE 'w2-edge-smoke%'
    AND e.source_event_id NOT ILIKE 'mcp-smoke%'
    AND e.source_event_id NOT ILIKE '%-smoke-%'
    AND COALESCE(e.utr, '') NOT ILIKE 'EDGE-SMOKE%'
    AND COALESCE(e.utr, '') <> 'TESTUTR'
  ORDER BY e.ingested_at DESC
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.list_bodyshop_insurance_recon_candidates(p_match_key text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_key text;
  v_ctx record;
BEGIN
  IF NOT public.insurance_recon_can_view() THEN
    RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501';
  END IF;

  v_key := nullif(btrim(p_match_key), '');
  IF v_key IS NULL THEN
    RETURN '[]'::jsonb;
  END IF;

  SELECT * INTO v_ctx FROM public._insurance_recon_latest_mail_context(v_key);
  IF NOT FOUND THEN
    RETURN '[]'::jsonb;
  END IF;

  RETURN public.resolve_bodyshop_recon_candidates(
    v_ctx.insurer,
    v_ctx.claim_norm,
    v_ctx.reg,
    v_ctx.mail_date,
    15
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.list_bodyshop_insurance_recon_candidates_batch(p_match_keys text[])
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_key text;
  v_out jsonb := '{}'::jsonb;
  v_candidates jsonb;
BEGIN
  IF NOT public.insurance_recon_can_view() THEN
    RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501';
  END IF;

  IF p_match_keys IS NULL OR array_length(p_match_keys, 1) IS NULL THEN
    RETURN v_out;
  END IF;

  FOREACH v_key IN ARRAY p_match_keys
  LOOP
    v_key := nullif(btrim(v_key), '');
    IF v_key IS NOT NULL THEN
      v_candidates := public.list_bodyshop_insurance_recon_candidates(v_key);
      v_out := v_out || jsonb_build_object(v_key, v_candidates);
    END IF;
  END LOOP;

  RETURN v_out;
END;
$$;

CREATE OR REPLACE FUNCTION public.refresh_bodyshop_insurance_recon_match_admin(p_match_key text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_key text;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501';
  END IF;

  v_key := nullif(btrim(p_match_key), '');
  IF v_key IS NULL THEN
    RAISE EXCEPTION 'match_key required';
  END IF;

  PERFORM public.refresh_insurance_recon_match(v_key);

  RETURN COALESCE((
    SELECT to_jsonb(cs)
    FROM public.insurance_recon_claim_status cs
    WHERE cs.match_key = v_key
  ), '{}'::jsonb);
END;
$$;

COMMENT ON FUNCTION public.resolve_bodyshop_recon_candidates IS
  'BODYSHOP-INS-RECON-001: scored repair-card hints (claim/VRN/insurer/invoice+15d). Manual verify only — does not set repair_card_id.';

COMMENT ON FUNCTION public.refresh_bodyshop_insurance_recon_match_admin IS
  'Admin-only: re-run matcher after card claim/VRN fixes; does not auto-post.';

REVOKE ALL ON FUNCTION public._recon_reg_norm(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._recon_reg_norm(text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.resolve_bodyshop_recon_candidates(text, text, text, date, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resolve_bodyshop_recon_candidates(text, text, text, date, integer) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public._insurance_recon_latest_mail_context(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._insurance_recon_latest_mail_context(text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.list_bodyshop_insurance_recon_candidates(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_bodyshop_insurance_recon_candidates(text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.list_bodyshop_insurance_recon_candidates_batch(text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_bodyshop_insurance_recon_candidates_batch(text[]) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.refresh_bodyshop_insurance_recon_match_admin(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.refresh_bodyshop_insurance_recon_match_admin(text) TO authenticated, service_role;