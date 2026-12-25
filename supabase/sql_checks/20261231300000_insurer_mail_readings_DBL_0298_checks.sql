-- DBL-0298 checks. Read only.
-- 1. All true.
SELECT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.insurer_mail_readings'::regclass) AS rls_on,
  NOT has_table_privilege('anon', 'public.insurer_mail_readings', 'SELECT') AS anon_cannot_read,
  NOT has_table_privilege('authenticated', 'public.insurer_mail_readings', 'INSERT, UPDATE, DELETE') AS users_cannot_write;

-- 2. How much was read, and what is missing.
SELECT insurer, kind, count(*) AS found, count(*) FILTER (WHERE ok) AS complete,
  (SELECT array_agg(DISTINCT n) FROM public.insurer_mail_readings y, unnest(y.need) n WHERE y.insurer = x.insurer AND y.kind = x.kind) AS missing
FROM public.insurer_mail_readings x GROUP BY 1, 2 ORDER BY 1, 2;

-- 3. Payments compared with the Dot's rows for the same claim and UTR (Tata UTRs end in an extra X).
SELECT r.insurer, count(*) AS both, count(*) FILTER (WHERE abs(r.net - coalesce(e.net_inr, e.net_advised_inr)) <= 1) AS same_net,
  count(*) FILTER (WHERE coalesce(e.net_inr, e.net_advised_inr) IS NULL) AS dot_has_no_net, count(*) FILTER (WHERE abs(r.tds - e.tds_inr) <= 1) AS same_tds
FROM public.insurer_mail_readings r
JOIN public.insurance_recon_events e ON e.event_type = 'payment_advisory' AND e.claim_norm = r.claim
  AND rtrim(e.utr, 'X') = rtrim(r.utr, 'X')
WHERE r.kind = 'payment' GROUP BY 1 ORDER BY 1;
