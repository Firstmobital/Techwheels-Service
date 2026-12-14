-- DBL-0221e: Operations drill-down — mailbox identity on null match_key rows (insurer, claim, VRN, email ref).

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
      coalesce(
        nullif(split_part(e.match_key, '|', 2), ''),
        nullif(btrim(e.claim_norm), ''),
        nullif(btrim(e.claim_raw), '')
      ) AS claim_norm,
      coalesce(nullif(split_part(e.match_key, '|', 1), ''), nullif(btrim(e.insurer), '')) AS insurer,
      coalesce(e.do_amount_inr, 0) AS amount_inr,
      coalesce(e.event_type, '') || coalesce('/' || nullif(e.evidence_type, ''), '') AS status,
      cs.match_confidence AS confidence,
      rc.job_card_no,
      coalesce(nullif(btrim(rc.reg_number), ''), nullif(btrim(e.vehicle), '')) AS reg_number,
      e.source_event_id,
      left(nullif(btrim(e.email_subject), ''), 160) AS email_subject,
      e.gmail_references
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
      coalesce(
        nullif(split_part(e.match_key, '|', 2), ''),
        nullif(btrim(e.claim_norm), ''),
        nullif(btrim(e.claim_raw), '')
      ),
      coalesce(nullif(split_part(e.match_key, '|', 1), ''), nullif(btrim(e.insurer), '')),
      coalesce(
        public.sum_insurance_recon_effective_component(e.match_key, 'MAIN'),
        e.net_advised_inr,
        e.net_inr,
        e.gross_inr,
        0
      ),
      coalesce(e.event_type, '') || coalesce('/' || nullif(e.evidence_type, ''), ''),
      cs.match_confidence,
      rc.job_card_no,
      coalesce(nullif(btrim(rc.reg_number), ''), nullif(btrim(e.vehicle), '')),
      e.source_event_id,
      left(nullif(btrim(e.email_subject), ''), 160),
      e.gmail_references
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
      rc.reg_number,
      null::text,
      null::text,
      null::text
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
      rc.reg_number,
      null::text,
      null::text,
      null::text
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
      rc.reg_number,
      null::text,
      null::text,
      null::text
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
      rc.reg_number,
      null::text,
      null::text,
      null::text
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
      rc.reg_number,
      ev.source_event_id,
      left(nullif(btrim(ev.email_subject), ''), 160),
      ev.gmail_references
    FROM public.insurance_recon_claim_status cs
    JOIN ingest_keys k ON k.match_key = cs.match_key
    LEFT JOIN public.bodyshop_repair_cards rc ON rc.id = cs.repair_card_id
    LEFT JOIN LATERAL (
      SELECT e2.source_event_id, e2.email_subject, e2.gmail_references
      FROM public.insurance_recon_events e2
      WHERE e2.match_key = cs.match_key
        AND e2.ingested_at >= p_from
        AND e2.effective_status = 'active'
      ORDER BY e2.ingested_at DESC
      LIMIT 1
    ) ev ON true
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
      CASE
        WHEN nullif(btrim(e.insurer), '') IS NOT NULL
          AND nullif(btrim(coalesce(e.claim_norm, e.claim_raw)), '') IS NOT NULL
          THEN btrim(e.insurer) || '|' || btrim(coalesce(e.claim_norm, e.claim_raw))
        WHEN nullif(btrim(e.insurer), '') IS NOT NULL THEN btrim(e.insurer)
        WHEN nullif(btrim(coalesce(e.claim_norm, e.claim_raw)), '') IS NOT NULL
          THEN btrim(coalesce(e.claim_norm, e.claim_raw))
        ELSE null::text
      END,
      null::bigint,
      coalesce(nullif(btrim(e.claim_norm), ''), nullif(btrim(e.claim_raw), '')),
      nullif(btrim(e.insurer), ''),
      CASE
        WHEN lower(e.event_type) IN ('insurance_do', 'mailbox_evidence')
          AND (
            coalesce(e.do_amount_inr, 0) > 0
            OR e.evidence_type ILIKE '%liability%'
            OR e.evidence_type ILIKE '%do%'
          ) THEN coalesce(e.do_amount_inr, e.liability_amount_inr, 0)
        ELSE coalesce(e.net_advised_inr, e.net_inr, e.gross_inr, e.gross_advised_inr, 0)
      END,
      coalesce(e.event_type, '') || '/' || coalesce(nullif(btrim(e.evidence_type), ''), 'unspecified') || '/null_match_key',
      null::smallint,
      null::text,
      nullif(btrim(e.vehicle), ''),
      e.source_event_id,
      left(nullif(btrim(e.email_subject), ''), 160),
      e.gmail_references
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
      rc.reg_number,
      ev.source_event_id,
      left(nullif(btrim(ev.email_subject), ''), 160),
      ev.gmail_references
    FROM public.insurance_recon_claim_status cs
    JOIN ingest_keys k ON k.match_key = cs.match_key
    LEFT JOIN public.bodyshop_repair_cards rc ON rc.id = cs.repair_card_id
    LEFT JOIN LATERAL (
      SELECT e2.source_event_id, e2.email_subject, e2.gmail_references
      FROM public.insurance_recon_events e2
      WHERE e2.match_key = cs.match_key AND e2.ingested_at >= p_from AND e2.effective_status = 'active'
      ORDER BY e2.ingested_at DESC LIMIT 1
    ) ev ON true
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
      rc.reg_number,
      ev.source_event_id,
      left(nullif(btrim(ev.email_subject), ''), 160),
      ev.gmail_references
    FROM public.insurance_recon_claim_status cs
    JOIN ingest_keys k ON k.match_key = cs.match_key
    LEFT JOIN public.bodyshop_repair_cards rc ON rc.id = cs.repair_card_id
    LEFT JOIN LATERAL (
      SELECT e2.source_event_id, e2.email_subject, e2.gmail_references
      FROM public.insurance_recon_events e2
      WHERE e2.match_key = cs.match_key AND e2.ingested_at >= p_from AND e2.effective_status = 'active'
      ORDER BY e2.ingested_at DESC LIMIT 1
    ) ev ON true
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
      rc.reg_number,
      ev.source_event_id,
      left(nullif(btrim(ev.email_subject), ''), 160),
      ev.gmail_references
    FROM public.insurance_recon_claim_status cs
    JOIN ingest_keys k ON k.match_key = cs.match_key
    LEFT JOIN public.bodyshop_repair_cards rc ON rc.id = cs.repair_card_id
    LEFT JOIN LATERAL (
      SELECT e2.source_event_id, e2.email_subject, e2.gmail_references
      FROM public.insurance_recon_events e2
      WHERE e2.match_key = cs.match_key AND e2.ingested_at >= p_from AND e2.effective_status = 'active'
      ORDER BY e2.ingested_at DESC LIMIT 1
    ) ev ON true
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
      rc.reg_number,
      null::text,
      null::text,
      null::text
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
      rc.reg_number,
      null::text,
      null::text,
      null::text
    FROM public.bodyshop_settlement_lines l
    LEFT JOIN public.insurance_recon_claim_status cs ON cs.repair_card_id = l.repair_card_id
    LEFT JOIN public.bodyshop_repair_cards rc ON rc.id = l.repair_card_id
    WHERE l.party = 'insurance'
      AND l.component = 'MAIN'
      AND NOT l.is_reversed
      AND l.line_type = 'do_component'
      AND l.created_at >= p_from
  )
  SELECT coalesce(
    jsonb_agg(to_jsonb(t) ORDER BY t.bucket, t.lane, t.match_key, t.source_event_id, t.repair_card_id),
    '[]'::jsonb
  )
  FROM (SELECT * FROM rows LIMIT greatest(p_limit, 1)) t;
$$;