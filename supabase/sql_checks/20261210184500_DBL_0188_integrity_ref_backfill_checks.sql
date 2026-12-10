\set ON_ERROR_STOP on

SELECT public.insurance_recon_partial_authority_revision() = '20261210-dbl-0188' AS revision_ok;

SELECT match_key,
  public.insurance_recon_advised_net_inr_for_integrity(match_key) AS compare_net,
  coalesce(effective_main, 0) + coalesce(effective_gst, 0) AS eff_total,
  integrity_flags->>'gst_double_count_risk' AS gst_risk
FROM insurance_recon_claim_status
WHERE match_key IN (
  'ICICI Lombard|MOT18182634',
  'Royal Sundaram|PT01050332',
  'Bajaj General|OC271401187000002314',
  'Tata AIG|TP20044608'
);

SELECT count(*) AS stale_integrity_remaining
FROM insurance_recon_claim_status cs
WHERE integrity_flags->>'gst_double_count_risk' = 'true'
  AND public.insurance_recon_integrity_live_matches_cached(cs.match_key);

SELECT count(*) AS ok_main_empty_ref
FROM insurance_recon_claim_status cs
JOIN bodyshop_settlement_lines l
  ON l.repair_card_id = cs.repair_card_id
  AND l.party = 'insurance' AND l.component = 'MAIN' AND NOT l.is_reversed
WHERE cs.action_code = 'OK'
  AND coalesce(nullif(btrim(l.reference), ''), '') = '';