-- DBL-0179 controlled batch audit: events 3494–3524 (read-only)

-- 1) Core event rows
SELECT id, event_type, source_event_id, match_key, effective_status,
       created_at,
       source_email_received_at,
       email_received_precision,
       excluded_from_post,
       left(coalesce(email_subject, ''), 100) AS subject,
       extracted_payment,
       (payload->>'gmail_message_id') AS payload_gmail_id
FROM public.insurance_recon_events
WHERE id BETWEEN 3494 AND 3524
ORDER BY id;

-- 2) Event type / suffix breakdown
SELECT event_type,
       count(*)::int AS n,
       count(*) FILTER (WHERE excluded_from_post IS TRUE)::int AS excluded_true
FROM public.insurance_recon_events
WHERE id BETWEEN 3494 AND 3524
GROUP BY 1
ORDER BY 1;

-- 3) source_event_id convention checks
SELECT
  count(*)::int AS total_rows,
  count(*) FILTER (WHERE source_event_id ~ '^[^:]+:[^:]+:.+$')::int AS three_part_ids,
  count(*) FILTER (WHERE split_part(source_event_id, ':', 1) = split_part(source_event_id, ':', 2))::int AS gmail_dup_colon2,
  count(*) FILTER (WHERE source_event_id LIKE '%:mailbox-1')::int AS mailbox_suffix,
  count(*) FILTER (WHERE source_event_id LIKE '%:claim-row-%')::int AS claim_row_suffix,
  count(*) FILTER (WHERE source_event_id LIKE '%:exception%')::int AS exception_suffix,
  count(*) FILTER (WHERE source_event_id LIKE '%:do-row%')::int AS do_suffix
FROM public.insurance_recon_events
WHERE id BETWEEN 3494 AND 3524;

-- 4) Duplicate source_event_id across ALL events (should be 0 new dup groups from batch)
SELECT source_event_id, count(*)::int AS n, array_agg(id ORDER BY id) AS event_ids
FROM public.insurance_recon_events
WHERE source_event_id IN (
  SELECT source_event_id FROM public.insurance_recon_events WHERE id BETWEEN 3494 AND 3524
)
GROUP BY 1
HAVING count(*) > 1;

-- 5) Gmail ids touched by batch — row counts per message
SELECT split_part(source_event_id, ':', 1) AS gmail_id,
       count(*)::int AS rows,
       array_agg(id ORDER BY id) AS event_ids,
       array_agg(DISTINCT event_type) AS types
FROM public.insurance_recon_events
WHERE id BETWEEN 3494 AND 3524
GROUP BY 1
ORDER BY gmail_id;

-- 6) Multi-claim: same gmail_id, multiple distinct match_keys
WITH batch AS (
  SELECT * FROM public.insurance_recon_events WHERE id BETWEEN 3494 AND 3524
)
SELECT split_part(source_event_id, ':', 1) AS gmail_id,
       count(DISTINCT match_key) FILTER (WHERE match_key IS NOT NULL) AS distinct_keys,
       array_agg(DISTINCT match_key) FILTER (WHERE match_key IS NOT NULL) AS match_keys
FROM batch
GROUP BY 1
HAVING count(DISTINCT match_key) FILTER (WHERE match_key IS NOT NULL) > 1;

-- 7) Affected match_keys — reconciliation state
WITH keys AS (
  SELECT DISTINCT match_key
  FROM public.insurance_recon_events
  WHERE id BETWEEN 3494 AND 3524 AND match_key IS NOT NULL
)
SELECT cs.match_key,
       cs.repair_card_id,
       cs.action_code,
       cs.exception_codes,
       cs.integrity_flags,
       public.bodyshop_recon_has_validated_payment_advice(cs.match_key) AS has_advice,
       public.sum_insurance_recon_effective_component(cs.match_key, 'MAIN') AS eff_main,
       public.sum_insurance_recon_effective_component(cs.match_key, 'TDS') AS eff_tds,
       public.sum_insurance_recon_effective_component(cs.match_key, 'GST') AS eff_gst,
       CASE WHEN cs.repair_card_id IS NOT NULL THEN
         public._bodyshop_insurance_recon_posted_component(cs.repair_card_id, 'MAIN')
       END AS posted_main,
       CASE WHEN cs.repair_card_id IS NOT NULL THEN
         public._bodyshop_insurance_recon_posted_component(cs.repair_card_id, 'TDS')
       END AS posted_tds,
       CASE WHEN cs.repair_card_id IS NOT NULL THEN
         public._bodyshop_insurance_recon_posted_component(cs.repair_card_id, 'GST')
       END AS posted_gst
FROM keys k
INNER JOIN public.insurance_recon_claim_status cs ON cs.match_key = k.match_key
ORDER BY cs.match_key;

-- 8) Dry-run sync gaps for linked cards (financial safety)
WITH cards AS (
  SELECT DISTINCT cs.repair_card_id AS id
  FROM public.insurance_recon_events e
  INNER JOIN public.insurance_recon_claim_status cs ON cs.match_key = e.match_key
  WHERE e.id BETWEEN 3494 AND 3524 AND cs.repair_card_id IS NOT NULL
)
SELECT c.id AS repair_card_id,
       (public.sync_bodyshop_insurance_recon_for_card(c.id, true, true)->>'gaps')::jsonb AS gaps
FROM cards c
ORDER BY c.id;

-- 9) Ledger postings after batch window (unintended new insurance lines)
SELECT pl.id, pl.repair_card_id, pl.component, pl.amount, pl.txn_date, pl.created_at, pl.reference
FROM public.bodyshop_settlement_lines pl
WHERE pl.party = 'insurance'
  AND pl.created_at >= (SELECT min(ingested_at) FROM public.insurance_recon_events WHERE id = 3494)
ORDER BY pl.created_at DESC
LIMIT 50;

-- 10) mailbox_evidence must be excluded_from_post
SELECT id, source_event_id, excluded_from_post
FROM public.insurance_recon_events
WHERE id BETWEEN 3494 AND 3524
  AND event_type = 'mailbox_evidence'
  AND excluded_from_post IS DISTINCT FROM TRUE;

-- 11) Verify readback helper for each batch event
SELECT e.id,
       (public.verify_insurance_recon_ingest_readback(e.id)->>'financial_unchanged')::boolean AS financial_unchanged,
       (public.verify_insurance_recon_ingest_readback(e.id)->>'duplicate_group_count')::int AS dup_groups
FROM public.insurance_recon_events e
WHERE e.id BETWEEN 3494 AND 3524
ORDER BY e.id;