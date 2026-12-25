-- DBL-0298. Payment Inbox, Disbursements: a payment mail without a claim no. takes the claim from another mail with the same UTR.
-- Reported case: Bajaj payee advice, UTR 635514026708, 11,802. The claim is only in its PDF, which the mail reader did not read,
-- but Bajaj's payment report names the claim for that UTR. Mails flagged as an exception are not used.
-- Also reads the UTR from "settlement_reference" or the subject, for mails without a claim no. only.
-- Reads differently only; no data is changed.
-- Rollback: supabase/sql_checks/rollback/20261231300000_payment_inbox_claim_from_utr_rollback_DBL_0298.sql
BEGIN;
DO $mig$
DECLARE d text; o text;
BEGIN
  d := pg_get_functiondef('public._payment_inbox_disbursement_rows()'::regprocedure); o := d;
  d := replace(d, $a$ev.gmail_references, ev.source_event_id,
$a$, $b$ev.gmail_references, ev.source_event_id, ev.f ->> 'settlement_reference' AS settle_ref,
$b$);
  IF d = o THEN RAISE EXCEPTION 'anchor missing: x columns'; END IF; o := d;
  d := replace(d, $a$  ), x AS (
$a$, $b$  ), x0 AS (
$b$);
  IF d = o THEN RAISE EXCEPTION 'anchor missing: x'; END IF; o := d;
  d := replace(d, $a$  ), keyed AS (
$a$, $b$  ), x1 AS MATERIALIZED (
    -- DBL-0298: a mail without a claim no. The UTR may stand under another name or only in the subject.
    SELECT x0.*, nullif(btrim(x0.match_key), '') IS NULL AS no_claim,
           CASE WHEN x0.utr IS NULL AND nullif(btrim(x0.match_key), '') IS NULL
                THEN nullif(upper(regexp_replace(coalesce(CASE WHEN x0.settle_ref ~ '[0-9]{5}' THEN x0.settle_ref END,
                       (regexp_match(x0.email_subject, 'UTR *: *([A-Za-z0-9]{10,})'))[1], ''), '[^0-9A-Za-z]', '', 'g')), '')
                ELSE x0.utr END AS utr2
      FROM x0
  ), utr_open AS MATERIALIZED (  -- UTRs that no payment with a claim no. has
    SELECT DISTINCT a.utr2 FROM x1 a
     WHERE a.no_claim AND length(a.utr2) >= 10 AND a.net > 0
       AND NOT EXISTS (SELECT 1 FROM x1 b WHERE NOT b.no_claim AND b.utr2 = a.utr2 AND coalesce(b.net, b.gst, 0) > 0)
  ), utr_claim AS MATERIALIZED (
    -- DBL-0298: another mail names the claim for the same UTR. Used only when all such mails, and their rows for this UTR, name one claim.
    SELECT u.utr2, (array_agg(e.match_key ORDER BY e.id DESC))[1] AS match_key, (array_agg(e.claim_raw ORDER BY e.id DESC))[1] AS claim_raw,
           min(e.claim_norm) AS claim_norm, (array_agg(e.vehicle ORDER BY e.vehicle IS NULL, e.id DESC))[1] AS vehicle
      FROM public.insurance_recon_events e
      CROSS JOIN LATERAL (SELECT e.payload::text AS t OFFSET 0) p  -- read once per mail
      CROSS JOIN LATERAL (SELECT w.utr2 FROM utr_open w WHERE position(w.utr2 in p.t) > 0) u
     WHERE e.effective_status = 'active' AND e.event_type IN ('payment_advisory', 'mailbox_evidence')
       AND nullif(btrim(e.match_key), '') IS NOT NULL AND e.claim_norm IS NOT NULL
     GROUP BY u.utr2
    HAVING count(DISTINCT e.claim_norm) = 1
       AND NOT bool_or(EXISTS (
             SELECT 1 FROM jsonb_path_query(e.payload, 'strict $.**') r
              WHERE jsonb_typeof(r) = 'object' AND position(u.utr2 in r::text) > 0
                AND public.normalize_insurance_claim_no(coalesce(r ->> 'claim', r ->> 'claim_number', r ->> 'claim_no', r ->> 'claim_as_printed')) <> e.claim_norm))
  ), x AS (
    SELECT x1.id, x1.event_type, coalesce(c.match_key, x1.match_key) AS match_key, x1.insurer, coalesce(c.claim_raw, x1.claim_raw) AS claim_raw,
           coalesce(c.claim_norm, x1.claim_norm) AS claim_norm, coalesce(nullif(btrim(x1.vehicle), ''), c.vehicle) AS vehicle,
           x1.email_subject, x1.gmail_references, x1.source_event_id, x1.mail_at, x1.net, x1.gst, x1.tds, x1.utr2 AS utr, x1.paid_on
      FROM x1 LEFT JOIN utr_claim c ON x1.no_claim AND c.utr2 = x1.utr2
  ), keyed AS (
$b$);
  IF d = o THEN RAISE EXCEPTION 'anchor missing: keyed'; END IF;
  EXECUTE d;
END $mig$;
COMMIT;
