-- DBL-0221c: First-applied provenance + correction; full 9-metric operations RPC.

ALTER TABLE public.bodyshop_auto_apply_event
  ADD COLUMN IF NOT EXISTS first_applied_provenance text;

COMMENT ON COLUMN public.bodyshop_auto_apply_event.first_applied_provenance IS
  'DBL-0221c: verified_live | verified_ledger | verified_settlement | unverified_estimated';

UPDATE public.bodyshop_auto_apply_event a
   SET first_applied_at = d.ts,
       first_applied_provenance = 'verified_settlement'
  FROM (
    SELECT s.repair_card_id, min(s.updated_at) AS ts
    FROM public.bodyshop_settlements s
    WHERE s.updated_by = 'insurance-recon-auto@system' AND coalesce(s.do_amount, 0) > 0
    GROUP BY s.repair_card_id
  ) d
 WHERE a.apply_category = 'do'
   AND a.repair_card_id = d.repair_card_id
   AND (a.first_applied_at > d.ts + interval '1 minute' OR a.first_applied_provenance IS NULL);

UPDATE public.bodyshop_auto_apply_event a
   SET first_applied_at = v.ts,
       first_applied_provenance = 'verified_ledger'
  FROM (
    SELECT l.repair_card_id, min(l.created_at) AS ts
    FROM public.bodyshop_settlement_lines l
    WHERE l.party = 'insurance' AND NOT l.is_reversed
      AND (
        l.import_row_token LIKE 'ins-recon%'
        OR coalesce(l.actor_email, '') = 'insurance-recon-auto@system'
        OR coalesce(l.remarks, '') ILIKE '%mail recon%'
      )
    GROUP BY l.repair_card_id
  ) v
 WHERE a.apply_category = 'advice'
   AND a.repair_card_id = v.repair_card_id
   AND (a.first_applied_at > v.ts + interval '1 minute' OR a.first_applied_provenance IS NULL);

UPDATE public.bodyshop_auto_apply_event
   SET first_applied_provenance = 'unverified_estimated'
 WHERE first_applied_provenance IS NULL;

UPDATE public.bodyshop_auto_apply_event
   SET first_applied_provenance = 'verified_settlement'
 WHERE apply_category = 'do' AND detail = 'backfill:updated_by';

UPDATE public.bodyshop_auto_apply_event
   SET first_applied_provenance = 'verified_ledger'
 WHERE apply_category = 'advice' AND detail = 'backfill:import_row_token';

CREATE OR REPLACE FUNCTION public.upsert_bodyshop_auto_apply_activity(
  p_repair_card_id integer,
  p_category text,
  p_amount_inr numeric,
  p_source_system text,
  p_detail text DEFAULT NULL,
  p_evidence jsonb DEFAULT '{}'::jsonb,
  p_revision_mode text DEFAULT 'revisable'
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_amt numeric := CASE WHEN coalesce(p_amount_inr, 0) > 0 THEN round(p_amount_inr, 2) ELSE NULL END;
  v_now timestamptz := now();
BEGIN
  IF p_repair_card_id IS NULL OR p_repair_card_id <= 0 THEN RETURN;
  END IF;
  IF p_category IS NULL OR p_category NOT IN ('do', 'invoice', 'advice') THEN RETURN;
  END IF;

  IF p_revision_mode = 'first_only' THEN
    INSERT INTO public.bodyshop_auto_apply_event (
      repair_card_id, apply_category, amount_inr, applied_at,
      first_applied_at, last_activity_at, first_applied_provenance,
      source_system, detail, evidence
    ) VALUES (
      p_repair_card_id, p_category, v_amt, v_now, v_now, v_now, 'verified_live',
      coalesce(nullif(btrim(p_source_system), ''), 'unknown'),
      nullif(btrim(p_detail), ''), coalesce(p_evidence, '{}'::jsonb)
    )
    ON CONFLICT (repair_card_id, apply_category) DO NOTHING;
    RETURN;
  END IF;

  INSERT INTO public.bodyshop_auto_apply_event (
    repair_card_id, apply_category, amount_inr, applied_at,
    first_applied_at, last_activity_at, first_applied_provenance,
    source_system, detail, evidence
  ) VALUES (
    p_repair_card_id, p_category, v_amt, v_now, v_now, v_now, 'verified_live',
    coalesce(nullif(btrim(p_source_system), ''), 'unknown'),
    nullif(btrim(p_detail), ''), coalesce(p_evidence, '{}'::jsonb)
  )
  ON CONFLICT (repair_card_id, apply_category) DO UPDATE SET
    amount_inr = EXCLUDED.amount_inr,
    previous_amount_inr = CASE
      WHEN bodyshop_auto_apply_event.amount_inr IS DISTINCT FROM EXCLUDED.amount_inr
        THEN bodyshop_auto_apply_event.amount_inr
      ELSE bodyshop_auto_apply_event.previous_amount_inr
    END,
    applied_at = EXCLUDED.applied_at,
    last_activity_at = EXCLUDED.last_activity_at,
    first_applied_at = coalesce(bodyshop_auto_apply_event.first_applied_at, EXCLUDED.first_applied_at),
    first_applied_provenance = coalesce(bodyshop_auto_apply_event.first_applied_provenance, EXCLUDED.first_applied_provenance),
    detail = coalesce(EXCLUDED.detail, bodyshop_auto_apply_event.detail),
    source_system = EXCLUDED.source_system,
    evidence = bodyshop_auto_apply_event.evidence || EXCLUDED.evidence;
END;
$$;

CREATE OR REPLACE FUNCTION public.list_bodyshop_applied_auto_operations(p_hours integer DEFAULT 48)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_hours integer := greatest(least(coalesce(p_hours, 48), 168), 1);
  v_from timestamptz := now() - make_interval(hours => v_hours);
  v_result jsonb;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501';
  END IF;

  SELECT jsonb_build_object(
    'hours', v_hours,
    'window_from', v_from,
    'window_from_ist', v_from AT TIME ZONE 'Asia/Kolkata',
    'audited_at_ist', now() AT TIME ZONE 'Asia/Kolkata',
    'tracking_since', '2026-12-07T00:00:00+05:30',
    'cumulative_kpi', (
      SELECT jsonb_build_object(
        'do_cards', count(*) FILTER (WHERE apply_category = 'do'),
        'advice_cards', count(*) FILTER (WHERE apply_category = 'advice'),
        'invoice_cards', count(*) FILTER (WHERE apply_category = 'invoice')
      )
      FROM public.bodyshop_auto_apply_event
    ),
    'ingest', jsonb_build_object(
      'operational_events', (SELECT count(*) FROM public.insurance_recon_events e
        WHERE e.ingested_at >= v_from AND e.effective_status = 'active'
          AND public.insurance_recon_event_is_operational(e.source_event_id)),
      'distinct_emails', (SELECT count(DISTINCT e.source_event_id) FROM public.insurance_recon_events e
        WHERE e.ingested_at >= v_from AND e.effective_status = 'active'
          AND public.insurance_recon_event_is_operational(e.source_event_id))
    ),
    'do', public._bodyshop_applied_auto_ops_lane('do', v_from),
    'advice', public._bodyshop_applied_auto_ops_lane('advice', v_from),
    'verification', jsonb_build_object(
      'deferred_queue_pending', (SELECT count(*) FROM public.insurance_recon_deferred_card_sync_queue WHERE completed_at IS NULL),
      'post_missing_eligible', (SELECT count(*) FROM public.insurance_recon_claim_status cs
        WHERE cs.action_code = 'POST_MISSING' AND cs.repair_card_id IS NOT NULL
          AND public.bodyshop_recon_has_validated_payment_advice(cs.match_key)),
      'do_capture_missing', (SELECT count(*) FROM public.insurance_recon_claim_status
        WHERE action_code = 'DO_CAPTURE_MISSING' AND repair_card_id IS NOT NULL),
      'sync_revision', public.insurance_recon_auto_apply_revision()
    ),
    'details', public._bodyshop_applied_auto_ops_details(v_from, 400)
  ) INTO v_result;

  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public._bodyshop_applied_auto_ops_bucket(
  p_count bigint,
  p_amount numeric
)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT jsonb_build_object('count', coalesce(p_count, 0)::int, 'amount_inr', coalesce(round(p_amount, 2), 0));
$$;

CREATE OR REPLACE FUNCTION public._bodyshop_applied_auto_ops_lane(
  p_lane text,
  p_from timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path TO 'public'
AS $$
DECLARE
  v_ingest_cards integer[];
BEGIN
  SELECT coalesce(array_agg(DISTINCT cs.repair_card_id), '{}')
    INTO v_ingest_cards
    FROM public.insurance_recon_events e
    JOIN public.insurance_recon_claim_status cs ON cs.match_key = e.match_key
    WHERE e.ingested_at >= p_from AND e.effective_status = 'active'
      AND public.insurance_recon_event_is_operational(e.source_event_id)
      AND cs.repair_card_id IS NOT NULL;

  IF p_lane = 'do' THEN
    RETURN jsonb_build_object(
      'evidence_received', public._bodyshop_applied_auto_ops_bucket(
        (SELECT count(*) FROM public.insurance_recon_events e
          WHERE e.ingested_at >= p_from AND e.effective_status = 'active'
            AND public.insurance_recon_event_is_operational(e.source_event_id)
            AND lower(e.event_type) IN ('insurance_do', 'mailbox_evidence')
            AND (coalesce(e.do_amount_inr, 0) > 0 OR e.evidence_type ILIKE '%liability%' OR e.evidence_type ILIKE '%do%')),
        (SELECT coalesce(sum(coalesce(e.do_amount_inr, 0)), 0) FROM public.insurance_recon_events e
          WHERE e.ingested_at >= p_from AND e.effective_status = 'active'
            AND public.insurance_recon_event_is_operational(e.source_event_id) AND coalesce(e.do_amount_inr, 0) > 0)
      ),
      'newly_applied', public._bodyshop_applied_auto_ops_bucket(
        (SELECT count(*) FROM public.bodyshop_auto_apply_event a
          WHERE a.apply_category = 'do' AND a.first_applied_at >= p_from
            AND coalesce(a.first_applied_provenance, '') <> 'unverified_estimated'),
        (SELECT coalesce(sum(a.amount_inr), 0) FROM public.bodyshop_auto_apply_event a
          WHERE a.apply_category = 'do' AND a.first_applied_at >= p_from
            AND coalesce(a.first_applied_provenance, '') <> 'unverified_estimated')
      ),
      'previously_applied', public._bodyshop_applied_auto_ops_bucket(
        (SELECT count(*) FROM public.bodyshop_auto_apply_event a
          WHERE a.apply_category = 'do' AND a.first_applied_at < p_from
            AND a.last_activity_at >= p_from),
        (SELECT coalesce(sum(a.amount_inr), 0) FROM public.bodyshop_auto_apply_event a
          WHERE a.apply_category = 'do' AND a.first_applied_at < p_from AND a.last_activity_at >= p_from)
      ),
      'revised', public._bodyshop_applied_auto_ops_bucket(
        (SELECT count(*) FROM public.bodyshop_auto_apply_event a
          WHERE a.apply_category = 'do' AND a.last_activity_at >= p_from
            AND a.first_applied_at < p_from AND a.previous_amount_inr IS NOT NULL),
        (SELECT coalesce(sum(abs(coalesce(a.amount_inr, 0) - coalesce(a.previous_amount_inr, 0))), 0)
         FROM public.bodyshop_auto_apply_event a
         WHERE a.apply_category = 'do' AND a.last_activity_at >= p_from
           AND a.previous_amount_inr IS NOT NULL)
      ),
      'historical_backlog', public._bodyshop_applied_auto_ops_bucket(
        (SELECT count(*) FROM public.bodyshop_auto_apply_event a
          WHERE a.apply_category = 'do' AND a.last_activity_at >= p_from
            AND NOT (a.repair_card_id = ANY (v_ingest_cards))),
        (SELECT coalesce(sum(a.amount_inr), 0) FROM public.bodyshop_auto_apply_event a
          WHERE a.apply_category = 'do' AND a.last_activity_at >= p_from
            AND NOT (a.repair_card_id = ANY (v_ingest_cards)))
      ),
      'duplicate', public._bodyshop_applied_auto_ops_bucket(
        (SELECT count(*) FROM public.insurance_recon_claim_status cs
          WHERE 'DUPLICATE_FINANCIAL_EVIDENCE' = ANY (coalesce(cs.exception_codes, '{}'))
            AND cs.match_key IN (
              SELECT DISTINCT e.match_key FROM public.insurance_recon_events e
              WHERE e.ingested_at >= p_from AND nullif(btrim(e.match_key), '') IS NOT NULL)),
        0
      ),
      'unmatched', public._bodyshop_applied_auto_ops_bucket(
        (SELECT count(*) FROM public.insurance_recon_events e
          WHERE e.ingested_at >= p_from AND e.effective_status = 'active'
            AND public.insurance_recon_event_is_operational(e.source_event_id)
            AND nullif(btrim(e.match_key), '') IS NULL
            AND lower(e.event_type) IN ('insurance_do', 'mailbox_evidence')),
        0
      ),
      'blocked', public._bodyshop_applied_auto_ops_bucket(
        (SELECT count(*) FROM public.insurance_recon_claim_status cs
          WHERE cs.match_key IN (
              SELECT DISTINCT e.match_key FROM public.insurance_recon_events e
              WHERE e.ingested_at >= p_from AND nullif(btrim(e.match_key), '') IS NOT NULL)
            AND (cs.action_code IN ('DO_AMOUNT_MISMATCH', 'DO_CAPTURE_MISSING')
              OR (cs.repair_card_id IS NOT NULL AND cs.match_confidence < 80
                AND coalesce(public._insurance_recon_effective_mail_do(cs.match_key), 0) > 0))),
        (SELECT coalesce(sum(public._insurance_recon_effective_mail_do(cs.match_key)), 0)
         FROM public.insurance_recon_claim_status cs
         WHERE cs.match_key IN (
           SELECT DISTINCT e.match_key FROM public.insurance_recon_events e
           WHERE e.ingested_at >= p_from AND nullif(btrim(e.match_key), '') IS NOT NULL)
           AND cs.action_code IN ('DO_AMOUNT_MISMATCH', 'DO_CAPTURE_MISSING'))
      ),
      'eligible_unapplied', public._bodyshop_applied_auto_ops_bucket(
        (SELECT count(*) FROM public.insurance_recon_claim_status cs
          WHERE cs.action_code IN ('NO_CARD', 'POST_MISSING')
            AND cs.match_key IN (
              SELECT DISTINCT e.match_key FROM public.insurance_recon_events e
              WHERE e.ingested_at >= p_from AND nullif(btrim(e.match_key), '') IS NOT NULL)
            AND (coalesce(public._insurance_recon_effective_mail_do(cs.match_key), 0) > 0
              OR public.sum_insurance_recon_effective_component(cs.match_key, 'MAIN') > 0.01)),
        (SELECT coalesce(sum(greatest(
          coalesce(public._insurance_recon_effective_mail_do(cs.match_key), 0),
          coalesce(public.sum_insurance_recon_effective_component(cs.match_key, 'MAIN'), 0))), 0)
         FROM public.insurance_recon_claim_status cs
         WHERE cs.action_code IN ('NO_CARD', 'POST_MISSING')
           AND cs.match_key IN (
             SELECT DISTINCT e.match_key FROM public.insurance_recon_events e
             WHERE e.ingested_at >= p_from AND nullif(btrim(e.match_key), '') IS NOT NULL))
      ),
      'financial_update', public._bodyshop_applied_auto_ops_bucket(
        (SELECT count(DISTINCT s.repair_card_id) FROM public.bodyshop_settlements s
          WHERE s.updated_at >= p_from AND s.updated_by = 'insurance-recon-auto@system' AND coalesce(s.do_amount, 0) > 0),
        (SELECT coalesce(sum(s.do_amount), 0) FROM public.bodyshop_settlements s
          WHERE s.updated_at >= p_from AND s.updated_by = 'insurance-recon-auto@system' AND coalesce(s.do_amount, 0) > 0)
      )
    );
  END IF;

  RETURN jsonb_build_object(
    'evidence_received', public._bodyshop_applied_auto_ops_bucket(
      (SELECT count(*) FROM public.insurance_recon_events e
        WHERE e.ingested_at >= p_from AND e.effective_status = 'active'
          AND public.insurance_recon_event_is_operational(e.source_event_id)
          AND lower(e.event_type) IN ('payment_advisory', 'mailbox_evidence')
          AND (e.evidence_type ILIKE '%payment%' OR e.evidence_type ILIKE '%advice%' OR e.evidence_type ILIKE '%settlement%')),
      (SELECT coalesce(sum(public.sum_insurance_recon_effective_component(e.match_key, 'MAIN')), 0)
       FROM (SELECT DISTINCT match_key FROM public.insurance_recon_events e
         WHERE e.ingested_at >= p_from AND e.effective_status = 'active'
           AND public.insurance_recon_event_is_operational(e.source_event_id)
           AND nullif(btrim(e.match_key), '') IS NOT NULL) e)
    ),
    'newly_applied', public._bodyshop_applied_auto_ops_bucket(
      (SELECT count(*) FROM public.bodyshop_auto_apply_event a
        WHERE a.apply_category = 'advice' AND a.first_applied_at >= p_from
          AND coalesce(a.first_applied_provenance, '') <> 'unverified_estimated'),
      (SELECT coalesce(sum(a.amount_inr), 0) FROM public.bodyshop_auto_apply_event a
        WHERE a.apply_category = 'advice' AND a.first_applied_at >= p_from
          AND coalesce(a.first_applied_provenance, '') <> 'unverified_estimated')
    ),
    'previously_applied', public._bodyshop_applied_auto_ops_bucket(
      (SELECT count(*) FROM public.bodyshop_auto_apply_event a
        WHERE a.apply_category = 'advice' AND a.first_applied_at < p_from AND a.last_activity_at >= p_from),
      (SELECT coalesce(sum(a.amount_inr), 0) FROM public.bodyshop_auto_apply_event a
        WHERE a.apply_category = 'advice' AND a.first_applied_at < p_from AND a.last_activity_at >= p_from)
    ),
    'revised', public._bodyshop_applied_auto_ops_bucket(
      (SELECT count(*) FROM public.bodyshop_auto_apply_event a
        WHERE a.apply_category = 'advice' AND a.last_activity_at >= p_from
          AND a.first_applied_at < p_from),
      (SELECT coalesce(sum(abs(coalesce(a.amount_inr, 0) - coalesce(a.previous_amount_inr, coalesce(a.amount_inr, 0)))), 0)
       FROM public.bodyshop_auto_apply_event a
       WHERE a.apply_category = 'advice' AND a.last_activity_at >= p_from AND a.first_applied_at < p_from)
    ),
    'historical_backlog', public._bodyshop_applied_auto_ops_bucket(
      (SELECT count(*) FROM public.bodyshop_auto_apply_event a
        WHERE a.apply_category = 'advice' AND a.last_activity_at >= p_from
          AND NOT (a.repair_card_id = ANY (v_ingest_cards))),
      (SELECT coalesce(sum(a.amount_inr), 0) FROM public.bodyshop_auto_apply_event a
        WHERE a.apply_category = 'advice' AND a.last_activity_at >= p_from
          AND NOT (a.repair_card_id = ANY (v_ingest_cards)))
    ),
    'duplicate', public._bodyshop_applied_auto_ops_bucket(
      (SELECT count(*) FROM public.insurance_recon_claim_status cs
        WHERE 'DUPLICATE_FINANCIAL_EVIDENCE' = ANY (coalesce(cs.exception_codes, '{}'))
          AND cs.match_key IN (
            SELECT DISTINCT e.match_key FROM public.insurance_recon_events e
            WHERE e.ingested_at >= p_from AND nullif(btrim(e.match_key), '') IS NOT NULL)),
      0
    ),
    'unmatched', public._bodyshop_applied_auto_ops_bucket(
      (SELECT count(*) FROM public.insurance_recon_events e
        WHERE e.ingested_at >= p_from AND e.effective_status = 'active'
          AND public.insurance_recon_event_is_operational(e.source_event_id)
          AND nullif(btrim(e.match_key), '') IS NULL
          AND lower(e.event_type) IN ('payment_advisory', 'mailbox_evidence')),
      0
    ),
    'blocked', public._bodyshop_applied_auto_ops_bucket(
      (SELECT count(*) FROM public.insurance_recon_claim_status cs
        WHERE cs.match_key IN (
            SELECT DISTINCT e.match_key FROM public.insurance_recon_events e
            WHERE e.ingested_at >= p_from AND nullif(btrim(e.match_key), '') IS NOT NULL)
          AND ('DUPLICATE_FINANCIAL_EVIDENCE' = ANY (coalesce(cs.exception_codes, '{}'))
            OR (cs.repair_card_id IS NOT NULL AND cs.match_confidence < 80
              AND public.bodyshop_recon_has_validated_payment_advice(cs.match_key)))),
      (SELECT coalesce(sum(public.sum_insurance_recon_effective_component(cs.match_key, 'MAIN')), 0)
       FROM public.insurance_recon_claim_status cs
       WHERE cs.match_key IN (
         SELECT DISTINCT e.match_key FROM public.insurance_recon_events e
         WHERE e.ingested_at >= p_from AND nullif(btrim(e.match_key), '') IS NOT NULL)
         AND 'DUPLICATE_FINANCIAL_EVIDENCE' = ANY (coalesce(cs.exception_codes, '{}')))
    ),
    'eligible_unapplied', public._bodyshop_applied_auto_ops_bucket(
      (SELECT count(*) FROM public.insurance_recon_claim_status cs
        WHERE cs.action_code = 'NO_CARD'
          AND cs.match_key IN (
            SELECT DISTINCT e.match_key FROM public.insurance_recon_events e
            WHERE e.ingested_at >= p_from AND nullif(btrim(e.match_key), '') IS NOT NULL)
          AND public.sum_insurance_recon_effective_component(cs.match_key, 'MAIN') > 0.01),
      (SELECT coalesce(sum(public.sum_insurance_recon_effective_component(cs.match_key, 'MAIN')), 0)
       FROM public.insurance_recon_claim_status cs
       WHERE cs.action_code = 'NO_CARD'
         AND cs.match_key IN (
           SELECT DISTINCT e.match_key FROM public.insurance_recon_events e
           WHERE e.ingested_at >= p_from AND nullif(btrim(e.match_key), '') IS NOT NULL))
    ),
    'financial_update', public._bodyshop_applied_auto_ops_bucket(
      (SELECT count(DISTINCT l.repair_card_id) FROM public.bodyshop_settlement_lines l
        WHERE l.party = 'insurance' AND l.component = 'MAIN' AND NOT l.is_reversed
          AND l.line_type = 'do_component' AND l.created_at >= p_from),
      (SELECT coalesce(sum(l.amount), 0) FROM public.bodyshop_settlement_lines l
        WHERE l.party = 'insurance' AND l.component = 'MAIN' AND NOT l.is_reversed
          AND l.line_type = 'do_component' AND l.created_at >= p_from)
    )
  );
END;
$$;

CREATE OR REPLACE FUNCTION public._bodyshop_applied_auto_ops_details(
  p_from timestamptz,
  p_limit integer DEFAULT 400
)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  WITH keys AS (
    SELECT DISTINCT nullif(btrim(e.match_key), '') AS match_key
    FROM public.insurance_recon_events e
    WHERE e.ingested_at >= p_from AND e.effective_status = 'active'
      AND public.insurance_recon_event_is_operational(e.source_event_id)
      AND nullif(btrim(e.match_key), '') IS NOT NULL
  ),
  rows AS (
    SELECT 'eligible_unapplied' AS bucket, 'advice' AS lane, cs.match_key,
      cs.repair_card_id, split_part(cs.match_key, '|', 2) AS claim_norm,
      split_part(cs.match_key, '|', 1) AS insurer,
      public.sum_insurance_recon_effective_component(cs.match_key, 'MAIN') AS amount_inr,
      cs.action_code AS status, cs.match_confidence AS confidence
    FROM public.insurance_recon_claim_status cs
    JOIN keys k ON k.match_key = cs.match_key
    WHERE cs.action_code IN ('NO_CARD', 'POST_MISSING', 'DO_CAPTURE_MISSING', 'DO_AMOUNT_MISMATCH')
       OR 'DUPLICATE_FINANCIAL_EVIDENCE' = ANY (coalesce(cs.exception_codes, '{}'))
    UNION ALL
    SELECT 'newly_applied', a.apply_category, null::text, a.repair_card_id, null, null,
      a.amount_inr, a.detail, null::smallint
    FROM public.bodyshop_auto_apply_event a
    WHERE a.first_applied_at >= p_from
      AND coalesce(a.first_applied_provenance, '') <> 'unverified_estimated'
    UNION ALL
    SELECT 'financial_update', 'advice', cs.match_key, l.repair_card_id,
      split_part(cs.match_key, '|', 2), split_part(cs.match_key, '|', 1),
      l.amount, 'ledger_main', null::smallint
    FROM public.bodyshop_settlement_lines l
    LEFT JOIN public.insurance_recon_claim_status cs ON cs.repair_card_id = l.repair_card_id
    WHERE l.party = 'insurance' AND l.component = 'MAIN' AND NOT l.is_reversed
      AND l.line_type = 'do_component' AND l.created_at >= p_from
  )
  SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.bucket, t.lane, t.match_key), '[]'::jsonb)
  FROM (SELECT * FROM rows LIMIT greatest(p_limit, 1)) t;
$$;

REVOKE ALL ON FUNCTION public._bodyshop_applied_auto_ops_lane(text, timestamptz) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public._bodyshop_applied_auto_ops_details(timestamptz, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._bodyshop_applied_auto_ops_lane(text, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public._bodyshop_applied_auto_ops_details(timestamptz, integer) TO service_role;