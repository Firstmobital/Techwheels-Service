\set ON_ERROR_STOP on
\timing off

\echo '=== DBL-0195 functions present ==='
SELECT proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' AND proname IN (
  'bodyshop_recon_match_key_advice_richness',
  'bodyshop_recon_pick_sync_claim_row_for_card',
  'insurance_recon_card_tracker_claim_orphan_for_mail'
)
ORDER BY 1;

\echo '=== Magma 1337 regression ==='
SELECT (
  SELECT match_key FROM public.bodyshop_recon_pick_sync_claim_row_for_card(1337)
) = 'Magma General Insurance|C1274114104574' AS pick_ok;
SELECT (public.sync_bodyshop_insurance_recon_for_card(1337, true, false)->>'ledger_aligned')::boolean AS ledger_aligned,
       public.sync_bodyshop_insurance_recon_for_card(1337, true, false)->>'match_key' AS sync_key,
       public.sync_bodyshop_insurance_recon_for_card(1337, true, false)->'targets' AS targets;

\echo '=== Card 1617 New India net payment ==='
SELECT match_key, match_confidence, effective_main, effective_gst, effective_tds, mail_do_inr,
       cs.integrity_flags->>'validated_net_payment_authority' AS net_auth
FROM insurance_recon_claim_status cs WHERE repair_card_id = 1617;
SELECT claim_intimation_no FROM bodyshop_repair_cards WHERE id = 1617;
SELECT public.bodyshop_recon_scoped_advice_target('New India|33170131260390000111', 'MAIN') AS scoped_main;
SELECT public.sync_bodyshop_insurance_recon_for_card(1617, true, false)::text;

\echo '=== Alias rows same card - component spread (multi-key same claim_norm) ==='
WITH multi AS (
  SELECT repair_card_id, normalize_insurance_claim_no(split_part(match_key, '|', 2)) AS claim_norm,
         count(*) AS key_count
  FROM insurance_recon_claim_status
  WHERE repair_card_id IS NOT NULL
  GROUP BY 1, 2
  HAVING count(*) > 1
)
SELECT m.repair_card_id, m.claim_norm, m.key_count,
       string_agg(cs.match_key, ' | ' ORDER BY public.bodyshop_recon_match_key_advice_richness(cs.match_key) DESC) AS keys_by_richness,
       max(public.bodyshop_recon_scoped_advice_target(cs.match_key, 'MAIN')) AS max_main_tgt,
       max(public.bodyshop_recon_scoped_advice_target(cs.match_key, 'GST')) AS max_gst_tgt,
       max(public.bodyshop_recon_scoped_advice_target(cs.match_key, 'TDS')) AS max_tds_tgt,
       (SELECT match_key FROM public.bodyshop_recon_pick_sync_claim_row_for_card(m.repair_card_id)) AS pick_key
FROM multi m
JOIN insurance_recon_claim_status cs ON cs.repair_card_id = m.repair_card_id
  AND normalize_insurance_claim_no(split_part(cs.match_key, '|', 2)) = m.claim_norm
GROUP BY m.repair_card_id, m.claim_norm, m.key_count
ORDER BY m.key_count DESC, m.repair_card_id
LIMIT 40;

\echo '=== Pick vs union scoped targets mismatch (potential discarded components) ==='
WITH multi AS (
  SELECT repair_card_id FROM insurance_recon_claim_status
  WHERE repair_card_id IS NOT NULL
  GROUP BY repair_card_id
  HAVING count(*) > 1
    AND count(DISTINCT normalize_insurance_claim_no(split_part(match_key, '|', 2))) = 1
)
SELECT r.repair_card_id,
       pick.match_key AS pick_key,
       public.bodyshop_recon_scoped_advice_target(pick.match_key, 'MAIN') AS pick_main,
       public.bodyshop_recon_scoped_advice_target(pick.match_key, 'GST') AS pick_gst,
       public.bodyshop_recon_scoped_advice_target(pick.match_key, 'TDS') AS pick_tds,
       (
         SELECT max(public.bodyshop_recon_scoped_advice_target(cs.match_key, 'MAIN'))
         FROM insurance_recon_claim_status cs WHERE cs.repair_card_id = r.repair_card_id
       ) AS card_max_main,
       (
         SELECT max(public.bodyshop_recon_scoped_advice_target(cs.match_key, 'GST'))
         FROM insurance_recon_claim_status cs WHERE cs.repair_card_id = r.repair_card_id
       ) AS card_max_gst,
       (
         SELECT max(public.bodyshop_recon_scoped_advice_target(cs.match_key, 'TDS'))
         FROM insurance_recon_claim_status cs WHERE cs.repair_card_id = r.repair_card_id
       ) AS card_max_tds
FROM multi r
CROSS JOIN LATERAL public.bodyshop_recon_pick_sync_claim_row_for_card(r.repair_card_id) pick
WHERE coalesce(public.bodyshop_recon_scoped_advice_target(pick.match_key, 'MAIN'), 0)
   <> coalesce((
     SELECT max(public.bodyshop_recon_scoped_advice_target(cs.match_key, 'MAIN'))
     FROM insurance_recon_claim_status cs WHERE cs.repair_card_id = r.repair_card_id
   ), 0)
   OR coalesce(public.bodyshop_recon_scoped_advice_target(pick.match_key, 'GST'), 0)
   <> coalesce((
     SELECT max(public.bodyshop_recon_scoped_advice_target(cs.match_key, 'GST'))
     FROM insurance_recon_claim_status cs WHERE cs.repair_card_id = r.repair_card_id
   ), 0)
LIMIT 25;

\echo '=== 71-card cohort dry sync summary (repair_card_id list from 0193 csv path) ==='
\echo '(run via separate query file if needed)'

\echo '=== Validated advice, null scoped MAIN (92-key follow-up) ==='
SELECT count(*) AS validated_null_main
FROM insurance_recon_claim_status cs
WHERE public.bodyshop_recon_has_validated_payment_advice(cs.match_key)
  AND coalesce(public.bodyshop_recon_scoped_advice_target(cs.match_key, 'MAIN'), 0) <= 0.01;

SELECT count(*) AS validated_null_main_has_gst_or_tds
FROM insurance_recon_claim_status cs
WHERE public.bodyshop_recon_has_validated_payment_advice(cs.match_key)
  AND coalesce(public.bodyshop_recon_scoped_advice_target(cs.match_key, 'MAIN'), 0) <= 0.01
  AND (
    coalesce(public.bodyshop_recon_scoped_advice_target(cs.match_key, 'GST'), 0) > 0.01
    OR coalesce(public.bodyshop_recon_scoped_advice_target(cs.match_key, 'TDS'), 0) > 0.01
  );

\echo '=== DBL-0192 cohort confidence-70 remainder ==='
SELECT count(*) FILTER (WHERE cs.match_confidence < 90) AS conf_lt_90,
       count(*) FILTER (WHERE cs.match_confidence >= 90) AS conf_ge_90
FROM insurance_recon_claim_status cs
WHERE cs.repair_card_id IS NOT NULL;