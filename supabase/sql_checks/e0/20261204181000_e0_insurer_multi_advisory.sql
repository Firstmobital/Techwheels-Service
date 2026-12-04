-- Claims with multiple payment_advisory rows (supersession / double-count risk)
WITH operational AS (
  SELECT * FROM public.insurance_recon_events e
  WHERE public.insurance_recon_event_is_operational(e.source_event_id)
    AND event_type = 'payment_advisory'
    AND COALESCE(excluded_from_post, false) = false
    AND match_key IS NOT NULL
),
grp AS (
  SELECT match_key, split_part(match_key, '|', 1) AS insurer,
         count(*)::int AS n,
         coalesce(sum(net_inr), 0) AS sum_net,
         coalesce(sum(gst_inr), 0) AS sum_gst
  FROM operational
  GROUP BY match_key
  HAVING count(*) > 1
)
SELECT insurer, count(*)::int AS multi_event_claims, sum(n)::int AS total_extra_rows
FROM grp
GROUP BY insurer
ORDER BY multi_event_claims DESC;