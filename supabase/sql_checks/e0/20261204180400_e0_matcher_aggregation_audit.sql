-- E0: Systematic matcher naive sum vs per-event breakdown (top discrepancies)
WITH operational AS (
  SELECT e.*
  FROM public.insurance_recon_events e
  WHERE public.insurance_recon_event_is_operational(e.source_event_id)
    AND e.match_key IS NOT NULL
),
adv AS (
  SELECT match_key,
         count(*)::int AS advisory_rows,
         coalesce(sum(net_inr), 0) AS sum_net,
         coalesce(sum(gst_inr), 0) AS sum_gst,
         coalesce(sum(tds_inr), 0) AS sum_tds
  FROM operational
  WHERE event_type = 'payment_advisory' AND COALESCE(excluded_from_post, false) = false
  GROUP BY match_key
)
SELECT cs.match_key,
       cs.suggested_main,
       cs.suggested_gst,
       cs.suggested_tds,
       a.advisory_rows,
       a.sum_net AS events_sum_net,
       a.sum_gst AS events_sum_gst,
       a.sum_tds AS events_sum_tds,
       (coalesce(cs.suggested_main, 0) - a.sum_net) AS main_delta,
       cs.action_code,
       cs.exception_codes
FROM public.insurance_recon_claim_status cs
JOIN adv a ON a.match_key = cs.match_key
WHERE abs(coalesce(cs.suggested_main, 0) - a.sum_net) > 0.02
   OR abs(coalesce(cs.suggested_gst, 0) - a.sum_gst) > 0.02
ORDER BY abs(coalesce(cs.suggested_main, 0) - a.sum_net) DESC
LIMIT 30;