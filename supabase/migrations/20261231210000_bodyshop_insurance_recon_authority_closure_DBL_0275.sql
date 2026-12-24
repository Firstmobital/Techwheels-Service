-- DBL-0275 — Evidence graph authority closure (audit 2026-12-24)
-- Graph supersession for Dot exception-superseding-liability rows; United India
-- settlement+bank corroboration; canonical mail DO; refresh wrapper; P3 activation.

BEGIN;

CREATE OR REPLACE FUNCTION public.insurance_recon_authority_closure_revision()
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path TO 'public'
AS $$
  SELECT '20261224-dbl-0275';
$$;

-- United India: bank advice only + matching liability DO + settlement approval mailbox.
CREATE OR REPLACE FUNCTION public.insurance_recon_liability_corroborates_bank_advice(p_bank_event_id bigint)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.insurance_recon_events e
    INNER JOIN public.insurance_recon_events liab
      ON liab.match_key = e.match_key
     AND liab.event_type = 'insurance_do'
     AND liab.effective_status = 'active'
     AND coalesce(liab.net_inr, liab.liability_amount_inr, liab.do_amount_inr, 0) > 0.01
     AND abs(
       round(coalesce(liab.net_inr, liab.liability_amount_inr, liab.do_amount_inr), 2)
       - round(coalesce(e.net_inr, 0), 2)
     ) <= 0.02
    WHERE e.id = p_bank_event_id
      AND e.event_type = 'payment_advisory'
      AND coalesce(e.excluded_from_post, false)
      AND lower(btrim(coalesce(e.evidence_type, ''))) = 'bank advice only'
      AND coalesce(e.net_inr, 0) > 0.01
  )
  AND EXISTS (
    SELECT 1
    FROM public.insurance_recon_events e
    INNER JOIN public.insurance_recon_events m
      ON m.match_key = e.match_key
     AND m.event_type = 'mailbox_evidence'
     AND m.effective_status = 'active'
     AND (
       lower(coalesce(m.evidence_type, '')) LIKE '%settlement%approval%'
       OR lower(coalesce(m.evidence_type, '')) LIKE '%liability%authorization%'
     )
    WHERE e.id = p_bank_event_id
  );
$$;

-- Apply Dot graph supersession: exception-superseding-liability-{id} + corroborating advice.
CREATE OR REPLACE FUNCTION public.insurance_recon_apply_graph_supersession(p_match_key text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  r record;
  v_superseded bigint;
  v_adv record;
  v_liab numeric;
  v_new_id bigint;
  v_email date;
  v_src public.insurance_recon_events%ROWTYPE;
  v_actions jsonb := '[]'::jsonb;
BEGIN
  IF nullif(btrim(p_match_key), '') IS NULL THEN
    RETURN jsonb_build_object('skipped', true, 'reason', 'empty_key');
  END IF;

  FOR r IN
    SELECT e.id, e.source_event_id, e.utr
    FROM public.insurance_recon_events e
    WHERE e.match_key = btrim(p_match_key)
      AND e.event_type = 'exception'
      AND e.effective_status = 'active'
      AND e.source_event_id ~ 'superseding-liability-[0-9]+$'
  LOOP
    v_superseded := (regexp_match(r.source_event_id, 'superseding-liability-([0-9]+)$'))[1]::bigint;
    SELECT * INTO v_src FROM public.insurance_recon_events WHERE id = v_superseded;
    IF NOT FOUND OR v_src.event_type <> 'insurance_do' THEN
      CONTINUE;
    END IF;

    SELECT * INTO v_adv
    FROM public.insurance_recon_events a
    WHERE a.match_key = btrim(p_match_key)
      AND a.event_type = 'payment_advisory'
      AND a.effective_status = 'active'
      AND NOT coalesce(a.excluded_from_post, false)
      AND coalesce(a.net_inr, 0) > 0.01
      AND (
        r.utr IS NULL OR btrim(r.utr) = ''
        OR upper(btrim(coalesce(a.utr, ''))) = upper(btrim(r.utr))
      )
    ORDER BY coalesce(a.email_date_ist, a.payment_date) DESC NULLS LAST, a.ingested_at DESC, a.id DESC
    LIMIT 1;

    IF NOT FOUND THEN
      CONTINUE;
    END IF;

    v_liab := round(coalesce(v_adv.net_inr, 0) + coalesce(v_adv.tds_inr, 0), 2);
    IF v_liab <= 0.01 THEN
      CONTINUE;
    END IF;

    IF EXISTS (
      SELECT 1 FROM public.insurance_recon_events d
      WHERE d.match_key = btrim(p_match_key)
        AND d.event_type = 'insurance_do'
        AND d.effective_status = 'active'
        AND NOT coalesce(d.excluded_from_post, false)
        AND round(coalesce(d.liability_amount_inr, d.do_amount_inr, d.net_inr), 2) >= v_liab - 0.02
    ) THEN
      CONTINUE;
    END IF;

    SELECT max(m.email_date_ist) INTO v_email
    FROM public.insurance_recon_events m
    WHERE m.match_key = btrim(p_match_key)
      AND m.event_type = 'mailbox_evidence'
      AND lower(coalesce(m.evidence_type, '')) LIKE '%liability%';

    UPDATE public.insurance_recon_events
    SET effective_status = 'superseded',
        record_version = record_version + 1
    WHERE id = v_superseded
      AND effective_status = 'active';

    INSERT INTO public.insurance_recon_events (
      source_event_id, event_type, insurer, claim_raw, claim_norm, match_key,
      net_inr, do_amount_inr, liability_amount_inr, tds_inr, evidence_type,
      effective_status, supersedes_event_id, email_date_ist, utr, payload
    )
    VALUES (
      'graph:supersede:' || btrim(p_match_key) || ':' || v_superseded::text,
      'insurance_do',
      v_src.insurer,
      v_src.claim_raw,
      v_src.claim_norm,
      v_src.match_key,
      v_liab,
      v_liab,
      v_liab,
      v_adv.tds_inr,
      'Liability authorization',
      'active',
      v_superseded,
      coalesce(v_email, v_adv.email_date_ist, v_src.email_date_ist),
      v_adv.utr,
      jsonb_build_object(
        'graph_supersession', true,
        'authority_revision', public.insurance_recon_authority_closure_revision(),
        'exception_event_id', r.id,
        'advice_event_id', v_adv.id
      )
    )
    ON CONFLICT (source_event_id) DO NOTHING
    RETURNING id INTO v_new_id;

    IF v_new_id IS NOT NULL AND public.insurance_recon_p3_liability_active_for_key(btrim(p_match_key)) THEN
      PERFORM public.insurance_recon_p3_record_liability_from_event(v_new_id);
    END IF;

    v_actions := v_actions || jsonb_build_array(jsonb_build_object(
      'superseded_event_id', v_superseded,
      'new_do_event_id', v_new_id,
      'liability_inr', v_liab,
      'advice_event_id', v_adv.id
    ));
  END LOOP;

  RETURN jsonb_build_object('match_key', p_match_key, 'actions', v_actions);
END;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_event_partial_validated_financial(p_event_id bigint)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SET search_path TO 'public'
AS $$
DECLARE
  e public.insurance_recon_events%ROWTYPE;
  v_main numeric;
  v_tds numeric;
BEGIN
  IF NOT public.insurance_recon_cumulative_partial_payment_active() THEN
    RETURN false;
  END IF;

  SELECT * INTO e FROM public.insurance_recon_events WHERE id = p_event_id;
  IF NOT FOUND
    OR e.event_type <> 'payment_advisory'
    OR NOT coalesce(e.excluded_from_post, false)
    OR e.effective_status <> 'active'
    OR NOT public.insurance_recon_event_is_operational(e.source_event_id)
  THEN
    RETURN false;
  END IF;

  IF lower(btrim(coalesce(e.evidence_type, ''))) = 'bank advice only'
    AND public.insurance_recon_liability_corroborates_bank_advice(e.id) THEN
    RETURN true;
  END IF;

  IF lower(btrim(coalesce(e.evidence_type, ''))) IN ('batch control', 'bank advice only') THEN
    RETURN false;
  END IF;

  v_main := public.insurance_recon_event_partial_component_inr(
    'MAIN', e.event_type, e.excluded_from_post, e.evidence_type,
    e.net_inr, e.net_advised_inr, e.gst_inr, e.tds_inr, e.payment_component,
    e.gmail_references, e.payment_notes,
    coalesce(e.payload, '{}'::jsonb) || jsonb_build_object('match_key', e.match_key),
    e.utr, NULL, false
  );
  v_tds := public.insurance_recon_event_partial_component_inr(
    'TDS', e.event_type, e.excluded_from_post, e.evidence_type,
    e.net_inr, e.net_advised_inr, e.gst_inr, e.tds_inr, e.payment_component,
    e.gmail_references, e.payment_notes,
    coalesce(e.payload, '{}'::jsonb) || jsonb_build_object('match_key', e.match_key),
    e.utr, NULL, false
  );

  RETURN coalesce(v_main, 0) > 0.01 OR coalesce(v_tds, 0) > 0.01;
END;
$$;

-- TDS from liability DO when bank MAIN is corroborated settlement payment.
CREATE OR REPLACE FUNCTION public.insurance_recon_corroborated_bank_liability_tds_inr(p_bank_event_id bigint)
RETURNS numeric
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  SELECT round(coalesce(liab.tds_inr, 0), 2)
  FROM public.insurance_recon_events e
  INNER JOIN public.insurance_recon_events liab
    ON liab.match_key = e.match_key
   AND liab.event_type = 'insurance_do'
   AND liab.effective_status = 'active'
   AND abs(
     round(coalesce(liab.net_inr, liab.liability_amount_inr, liab.do_amount_inr), 2)
     - round(coalesce(e.net_inr, 0), 2)
   ) <= 0.02
  WHERE e.id = p_bank_event_id
    AND public.insurance_recon_liability_corroborates_bank_advice(p_bank_event_id)
  ORDER BY liab.ingested_at DESC
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_event_partial_component_inr(
  p_component text,
  p_event_type text,
  p_excluded_from_post boolean,
  p_evidence_type text,
  p_net_inr numeric,
  p_net_advised_inr numeric,
  p_gst_inr numeric,
  p_tds_inr numeric,
  p_payment_component text,
  p_gmail_references text,
  p_payment_notes text,
  p_payload jsonb,
  p_utr text,
  p_p2_inferred text,
  p_p5_on boolean
)
RETURNS numeric
LANGUAGE plpgsql
STABLE
PARALLEL SAFE
SET search_path TO 'public'
AS $$
DECLARE
  v_comp text := upper(btrim(p_component));
  v_match text;
  v_notes text := lower(coalesce(p_payment_notes, '') || ' ' || coalesce(p_gmail_references, '') || ' ' || coalesce(p_evidence_type, ''));
  v_xp jsonb;
  v_main_net numeric;
  v_cand numeric;
  v_event_id bigint;
BEGIN
  IF NOT public.insurance_recon_cumulative_partial_payment_active() THEN
    RETURN NULL;
  END IF;

  v_event_id := nullif(btrim(p_payload->>'partial_event_id'), '')::bigint;

  IF p_event_type = 'payment_advisory' AND coalesce(p_excluded_from_post, false) THEN
    IF lower(btrim(coalesce(p_evidence_type, ''))) = 'bank advice only'
      AND v_event_id IS NOT NULL
      AND public.insurance_recon_liability_corroborates_bank_advice(v_event_id) THEN
      IF v_comp = 'MAIN' AND coalesce(p_net_inr, 0) > 0.01 THEN
        RETURN round(p_net_inr, 2);
      ELSIF v_comp = 'TDS' THEN
        RETURN public.insurance_recon_corroborated_bank_liability_tds_inr(v_event_id);
      END IF;
      RETURN NULL;
    END IF;

    IF v_comp = 'MAIN' THEN
      v_cand := NULL;
      IF coalesce(p_net_inr, 0) > 0.01 AND coalesce(p_gst_inr, 0) <= 0.01
        AND (
          v_notes LIKE '%stated base%'
          OR v_notes LIKE '%base amount paid%'
          OR v_notes LIKE '%defers gst%'
          OR v_notes LIKE '%deferred gst%'
          OR coalesce(p_evidence_type, '') ILIKE '%stated base%'
          OR nullif(btrim(p_utr), '') IS NOT NULL
        )
        AND NOT (v_notes LIKE '%not an exact verified main net%') THEN
        v_cand := coalesce(p_net_advised_inr, p_net_inr);
      END IF;
      IF v_cand IS NOT NULL THEN
        v_match := nullif(btrim(p_payload->>'match_key'), '');
        IF v_match IS NOT NULL THEN
          RETURN public.insurance_recon_finalize_main_component_inr(
            v_match, v_cand, p_net_inr, p_net_advised_inr, p_tds_inr, p_gst_inr,
            p_evidence_type, p_payment_notes, p_gmail_references
          );
        END IF;
      END IF;
    END IF;
  END IF;

  -- Preserve remainder of DBL-0183 body via dynamic dispatch to stored definition is not possible;
  -- re-invoke legacy path for non-bank rows by delegating when not bank corroborated.
  RETURN public.insurance_recon_event_partial_component_inr_dbl0183(
    p_component, p_event_type, p_excluded_from_post, p_evidence_type,
    p_net_inr, p_net_advised_inr, p_gst_inr, p_tds_inr, p_payment_component,
    p_gmail_references, p_payment_notes, p_payload, p_utr, p_p2_inferred, p_p5_on
  );
END;
$$;

-- Snapshot pre-0275 partial component logic under a new name for delegation.
CREATE OR REPLACE FUNCTION public.insurance_recon_event_partial_component_inr_dbl0183(
  p_component text,
  p_event_type text,
  p_excluded_from_post boolean,
  p_evidence_type text,
  p_net_inr numeric,
  p_net_advised_inr numeric,
  p_gst_inr numeric,
  p_tds_inr numeric,
  p_payment_component text,
  p_gmail_references text,
  p_payment_notes text,
  p_payload jsonb,
  p_utr text,
  p_p2_inferred text,
  p_p5_on boolean
)
RETURNS numeric
LANGUAGE plpgsql
STABLE
PARALLEL SAFE
SET search_path TO 'public'
AS $$
DECLARE
  v_comp text := upper(btrim(p_component));
  v_match text;
  v_notes text := lower(coalesce(p_payment_notes, '') || ' ' || coalesce(p_gmail_references, '') || ' ' || coalesce(p_evidence_type, ''));
  v_xp jsonb;
  v_main_net numeric;
  v_cand numeric;
BEGIN
  IF NOT public.insurance_recon_cumulative_partial_payment_active() THEN
    RETURN NULL;
  END IF;

  IF p_event_type = 'payment_advisory' AND coalesce(p_excluded_from_post, false) THEN
    IF v_comp = 'MAIN' THEN
      v_cand := NULL;
      IF coalesce(p_net_inr, 0) > 0.01 AND coalesce(p_gst_inr, 0) <= 0.01
        AND (
          v_notes LIKE '%stated base%'
          OR v_notes LIKE '%base amount paid%'
          OR v_notes LIKE '%defers gst%'
          OR v_notes LIKE '%deferred gst%'
          OR coalesce(p_evidence_type, '') ILIKE '%stated base%'
          OR nullif(btrim(p_utr), '') IS NOT NULL
        )
        AND NOT (v_notes LIKE '%not an exact verified main net%') THEN
        v_cand := coalesce(p_net_advised_inr, p_net_inr);
      END IF;
      IF v_cand IS NOT NULL THEN
        v_match := nullif(btrim(p_payload->>'match_key'), '');
        IF v_match IS NOT NULL THEN
          RETURN public.insurance_recon_finalize_main_component_inr(
            v_match, v_cand, p_net_inr, p_net_advised_inr, p_tds_inr, p_gst_inr,
            p_evidence_type, p_payment_notes, p_gmail_references
          );
        END IF;
        v_main_net := public.insurance_recon_partial_gross_base_main_inr(
          p_net_inr, p_net_advised_inr, p_tds_inr, p_gst_inr,
          p_evidence_type, p_payment_notes, p_gmail_references
        );
        IF v_main_net IS NOT NULL THEN
          RETURN v_main_net;
        END IF;
        RETURN round(v_cand, 2);
      END IF;
      RETURN NULL;
    ELSIF v_comp = 'TDS' THEN
      IF coalesce(p_tds_inr, 0) > 0.01 THEN
        RETURN round(p_tds_inr, 2);
      END IF;
      RETURN NULL;
    ELSIF v_comp = 'GST' THEN
      RETURN NULL;
    END IF;
    RETURN NULL;
  END IF;

  IF p_event_type IN ('mailbox_evidence', 'exception') THEN
    v_xp := public.insurance_recon_derive_mailbox_extract_semantics(
      public.insurance_recon_normalize_extracted_payment(p_payload),
      p_evidence_type,
      p_gmail_references,
      NULL
    );
    IF v_xp IS NULL THEN
      RETURN NULL;
    END IF;
    IF v_comp = 'MAIN' THEN
      IF nullif(btrim(v_xp->>'main_inr'), '')::numeric > 0.01 THEN
        RETURN round((v_xp->>'main_inr')::numeric, 2);
      END IF;
    ELSIF v_comp = 'TDS' THEN
      IF nullif(btrim(v_xp->>'tds_inr'), '')::numeric > 0.01 THEN
        RETURN round((v_xp->>'tds_inr')::numeric, 2);
      END IF;
    ELSIF v_comp = 'GST' THEN
      RETURN public.insurance_recon_extracted_gst_effective_inr(v_xp);
    END IF;
  END IF;

  RETURN NULL;
END;
$$;

-- Partial sum must pass event id for bank corroboration.
CREATE OR REPLACE FUNCTION public.sum_insurance_recon_partial_advisory_component(
  p_match_key text,
  p_component text
)
RETURNS numeric
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  WITH ev AS (
    SELECT
      e.id,
      e.utr,
      e.payment_date,
      e.payment_component,
      public.insurance_recon_event_partial_component_inr(
        p_component,
        e.event_type,
        e.excluded_from_post,
        e.evidence_type,
        e.net_inr,
        e.net_advised_inr,
        e.gst_inr,
        e.tds_inr,
        e.payment_component,
        e.gmail_references,
        e.payment_notes,
        coalesce(e.payload, '{}'::jsonb) || jsonb_build_object('match_key', e.match_key, 'partial_event_id', e.id),
        e.utr,
        NULL,
        false
      ) AS comp_inr,
      public.insurance_recon_financial_duplicate_fingerprint(
        e.utr,
        e.net_inr,
        e.gst_inr,
        e.payment_component,
        e.payment_date
      ) AS fin_fp
    FROM public.insurance_recon_events e
    WHERE e.match_key = btrim(p_match_key)
      AND e.effective_status = 'active'
      AND public.insurance_recon_event_is_operational(e.source_event_id)
      AND e.event_type = 'payment_advisory'
      AND coalesce(e.excluded_from_post, false)
  ),
  positive AS (
    SELECT * FROM ev WHERE comp_inr IS NOT NULL AND comp_inr > 0.01
  ),
  deduped AS (
    SELECT p.*
    FROM positive p
    WHERE NOT public.insurance_recon_financial_duplicate_dedup_enabled()
      OR p.fin_fp IS NULL
      OR p.id = (SELECT min(p2.id) FROM positive p2 WHERE p2.fin_fp IS NOT DISTINCT FROM p.fin_fp)
  )
  SELECT coalesce(sum(comp_inr), 0) FROM deduped;
$$;

CREATE OR REPLACE FUNCTION public._insurance_recon_effective_mail_do(p_match_key text)
RETURNS numeric
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
  SELECT round(coalesce(
    public.insurance_recon_effective_liability_inr(btrim(p_match_key)),
    (
      SELECT coalesce(e.do_amount_inr, e.liability_amount_inr, e.net_inr)
      FROM public.insurance_recon_events e
      WHERE e.match_key = btrim(p_match_key)
        AND e.event_type = 'insurance_do'
        AND e.effective_status = 'active'
        AND coalesce(e.do_amount_inr, e.liability_amount_inr, e.net_inr, 0) > 0.01
      ORDER BY
        CASE WHEN NOT coalesce(e.excluded_from_post, false) THEN 0 ELSE 1 END,
        coalesce(e.email_date_ist, e.payment_date) DESC NULLS LAST,
        e.ingested_at DESC,
        e.id DESC
      LIMIT 1
    )
  ), 2);
$$;

COMMENT ON FUNCTION public._insurance_recon_effective_mail_do(text) IS
  'Canonical mail DO: P3/effective liability when active, else latest active insurance_do (DBL-0275).';

CREATE OR REPLACE FUNCTION public.bodyshop_mailbox_do(p_card_id integer)
RETURNS TABLE (
  event_id bigint,
  claim_no text,
  insurer text,
  do_amount numeric,
  email_date date,
  email_subject text,
  matched_by text
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path TO 'public'
AS $$
  WITH canonical AS (
    SELECT round(public._insurance_recon_effective_mail_do(pick.match_key), 2) AS amt, pick.match_key
    FROM public.bodyshop_recon_pick_sync_claim_row_for_card(p_card_id) AS pick
    LIMIT 1
  )
  SELECT picked.id,
         picked.claim_no,
         picked.insurer,
         picked.do_amount,
         picked.email_date,
         picked.email_subject,
         picked.matched_by
    FROM (
      SELECT e.id,
             coalesce(e.claim_raw, e.claim_norm) AS claim_no,
             e.insurer,
             c.amt AS do_amount,
             coalesce(e.email_date_ist, e.ingested_at::date) AS email_date,
             e.email_subject,
             CASE WHEN s.repair_card_id = card.id THEN 'matcher' ELSE 'claim_no' END AS matched_by,
             (round(coalesce(e.do_amount_inr, e.liability_amount_inr, e.net_inr), 2) = c.amt) AS exact_amt
        FROM public.bodyshop_repair_cards card
        JOIN canonical c ON true
        JOIN public.insurance_recon_events e
          ON e.event_type = 'insurance_do'
         AND e.match_key = c.match_key
         AND e.effective_status = 'active'
        LEFT JOIN public.insurance_recon_claim_status s ON s.match_key = e.match_key
       WHERE card.id = p_card_id
       ORDER BY exact_amt DESC,
                coalesce(e.email_date_ist, e.payment_date) DESC NULLS LAST,
                e.ingested_at DESC,
                e.id DESC
       LIMIT 1
    ) picked;
$$;

ALTER FUNCTION public.refresh_insurance_recon_match(text)
  RENAME TO refresh_insurance_recon_match_core;

CREATE OR REPLACE FUNCTION public.refresh_insurance_recon_match(p_match_key text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
BEGIN
  IF nullif(btrim(p_match_key), '') IS NOT NULL THEN
    PERFORM public.insurance_recon_apply_graph_supersession(btrim(p_match_key));
  END IF;
  PERFORM public.refresh_insurance_recon_match_core(p_match_key);
END;
$$;

UPDATE public.insurance_recon_settings
   SET value = 'true', updated_at = now()
 WHERE key = 'phase2_p3_liability_version_active';

INSERT INTO public.insurance_recon_settings (key, value, updated_at)
VALUES ('phase2_p3_liability_version_active', 'true', now())
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();

COMMIT;