-- BODYSHOP-INS-RECON-001 Phase 2 P1 / DBL-0130
-- Financial duplicate dedup in effective sums (gated); ingest health telemetry; candidate window.

INSERT INTO public.insurance_recon_settings (key, value)
VALUES ('financial_duplicate_dedup', 'false')
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.insurance_recon_financial_duplicate_dedup_enabled()
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  SELECT COALESCE(
    (SELECT lower(value) IN ('true', '1', 'on', 'yes')
     FROM public.insurance_recon_settings WHERE key = 'financial_duplicate_dedup'),
    false
  );
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_financial_duplicate_fingerprint(
  p_utr text,
  p_net numeric,
  p_gst numeric,
  p_component text,
  p_payment_date date DEFAULT NULL
)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN nullif(btrim(p_utr), '') IS NULL THEN NULL
    ELSE upper(btrim(p_utr)) || '|'
      || coalesce(round(p_net, 2)::text, '') || '|'
      || coalesce(round(p_gst, 2)::text, '') || '|'
      || coalesce(nullif(btrim(p_component), ''), '')
  END;
$$;

COMMENT ON FUNCTION public.insurance_recon_financial_duplicate_fingerprint IS
  'P1: duplicate financial evidence key within match_key (UTR + net + gst + component); pay date excluded for schedule vs advice rows.';

CREATE OR REPLACE FUNCTION public.sum_insurance_recon_effective_component(
  p_match_key text,
  p_component text
)
RETURNS numeric
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  WITH base AS (
    SELECT
      e.id,
      e.event_type,
      e.payment_component,
      e.net_inr,
      e.net_advised_inr,
      e.gst_inr,
      e.tds_inr,
      e.liability_amount_inr,
      e.do_amount_inr,
      e.excluded_from_post,
      e.utr,
      e.payment_date,
      public.insurance_recon_financial_duplicate_fingerprint(
        e.utr, e.net_inr, e.gst_inr, e.payment_component, e.payment_date
      ) AS fin_fp
    FROM public.insurance_recon_events e
    WHERE e.match_key = p_match_key
      AND e.effective_status = 'active'
      AND public.insurance_recon_event_is_operational(e.source_event_id)
      AND NOT (
        e.event_type = 'exception'
        OR (e.event_type = 'payment_advisory' AND COALESCE(e.excluded_from_post, false))
      )
  ),
  deduped AS (
    SELECT b.*
    FROM base b
    WHERE NOT public.insurance_recon_financial_duplicate_dedup_enabled()
      OR b.fin_fp IS NULL
      OR b.id = (
        SELECT min(b2.id)
        FROM base b2
        WHERE b2.fin_fp = b.fin_fp
      )
  )
  SELECT COALESCE(sum(
    CASE p_component
      WHEN 'MAIN' THEN
        CASE
          WHEN deduped.event_type = 'insurance_do' THEN 0
          WHEN deduped.payment_component = 'GST_ONLY' THEN 0
          WHEN deduped.payment_component = 'MAIN' THEN COALESCE(deduped.net_advised_inr, deduped.net_inr)
          WHEN deduped.payment_component IS NULL AND deduped.event_type = 'payment_advisory'
            AND NOT (COALESCE(deduped.gst_inr, 0) > 0.01
              AND abs(COALESCE(deduped.net_inr, 0) - COALESCE(deduped.gst_inr, 0)) <= 0.02)
            THEN deduped.net_inr
          ELSE 0
        END
      WHEN 'GST' THEN
        CASE
          WHEN deduped.event_type = 'payment_advisory' THEN COALESCE(deduped.gst_inr, 0)
          ELSE 0
        END
      WHEN 'TDS' THEN
        CASE
          WHEN deduped.event_type = 'insurance_do' THEN 0
          ELSE COALESCE(deduped.tds_inr, 0)
        END
      WHEN 'LIABILITY' THEN
        COALESCE(deduped.liability_amount_inr, deduped.do_amount_inr,
          CASE WHEN deduped.event_type = 'insurance_do' THEN deduped.net_inr END)
      ELSE 0
    END
  ), 0)
  FROM deduped;
$$;

COMMENT ON FUNCTION public.sum_insurance_recon_effective_component(text, text) IS
  'Effective component sums; optional P1 duplicate dedup (financial_duplicate_dedup setting).';

-- Ingest health: activity windows + Dot MCP as active path; Phase C worker optional.
CREATE OR REPLACE FUNCTION public.get_insurance_recon_ingest_health()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_last_ingest timestamptz;
  v_today_count bigint;
  v_total_events bigint;
  v_needs_action bigint;
  v_last_refresh timestamptz;
  v_refresh_fail timestamptz;
  v_latest_event_id bigint;
  v_latest_error text;
  v_c30 bigint; v_c1h bigint; v_c6h bigint; v_c24h bigint;
BEGIN
  IF NOT public.insurance_recon_can_view() AND current_user NOT IN ('postgres', 'service_role') THEN
    RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501';
  END IF;

  SELECT max(ingested_at) INTO v_last_ingest
  FROM public.insurance_recon_events e
  WHERE public.insurance_recon_event_is_operational(e.source_event_id);

  SELECT max(id) INTO v_latest_event_id
  FROM public.insurance_recon_events e
  WHERE public.insurance_recon_event_is_operational(e.source_event_id);

  SELECT count(*) INTO v_today_count
  FROM public.insurance_recon_events e
  WHERE public.insurance_recon_event_is_operational(e.source_event_id)
    AND e.ingested_at >= (date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata');

  SELECT count(*) INTO v_total_events
  FROM public.insurance_recon_events e
  WHERE public.insurance_recon_event_is_operational(e.source_event_id);

  SELECT count(*) FILTER (WHERE ingested_at > now() - interval '30 minutes'),
    count(*) FILTER (WHERE ingested_at > now() - interval '1 hour'),
    count(*) FILTER (WHERE ingested_at > now() - interval '6 hours'),
    count(*) FILTER (WHERE ingested_at > now() - interval '24 hours')
  INTO v_c30, v_c1h, v_c6h, v_c24h
  FROM public.insurance_recon_events e
  WHERE public.insurance_recon_event_is_operational(e.source_event_id);

  SELECT count(*) INTO v_needs_action
  FROM public.insurance_recon_claim_status cs
  WHERE cs.action_code IS NOT NULL AND cs.action_code <> 'OK';

  SELECT max(created_at) INTO v_last_refresh
  FROM public.insurance_recon_oauth_audit a WHERE a.event = 'token_refreshed';

  SELECT max(created_at) INTO v_refresh_fail
  FROM public.insurance_recon_oauth_audit a WHERE a.event = 'refresh_failed';

  SELECT a.error_code INTO v_latest_error
  FROM public.insurance_recon_oauth_audit a
  WHERE a.error_code IS NOT NULL
  ORDER BY a.created_at DESC LIMIT 1;

  RETURN jsonb_build_object(
    'mcp_oauth_last_refresh_at', v_last_refresh,
    'mcp_oauth_last_refresh_failed_at', v_refresh_fail,
    'last_api_ingest_at', v_last_ingest,
    'latest_event_id', v_latest_event_id,
    'events_ingested_today', v_today_count,
    'events_last_30m', v_c30,
    'events_last_1h', v_c1h,
    'events_last_6h', v_c6h,
    'events_last_24h', v_c24h,
    'total_raw_events', v_total_events,
    'unique_claims_needs_action', v_needs_action,
    'latest_oauth_error_code', v_latest_error,
    'ingestion_path', 'dot_mcp',
    'gmail_worker', jsonb_build_object(
      'status', 'not_required',
      'phase', 'C_deferred',
      'note', 'Dot reads Gmail and submits via MCP; no parallel Techwheels Gmail worker required.'
    )
  );
END;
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
    60
  );
END;
$$;

-- Widen candidate invoice window (default 60d, max 120d) — full scorer unchanged from DBL-0110.
CREATE OR REPLACE FUNCTION public.resolve_bodyshop_recon_candidates(
  p_insurer text,
  p_claim_norm text,
  p_reg text,
  p_mail_date date,
  p_window_days integer DEFAULT 60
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
  v_window := GREATEST(1, LEAST(COALESCE(p_window_days, 60), 120));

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