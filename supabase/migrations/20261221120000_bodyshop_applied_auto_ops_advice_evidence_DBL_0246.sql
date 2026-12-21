-- DBL-0246: Applied Auto Ops — advice evidence_received amount must use advice-filtered ingest keys
-- (count already filtered; amount incorrectly summed MAIN for all operational ingest keys in window).
-- ROLLBACK: restore advice evidence_received amount subquery from 20261221110000_bodyshop_insurance_recon_mail_do_authority_DBL_0245.sql

CREATE OR REPLACE FUNCTION public._bodyshop_applied_auto_ops_lane(p_lane text, p_from timestamp with time zone) RETURNS jsonb
    LANGUAGE plpgsql STABLE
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
            AND public.bodyshop_recon_ops_identity_blocked(
              cs.repair_card_id, cs.match_key, cs.match_confidence, cs.exception_codes
            )),
        (SELECT coalesce(sum(public._insurance_recon_effective_mail_do(cs.match_key)), 0)
         FROM public.insurance_recon_claim_status cs
         WHERE cs.match_key IN (
           SELECT DISTINCT e.match_key FROM public.insurance_recon_events e
           WHERE e.ingested_at >= p_from AND nullif(btrim(e.match_key), '') IS NOT NULL)
           AND public.bodyshop_recon_ops_identity_blocked(
             cs.repair_card_id, cs.match_key, cs.match_confidence, cs.exception_codes
           ))
      ),
      'eligible_unapplied', public._bodyshop_applied_auto_ops_bucket(
        (SELECT count(*) FROM public.insurance_recon_claim_status cs
          WHERE cs.match_key IN (
              SELECT DISTINCT e.match_key FROM public.insurance_recon_events e
              WHERE e.ingested_at >= p_from AND nullif(btrim(e.match_key), '') IS NOT NULL)
            AND (
              public.bodyshop_recon_ops_do_awaiting_reconcile(
                cs.repair_card_id, cs.match_key, cs.match_confidence, cs.exception_codes
              )
              OR (
                cs.repair_card_id IS NOT NULL
                AND cs.action_code = 'POST_MISSING'
                AND public.bodyshop_recon_auto_sync_identity_eligible(
                  cs.repair_card_id, cs.match_key, cs.match_confidence, cs.exception_codes
                )
                AND public.sum_insurance_recon_effective_component(cs.match_key, 'MAIN') > 0.01
              )
            )),
        (SELECT coalesce(sum(greatest(
          coalesce(public._insurance_recon_effective_mail_do(cs.match_key), 0),
          coalesce(public.sum_insurance_recon_effective_component(cs.match_key, 'MAIN'), 0))), 0)
         FROM public.insurance_recon_claim_status cs
         WHERE cs.match_key IN (
           SELECT DISTINCT e.match_key FROM public.insurance_recon_events e
           WHERE e.ingested_at >= p_from AND nullif(btrim(e.match_key), '') IS NOT NULL)
           AND (
             public.bodyshop_recon_ops_do_awaiting_reconcile(
               cs.repair_card_id, cs.match_key, cs.match_confidence, cs.exception_codes
             )
             OR (
               cs.repair_card_id IS NOT NULL AND cs.action_code = 'POST_MISSING'
               AND public.bodyshop_recon_auto_sync_identity_eligible(
                 cs.repair_card_id, cs.match_key, cs.match_confidence, cs.exception_codes
               )
               AND public.sum_insurance_recon_effective_component(cs.match_key, 'MAIN') > 0.01
             )
           ))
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
      (SELECT coalesce(sum(public.sum_insurance_recon_effective_component(k.match_key, 'MAIN')), 0)
       FROM (
         SELECT DISTINCT nullif(btrim(e.match_key), '') AS match_key
         FROM public.insurance_recon_events e
         WHERE e.ingested_at >= p_from AND e.effective_status = 'active'
           AND public.insurance_recon_event_is_operational(e.source_event_id)
           AND nullif(btrim(e.match_key), '') IS NOT NULL
           AND lower(e.event_type) IN ('payment_advisory', 'mailbox_evidence')
           AND (
             e.evidence_type ILIKE '%payment%'
             OR e.evidence_type ILIKE '%advice%'
             OR e.evidence_type ILIKE '%settlement%'
           )
       ) k)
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