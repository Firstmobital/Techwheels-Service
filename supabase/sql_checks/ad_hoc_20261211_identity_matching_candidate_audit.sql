\set ON_ERROR_STOP on
-- Ad-hoc audit for DBL-0192 identity matching (run before/after migration).

DROP TABLE IF EXISTS tmp_nocard;
CREATE TEMP TABLE tmp_nocard AS
SELECT DISTINCT cs.match_key, cs.action_code, cs.repair_card_id,
  cs.effective_main, cs.effective_gst, cs.effective_tds, cs.mail_do_inr,
  public.bodyshop_recon_has_validated_payment_advice(cs.match_key) AS has_validated_advice
FROM insurance_recon_claim_status cs
WHERE cs.repair_card_id IS NULL
  AND cs.action_code = 'NO_CARD'
  AND cs.last_event_at >= '2026-03-01T00:00:00+05:30';

DROP TABLE IF EXISTS tmp_meta;
CREATE TEMP TABLE tmp_meta AS
SELECT n.*,
  split_part(n.match_key, '|', 1) AS insurer_bucket,
  (SELECT e.claim_norm FROM insurance_recon_events e
   WHERE e.match_key = n.match_key AND nullif(btrim(e.claim_norm), '') IS NOT NULL LIMIT 1) AS claim_norm,
  (SELECT e.vehicle FROM insurance_recon_events e
   WHERE e.match_key = n.match_key AND nullif(btrim(e.vehicle), '') IS NOT NULL
     AND NOT public.insurance_recon_is_placeholder_vehicle_reg(e.vehicle) LIMIT 1) AS vehicle,
  (SELECT coalesce(e.payment_date, e.email_date_ist, (timezone('Asia/Kolkata', e.ingested_at))::date)
   FROM insurance_recon_events e
   WHERE e.match_key = n.match_key AND e.event_type IN ('payment_advisory', 'insurance_do') LIMIT 1) AS mail_date
FROM tmp_nocard n;

-- Population A: same claim on a repair card
ALTER TABLE tmp_meta ADD COLUMN card_by_claim integer;
UPDATE tmp_meta m SET card_by_claim = (
  SELECT c.id FROM bodyshop_repair_cards c
  WHERE public.normalize_insurance_claim_no(c.claim_intimation_no) = btrim(m.claim_norm)
  ORDER BY c.updated_at DESC NULLS LAST LIMIT 1
) WHERE m.claim_norm IS NOT NULL;

-- Population B: unique VRN/date ±45 (no insurer gate) — audit only
ALTER TABLE tmp_meta ADD COLUMN vrn_date_candidate_count integer;
UPDATE tmp_meta m SET vrn_date_candidate_count = (
  SELECT count(DISTINCT c.id)::integer
  FROM bodyshop_repair_cards c
  JOIN bodyshop_settlements s ON s.repair_card_id = c.id
  WHERE m.vehicle IS NOT NULL
    AND public._recon_reg_norm(c.reg_number) = public.insurance_recon_reg_norm_for_card_link(m.vehicle)
    AND m.mail_date IS NOT NULL AND s.invoice_date IS NOT NULL
    AND abs(s.invoice_date - m.mail_date) <= 45
    AND coalesce(c.overall_status, 'active') <> 'cancelled'
) WHERE m.vehicle IS NOT NULL;

-- Population C: mailbox invoice → settlement (independent invoice source)
ALTER TABLE tmp_meta ADD COLUMN mailbox_invoice text;
UPDATE tmp_meta m SET mailbox_invoice = (
  SELECT nullif(btrim(e.payload->'extracted_payment'->>'invoice'), '')
  FROM insurance_recon_events e
  WHERE e.event_type = 'mailbox_evidence' AND e.effective_status = 'active'
    AND m.vehicle IS NOT NULL
    AND public._recon_reg_norm(e.vehicle) = public.insurance_recon_reg_norm_for_card_link(m.vehicle)
    AND nullif(btrim(e.payload->'extracted_payment'->>'invoice'), '') IS NOT NULL
  ORDER BY e.email_date_ist DESC NULLS LAST LIMIT 1
);

ALTER TABLE tmp_meta ADD COLUMN mailbox_inv_card integer;
UPDATE tmp_meta m SET mailbox_inv_card = (
  SELECT s.repair_card_id FROM bodyshop_settlements s
  WHERE m.mailbox_invoice IS NOT NULL
    AND upper(btrim(s.invoice_number)) = upper(btrim(m.mailbox_invoice))
  ORDER BY s.updated_at DESC LIMIT 1
) WHERE m.mailbox_invoice IS NOT NULL;

\echo '=== Baseline counts ==='
SELECT count(*) AS nocard_keys FROM tmp_meta;
SELECT count(*) AS validated_606_overlap FROM tmp_meta WHERE has_validated_advice;
SELECT count(*) AS pop_same_claim FROM tmp_meta WHERE card_by_claim IS NOT NULL;
SELECT count(*) AS pop_vrn_date_unique FROM tmp_meta WHERE vrn_date_candidate_count = 1;
SELECT count(*) AS pop_vrn_date_ambiguous FROM tmp_meta WHERE vrn_date_candidate_count > 1;
SELECT count(*) AS pop_mailbox_inv FROM tmp_meta WHERE mailbox_invoice IS NOT NULL;
SELECT count(*) AS pop_mailbox_inv_card FROM tmp_meta WHERE mailbox_inv_card IS NOT NULL;

\echo '=== Deduplicated union (priority: same_claim > mailbox_vrn > vrn_unique) ==='
SELECT
  count(*) FILTER (WHERE card_by_claim IS NOT NULL) AS tier_same_claim,
  count(*) FILTER (WHERE card_by_claim IS NULL AND mailbox_inv_card IS NOT NULL) AS tier_mailbox_invoice_only,
  count(*) FILTER (WHERE card_by_claim IS NULL AND mailbox_inv_card IS NULL AND vrn_date_candidate_count = 1) AS tier_vrn_date_unique_only,
  count(*) FILTER (WHERE card_by_claim IS NULL AND vrn_date_candidate_count > 1) AS tier_vrn_ambiguous
FROM tmp_meta;

\echo '=== Same-claim eight (detail) ==='
SELECT match_key, claim_norm, vehicle, card_by_claim,
  (SELECT c.claim_intimation_no FROM bodyshop_repair_cards c WHERE c.id = tmp_meta.card_by_claim),
  (SELECT c.reg_number FROM bodyshop_repair_cards c WHERE c.id = tmp_meta.card_by_claim),
  has_validated_advice,
  effective_main, effective_gst, effective_tds
FROM tmp_meta
WHERE card_by_claim IS NOT NULL
ORDER BY match_key;

\echo '=== Financial overlap (validated advice, deduped actionable tiers) ==='
SELECT round(sum(coalesce(effective_main,0)),2) AS sum_eff_main,
  round(sum(coalesce(effective_gst,0)),2) AS sum_eff_gst,
  round(sum(coalesce(effective_tds,0)),2) AS sum_eff_tds,
  round(sum(coalesce(mail_do_inr,0)),2) AS sum_mail_do
FROM tmp_meta
WHERE has_validated_advice
  AND (card_by_claim IS NOT NULL OR mailbox_inv_card IS NOT NULL OR vrn_date_candidate_count = 1);