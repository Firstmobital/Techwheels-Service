-- BODYSHOP-INS-RECON-001 W5.2 / DBL-0111 — DMS (psf_revenue_dms + busy_insurance_master) + settlement UTR hints.

DROP FUNCTION IF EXISTS public._insurance_recon_latest_mail_context(text);

CREATE OR REPLACE FUNCTION public.insurance_recon_settlement_utr_hits(
  p_utr text,
  p_repair_card_id integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_utr text;
BEGIN
  IF NOT public.insurance_recon_can_view() AND current_user NOT IN ('postgres', 'service_role') THEN
    RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501';
  END IF;

  v_utr := nullif(btrim(p_utr), '');
  IF v_utr IS NULL OR length(v_utr) < 6 THEN
    RETURN '[]'::jsonb;
  END IF;

  RETURN COALESCE((
    SELECT jsonb_agg(to_jsonb(t) ORDER BY t.same_card DESC, t.created_at DESC)
    FROM (
      SELECT
        l.repair_card_id,
        c.job_card_no,
        l.component,
        l.amount,
        l.reference,
        l.created_at,
        (p_repair_card_id IS NOT NULL AND l.repair_card_id = p_repair_card_id) AS same_card
      FROM public.bodyshop_settlement_lines l
      JOIN public.bodyshop_repair_cards c ON c.id = l.repair_card_id
      WHERE l.party = 'insurance'
        AND l.is_reversed = false
        AND nullif(btrim(l.reference), '') IS NOT NULL
        AND (
          upper(btrim(l.reference)) = upper(v_utr)
          OR upper(btrim(l.reference)) LIKE '%' || upper(v_utr) || '%'
          OR upper(v_utr) LIKE '%' || upper(btrim(l.reference)) || '%'
        )
      LIMIT 12
    ) t
  ), '[]'::jsonb);
END;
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
      SELECT DISTINCT ON (repair_card_id)
        repair_card_id,
        job_card_no,
        reg_number,
        claim_intimation_no,
        insurance_company,
        invoice_number,
        invoice_date,
        invoice_account,
        insurance_due_amount,
        score,
        reasons
      FROM (
        SELECT
          c.id AS repair_card_id,
          c.job_card_no,
          c.reg_number,
          c.claim_intimation_no,
          c.insurance_company,
          COALESCE(s.invoice_number, d.invoice_number) AS invoice_number,
          COALESCE(s.invoice_date, d.invoice_date) AS invoice_date,
          COALESCE(s.invoice_account, d.account) AS invoice_account,
          s.insurance_due_amount,
          (
            CASE
              WHEN nullif(btrim(p_claim_norm), '') IS NOT NULL
                AND public.normalize_insurance_claim_no(c.claim_intimation_no) = btrim(p_claim_norm)
              THEN 45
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
                AND COALESCE(s.invoice_date, d.invoice_date) IS NOT NULL
                AND p_mail_date >= COALESCE(s.invoice_date, d.invoice_date)
                AND p_mail_date <= (COALESCE(s.invoice_date, d.invoice_date) + make_interval(days => v_window))
              THEN 25
              ELSE 0
            END
            + CASE
              WHEN d.id IS NOT NULL AND public._bodyshop_dms_bill_to_is_insurer(d.account)
              THEN 12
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
              WHEN d.id IS NOT NULL
                AND v_reg_norm <> ''
                AND public._recon_reg_norm(COALESCE(d.vehicle_registration_number, c.reg_number)) = v_reg_norm
              THEN 'DMS VRN matches mail'
            END,
            CASE
              WHEN v_insurer_canon IS NOT NULL
                AND public.normalize_insurer_for_recon(c.insurance_company) = v_insurer_canon
              THEN 'insurer on policy matches'
            END,
            CASE
              WHEN v_insurer_canon IS NOT NULL
                AND public.normalize_insurer_for_recon(s.invoice_account) = v_insurer_canon
              THEN 'settlement DMS bill-to matches insurer'
            END,
            CASE
              WHEN d.id IS NOT NULL AND public._bodyshop_dms_bill_to_is_insurer(d.account)
              THEN format('psf_revenue_dms bill-to: %s', left(d.account, 48))
            END,
            CASE
              WHEN p_mail_date IS NOT NULL
                AND COALESCE(s.invoice_date, d.invoice_date) IS NOT NULL
                AND p_mail_date >= COALESCE(s.invoice_date, d.invoice_date)
                AND p_mail_date <= (COALESCE(s.invoice_date, d.invoice_date) + make_interval(days => v_window))
              THEN format(
                'mail date %s within %s days after invoice %s',
                p_mail_date,
                v_window,
                COALESCE(s.invoice_date, d.invoice_date)
              )
            END
          ], NULL) AS reasons
        FROM public.bodyshop_repair_cards c
        LEFT JOIN public.bodyshop_settlements s ON s.repair_card_id = c.id
        LEFT JOIN LATERAL (
          SELECT d.*
          FROM public.psf_revenue_dms d
          WHERE upper(btrim(d.job_card_number)) = upper(btrim(c.job_card_no))
            AND d.invoice_date IS NOT NULL
            AND (d.invoice_status IS NULL OR lower(btrim(d.invoice_status)) NOT LIKE '%cancel%')
            AND public._bodyshop_dms_bill_to_is_insurer(d.account)
          ORDER BY d.invoice_date DESC, d.updated_at DESC NULLS LAST
          LIMIT 1
        ) d ON true
        WHERE (
            (
              nullif(btrim(p_claim_norm), '') IS NOT NULL
              AND public.normalize_insurance_claim_no(c.claim_intimation_no) = btrim(p_claim_norm)
            )
            OR (
              v_reg_norm <> ''
              AND public._recon_reg_norm(c.reg_number) = v_reg_norm
            )
            OR (
              d.id IS NOT NULL
              AND v_reg_norm <> ''
              AND public._recon_reg_norm(COALESCE(d.vehicle_registration_number, c.reg_number)) = v_reg_norm
            )
          )
          AND (
            COALESCE(s.invoice_date, d.invoice_date) IS NOT NULL
            OR nullif(btrim(p_claim_norm), '') IS NOT NULL
          )
        UNION ALL
        SELECT
          c.id,
          c.job_card_no,
          c.reg_number,
          c.claim_intimation_no,
          c.insurance_company,
          d.invoice_number,
          d.invoice_date,
          d.account,
          s.insurance_due_amount,
          (
            CASE WHEN v_reg_norm <> '' AND public._recon_reg_norm(COALESCE(d.vehicle_registration_number, c.reg_number)) = v_reg_norm THEN 35 ELSE 0 END
            + CASE WHEN public._bodyshop_dms_bill_to_is_insurer(d.account) THEN 20 ELSE 0 END
            + CASE
              WHEN v_insurer_canon IS NOT NULL
                AND EXISTS (
                  SELECT 1 FROM public.busy_insurance_master b
                  WHERE length(btrim(b.company_name)) > 0
                    AND position(lower(btrim(b.company_name)) IN lower(btrim(d.account))) = 1
                    AND public.normalize_insurer_for_recon(b.company_name) = v_insurer_canon
                )
              THEN 15
              ELSE 0
            END
            + CASE
              WHEN p_mail_date IS NOT NULL
                AND d.invoice_date IS NOT NULL
                AND p_mail_date >= d.invoice_date
                AND p_mail_date <= (d.invoice_date + make_interval(days => v_window))
              THEN 25
              ELSE 0
            END
          )::smallint,
          array_remove(ARRAY[
            'DMS-only path (psf_revenue_dms)',
            CASE WHEN v_reg_norm <> '' THEN 'DMS VRN matches mail' END,
            CASE WHEN public._bodyshop_dms_bill_to_is_insurer(d.account) THEN format('busy insurer bill-to: %s', left(d.account, 40)) END,
            CASE
              WHEN p_mail_date IS NOT NULL AND d.invoice_date IS NOT NULL
              THEN format('mail %s within %s days of DMS invoice %s', p_mail_date, v_window, d.invoice_date)
            END
          ], NULL)
        FROM public.psf_revenue_dms d
        INNER JOIN public.bodyshop_repair_cards c ON upper(btrim(c.job_card_no)) = upper(btrim(d.job_card_number))
        LEFT JOIN public.bodyshop_settlements s ON s.repair_card_id = c.id
        WHERE d.invoice_date IS NOT NULL
          AND (d.invoice_status IS NULL OR lower(btrim(d.invoice_status)) NOT LIKE '%cancel%')
          AND public._bodyshop_dms_bill_to_is_insurer(d.account)
          AND v_reg_norm <> ''
          AND public._recon_reg_norm(COALESCE(d.vehicle_registration_number, c.reg_number)) = v_reg_norm
          AND (
            v_insurer_canon IS NULL
            OR EXISTS (
              SELECT 1 FROM public.busy_insurance_master b
              WHERE length(btrim(b.company_name)) > 0
                AND position(lower(btrim(b.company_name)) IN lower(btrim(d.account))) = 1
                AND public.normalize_insurer_for_recon(b.company_name) = v_insurer_canon
            )
          )
          AND p_mail_date IS NOT NULL
          AND p_mail_date >= d.invoice_date
          AND p_mail_date <= (d.invoice_date + make_interval(days => v_window))
      ) all_rows
      WHERE score >= 35
      ORDER BY repair_card_id, score DESC, invoice_date DESC NULLS LAST
    ) r
    LIMIT 10
  ), '[]'::jsonb);
END;
$$;

CREATE OR REPLACE FUNCTION public._insurance_recon_latest_mail_context(p_match_key text)
RETURNS TABLE (
  insurer text,
  claim_norm text,
  reg text,
  mail_date date,
  claim_raw text,
  utr text,
  repair_card_id integer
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
    e.claim_raw,
    nullif(btrim(COALESCE(e.utr, '')), '') AS utr,
    cs.repair_card_id
  FROM public.insurance_recon_events e
  LEFT JOIN public.insurance_recon_claim_status cs ON cs.match_key = e.match_key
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
  v_utr text;
  v_candidates jsonb;
  v_utr_hits jsonb;
BEGIN
  IF NOT public.insurance_recon_can_view() THEN
    RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501';
  END IF;

  v_key := nullif(btrim(p_match_key), '');
  IF v_key IS NULL THEN
    RETURN jsonb_build_object('candidates', '[]'::jsonb, 'utr_hits', '[]'::jsonb);
  END IF;

  SELECT * INTO v_ctx FROM public._insurance_recon_latest_mail_context(v_key);
  IF NOT FOUND THEN
    RETURN jsonb_build_object('candidates', '[]'::jsonb, 'utr_hits', '[]'::jsonb);
  END IF;

  v_candidates := public.resolve_bodyshop_recon_candidates(
    v_ctx.insurer,
    v_ctx.claim_norm,
    v_ctx.reg,
    v_ctx.mail_date,
    15
  );

  v_utr := nullif(btrim(v_ctx.utr), '');
  IF v_utr IS NULL THEN
    SELECT nullif(btrim(cs.suggested_reference), '') INTO v_utr
    FROM public.insurance_recon_claim_status cs
    WHERE cs.match_key = v_key;
  END IF;

  v_utr_hits := public.insurance_recon_settlement_utr_hits(v_utr, v_ctx.repair_card_id);

  RETURN jsonb_build_object(
    'candidates', v_candidates,
    'utr_hits', v_utr_hits
  );
END;
$$;

COMMENT ON FUNCTION public.insurance_recon_settlement_utr_hits IS
  'BODYSHOP-INS-RECON-001: insurance settlement lines matching mail UTR (read-only; manual verify).';

COMMENT ON FUNCTION public.resolve_bodyshop_recon_candidates IS
  'BODYSHOP-INS-RECON-001: scored hints incl. psf_revenue_dms + busy_insurance_master (manual verify only).';

COMMENT ON FUNCTION public.list_bodyshop_insurance_recon_candidates IS
  'Returns {candidates, utr_hits} for mailbox manual verify.';

REVOKE ALL ON FUNCTION public.insurance_recon_settlement_utr_hits(text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.insurance_recon_settlement_utr_hits(text, integer) TO authenticated, service_role;