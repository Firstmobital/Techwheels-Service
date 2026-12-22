-- DBL-0260 — Accounts → Payment Inbox: DOs, insurer disbursements, UPI / card payments.
-- 1) DO tab: every insurer DO read from the bodyshop mailbox (insurance_recon_events), one row per claim,
--    with the repair file it fits. One click writes the DO amount on that file; it can be undone.
-- 2) Disbursements tab: every insurer payment advice read from the same mailbox (read-only list).
-- 3) UPI / card tab: a mirror of the sales Payment Inbox (project tnakgaoqyumgfxklkujl), pulled every
--    30 seconds; payments nobody has used can be posted on a Bodyshop file or a Mechanical job card.
-- Tables have RLS on and no policies: the app reaches them only through the functions below.
-- Additive. Rollback: supabase/sql_checks/rollback/20261222210000_accounts_payment_inbox_rollback_DBL_0260.sql
BEGIN;

-- ---------------------------------------------------------------------------------------------- tables
CREATE TABLE IF NOT EXISTS public.payment_inbox_payments (
  id             uuid PRIMARY KEY,              -- incoming_payments.id on the sales project
  source         text NOT NULL,
  method         text,
  inbox_status   text NOT NULL,                 -- status on the sales side
  reference_no   text,
  source_ref     text,
  amount         numeric(14,2) NOT NULL,
  received_at    timestamptz NOT NULL,
  payer_name     text,
  payer_vpa      text,
  payer_phone    text,
  masked_card    text,
  card_network   text,
  auth_code      text,
  terminal_id    text,
  inbox_updated_at timestamptz,
  synced_at      timestamptz NOT NULL DEFAULT now(),
  ignored_at     timestamptz,
  ignored_by     text,
  ignore_reason  text
);
CREATE INDEX IF NOT EXISTS payment_inbox_payments_received_idx ON public.payment_inbox_payments (received_at DESC);

CREATE TABLE IF NOT EXISTS public.payment_inbox_payment_links (
  id                 bigserial PRIMARY KEY,
  payment_id         uuid NOT NULL REFERENCES public.payment_inbox_payments(id),
  target_kind        text NOT NULL CHECK (target_kind IN ('bodyshop', 'mechanical')),
  target_id          bigint NOT NULL,           -- repair_card_id or reception_entry_id
  line_id            bigint NOT NULL,           -- bodyshop_settlement_lines.id or accounts_mechanical_payment_lines.id
  amount             numeric(14,2) NOT NULL,
  note               text,
  created_by         text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  undone_by          text,
  undone_at          timestamptz
);
CREATE INDEX IF NOT EXISTS payment_inbox_payment_links_payment_idx ON public.payment_inbox_payment_links (payment_id);

CREATE TABLE IF NOT EXISTS public.payment_inbox_do_actions (
  id              bigserial PRIMARY KEY,
  do_key          text NOT NULL,
  event_id        bigint NOT NULL,
  action          text NOT NULL CHECK (action IN ('applied', 'dismissed')),
  repair_card_id  integer,
  amount          numeric(14,2),
  note            text,
  before          jsonb,
  created_by      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  undone_by       text,
  undone_at       timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS payment_inbox_do_actions_live_uq ON public.payment_inbox_do_actions (do_key) WHERE undone_at IS NULL;

CREATE TABLE IF NOT EXISTS public.payment_inbox_sync_state (
  id            smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  cursor_at     timestamptz,
  request_id    bigint,
  requested_at  timestamptz,
  last_ok_at    timestamptz,
  last_error    text,
  last_error_at timestamptz
);
INSERT INTO public.payment_inbox_sync_state (id) VALUES (1) ON CONFLICT DO NOTHING;

ALTER TABLE public.payment_inbox_payments      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_inbox_payment_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_inbox_do_actions    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_inbox_sync_state    ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.payment_inbox_payments, public.payment_inbox_payment_links,
              public.payment_inbox_do_actions, public.payment_inbox_sync_state FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.payment_inbox_payment_links_id_seq, public.payment_inbox_do_actions_id_seq
  FROM PUBLIC, anon, authenticated;

-- ------------------------------------------------------------------------------- link to the sales project
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'payment_inbox_url') THEN
    PERFORM vault.create_secret('https://tnakgaoqyumgfxklkujl.supabase.co', 'payment_inbox_url', 'Payment Inbox: sales project URL');
  END IF;
  -- Publishable key: public by design.
  IF NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'payment_inbox_apikey') THEN
    PERFORM vault.create_secret('sb_publishable_ozbvPCMB3BKqjFn_b6-HWg_z5HCtHY2', 'payment_inbox_apikey', 'Payment Inbox: sales project publishable key');
  END IF;
  -- Generated here, never printed; the sales project holds only its sha256.
  IF NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'payment_inbox_token') THEN
    PERFORM vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'payment_inbox_token', 'Payment Inbox: token for crm_service_upi_card_feed');
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.payment_inbox_token_sha256()
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT encode(sha256(convert_to(decrypted_secret, 'UTF8')), 'hex')
    FROM vault.decrypted_secrets WHERE name = 'payment_inbox_token'
$$;
REVOKE ALL ON FUNCTION public.payment_inbox_token_sha256() FROM PUBLIC, anon, authenticated, service_role;

-- Reads the answer to the previous request, then asks for what changed since. Run by pg_cron.
CREATE OR REPLACE FUNCTION public.payment_inbox_sync_tick()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  st public.payment_inbox_sync_state%ROWTYPE;
  r record;
  v_n integer := 0;
  v_max timestamptz;
  v_url text; v_key text; v_token text;
BEGIN
  SELECT * INTO st FROM public.payment_inbox_sync_state WHERE id = 1 FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN; END IF;

  IF st.request_id IS NOT NULL THEN
    SELECT h.status_code, h.content, h.error_msg, h.timed_out INTO r FROM net._http_response h WHERE h.id = st.request_id;
    IF NOT FOUND THEN
      IF st.requested_at > now() - interval '2 minutes' THEN RETURN; END IF;
      st.last_error := 'no answer from the sales Payment Inbox'; st.last_error_at := now();
    ELSIF r.status_code = 200 THEN
      BEGIN
        WITH src AS (
          SELECT * FROM jsonb_to_recordset(r.content::jsonb) AS x(
            id uuid, source text, method text, status text, reference_no text, source_ref text, amount numeric,
            received_at timestamptz, payer_name text, payer_vpa text, payer_phone text, masked_card text,
            card_network text, auth_code text, terminal_id text, updated_at timestamptz)
        ), up AS (
          INSERT INTO public.payment_inbox_payments AS p (id, source, method, inbox_status, reference_no, source_ref, amount,
            received_at, payer_name, payer_vpa, payer_phone, masked_card, card_network, auth_code, terminal_id, inbox_updated_at)
          SELECT id, source, method, status, reference_no, source_ref, amount, received_at, payer_name, payer_vpa,
                 payer_phone, masked_card, card_network, auth_code, terminal_id, updated_at
            FROM src
          ON CONFLICT (id) DO UPDATE SET
            source = excluded.source, method = excluded.method, inbox_status = excluded.inbox_status,
            reference_no = excluded.reference_no, source_ref = excluded.source_ref, amount = excluded.amount,
            received_at = excluded.received_at, payer_name = excluded.payer_name, payer_vpa = excluded.payer_vpa,
            payer_phone = excluded.payer_phone, masked_card = excluded.masked_card, card_network = excluded.card_network,
            auth_code = excluded.auth_code, terminal_id = excluded.terminal_id,
            inbox_updated_at = excluded.inbox_updated_at, synced_at = now()
          WHERE p.inbox_updated_at IS DISTINCT FROM excluded.inbox_updated_at
        )
        SELECT count(*), max(updated_at) INTO v_n, v_max FROM src;
        -- A full page: go on from its end. Otherwise re-read two minutes, for rows committed late.
        st.cursor_at := CASE WHEN v_max IS NULL THEN st.cursor_at
                             WHEN v_n >= 1000 THEN v_max
                             ELSE greatest(st.cursor_at, v_max - interval '2 minutes') END;
        st.last_ok_at := now(); st.last_error := NULL; st.last_error_at := NULL;
      EXCEPTION WHEN others THEN
        st.last_error := left('could not save: ' || SQLERRM, 300); st.last_error_at := now();
      END;
    ELSE
      st.last_error := left(coalesce(r.error_msg, 'sales Payment Inbox answered ' || coalesce(r.status_code::text, 'nothing')), 300);
      st.last_error_at := now();
    END IF;
  END IF;

  SELECT max(decrypted_secret) FILTER (WHERE name = 'payment_inbox_url'),
         max(decrypted_secret) FILTER (WHERE name = 'payment_inbox_apikey'),
         max(decrypted_secret) FILTER (WHERE name = 'payment_inbox_token')
    INTO v_url, v_key, v_token
    FROM vault.decrypted_secrets WHERE name IN ('payment_inbox_url', 'payment_inbox_apikey', 'payment_inbox_token');

  st.request_id := net.http_post(
    url := v_url || '/rest/v1/rpc/crm_service_upi_card_feed',
    body := jsonb_build_object('p_token', v_token, 'p_updated_since', st.cursor_at),
    headers := jsonb_build_object('Content-Type', 'application/json', 'apikey', v_key),
    timeout_milliseconds := 15000);

  UPDATE public.payment_inbox_sync_state SET
    cursor_at = st.cursor_at, request_id = st.request_id, requested_at = now(),
    last_ok_at = st.last_ok_at, last_error = st.last_error, last_error_at = st.last_error_at
  WHERE id = 1;
END $$;
REVOKE ALL ON FUNCTION public.payment_inbox_sync_tick() FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------------------------- helpers
CREATE OR REPLACE FUNCTION public._payment_inbox_require(p_modify boolean)
RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'authentication required' USING ERRCODE = '42501';
  END IF;
  IF p_modify AND NOT public.accounts_can_modify() THEN
    RAISE EXCEPTION 'permission denied: requires Accounts modify' USING ERRCODE = '42501';
  ELSIF NOT p_modify AND NOT public.accounts_can_access() THEN
    RAISE EXCEPTION 'permission denied: requires Accounts access' USING ERRCODE = '42501';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public._payment_inbox_num(p jsonb)
RETURNS numeric LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT CASE
    WHEN jsonb_typeof(p) = 'number' THEN (p #>> '{}')::numeric
    WHEN jsonb_typeof(p) = 'string' THEN
      CASE WHEN btrim(regexp_replace(p #>> '{}', '(₹|INR|Rs\.?|,|/-|\s)', '', 'gi')) ~ '^[0-9]+(\.[0-9]+)?$'
           THEN btrim(regexp_replace(p #>> '{}', '(₹|INR|Rs\.?|,|/-|\s)', '', 'gi'))::numeric END
  END
$$;

-- The mail reader names its facts freely, so the DO amount is picked by the meaning of the name.
-- tier 1-5: stated by the insurer; tier 6: only an assessment figure.
CREATE OR REPLACE FUNCTION public._payment_inbox_do_amount(p_facts jsonb, OUT amount numeric, OUT tier integer)
LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT q.v, q.t FROM (
    SELECT public._payment_inbox_num(f.value) AS v, f.key,
      CASE
        WHEN f.key ~* '(tds|gst|excess|deduct|invoice|customer|insured_|estimate|labou?r|parts|without|prior|previous|deprec|salvage|date|count|reference)' THEN NULL
        WHEN f.key ~* '(^|_)(do|delivery_order)_(amount|liability|value|inr|total)|_do_inr$|^liability_do' THEN 1
        WHEN f.key ~* '(final|insurer|digit|company|net)_liability|insurer_will_pay' THEN 2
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

CREATE OR REPLACE FUNCTION public._payment_inbox_mail_url(p_refs text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT substring(p_refs from 'https://mail\.google\.com/[A-Za-z0-9/?=%#._&-]+')
$$;

-- Repair files, with the keys used to match mails to them.
-- Mail time. Old rows were saved without it; a Gmail id starts with the arrival time in milliseconds.
CREATE OR REPLACE FUNCTION public._payment_inbox_mail_at(p_received timestamptz, p_day date, p_refs text)
RETURNS timestamptz LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT coalesce(p_received, p_day::timestamptz,
                  to_timestamp((('x' || lpad(left(substring(p_refs from '\m1[9a-b][0-9a-f]{14}\M'), 11), 16, '0'))::bit(64)::bigint) / 1000.0))
$$;

-- Two real claim numbers that are clearly not the same (typing slips and added suffixes are not a conflict).
CREATE OR REPLACE FUNCTION public._payment_inbox_claims_conflict(a text, b text)
RETURNS boolean LANGUAGE sql STABLE SET search_path = public, extensions, pg_temp AS $$
  SELECT coalesce(a <> '' AND b <> '' AND position(a in b) = 0 AND position(b in a) = 0 AND similarity(a, b) < 0.5, false)
$$;

CREATE OR REPLACE FUNCTION public._payment_inbox_cards()
RETURNS TABLE (card_id integer, reg_norm text, claim_norm text, claim_digits text, insurer text, account text,
               received_at timestamptz, do_amount numeric, invoice_amount numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT c.id, public.insurance_recon_reg_norm_for_card_link(c.reg_number),
         CASE WHEN NOT public.insurance_recon_claim_intimation_is_placeholder(c.claim_intimation_no)
              THEN public.normalize_insurance_claim_no(c.claim_intimation_no) END,
         CASE WHEN length(regexp_replace(coalesce(c.claim_intimation_no, ''), '\D', '', 'g')) >= 8
              THEN regexp_replace(c.claim_intimation_no, '\D', '', 'g') END,
         c.insurance_company, s.invoice_account, coalesce(c.received_at, c.created_at),
         coalesce(s.do_amount, c.do_amount), coalesce(s.invoice_amount, c.billed_amount)
    FROM public.bodyshop_repair_cards c
    LEFT JOIN public.bodyshop_settlements s ON s.repair_card_id = c.id
   WHERE coalesce(c.overall_status, '') <> 'cancelled'
$$;

-- One repair file as shown on a Payment Inbox row.
CREATE OR REPLACE FUNCTION public._payment_inbox_card_json(p_card_id integer)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object(
    'kind', 'bodyshop', 'id', c.id, 'job_card_no', c.job_card_no, 'reg_number', c.reg_number, 'customer_name', c.customer_name,
    'phone', c.customer_phone, 'insurance_company', c.insurance_company, 'claim_no', c.claim_intimation_no, 'step', c.step,
    'received_at', coalesce(c.received_at, c.created_at),
    'invoice_number', s.invoice_number, 'invoice_amount', coalesce(s.invoice_amount, c.billed_amount),
    'do_amount', coalesce(s.do_amount, c.do_amount),
    'due', CASE WHEN s.customer_settlement_kind = 'due' THEN s.customer_remaining_amount END)
    FROM public.bodyshop_repair_cards c
    LEFT JOIN public.bodyshop_settlements s ON s.repair_card_id = c.id
   WHERE c.id = p_card_id
$$;

-- --------------------------------------------------------------------------------------------------- DO
-- One row per claim: the newest DO mail that states an amount, and the repair file it belongs to.
CREATE OR REPLACE FUNCTION public._payment_inbox_do_rows()
RETURNS TABLE (do_key text, event_id bigint, insurer text, claim_no text, claim_norm text, vehicle text, reg_norm text,
               amount numeric, amount_tier integer, mail_at timestamptz, subject text, mail_url text, mail_count integer,
               card_id integer, match_score integer, card_do numeric, action_id bigint, action text, state text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH ev AS MATERIALIZED (
    SELECT e.id, e.event_type, e.match_key, e.insurer, e.claim_raw, e.claim_norm, e.vehicle, e.email_subject,
           public.insurance_recon_reg_norm_for_card_link(e.vehicle) AS reg_norm,
           e.source_event_id, e.gmail_references,
           public._payment_inbox_mail_at(e.source_email_received_at, e.email_date_ist, e.gmail_references) AS sent_at,
           coalesce(public._payment_inbox_mail_at(e.source_email_received_at, e.email_date_ist, e.gmail_references), e.ingested_at) AS mail_at,
           CASE WHEN e.event_type = 'insurance_do' THEN round(coalesce(e.do_amount_inr, e.liability_amount_inr, e.net_inr), 2)
                ELSE a.amount END AS amount,
           CASE WHEN e.event_type = 'insurance_do' THEN 1 ELSE a.tier END AS tier,
           lower(coalesce(e.evidence_type, '')) AS et
      FROM public.insurance_recon_events e
      LEFT JOIN LATERAL public._payment_inbox_do_amount(e.payload #> '{extracted_payment,source_facts}') a
        ON e.event_type = 'mailbox_evidence'
     WHERE e.effective_status = 'active'
       AND (e.event_type = 'insurance_do'
            OR (e.event_type = 'mailbox_evidence'
                AND lower(coalesce(e.evidence_type, '')) ~ '(delivery.?order|insurance_do|liability)'
                AND lower(coalesce(e.evidence_type, '')) !~ '(request|follow|failure|delay|recall|exception|dealer|workshop|surveyor|internal|correspond|mismatch|not_do|commitment|repair)'))
  ), keyed AS (
    SELECT ev.*, coalesce(nullif(btrim(ev.match_key), ''),
                          CASE WHEN ev.reg_norm <> '' THEN 'REG|' || ev.reg_norm || '|' || coalesce(ev.insurer, '') END,
                          'MAIL|' || ev.source_event_id) AS k
      FROM ev
     -- A liability mail without an amount is only a go-ahead for repair, not a DO.
     WHERE coalesce(ev.amount, 0) > 0 OR ev.et ~ '(delivery.?order|insurance_do)'
  ), best AS (
    SELECT DISTINCT ON (k) keyed.*, count(*) OVER (PARTITION BY k)::integer AS n,
           max(claim_raw) OVER (PARTITION BY k) AS any_claim, max(claim_norm) OVER (PARTITION BY k) AS any_norm,
           max(nullif(reg_norm, '')) OVER (PARTITION BY k) AS any_reg, max(vehicle) OVER (PARTITION BY k) AS any_vehicle
      FROM keyed
     ORDER BY k, (coalesce(amount, 0) > 0) DESC, (coalesce(tier, 9) <= 5) DESC, mail_at DESC, (event_type = 'insurance_do') DESC, id DESC
  ), cards AS MATERIALIZED (
    SELECT * FROM public._payment_inbox_cards()
  ), hits AS (
    SELECT b.k, c.card_id, 100 AS score FROM best b JOIN cards c ON c.claim_norm = b.any_norm
    UNION ALL
    SELECT b.k, cs.repair_card_id, 95 FROM best b
      JOIN public.insurance_recon_claim_status cs ON cs.match_key = b.match_key AND cs.repair_card_id IS NOT NULL
    UNION ALL
    SELECT b.k, c.card_id, 90 FROM best b JOIN cards c ON c.claim_digits = regexp_replace(b.any_norm, '\D', '', 'g')
    UNION ALL
    -- Same car only. With another claim number on the file it is a hint, and only for a new mail on a file with no DO.
    SELECT b.k, c.card_id,
           CASE WHEN cf.v THEN 40
                WHEN public.insurance_recon_insurer_identity_compatible(b.insurer, c.insurer, c.account) THEN 75 ELSE 50 END
      FROM best b JOIN cards c ON c.reg_norm = b.any_reg AND c.reg_norm <> ''
                 AND b.mail_at BETWEEN c.received_at - interval '15 days' AND c.received_at + interval '300 days'
      CROSS JOIN LATERAL (SELECT public._payment_inbox_claims_conflict(b.any_norm, c.claim_norm) AS v) cf
     WHERE NOT cf.v OR (c.do_amount IS NULL AND b.sent_at >= c.received_at)
  ), top AS (
    SELECT DISTINCT ON (h.k) h.k, h.card_id, h.score, c.do_amount
      FROM hits h JOIN cards c ON c.card_id = h.card_id
     ORDER BY h.k, h.score DESC, (c.do_amount IS NULL) DESC, c.received_at DESC
  )
  SELECT b.k, b.id, b.insurer, b.any_claim, b.any_norm, b.any_vehicle, b.any_reg, b.amount, b.tier, b.mail_at,
         b.email_subject, public._payment_inbox_mail_url(b.gmail_references), b.n,
         coalesce(CASE WHEN a.action = 'applied' THEN a.repair_card_id END, t.card_id),
         CASE WHEN a.action = 'applied' THEN 100 ELSE t.score END,
         CASE WHEN a.action = 'applied' THEN ac.do_amount ELSE t.do_amount END,
         a.id, a.action,
         CASE WHEN a.action = 'applied' AND (a.event_id = b.id OR b.amount IS NULL OR abs(ac.do_amount - b.amount) <= 1) THEN 'applied'
              WHEN a.action = 'applied' THEN 'differs'  -- a newer DO mail with another amount
              WHEN a.action = 'dismissed' THEN 'dismissed'
              WHEN t.card_id IS NULL THEN 'no_file'
              WHEN t.do_amount IS NULL THEN 'to_apply'
              WHEN b.amount IS NULL OR abs(t.do_amount - b.amount) <= 1 THEN 'applied'
              ELSE 'differs' END
    FROM best b
    LEFT JOIN top t ON t.k = b.k
    LEFT JOIN public.payment_inbox_do_actions a ON a.do_key = b.k AND a.undone_at IS NULL
         AND (a.action = 'applied' OR a.event_id = b.id OR a.amount IS NOT DISTINCT FROM b.amount)
    LEFT JOIN cards ac ON ac.card_id = a.repair_card_id
$$;

CREATE OR REPLACE FUNCTION public.payment_inbox_list_dos(
  p_state text DEFAULT 'to_apply', p_search text DEFAULT NULL, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_q text := lower(nullif(btrim(p_search), '')); v jsonb;
BEGIN
  PERFORM public._payment_inbox_require(false);
  WITH r AS MATERIALIZED (
    SELECT d.*, c.job_card_no, c.customer_name, c.reg_number FROM public._payment_inbox_do_rows() d
      LEFT JOIN public.bodyshop_repair_cards c ON c.id = d.card_id
  ), s AS (
    SELECT * FROM r WHERE v_q IS NULL
       OR position(v_q in lower(concat_ws(' ', insurer, claim_no, claim_norm, vehicle, reg_norm, subject, amount, job_card_no, customer_name, reg_number))) > 0
  ), pg AS (
    SELECT * FROM s WHERE p_state = 'all' OR state = p_state
     ORDER BY mail_at DESC, event_id DESC
     LIMIT least(greatest(p_limit, 1), 200) OFFSET greatest(p_offset, 0)
  )
  SELECT jsonb_build_object(
    'can_modify', public.accounts_can_modify(),
    'total', (SELECT count(*) FROM s WHERE p_state = 'all' OR state = p_state),
    'counts', (SELECT coalesce(jsonb_object_agg(state, n), '{}'::jsonb) FROM (SELECT state, count(*) n FROM s GROUP BY state) z),
    'amounts', (SELECT coalesce(jsonb_object_agg(state, n), '{}'::jsonb) FROM (SELECT state, sum(amount) n FROM s GROUP BY state) z),
    'last_mail_at', (SELECT max(mail_at) FROM r),
    'rows', (SELECT coalesce(jsonb_agg(jsonb_build_object(
        'do_key', do_key, 'event_id', event_id, 'insurer', insurer, 'claim_no', claim_no, 'vehicle', vehicle,
        'amount', amount, 'amount_tier', amount_tier, 'mail_at', mail_at, 'subject', subject, 'mail_url', mail_url,
        'mail_count', mail_count, 'match_score', match_score, 'action_id', action_id, 'state', state,
        'card', CASE WHEN card_id IS NOT NULL THEN public._payment_inbox_card_json(card_id) END)
        ORDER BY mail_at DESC, event_id DESC), '[]'::jsonb) FROM pg)) INTO v;
  RETURN v;
END $$;

-- Files this DO may belong to, best first. With p_search: any file by car, job card, customer, phone or claim.
CREATE OR REPLACE FUNCTION public.payment_inbox_do_candidates(p_do_key text, p_search text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE d record; v_q text := lower(nullif(btrim(p_search), '')); v jsonb;
BEGIN
  PERFORM public._payment_inbox_require(false);
  IF v_q IS NOT NULL THEN
    SELECT coalesce(jsonb_agg(public._payment_inbox_card_json(q.id) || jsonb_build_object('score', NULL, 'reasons', '[]'::jsonb) ORDER BY q.id DESC), '[]'::jsonb)
      INTO v FROM (
        SELECT c.id FROM public.bodyshop_repair_cards c LEFT JOIN public.bodyshop_settlements s ON s.repair_card_id = c.id
         WHERE coalesce(c.overall_status, '') <> 'cancelled'
           AND position(v_q in lower(concat_ws(' ', c.job_card_no, c.reg_number, public._recon_reg_norm(c.reg_number), c.customer_name,
                                               c.customer_phone, c.claim_intimation_no, s.invoice_number))) > 0
         ORDER BY c.id DESC LIMIT 20) q;
    RETURN v;
  END IF;

  SELECT * INTO d FROM public._payment_inbox_do_rows() r WHERE r.do_key = p_do_key;
  IF NOT FOUND THEN RETURN '[]'::jsonb; END IF;

  WITH sc AS (
    SELECT c.*,
      (c.card_id = d.card_id AND d.match_score >= 90) AS by_claim,
      (c.reg_norm <> '' AND c.reg_norm = d.reg_norm) AS by_reg,
      (c.reg_norm <> '' AND d.reg_norm IS NOT NULL AND c.reg_norm <> d.reg_norm AND right(c.reg_norm, 4) = right(d.reg_norm, 4)) AS by_last4,
      public.insurance_recon_insurer_identity_compatible(d.insurer, c.insurer, c.account) AS by_insurer,
      (c.do_amount IS NULL AND c.invoice_amount > 0 AND d.amount BETWEEN c.invoice_amount * 0.8 AND c.invoice_amount) AS by_amount
      FROM public._payment_inbox_cards() c
     WHERE c.received_at BETWEEN d.mail_at - interval '300 days' AND d.mail_at + interval '15 days'
        OR c.card_id = d.card_id
  ), scored AS (
    SELECT sc.*, least(100, by_claim::int * 90 + by_reg::int * 55 + by_last4::int * 30 + by_insurer::int * 20 + by_amount::int * 15) AS score FROM sc
     WHERE by_claim OR by_reg OR (by_last4 AND by_insurer) OR (by_insurer AND by_amount)
  ), best AS (
    SELECT * FROM scored ORDER BY score DESC, (do_amount IS NULL) DESC, received_at DESC LIMIT 8
  )
  SELECT coalesce(jsonb_agg(public._payment_inbox_card_json(card_id) || jsonb_build_object('score', score, 'reasons', to_jsonb(array_remove(ARRAY[
      CASE WHEN by_claim THEN 'Claim no.' END, CASE WHEN by_reg THEN 'Car no.' END, CASE WHEN by_last4 THEN 'Last 4 digits of car' END,
      CASE WHEN by_insurer THEN 'Insurer' END, CASE WHEN by_amount THEN 'Close to invoice amount' END], NULL)))
      ORDER BY score DESC, (do_amount IS NULL) DESC, received_at DESC), '[]'::jsonb) INTO v FROM best;
  RETURN v;
END $$;

CREATE OR REPLACE FUNCTION public.payment_inbox_apply_do(
  p_do_key text, p_event_id bigint, p_repair_card_id integer, p_amount numeric, p_replace boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp SET row_security = off AS $$
DECLARE
  v_ev public.insurance_recon_events%ROWTYPE;
  v_s public.bodyshop_settlements%ROWTYPE;
  v_card public.bodyshop_repair_cards%ROWTYPE;
  v_id bigint; v_actor text; v_amt numeric := round(p_amount, 2); v_old numeric; v_action bigint;
BEGIN
  PERFORM public._payment_inbox_require(true);
  IF v_amt IS NULL OR v_amt <= 0 THEN
    RAISE EXCEPTION 'Enter the DO amount' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO v_ev FROM public.insurance_recon_events WHERE id = p_event_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'DO mail not found' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO v_card FROM public.bodyshop_repair_cards WHERE id = p_repair_card_id FOR UPDATE;
  IF NOT FOUND OR coalesce(v_card.overall_status, '') = 'cancelled' THEN
    RAISE EXCEPTION 'Repair file not found or cancelled' USING ERRCODE = 'P0002';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public._payment_inbox_do_rows() r WHERE r.do_key = p_do_key AND r.event_id = p_event_id) THEN
    RAISE EXCEPTION 'A newer DO mail has come for this claim. Refresh the list.' USING ERRCODE = '40001';
  END IF;
  IF EXISTS (SELECT 1 FROM public.payment_inbox_do_actions WHERE do_key = p_do_key AND event_id = p_event_id AND undone_at IS NULL) THEN
    RAISE EXCEPTION 'This DO is already applied or dismissed. Refresh the list.' USING ERRCODE = '23514';
  END IF;
  -- An older DO mail of this claim gives way to the newer one.
  UPDATE public.payment_inbox_do_actions SET undone_at = now(), undone_by = 'newer DO mail' WHERE do_key = p_do_key AND undone_at IS NULL;

  PERFORM set_config('bodyshop.bypass_operational_write_guard', '1', true);
  v_id := public._bodyshop_ensure_settlement(p_repair_card_id);
  SELECT * INTO v_s FROM public.bodyshop_settlements WHERE id = v_id FOR UPDATE;
  v_old := coalesce(v_s.do_amount, v_card.do_amount);
  IF v_old IS NOT NULL AND abs(v_old - v_amt) > 0.5 AND NOT coalesce(p_replace, false) THEN
    RAISE EXCEPTION 'This file already has a DO of ₹%. Confirm the change to replace it.', v_old USING ERRCODE = '23514';
  END IF;

  SELECT a.actor_email INTO v_actor FROM public._bodyshop_settlement_actor() a;
  UPDATE public.bodyshop_settlements
     SET do_amount = v_amt, do_status = 'received', do_not_received = false,
         do_reference = coalesce(nullif(btrim(do_reference), ''), nullif(btrim(v_ev.claim_raw), '')),
         invoice_amount = coalesce(invoice_amount, v_card.billed_amount),
         updated_by = v_actor, updated_at = now()
   WHERE id = v_id;
  PERFORM public.recalc_bodyshop_settlement(v_id);

  INSERT INTO public.payment_inbox_do_actions (do_key, event_id, action, repair_card_id, amount, before, created_by)
  VALUES (p_do_key, p_event_id, 'applied', p_repair_card_id, v_amt,
          jsonb_build_object('do_amount', v_old, 'do_status', coalesce(v_s.do_status, v_card.do_status, 'pending'),
                             'do_reference', v_s.do_reference, 'do_not_received', v_s.do_not_received,
                             'customer_diff_amount', v_s.customer_diff_amount), v_actor)
  RETURNING id INTO v_action;
  RETURN jsonb_build_object('action_id', v_action, 'card', public._payment_inbox_card_json(p_repair_card_id));
END $$;

CREATE OR REPLACE FUNCTION public.payment_inbox_dismiss_do(p_do_key text, p_event_id bigint, p_note text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_actor text;
BEGIN
  PERFORM public._payment_inbox_require(true);
  IF nullif(btrim(p_note), '') IS NULL THEN RAISE EXCEPTION 'Write why this DO is not needed' USING ERRCODE = '23514'; END IF;
  SELECT a.actor_email INTO v_actor FROM public._bodyshop_settlement_actor() a;
  UPDATE public.payment_inbox_do_actions SET undone_at = now(), undone_by = 'newer DO mail'
   WHERE do_key = p_do_key AND event_id <> p_event_id AND undone_at IS NULL;
  INSERT INTO public.payment_inbox_do_actions (do_key, event_id, action, amount, note, created_by)
  SELECT p_do_key, p_event_id, 'dismissed', r.amount, btrim(p_note), v_actor
    FROM public._payment_inbox_do_rows() r WHERE r.do_key = p_do_key AND r.event_id = p_event_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'A newer DO mail has come for this claim. Refresh the list.' USING ERRCODE = '40001'; END IF;
END $$;

CREATE OR REPLACE FUNCTION public.payment_inbox_undo_do(p_action_id bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp SET row_security = off AS $$
DECLARE a public.payment_inbox_do_actions%ROWTYPE; v_s public.bodyshop_settlements%ROWTYPE; v_actor text;
BEGIN
  PERFORM public._payment_inbox_require(true);
  SELECT * INTO a FROM public.payment_inbox_do_actions WHERE id = p_action_id FOR UPDATE;
  IF NOT FOUND OR a.undone_at IS NOT NULL THEN RAISE EXCEPTION 'Already undone' USING ERRCODE = '23514'; END IF;
  SELECT x.actor_email INTO v_actor FROM public._bodyshop_settlement_actor() x;
  IF a.action = 'applied' THEN
    SELECT * INTO v_s FROM public.bodyshop_settlements WHERE repair_card_id = a.repair_card_id FOR UPDATE;
    IF v_s.do_amount IS DISTINCT FROM a.amount THEN
      RAISE EXCEPTION 'The DO amount on this file was changed later. Correct it on the file.' USING ERRCODE = '23514';
    END IF;
    IF (a.before->>'do_amount') IS NULL AND EXISTS (
      SELECT 1 FROM public.bodyshop_settlement_lines l WHERE l.settlement_id = v_s.id AND NOT l.is_reversed AND l.line_type <> 'reversal') THEN
      RAISE EXCEPTION 'A payment is already posted on this file. Reverse it first.' USING ERRCODE = '23514';
    END IF;
    PERFORM set_config('bodyshop.bypass_operational_write_guard', '1', true);
    UPDATE public.bodyshop_settlements
       SET do_amount = (a.before->>'do_amount')::numeric, do_status = coalesce(a.before->>'do_status', 'pending'),
           do_reference = a.before->>'do_reference', do_not_received = coalesce((a.before->>'do_not_received')::boolean, false),
           customer_diff_amount = (a.before->>'customer_diff_amount')::numeric, updated_by = v_actor, updated_at = now()
     WHERE id = v_s.id;
    PERFORM public.recalc_bodyshop_settlement(v_s.id);
  END IF;
  UPDATE public.payment_inbox_do_actions SET undone_at = now(), undone_by = v_actor WHERE id = a.id;
END $$;

-- ---------------------------------------------------------------------------------------- disbursements
CREATE OR REPLACE FUNCTION public._payment_inbox_disbursement_rows()
RETURNS TABLE (event_id bigint, insurer text, claim_no text, vehicle text, net_amount numeric, gst_amount numeric, tds_amount numeric,
               utr text, paid_on date, mail_at timestamptz, subject text, mail_url text, is_batch boolean, card_id integer, state text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH ev AS MATERIALIZED (
    SELECT e.*, CASE WHEN e.event_type = 'mailbox_evidence' AND jsonb_typeof(e.payload #> '{extracted_payment,source_facts}') = 'object'
                     THEN e.payload #> '{extracted_payment,source_facts}' ELSE '{}'::jsonb END AS f
      FROM public.insurance_recon_events e
     WHERE e.effective_status = 'active'
       AND (e.event_type = 'payment_advisory'
            OR (e.event_type = 'mailbox_evidence'
                AND lower(coalesce(e.evidence_type, '')) ~ '(advice|advis|payment|remit|neft|transfer|settlement)'
                AND lower(coalesce(e.evidence_type, '')) !~ '(request|follow|failure|delay|vendor|supplier|internal|hold|misdirected|refund|customer|claimant|receipt|compilation|circulation|outbound|mixed|reference|correspond|rollup|summary|register|approval|dealer|locked)'))
  ), x AS (
    SELECT ev.id, ev.event_type, ev.match_key, ev.insurer, ev.claim_raw, ev.claim_norm, ev.vehicle, ev.email_subject, ev.gmail_references, ev.source_event_id,
      coalesce(public._payment_inbox_mail_at(ev.source_email_received_at, ev.email_date_ist, ev.gmail_references), ev.payment_date::timestamptz, ev.ingested_at) AS mail_at,
      coalesce(ev.net_inr, ev.net_advised_inr, n.v) AS net,
      coalesce(ev.gst_inr, g.v) AS gst, coalesce(ev.tds_inr, t.v) AS tds,
      nullif(upper(regexp_replace(coalesce(nullif(btrim(ev.utr), ''), u.v, ''), '[^0-9A-Za-z]', '', 'g')), '') AS utr,
      coalesce(ev.payment_date, CASE WHEN d.v ~ '^\d{4}-\d\d-\d\d' AND pg_input_is_valid(left(d.v, 10), 'date') THEN left(d.v, 10)::date END) AS paid_on
      FROM ev
      LEFT JOIN LATERAL (
        SELECT public._payment_inbox_num(q.value) AS v FROM jsonb_each(ev.f) q
         WHERE q.key !~* '(tds|gst|invoice|liability|prior|previous|earlier|excess|deduct|date|count|reference|_do_|^do_|estimate)'
           AND q.key ~* '(remittance|net|transfer|initiated|paid|payment_amount|advised|batch|^amount|base|claim_line|claim_amount)'
           AND public._payment_inbox_num(q.value) > 0
         ORDER BY CASE WHEN q.key ~* 'remittance|transfer|initiated' THEN 1 WHEN q.key ~* 'net' THEN 2 WHEN q.key ~* 'paid|payment_amount|^amount' THEN 3
                       WHEN q.key ~* 'batch' THEN 4 WHEN q.key ~* 'claim_' THEN 5 ELSE 6 END, q.key LIMIT 1) n ON true
      LEFT JOIN LATERAL (
        SELECT public._payment_inbox_num(q.value) AS v FROM jsonb_each(ev.f) q
         WHERE q.key ~* 'gst' AND q.key !~* '(tds|without|prior|previous|earlier|gstin|cgst|sgst|igst|rate|pending)' AND public._payment_inbox_num(q.value) > 0
         ORDER BY q.key LIMIT 1) g ON true
      LEFT JOIN LATERAL (
        SELECT public._payment_inbox_num(q.value) AS v FROM jsonb_each(ev.f) q
         WHERE q.key ~* 'tds' AND q.key !~* '(rate|percent)' AND public._payment_inbox_num(q.value) > 0 ORDER BY q.key LIMIT 1) t ON true
      LEFT JOIN LATERAL (
        SELECT q.value #>> '{}' AS v FROM jsonb_each(ev.f) q
         WHERE jsonb_typeof(q.value) = 'string' AND q.key ~* '^(utr|bank_ref|payment_ref|cmp_ref)' AND q.value #>> '{}' ~ '[0-9]{5}'
         ORDER BY (q.key ~* '^utr') DESC, q.key LIMIT 1) u ON true
      LEFT JOIN LATERAL (
        SELECT q.value #>> '{}' AS v FROM jsonb_each(ev.f) q
         WHERE jsonb_typeof(q.value) = 'string' AND q.key ~* '^(value_date|payment_date|advice_date|voucher_date)' ORDER BY q.key LIMIT 1) d ON true
  ), keyed AS (
    SELECT y.*, max(y.tds) OVER w AS any_tds, max(y.gst) OVER w AS any_gst, max(y.paid_on) OVER w AS any_paid_on FROM (
      SELECT z.*, coalesce(z.mk, '-') AS g1,
             coalesce(z.utr, CASE WHEN z.mk IS NULL THEN z.source_event_id ELSE round(coalesce(z.net, z.gst))::text END) AS g2
        FROM (SELECT x.*, nullif(btrim(x.match_key), '') AS mk FROM x WHERE coalesce(x.net, x.gst, 0) > 0) z
    ) y WINDOW w AS (PARTITION BY y.g1, y.g2)
  ), best AS (
    -- The same transfer is often mailed by the insurer, by the bank and in a report: keep one row.
    SELECT DISTINCT ON (g1, g2) keyed.*
      FROM keyed
     ORDER BY g1, g2, (net IS NOT NULL) DESC, (event_type = 'payment_advisory') DESC, mail_at DESC, id DESC
  ), cards AS MATERIALIZED (
    SELECT * FROM public._payment_inbox_cards()
  ), hits AS (
    SELECT b.id, c.card_id, 100 AS score FROM best b JOIN cards c ON c.claim_norm = b.claim_norm
    UNION ALL SELECT b.id, cs.repair_card_id, 95 FROM best b JOIN public.insurance_recon_claim_status cs ON cs.match_key = b.mk AND cs.repair_card_id IS NOT NULL
    UNION ALL SELECT b.id, c.card_id, 90 FROM best b JOIN cards c ON c.claim_digits = regexp_replace(b.claim_norm, '\D', '', 'g')
    UNION ALL SELECT b.id, c.card_id, 75 FROM best b JOIN cards c ON c.reg_norm <> '' AND c.reg_norm = public.insurance_recon_reg_norm_for_card_link(b.vehicle)
                 AND b.mail_at BETWEEN c.received_at AND c.received_at + interval '300 days'
                 AND public.insurance_recon_insurer_identity_compatible(b.insurer, c.insurer, c.account)
                 AND NOT public._payment_inbox_claims_conflict(b.claim_norm, c.claim_norm)
  ), top AS (
    SELECT DISTINCT ON (h.id) h.id, h.card_id FROM hits h JOIN cards c ON c.card_id = h.card_id ORDER BY h.id, h.score DESC, c.received_at DESC
  ), posted AS MATERIALIZED (
    SELECT l.repair_card_id, upper(regexp_replace(l.reference, '[^0-9A-Za-z]', '', 'g')) AS ref
      FROM public.bodyshop_settlement_lines l
     WHERE l.party = 'insurance' AND l.line_type = 'do_component' AND NOT l.is_reversed AND l.reference IS NOT NULL
  )
  SELECT b.id, b.insurer, b.claim_raw, b.vehicle, b.net, b.any_gst, b.any_tds, b.utr, coalesce(b.paid_on, b.any_paid_on), b.mail_at, b.email_subject,
         public._payment_inbox_mail_url(b.gmail_references), b.mk IS NULL, t.card_id,
         CASE WHEN t.card_id IS NULL THEN 'no_file'
              WHEN s.do_payment_status = 'received'
                OR (length(b.utr) >= 6 AND EXISTS (SELECT 1 FROM posted p WHERE p.repair_card_id = t.card_id AND position(b.utr in p.ref) > 0)) THEN 'posted'
              ELSE 'not_posted' END
    FROM best b
    LEFT JOIN top t ON t.id = b.id
    LEFT JOIN public.bodyshop_settlements s ON s.repair_card_id = t.card_id
   WHERE NOT (b.mk IS NULL AND b.utr IS NOT NULL AND EXISTS (SELECT 1 FROM best o WHERE o.mk IS NOT NULL AND o.utr = b.utr))
$$;

CREATE OR REPLACE FUNCTION public.payment_inbox_list_disbursements(
  p_state text DEFAULT 'all', p_search text DEFAULT NULL, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_q text := lower(nullif(btrim(p_search), '')); v jsonb;
BEGIN
  PERFORM public._payment_inbox_require(false);
  WITH r AS MATERIALIZED (
    SELECT d.*, c.job_card_no, c.customer_name, c.reg_number FROM public._payment_inbox_disbursement_rows() d
      LEFT JOIN public.bodyshop_repair_cards c ON c.id = d.card_id
  ), s AS (
    SELECT * FROM r WHERE v_q IS NULL
       OR position(v_q in lower(concat_ws(' ', insurer, claim_no, vehicle, utr, subject, net_amount, job_card_no, customer_name, reg_number))) > 0
  ), pg AS (
    SELECT * FROM s WHERE p_state = 'all' OR state = p_state ORDER BY mail_at DESC, event_id DESC
     LIMIT least(greatest(p_limit, 1), 200) OFFSET greatest(p_offset, 0)
  )
  SELECT jsonb_build_object(
    'total', (SELECT count(*) FROM s WHERE p_state = 'all' OR state = p_state),
    'counts', (SELECT coalesce(jsonb_object_agg(state, n), '{}'::jsonb) FROM (SELECT state, count(*) n FROM s GROUP BY state) z),
    'last_mail_at', (SELECT max(mail_at) FROM r),
    'rows', (SELECT coalesce(jsonb_agg((to_jsonb(pg) - 'job_card_no' - 'customer_name' - 'reg_number' - 'card_id')
        || jsonb_build_object('card', CASE WHEN card_id IS NOT NULL THEN public._payment_inbox_card_json(card_id) END)
        ORDER BY mail_at DESC, event_id DESC), '[]'::jsonb) FROM pg)) INTO v;
  RETURN v;
END $$;

-- ------------------------------------------------------------------------------------------- UPI / card
-- What customers still owe: Bodyshop files and billed Mechanical job cards.
CREATE OR REPLACE FUNCTION public._payment_inbox_dues()
RETURNS TABLE (kind text, id bigint, job_card_no text, reg_number text, customer_name text, phone text, invoice_number text,
               invoice_date date, invoice_amount numeric, due numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT 'bodyshop', c.id::bigint, c.job_card_no, c.reg_number, c.customer_name, right(regexp_replace(coalesce(c.customer_phone, ''), '\D', '', 'g'), 10),
         s.invoice_number, s.invoice_date, s.invoice_amount, s.customer_remaining_amount
    FROM public.bodyshop_settlements s JOIN public.bodyshop_repair_cards c ON c.id = s.repair_card_id
   WHERE s.customer_settlement_kind = 'due' AND s.customer_remaining_amount > 0 AND coalesce(c.overall_status, '') <> 'cancelled'
  UNION ALL
  SELECT 'mechanical', e.id, coalesce(i.jc_number, e.jc_number), e.reg_number, e.owner_name, right(regexp_replace(coalesce(e.owner_phone, ''), '\D', '', 'g'), 10),
         i.invoice_number, i.invoice_date, i.billed_amount, i.billed_amount - coalesce(l.got, 0)
    FROM public.accounts_mechanical_invoices i
    JOIN public.service_reception_entries e ON e.id = i.reception_entry_id
    LEFT JOIN LATERAL (SELECT sum(x.amount) AS got FROM public.accounts_mechanical_payment_lines x
                        WHERE x.reception_entry_id = e.id AND x.voided_at IS NULL) l ON true
   WHERE i.billed_amount > 0 AND i.no_charge_reason IS NULL AND i.billed_amount - coalesce(l.got, 0) > 0
$$;

CREATE OR REPLACE FUNCTION public._payment_inbox_payment_phone(p public.payment_inbox_payments)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT coalesce(nullif(right(regexp_replace(coalesce(p.payer_phone, ''), '\D', '', 'g'), 10), ''),
                  substring(coalesce(p.payer_vpa, '') from '^(?:91)?([6-9][0-9]{9})(?:[^0-9]|$)'))
$$;

-- Where a payment is used: posted from this screen, or typed on the desk with the same reference.
CREATE OR REPLACE FUNCTION public._payment_inbox_payment_rows()
RETURNS TABLE (id uuid, state text, link_id bigint, used_kind text, used_id bigint, used_by text, used_at timestamptz, conflict boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH lines AS MATERIALIZED (
    SELECT 'bodyshop'::text AS kind, l.repair_card_id::bigint AS target, l.id AS line_id, upper(btrim(l.reference)) AS ref, l.amount, l.payment_mode AS mode,
           l.txn_date AS d, l.actor_email AS by, l.created_at AS at
      FROM public.bodyshop_settlement_lines l
     WHERE l.party = 'customer' AND l.line_type = 'receipt' AND NOT l.is_reversed
    UNION ALL
    SELECT 'mechanical', m.reception_entry_id, m.id, upper(btrim(m.reference)), m.amount, m.payment_mode, m.payment_received_date, m.posted_by, m.posted_at
      FROM public.accounts_mechanical_payment_lines m
     WHERE m.voided_at IS NULL AND m.payment_mode <> 'round_off'
  ), linked AS (
    SELECT DISTINCT ON (k.payment_id) k.payment_id, k.id, k.target_kind, k.target_id, k.created_by, k.created_at
      FROM public.payment_inbox_payment_links k
      JOIN lines l ON l.kind = k.target_kind AND l.line_id = k.line_id
     WHERE k.undone_at IS NULL ORDER BY k.payment_id, k.id DESC
  ), typed_hits AS (
    SELECT p.id AS pid, l.* FROM public.payment_inbox_payments p JOIN lines l ON l.ref = upper(p.source_ref) WHERE length(p.source_ref) >= 8
    UNION ALL
    SELECT p.id, l.* FROM public.payment_inbox_payments p JOIN lines l ON l.ref = upper(p.reference_no) WHERE length(p.reference_no) >= 8
    UNION ALL  -- cards: the desk writes the 6-character approval code (or the end of the RRN), so amount and day must agree too
    SELECT p.id, l.* FROM public.payment_inbox_payments p
      JOIN lines l ON l.mode = 'card' AND l.amount = p.amount AND l.ref IN (upper(p.auth_code), right(p.reference_no, 6))
                  AND abs(l.d - (p.received_at AT TIME ZONE 'Asia/Kolkata')::date) <= 3
     WHERE p.method = 'CARD'
  ), typed AS (
    SELECT DISTINCT ON (pid) * FROM typed_hits ORDER BY pid, at DESC
  )
  SELECT p.id,
         CASE WHEN k.id IS NOT NULL OR t.pid IS NOT NULL THEN 'matched'
              WHEN p.inbox_status <> 'UNLINKED' THEN 'sales'
              WHEN p.ignored_at IS NOT NULL THEN 'ignored'
              ELSE 'open' END,
         k.id, coalesce(k.target_kind, t.kind), coalesce(k.target_id, t.target), coalesce(k.created_by, t.by), coalesce(k.created_at, t.at),
         p.inbox_status = 'LINKED' AND (k.id IS NOT NULL OR t.pid IS NOT NULL)
    FROM public.payment_inbox_payments p
    LEFT JOIN linked k ON k.payment_id = p.id
    LEFT JOIN typed t ON t.pid = p.id
$$;

CREATE OR REPLACE FUNCTION public._payment_inbox_target_json(p_kind text, p_id bigint)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN p_kind = 'bodyshop' THEN public._payment_inbox_card_json(p_id::integer)
    ELSE (SELECT jsonb_build_object('kind', 'mechanical', 'id', e.id, 'job_card_no', coalesce(i.jc_number, e.jc_number), 'reg_number', e.reg_number,
                 'customer_name', e.owner_name, 'phone', e.owner_phone, 'invoice_number', i.invoice_number, 'invoice_amount', i.billed_amount,
                 'due', i.billed_amount - coalesce((SELECT sum(x.amount) FROM public.accounts_mechanical_payment_lines x WHERE x.reception_entry_id = e.id AND x.voided_at IS NULL), 0))
            FROM public.service_reception_entries e LEFT JOIN public.accounts_mechanical_invoices i ON i.reception_entry_id = e.id WHERE e.id = p_id) END
$$;

CREATE OR REPLACE FUNCTION public.payment_inbox_list_payments(
  p_state text DEFAULT 'open', p_method text DEFAULT NULL, p_search text DEFAULT NULL, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, extensions, pg_temp AS $$
DECLARE v_q text := lower(nullif(btrim(p_search), '')); v jsonb;
BEGIN
  PERFORM public._payment_inbox_require(false);
  WITH s AS MATERIALIZED (
    SELECT p.*, r.state, r.link_id, r.used_kind, r.used_id, r.used_by, r.used_at, r.conflict, public._payment_inbox_payment_phone(p) AS phone10
      FROM public.payment_inbox_payments p JOIN public._payment_inbox_payment_rows() r ON r.id = p.id
     WHERE r.state <> 'sales'
       AND (p_method IS NULL OR (p_method = 'card') = (p.method = 'CARD'))
       AND (v_q IS NULL OR position(v_q in lower(concat_ws(' ', p.reference_no, p.source_ref, p.payer_name, p.payer_vpa, p.payer_phone, p.masked_card, p.auth_code, p.amount, p.terminal_id))) > 0)
  ), pg AS MATERIALIZED (
    SELECT * FROM s WHERE p_state = 'all' OR state = p_state ORDER BY received_at DESC, id
     LIMIT least(greatest(p_limit, 1), 200) OFFSET greatest(p_offset, 0)
  ), dues AS MATERIALIZED (
    SELECT * FROM public._payment_inbox_dues()
  ), sug AS (
    SELECT pg.id AS pid, d.kind, d.id AS tid, ph.v AS by_phone, am.v AS by_amount, nm.v AS by_name,
           ph.v::int * 60 + am.v::int * 35 + nm.v::int * 25
             + (d.invoice_date IS NOT NULL AND abs(d.invoice_date - (pg.received_at AT TIME ZONE 'Asia/Kolkata')::date) <= 5)::int * 5 AS score
      FROM pg JOIN dues d ON pg.state = 'open' AND (abs(d.due - pg.amount) <= 1 OR (pg.phone10 IS NOT NULL AND d.phone = pg.phone10))
      CROSS JOIN LATERAL (SELECT coalesce(pg.phone10 = d.phone, false) AS v) ph
      CROSS JOIN LATERAL (SELECT abs(d.due - pg.amount) <= 1 AS v) am
      CROSS JOIN LATERAL (SELECT coalesce(pg.payer_name ~ '[A-Za-z]{3}' AND similarity(lower(pg.payer_name), lower(d.customer_name)) >= 0.45, false) AS v) nm
     -- An equal amount alone means something only near the invoice day.
     WHERE ph.v OR nm.v OR (d.invoice_date IS NOT NULL AND abs(d.invoice_date - (pg.received_at AT TIME ZONE 'Asia/Kolkata')::date) <= 5)
  ), top AS (
    SELECT DISTINCT ON (pid) *, count(*) OVER (PARTITION BY pid) AS n FROM sug ORDER BY pid, score DESC, tid DESC
  )
  SELECT jsonb_build_object(
    'can_modify', public.accounts_can_modify(),
    'total', (SELECT count(*) FROM s WHERE p_state = 'all' OR state = p_state),
    'counts', (SELECT coalesce(jsonb_object_agg(state, n), '{}'::jsonb) FROM (SELECT state, count(*) n FROM s GROUP BY state) z),
    'amounts', (SELECT coalesce(jsonb_object_agg(state, n), '{}'::jsonb) FROM (SELECT state, sum(amount) n FROM s GROUP BY state) z),
    'sync', (SELECT jsonb_build_object('last_ok_at', last_ok_at, 'last_error', last_error) FROM public.payment_inbox_sync_state),
    'latest', (SELECT jsonb_build_object('upi', max(received_at) FILTER (WHERE method IS DISTINCT FROM 'CARD'), 'card', max(received_at) FILTER (WHERE method = 'CARD')) FROM public.payment_inbox_payments),
    'rows', (SELECT coalesce(jsonb_agg(jsonb_build_object(
        'id', pg.id, 'source', pg.source, 'method', pg.method, 'reference_no', pg.reference_no, 'source_ref', pg.source_ref, 'amount', pg.amount,
        'received_at', pg.received_at, 'payer_name', pg.payer_name, 'payer_vpa', pg.payer_vpa, 'payer_phone', pg.phone10, 'masked_card', pg.masked_card,
        'card_network', pg.card_network, 'auth_code', pg.auth_code, 'terminal_id', pg.terminal_id, 'state', pg.state, 'link_id', pg.link_id,
        'used_by', pg.used_by, 'used_at', pg.used_at, 'conflict', pg.conflict, 'ignore_reason', pg.ignore_reason,
        'used', CASE WHEN pg.used_id IS NOT NULL THEN public._payment_inbox_target_json(pg.used_kind, pg.used_id) END,
        'suggestion', CASE WHEN t.pid IS NOT NULL THEN public._payment_inbox_target_json(t.kind, t.tid)
            || jsonb_build_object('score', t.score, 'others', t.n - 1, 'reasons', to_jsonb(array_remove(ARRAY[
                 CASE WHEN t.by_phone THEN 'Phone' END, CASE WHEN t.by_name THEN 'Name' END, CASE WHEN t.by_amount THEN 'Amount' END], NULL))) END)
        ORDER BY pg.received_at DESC, pg.id), '[]'::jsonb) FROM pg LEFT JOIN top t ON t.pid = pg.id)) INTO v;
  RETURN v;
END $$;

-- Files a payment can go to: with no search, everything with the same amount due or the same phone.
CREATE OR REPLACE FUNCTION public.payment_inbox_payment_candidates(p_payment_id uuid, p_search text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE p public.payment_inbox_payments%ROWTYPE; v_q text := lower(nullif(btrim(p_search), '')); v_ph text; v jsonb;
BEGIN
  PERFORM public._payment_inbox_require(false);
  SELECT * INTO p FROM public.payment_inbox_payments WHERE id = p_payment_id;
  IF NOT FOUND THEN RETURN '[]'::jsonb; END IF;
  v_ph := public._payment_inbox_payment_phone(p);
  SELECT coalesce(jsonb_agg(to_jsonb(q) - 'ord' ORDER BY q.ord, q.invoice_date DESC NULLS LAST), '[]'::jsonb) INTO v FROM (
    SELECT d.*, CASE WHEN d.phone = v_ph THEN 0 ELSE 1 END + CASE WHEN abs(d.due - p.amount) <= 1 THEN 0 ELSE 2 END AS ord,
           to_jsonb(array_remove(ARRAY[CASE WHEN d.phone = v_ph THEN 'Phone' END, CASE WHEN abs(d.due - p.amount) <= 1 THEN 'Amount' END], NULL)) AS reasons
      FROM public._payment_inbox_dues() d
     WHERE CASE WHEN v_q IS NULL THEN d.phone = v_ph OR abs(d.due - p.amount) <= 1
                ELSE position(v_q in lower(concat_ws(' ', d.job_card_no, d.reg_number, public._recon_reg_norm(d.reg_number), d.customer_name, d.phone, d.invoice_number))) > 0 END
     ORDER BY 11, d.invoice_date DESC NULLS LAST LIMIT 20) q;
  RETURN v;
END $$;

CREATE OR REPLACE FUNCTION public.payment_inbox_link_payment(p_payment_id uuid, p_kind text, p_target_id bigint, p_reason text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp SET row_security = off AS $$
DECLARE
  p public.payment_inbox_payments%ROWTYPE;
  v_state text; v_due numeric; v_mode text; v_ref text; v_date date; v_line bigint; v_actor text;
  v_reason text := nullif(btrim(p_reason), ''); v_out jsonb; v_link bigint; v_max bigint;
BEGIN
  PERFORM public._payment_inbox_require(true);
  SELECT * INTO p FROM public.payment_inbox_payments WHERE id = p_payment_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Payment not found' USING ERRCODE = 'P0002'; END IF;
  SELECT r.state INTO v_state FROM public._payment_inbox_payment_rows() r WHERE r.id = p.id;
  IF v_state <> 'open' THEN
    RAISE EXCEPTION 'This payment is already used or closed. Refresh the list.' USING ERRCODE = '23514';
  END IF;
  SELECT d.due INTO v_due FROM public._payment_inbox_dues() d WHERE d.kind = p_kind AND d.id = p_target_id;
  IF v_due IS NULL THEN
    RAISE EXCEPTION 'Nothing is due from the customer on this file' USING ERRCODE = '23514';
  END IF;
  IF p.amount > v_due + 1 AND v_reason IS NULL THEN
    RAISE EXCEPTION 'The payment (₹%) is more than the amount due (₹%). Write a reason to post it.', p.amount, v_due USING ERRCODE = '23514';
  END IF;

  v_mode := CASE WHEN p.method = 'CARD' THEN 'card' ELSE 'upi' END;
  v_ref := CASE WHEN v_mode = 'card' THEN coalesce(nullif(btrim(p.auth_code), ''), p.reference_no) ELSE coalesce(p.source_ref, p.reference_no) END;
  v_date := (p.received_at AT TIME ZONE 'Asia/Kolkata')::date;
  SELECT a.actor_email INTO v_actor FROM public._bodyshop_settlement_actor() a;

  IF p_kind = 'bodyshop' THEN
    SELECT coalesce(max(l.id), 0) INTO v_max FROM public.bodyshop_settlement_lines l WHERE l.repair_card_id = p_target_id;
    PERFORM public.add_bodyshop_settlement_line(
      p_repair_card_id := p_target_id::integer, p_party := 'customer', p_line_type := 'receipt', p_component := 'CUSTOMER',
      p_amount := p.amount, p_txn_date := v_date, p_reference := v_ref,
      p_remarks := concat_ws(' · ', 'Payment Inbox', v_reason), p_payment_mode := v_mode);
    SELECT l.id INTO v_line FROM public.bodyshop_settlement_lines l
     WHERE l.repair_card_id = p_target_id AND l.id > v_max AND l.party = 'customer' AND l.line_type = 'receipt'
     ORDER BY l.id LIMIT 1;
  ELSIF p_kind = 'mechanical' THEN
    v_out := public.accounts_capture_payment(p_target_id, jsonb_build_array(jsonb_build_object(
      'mode', v_mode, 'amount', p.amount, 'reference', v_ref, 'payment_received_date', v_date, 'remark', 'Payment Inbox')), v_reason);
    v_line := (v_out #>> '{line_ids,0}')::bigint;
  ELSE
    RAISE EXCEPTION 'unknown file type' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.payment_inbox_payment_links (payment_id, target_kind, target_id, line_id, amount, note, created_by)
  VALUES (p.id, p_kind, p_target_id, v_line, p.amount, v_reason, v_actor) RETURNING id INTO v_link;
  RETURN jsonb_build_object('link_id', v_link, 'target', public._payment_inbox_target_json(p_kind, p_target_id));
END $$;

CREATE OR REPLACE FUNCTION public.payment_inbox_unlink_payment(p_link_id bigint, p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp SET row_security = off AS $$
DECLARE k public.payment_inbox_payment_links%ROWTYPE; v_actor text;
BEGIN
  PERFORM public._payment_inbox_require(true);
  IF nullif(btrim(p_reason), '') IS NULL THEN RAISE EXCEPTION 'Write a reason' USING ERRCODE = '23514'; END IF;
  SELECT * INTO k FROM public.payment_inbox_payment_links WHERE id = p_link_id FOR UPDATE;
  IF NOT FOUND OR k.undone_at IS NOT NULL THEN RAISE EXCEPTION 'Already undone' USING ERRCODE = '23514'; END IF;
  IF k.target_kind = 'bodyshop' THEN
    PERFORM public.reverse_bodyshop_settlement_line(k.line_id, 'Payment Inbox: ' || btrim(p_reason));
  ELSE
    PERFORM public.accounts_void_payment_line(k.line_id, 'Payment Inbox: ' || btrim(p_reason));
  END IF;
  SELECT a.actor_email INTO v_actor FROM public._bodyshop_settlement_actor() a;
  UPDATE public.payment_inbox_payment_links SET undone_at = now(), undone_by = v_actor WHERE id = k.id;
END $$;

-- p_ignored false brings the payment back.
CREATE OR REPLACE FUNCTION public.payment_inbox_set_ignored(p_payment_id uuid, p_ignored boolean, p_reason text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_actor text;
BEGIN
  PERFORM public._payment_inbox_require(true);
  SELECT a.actor_email INTO v_actor FROM public._bodyshop_settlement_actor() a;
  UPDATE public.payment_inbox_payments
     SET ignored_at = CASE WHEN p_ignored THEN now() END, ignored_by = v_actor,
         ignore_reason = CASE WHEN p_ignored THEN coalesce(nullif(btrim(p_reason), ''), 'Not a service payment') END
   WHERE id = p_payment_id;
END $$;

-- --------------------------------------------------------------------------------------------- grants
DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname FROM pg_proc p
            WHERE p.pronamespace = 'public'::regnamespace AND (p.proname LIKE 'payment\_inbox\_%' OR p.proname LIKE '\_payment\_inbox\_%') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.sig);
    IF f.proname LIKE 'payment\_inbox\_%' AND f.proname NOT IN ('payment_inbox_sync_tick', 'payment_inbox_token_sha256') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.sig);
    END IF;
  END LOOP;
END $$;

SELECT cron.schedule('payment-inbox-sync', '30 seconds', 'SELECT public.payment_inbox_sync_tick()');

COMMIT;
