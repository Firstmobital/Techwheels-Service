-- DBL-0261 — Payment Inbox: one mail on screen, and the car's insurance details before a DO is applied.
-- Two read-only functions; the "… will pay" amount of ACKO mails is now read. Additive.
-- Rollback: supabase/sql_checks/rollback/20261222230000_payment_inbox_mail_and_file_detail_rollback_DBL_0261.sql
BEGIN;

-- What was read from one mail.
CREATE OR REPLACE FUNCTION public.payment_inbox_mail(p_event_id bigint)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v jsonb;
BEGIN
  PERFORM public._payment_inbox_require(false);
  SELECT jsonb_build_object(
    'event_id', e.id, 'subject', e.email_subject, 'insurer', e.insurer, 'claim_no', e.claim_raw, 'vehicle', e.vehicle,
    'mail_at', public._payment_inbox_mail_at(e.source_email_received_at, e.email_date_ist, e.gmail_references),
    'sender', btrim(substring(e.gmail_references from 'sender ([^|]+)')),
    'mail_url', public._payment_inbox_mail_url(e.gmail_references),
    'mailbox', replace(substring(public._payment_inbox_mail_url(e.gmail_references) from 'authuser=([^#&]+)'), '%40', '@'),
    'notes', (SELECT coalesce(jsonb_agg(btrim(x.t) ORDER BY x.n), '[]'::jsonb)
                FROM unnest(string_to_array(e.gmail_references, ' | ')) WITH ORDINALITY x(t, n)
               WHERE btrim(x.t) <> '' AND x.t !~ '^\s*(https?://|Attachments: )' AND x.t !~ '^\s*Gmail [0-9a-f]+; sender '),
    'attachments', CASE WHEN jsonb_typeof(e.payload #> '{extracted_payment,attachment_refs}') = 'array'
                        THEN e.payload #> '{extracted_payment,attachment_refs}' ELSE '[]'::jsonb END,
    'facts', CASE WHEN jsonb_typeof(e.payload #> '{extracted_payment,source_facts}') = 'object'
                  THEN e.payload #> '{extracted_payment,source_facts}'
                  ELSE jsonb_strip_nulls(jsonb_build_object('do_amount_inr', e.do_amount_inr, 'liability_amount_inr', e.liability_amount_inr,
                    'net_inr', coalesce(e.net_inr, e.net_advised_inr), 'gst_inr', e.gst_inr, 'tds_inr', e.tds_inr, 'utr', e.utr, 'payment_date', e.payment_date)) END)
    INTO v FROM public.insurance_recon_events e
   WHERE e.id = p_event_id AND e.event_type IN ('mailbox_evidence', 'insurance_do', 'payment_advisory');
  IF v IS NULL THEN RAISE EXCEPTION 'Mail not found' USING ERRCODE = 'P0002'; END IF;
  RETURN v;
END $$;

-- Car, insurance and money of one repair file.
CREATE OR REPLACE FUNCTION public.payment_inbox_file_detail(p_repair_card_id integer)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v jsonb;
BEGIN
  PERFORM public._payment_inbox_require(false);
  SELECT public._payment_inbox_card_json(c.id) || jsonb_build_object(
    'branch', coalesce(c.branch_label, c.branch), 'sa_name', c.sa_name, 'delivered_at', c.delivered_at,
    'policy_no', c.insurance_policy_no, 'insurance_type', c.insurance_type, 'insurance_valid_date', c.insurance_valid_date,
    'surveyor_name', c.surveyor_name, 'surveyor_contact', c.surveyor_contact, 'survey_status', c.survey_status, 'survey_date', c.survey_date,
    'estimated_amount', c.estimated_amount, 'approved_amount', c.insurance_approved_amount,
    'invoice_date', s.invoice_date, 'do_status', coalesce(s.do_status, c.do_status), 'do_reference', s.do_reference,
    'insurance_received', coalesce(l.insurance, 0), 'customer_paid', coalesce(l.customer, 0))
    INTO v
    FROM public.bodyshop_repair_cards c
    LEFT JOIN public.bodyshop_settlements s ON s.repair_card_id = c.id
    LEFT JOIN LATERAL (
      SELECT sum(x.amount) FILTER (WHERE x.party = 'insurance' AND x.line_type = 'do_component' AND x.component IN ('MAIN', 'GST', 'TDS')) AS insurance,
             sum(x.amount) FILTER (WHERE x.party = 'customer' AND x.line_type = 'receipt' AND x.component = 'CUSTOMER') AS customer
        FROM public.bodyshop_settlement_lines x WHERE x.settlement_id = s.id AND NOT x.is_reversed) l ON true
   WHERE c.id = p_repair_card_id;
  IF v IS NULL THEN RAISE EXCEPTION 'Repair file not found' USING ERRCODE = 'P0002'; END IF;
  RETURN v;
END $$;

REVOKE ALL ON FUNCTION public.payment_inbox_mail(bigint), public.payment_inbox_file_detail(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.payment_inbox_mail(bigint), public.payment_inbox_file_detail(integer) TO authenticated;

-- ACKO writes "amount ACKO says it will pay".
CREATE OR REPLACE FUNCTION public._payment_inbox_do_amount(p_facts jsonb, OUT amount numeric, OUT tier integer)
LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT q.v, q.t FROM (
    SELECT public._payment_inbox_num(f.value) AS v, f.key,
      CASE
        WHEN f.key ~* '(tds|gst|excess|deduct|invoice|customer|insured_|estimate|labou?r|parts|without|prior|previous|deprec|salvage|date|count|reference)' THEN NULL
        WHEN f.key ~* '(^|_)(do|delivery_order)_(amount|liability|value|inr|total)|_do_inr$|^liability_do' THEN 1
        WHEN f.key ~* '(final|insurer|digit|company|net)_liability|will_pay' THEN 2
        WHEN f.key ~* '^(stated|body|total)_.*liability|^liability' THEN 3
        WHEN f.key ~* 'liability' THEN 4
        WHEN f.key ~* '(cashless_approval|sanction|payable|approved_amount)' THEN 5
        WHEN f.key ~* '(net_assess|assessed|assessment_total)' THEN 6
      END AS t
    FROM jsonb_each(CASE WHEN jsonb_typeof(p_facts) = 'object' THEN p_facts ELSE '{}'::jsonb END) f
  ) q
  WHERE q.t IS NOT NULL AND q.v >= 100
  ORDER BY q.t, q.key LIMIT 1
$$;

COMMIT;
