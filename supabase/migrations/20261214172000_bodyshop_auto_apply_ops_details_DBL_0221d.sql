-- DBL-0221d: Operations drill-down rows for all nine metrics + JC/VRN on detail lines.

CREATE OR REPLACE FUNCTION public._bodyshop_applied_auto_ops_details(
  p_from timestamptz,
  p_limit integer DEFAULT 800
)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  WITH ingest_keys AS (
    SELECT DISTINCT nullif(btrim(e.match_key), '') AS match_key
    FROM public.insurance_recon_events e
    WHERE e.ingested_at >= p_from
      AND e.effective_status = 'active'
      AND public.insurance_recon_event_is_operational(e.source_event_id)
      AND nullif(btrim(e.match_key), '') IS NOT NULL
  ),
  ingest_cards AS (
    SELECT coalesce(array_agg(DISTINCT cs.repair_card_id), '{}'::bigint[]) AS ids
    FROM public.insurance_recon_events e
    JOIN public.insurance_recon_claim_status cs ON cs.match_key = e.match_key
    WHERE e.ingested_at >= p_from
      AND e.effective_status = 'active'
      AND public.insurance_recon_event_is_operational(e.source_event_id)
      AND cs.repair_card_id IS NOT NULL
  ),
  rows AS (
    SELECT 'evidence_received'::text AS bucket,
      'do'::text AS lane,
      e.match_key,
      cs.repair_card_id,
      split_part(e.match_key, '|', 2) AS claim_norm,
      split_part(e.match_key, '|', 1) AS insurer,
      coalesce(e.do_amount_inr, 0) AS amount_inr,
      coalesce(e.event_type, '') || coalesce('/' || nullif(e.evidence_type, ''), '') AS status,
      cs.match_confidence AS confidence,
      rc.job_card_no,
      rc.reg_number
    FROM public.insurance_recon_events e
    LEFT JOIN public.insurance_recon_claim_status cs ON cs.match_key = e.match_key
    LEFT JOIN public.bodyshop_repair_cards rc ON rc.id = cs.repair_card_id
    WHERE e.ingested_at >= p_from
      AND e.effective_status = 'active'
      AND public.insurance_recon_event_is_operational(e.source_event_id)
      AND lower(e.event_type) IN ('insurance_do', 'mailbox_evidence')
      AND (
        coalesce(e.do_amount_inr, 0) > 0
        OR e.evidence_type ILIKE '%liability%'
        OR e.evidence_type ILIKE '%do%'
      )

    UNION ALL

    SELECT 'evidence_received',
      'advice',
      e.match_key,
      cs.repair_card_id,
      split_part(e.match_key, '|', 2),
      split_part(e.match_key, '|', 1),
      coalesce(public.sum_insurance_recon_effective_component(e.match_key, 'MAIN'), 0),
      coalesce(e.event_type, '') || coalesce('/' || nullif(e.evidence_type, ''), ''),
      cs.match_confidence,
      rc.job_card_no,
      rc.reg_number
    FROM public.insurance_recon_events e
    LEFT JOIN public.insurance_recon_claim_status cs ON cs.match_key = e.match_key
    LEFT JOIN public.bodyshop_repair_cards rc ON rc.id = cs.repair_card_id
    WHERE e.ingested_at >= p_from
      AND e.effective_status = 'active'
      AND public.insurance_recon_event_is_operational(e.source_event_id)
      AND lower(e.event_type) IN ('payment_advisory', 'mailbox_evidence')
      AND (
        e.evidence_type ILIKE '%payment%'
        OR e.evidence_type ILIKE '%advice%'
        OR e.evidence_type ILIKE '%settlement%'
      )

    UNION ALL

    SELECT 'newly_applied',
      a.apply_category::text,
      null::text,
      a.repair_card_id,
      null,
      null,
      a.amount_inr,
      coalesce(a.detail, a.first_applied_provenance),
      null::smallint,
      rc.job_card_no,
      rc.reg_number
    FROM public.bodyshop_auto_apply_event a
    LEFT JOIN public.bodyshop_repair_cards rc ON rc.id = a.repair_card_id
    WHERE a.first_applied_at >= p_from
      AND coalesce(a.first_applied_provenance, '') <> 'unverified_estimated'

    UNION ALL

    SELECT 'previously_applied',
      a.apply_category::text,
      null::text,
      a.repair_card_id,
      null,
      null,
      a.amount_inr,
      a.detail,
      null::smallint,
      rc.job_card_no,
      rc.reg_number
    FROM public.bodyshop_auto_apply_event a
    LEFT JOIN public.bodyshop_repair_cards rc ON rc.id = a.repair_card_id
    WHERE a.first_applied_at < p_from
      AND a.last_activity_at >= p_from

    UNION ALL

    SELECT 'revised',
      a.apply_category::text,
      null::text,
      a.repair_card_id,
      null,
      null,
      abs(coalesce(a.amount_inr, 0) - coalesce(a.previous_amount_inr, coalesce(a.amount_inr, 0))),
      coalesce(a.detail, 'amount_revised'),
      null::smallint,
      rc.job_card_no,
      rc.reg_number
    FROM public.bodyshop_auto_apply_event a
    LEFT JOIN public.bodyshop_repair_cards rc ON rc.id = a.repair_card_id
    WHERE a.last_activity_at >= p_from
      AND a.first_applied_at < p_from
      AND (
        a.previous_amount_inr IS NOT NULL
        OR a.apply_category = 'advice'
      )

    UNION ALL

    SELECT 'historical_backlog',
      a.apply_category::text,
      null::text,
      a.repair_card_id,
      null,
      null,
      a.amount_inr,
      a.detail,
      null::smallint,
      rc.job_card_no,
      rc.reg_number
    FROM public.bodyshop_auto_apply_event a
    CROSS JOIN ingest_cards ic
    LEFT JOIN public.bodyshop_repair_cards rc ON rc.id = a.repair_card_id
    WHERE a.last_activity_at >= p_from
      AND NOT (a.repair_card_id = ANY (ic.ids))

    UNION ALL

    SELECT 'duplicate',
      CASE
        WHEN coalesce(public._insurance_recon_effective_mail_do(cs.match_key), 0) > 0 THEN 'do'
        ELSE 'advice'
      END,
      cs.match_key,
      cs.repair_card_id,
      split_part(cs.match_key, '|', 2),
      split_part(cs.match_key, '|', 1),
      0,
      'DUPLICATE_FINANCIAL_EVIDENCE',
      cs.match_confidence,
      rc.job_card_no,
      rc.reg_number
    FROM public.insurance_recon_claim_status cs
    JOIN ingest_keys k ON k.match_key = cs.match_key
    LEFT JOIN public.bodyshop_repair_cards rc ON rc.id = cs.repair_card_id
    WHERE 'DUPLICATE_FINANCIAL_EVIDENCE' = ANY (coalesce(cs.exception_codes, '{}'))

    UNION ALL

    SELECT 'unmatched',
      CASE
        WHEN lower(e.event_type) IN ('insurance_do', 'mailbox_evidence')
          AND (
            coalesce(e.do_amount_inr, 0) > 0
            OR e.evidence_type ILIKE '%liability%'
            OR e.evidence_type ILIKE '%do%'
          ) THEN 'do'
        ELSE 'advice'
      END,
      e.match_key,
      null::bigint,
      null,
      null,
      coalesce(e.do_amount_inr, 0),
      coalesce(e.event_type, '') || '/null_match_key',
      null::smallint,
      null::text,
      null::text
    FROM public.insurance_recon_events e
    WHERE e.ingested_at >= p_from
      AND e.effective_status = 'active'
      AND public.insurance_recon_event_is_operational(e.source_event_id)
      AND nullif(btrim(e.match_key), '') IS NULL
      AND lower(e.event_type) IN ('insurance_do', 'mailbox_evidence', 'payment_advisory')

    UNION ALL

    SELECT 'blocked',
      'do',
      cs.match_key,
      cs.repair_card_id,
      split_part(cs.match_key, '|', 2),
      split_part(cs.match_key, '|', 1),
      coalesce(public._insurance_recon_effective_mail_do(cs.match_key), 0),
      cs.action_code,
      cs.match_confidence,
      rc.job_card_no,
      rc.reg_number
    FROM public.insurance_recon_claim_status cs
    JOIN ingest_keys k ON k.match_key = cs.match_key
    LEFT JOIN public.bodyshop_repair_cards rc ON rc.id = cs.repair_card_id
    WHERE cs.action_code IN ('DO_AMOUNT_MISMATCH', 'DO_CAPTURE_MISSING')
       OR (
         cs.repair_card_id IS NOT NULL
         AND cs.match_confidence < 80
         AND coalesce(public._insurance_recon_effective_mail_do(cs.match_key), 0) > 0
       )

    UNION ALL

    SELECT 'blocked',
      'advice',
      cs.match_key,
      cs.repair_card_id,
      split_part(cs.match_key, '|', 2),
      split_part(cs.match_key, '|', 1),
      coalesce(public.sum_insurance_recon_effective_component(cs.match_key, 'MAIN'), 0),
      CASE
        WHEN 'DUPLICATE_FINANCIAL_EVIDENCE' = ANY (coalesce(cs.exception_codes, '{}')) THEN 'DUPLICATE_FINANCIAL_EVIDENCE'
        ELSE 'low_confidence_advice'
      END,
      cs.match_confidence,
      rc.job_card_no,
      rc.reg_number
    FROM public.insurance_recon_claim_status cs
    JOIN ingest_keys k ON k.match_key = cs.match_key
    LEFT JOIN public.bodyshop_repair_cards rc ON rc.id = cs.repair_card_id
    WHERE 'DUPLICATE_FINANCIAL_EVIDENCE' = ANY (coalesce(cs.exception_codes, '{}'))
       OR (
         cs.repair_card_id IS NOT NULL
         AND cs.match_confidence < 80
         AND public.bodyshop_recon_has_validated_payment_advice(cs.match_key)
       )

    UNION ALL

    SELECT 'eligible_unapplied',
      CASE
        WHEN coalesce(public._insurance_recon_effective_mail_do(cs.match_key), 0) > 0.01 THEN 'do'
        ELSE 'advice'
      END,
      cs.match_key,
      cs.repair_card_id,
      split_part(cs.match_key, '|', 2),
      split_part(cs.match_key, '|', 1),
      greatest(
        coalesce(public._insurance_recon_effective_mail_do(cs.match_key), 0),
        coalesce(public.sum_insurance_recon_effective_component(cs.match_key, 'MAIN'), 0)
      ),
      cs.action_code,
      cs.match_confidence,
      rc.job_card_no,
      rc.reg_number
    FROM public.insurance_recon_claim_status cs
    JOIN ingest_keys k ON k.match_key = cs.match_key
    LEFT JOIN public.bodyshop_repair_cards rc ON rc.id = cs.repair_card_id
    WHERE (
        cs.action_code IN ('NO_CARD', 'POST_MISSING', 'DO_CAPTURE_MISSING', 'DO_AMOUNT_MISMATCH')
        OR 'DUPLICATE_FINANCIAL_EVIDENCE' = ANY (coalesce(cs.exception_codes, '{}'))
      )
      AND (
        coalesce(public._insurance_recon_effective_mail_do(cs.match_key), 0) > 0
        OR public.sum_insurance_recon_effective_component(cs.match_key, 'MAIN') > 0.01
      )

    UNION ALL

    SELECT 'financial_update',
      'do',
      null::text,
      s.repair_card_id,
      null,
      null,
      coalesce(s.do_amount, 0),
      'settlement_do',
      null::smallint,
      rc.job_card_no,
      rc.reg_number
    FROM public.bodyshop_settlements s
    LEFT JOIN public.bodyshop_repair_cards rc ON rc.id = s.repair_card_id
    WHERE s.updated_at >= p_from
      AND s.updated_by = 'insurance-recon-auto@system'
      AND coalesce(s.do_amount, 0) > 0

    UNION ALL

    SELECT 'financial_update',
      'advice',
      cs.match_key,
      l.repair_card_id,
      split_part(cs.match_key, '|', 2),
      split_part(cs.match_key, '|', 1),
      l.amount,
      'ledger_main',
      null::smallint,
      rc.job_card_no,
      rc.reg_number
    FROM public.bodyshop_settlement_lines l
    LEFT JOIN public.insurance_recon_claim_status cs ON cs.repair_card_id = l.repair_card_id
    LEFT JOIN public.bodyshop_repair_cards rc ON rc.id = l.repair_card_id
    WHERE l.party = 'insurance'
      AND l.component = 'MAIN'
      AND NOT l.is_reversed
      AND l.line_type = 'do_component'
      AND l.created_at >= p_from
  )
  SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.bucket, t.lane, t.match_key, t.repair_card_id), '[]'::jsonb)
  FROM (SELECT * FROM rows LIMIT greatest(p_limit, 1)) t;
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
    'details', public._bodyshop_applied_auto_ops_details(v_from, 800)
  ) INTO v_result;

  RETURN v_result;
END;
$$;