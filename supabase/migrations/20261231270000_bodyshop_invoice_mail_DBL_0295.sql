-- DBL-0295: Repair Tracker. "Send mail to insurance company & surveyor" once the invoice is made and the
-- delivery order (DO) is pending.
--   1. bodyshop_surveyor_emails: new kind 'invoice_do' next to 'reinspection'. Step 6 ticks itself only from
--      'reinspection' rows, so the invoice mail never ticks the re-inspection item.
--   2. settings_insurance_companies.claim_email: the insurer's claim address(es), comma separated.
--   3. bodyshop_step_config.surveyor_mail: {"cc": ["…"], "reply_to": "…", "auto": true, "auto_from": "…"}. The addresses are data,
--      set on the database, never in this file (public repository).
--   4. bodyshop_log_surveyor_email: new last argument p_kind (default 'reinspection', so older clients keep working).
--   5. bodyshop_invoice_mail_defaults(card): insurer address, CC and reply-to for people who may send for the car.
--   6. bodyshop_surveyor_email_pick / _suggestion: the surveyor's address now needs phone AND a matching name (two
--      surveyors can share a phone), and a surveyor with one address per insurer gets the one of the car's insurer.
--   7. Automatic sending: bodyshop_invoice_mail_auto (state per car), _due / _claim / _finish for the edge function
--      bodyshop-invoice-mail, and a 5-minute cron tick. Off until bodyshop_step_config.surveyor_mail has
--      "auto": true and "auto_from"; only invoices dated and uploaded from then on are mailed, never the backlog.
-- No existing row is changed. Re-runnable.
-- Rollback: supabase/sql_checks/rollback/bodyshop_invoice_mail_rollback_DBL_0295.sql

SET LOCAL lock_timeout = '10s';

ALTER TABLE public.bodyshop_surveyor_emails DROP CONSTRAINT IF EXISTS bodyshop_surveyor_emails_kind_check;
ALTER TABLE public.bodyshop_surveyor_emails ADD CONSTRAINT bodyshop_surveyor_emails_kind_check
  CHECK (kind IN ('reinspection', 'invoice_do'));

ALTER TABLE public.settings_insurance_companies ADD COLUMN IF NOT EXISTS claim_email text;
COMMENT ON COLUMN public.settings_insurance_companies.claim_email IS
  'Claim mailbox of the insurer (comma separated when several); filled in on the invoice / DO mail. DBL-0295.';

ALTER TABLE public.bodyshop_step_config ADD COLUMN IF NOT EXISTS surveyor_mail jsonb NOT NULL DEFAULT '{}'::jsonb;
COMMENT ON COLUMN public.bodyshop_step_config.surveyor_mail IS
  'Invoice / DO mail to insurer and surveyor: {"cc": [addresses], "reply_to": address}. DBL-0295.';

-- One function only: with the old 8-argument version left in place a call without p_kind would be ambiguous.
DROP FUNCTION IF EXISTS public.bodyshop_log_surveyor_email(integer, text, text[], text[], text, text, jsonb, text);
CREATE OR REPLACE FUNCTION public.bodyshop_log_surveyor_email(
  p_card_id integer, p_status text, p_to text[], p_cc text[], p_subject text, p_body_text text,
  p_attachments jsonb, p_error text DEFAULT NULL, p_kind text DEFAULT 'reinspection'
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path TO 'public' AS $$
DECLARE
  k public.bodyshop_repair_cards;
  v_to text[];
  v_cc text[];
  v_id bigint;
BEGIN
  SELECT * INTO k FROM public.bodyshop_repair_cards WHERE id = p_card_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'Repair card not found.'); END IF;
  IF NOT (public.bodyshop_step_can_act(p_card_id, 6) OR public.bodyshop_step_can_act(p_card_id, 7)) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'You do not have permission to email the surveyor for this car.');
  END IF;
  IF p_status IS NULL OR p_status NOT IN ('sent', 'failed') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Unknown email status.');
  END IF;
  IF p_kind IS NULL OR p_kind NOT IN ('reinspection', 'invoice_do') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Unknown email type.');
  END IF;
  SELECT coalesce(array_agg(DISTINCT lower(btrim(x))), '{}') INTO v_to FROM unnest(coalesce(p_to, '{}')) x WHERE btrim(x) <> '';
  SELECT coalesce(array_agg(DISTINCT lower(btrim(x))), '{}') INTO v_cc FROM unnest(coalesce(p_cc, '{}')) x WHERE btrim(x) <> '';
  IF cardinality(v_to) = 0 OR EXISTS (SELECT 1 FROM unnest(v_to || v_cc) x WHERE x !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Enter valid email addresses.');
  END IF;
  IF btrim(coalesce(p_subject, '')) = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'The email needs a subject.');
  END IF;
  IF p_attachments IS NOT NULL AND jsonb_typeof(p_attachments) <> 'array' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Attachments must be a list.');
  END IF;

  INSERT INTO public.bodyshop_surveyor_emails (repair_card_id, kind, status, to_emails, cc_emails, subject, body_text,
                                              attachments, surveyor_name, surveyor_contact, error, sent_by)
  VALUES (p_card_id, p_kind, p_status, v_to, v_cc, btrim(p_subject), left(p_body_text, 20000),
          coalesce(p_attachments, '[]'::jsonb), k.surveyor_name, k.surveyor_contact,
          CASE WHEN p_status = 'failed' THEN left(coalesce(p_error, 'Unknown error'), 2000) END, auth.uid())
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('ok', true, 'id', v_id);
END $$;
REVOKE ALL ON FUNCTION public.bodyshop_log_surveyor_email(integer, text, text[], text[], text, text, jsonb, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bodyshop_log_surveyor_email(integer, text, text[], text[], text, text, jsonb, text, text) TO authenticated;

-- SECURITY DEFINER because Accounts may send but cannot read bodyshop_step_config; the first check limits it to
-- people who may send for this car.
CREATE OR REPLACE FUNCTION public.bodyshop_invoice_mail_defaults(p_card_id integer)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_company text;
  v_mail text;
  v_cfg jsonb;
BEGIN
  IF NOT coalesce(public.bodyshop_step_can_act(p_card_id, 6) OR public.bodyshop_step_can_act(p_card_id, 7), false) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'You do not have permission to send this mail for this car.');
  END IF;
  SELECT btrim(insurance_company) INTO v_company FROM public.bodyshop_repair_cards WHERE id = p_card_id;
  SELECT nullif(btrim(s.claim_email), '') INTO v_mail FROM public.settings_insurance_companies s
   WHERE s.id = public.resolve_settings_insurance_company_id(v_company);   -- knows the insurer's other spellings
  SELECT c.surveyor_mail INTO v_cfg FROM public.bodyshop_step_config c WHERE c.id = 1;
  RETURN jsonb_build_object('ok', true, 'insurer_email', v_mail,
    'cc', CASE WHEN jsonb_typeof(v_cfg->'cc') = 'array' THEN v_cfg->'cc' ELSE '[]'::jsonb END,
    'reply_to', nullif(btrim(v_cfg->>'reply_to'), ''));
END $$;
REVOKE ALL ON FUNCTION public.bodyshop_invoice_mail_defaults(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bodyshop_invoice_mail_defaults(integer) TO authenticated;

-- ── 6. Which surveyor address ───────────────────────────────────────────────
-- Name parts without titles, vowels and doubled letters, so "Mahesh Kandera" = "MAHESH KANDIRA" while
-- "Amit Sharma" <> "Amit Agarwal".
CREATE OR REPLACE FUNCTION public.bodyshop_surveyor_name_parts(p text)
RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $$
  SELECT coalesce(array_agg(left(w, 1) || regexp_replace(regexp_replace(translate(substr(w, 2), 'w', 'v'), '[aeiouyh]', '', 'g'), '(.)\1+', '\1', 'g') ORDER BY o), '{}')
    FROM regexp_split_to_table(btrim(regexp_replace(lower(coalesce(p, '')), '[^a-z]+', ' ', 'g')), ' ') WITH ORDINALITY t(w, o)
   WHERE w <> '' AND w NOT IN ('ji', 'mr', 'mrs', 'shri', 'sir', 'dr')
$$;

-- Internal (cron and the suggestion below). confident = may be used without a person checking it.
CREATE OR REPLACE FUNCTION public.bodyshop_surveyor_email_pick(p_name text, p_phone text, p_insurer text)
RETURNS TABLE (email text, confident boolean) LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path TO 'public' AS $$
DECLARE
  v_phone text := right(regexp_replace(coalesce(p_phone, ''), '\D', '', 'g'), 10);
  v_parts text[] := public.bodyshop_surveyor_name_parts(p_name);
  v_key text;      -- car's insurer, letters only: 'futuregenerali'
  v_first text;    -- its first word: 'future'
BEGIN
  SELECT regexp_replace(lower(s.display_name), '[^a-z]', '', 'g'), lower(split_part(btrim(s.display_name), ' ', 1)) INTO v_key, v_first
    FROM public.settings_insurance_companies s WHERE s.id = public.resolve_settings_insurance_company_id(p_insurer);
  IF v_key IS NULL THEN   -- usual typing on the cards that the insurer list does not know
    IF p_insurer ~* 'future\s*gen' THEN v_key := 'futuregenerali'; v_first := 'future';
    ELSIF p_insurer ~* 'gen[a-z]*\s*cent' THEN v_key := 'generalicentral'; v_first := 'generali';
    END IF;
  END IF;

  RETURN QUERY
  WITH m AS (
    SELECT btrim(l.surveyor_email) AS mail, l.id, l.updated_at,
           regexp_replace(split_part(split_part(lower(btrim(l.surveyor_email)), '@', 2), '.', 1), '[^a-z]', '', 'g') AS dom,
           public.bodyshop_surveyor_name_parts(l.surveyor_name) AS parts,
           right(regexp_replace(coalesce(l.surveyor_contact_number, ''), '\D', '', 'g'), 10) AS phone
      FROM public.settings_bodyshop_surveyors l
     WHERE btrim(coalesce(l.surveyor_email, '')) LIKE '%_@_%._%'
  ), n AS (
    SELECT m.*, length(v_phone) = 10 AND m.phone = v_phone AS same_phone,
           length(v_phone) = 10 AND length(m.phone) = 10 AND m.phone <> v_phone AS other_phone,
           array_to_string(m.parts, '') = array_to_string(v_parts, '') AS same_name
      FROM m
  ), ok AS (
    SELECT n.mail, n.id, n.updated_at, n.same_name, NOT n.other_phone AS sure,
           v_key IS NOT NULL AND n.dom LIKE v_key || '%' AS own_insurer
      FROM n
     WHERE ((n.same_phone AND (cardinality(v_parts) = 0 OR n.same_name OR v_parts <@ n.parts OR n.parts <@ v_parts))
            OR (cardinality(v_parts) > 0 AND NOT n.same_phone
                AND (n.same_name OR (cardinality(v_parts) >= 2 AND NOT n.other_phone AND v_parts <@ n.parts))))
       -- an address at another insurer is never used for this insurer's car
       AND (v_key IS NULL OR n.dom LIKE v_key || '%' OR NOT EXISTS (
             SELECT 1 FROM public.settings_insurance_companies o
              WHERE regexp_replace(lower(o.display_name), '[^a-z]', '', 'g') <> v_key
                AND (n.dom LIKE regexp_replace(lower(o.display_name), '[^a-z]', '', 'g') || '%'
                     OR (length(split_part(btrim(o.display_name), ' ', 1)) >= 3
                         AND lower(split_part(btrim(o.display_name), ' ', 1)) <> v_first
                         AND n.dom LIKE lower(split_part(btrim(o.display_name), ' ', 1)) || '%'))))
  ), top AS (
    SELECT ok.*, rank() OVER (ORDER BY ok.own_insurer DESC, ok.sure DESC, ok.same_name DESC) AS r FROM ok
  )
  SELECT t.mail,
         t.sure AND (SELECT count(DISTINCT lower(x.mail)) FROM top x WHERE x.r = 1) = 1
         -- insurer not known: sure only with one address that is not at some insurer
         AND (v_key IS NOT NULL OR ((SELECT count(DISTINCT lower(x.mail)) FROM top x) = 1 AND NOT EXISTS (
               SELECT 1 FROM public.settings_insurance_companies o
                WHERE length(split_part(btrim(o.display_name), ' ', 1)) >= 3
                  AND split_part(lower(t.mail), '@', 2) LIKE lower(split_part(btrim(o.display_name), ' ', 1)) || '%')))
    FROM top t WHERE t.r = 1 ORDER BY t.updated_at DESC NULLS LAST, t.id DESC LIMIT 1;
END $$;
REVOKE ALL ON FUNCTION public.bodyshop_surveyor_email_pick(text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bodyshop_surveyor_email_pick(text, text, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.bodyshop_surveyor_email_suggestion(p_card_id integer)
RETURNS TABLE (email text, source text, surveyor_name text, surveyor_contact text)
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path TO 'public' AS $$
DECLARE
  k public.bodyshop_repair_cards;
  v_email text;
BEGIN
  SELECT * INTO k FROM public.bodyshop_repair_cards WHERE id = p_card_id;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT p.email INTO v_email FROM public.bodyshop_surveyor_email_pick(k.surveyor_name, k.surveyor_contact, k.insurance_company) p;
  IF v_email IS NOT NULL THEN
    RETURN QUERY SELECT v_email, 'surveyor_list'::text, k.surveyor_name, k.surveyor_contact;
    RETURN;
  END IF;
  -- same surveyor (phone and name) and same insurer; invoice mails also go to the insurer, so they are no source
  SELECT e.to_emails[1] INTO v_email
    FROM public.bodyshop_surveyor_emails e JOIN public.bodyshop_repair_cards o ON o.id = e.repair_card_id
   WHERE e.status = 'sent' AND e.kind = 'reinspection'
     AND lower(btrim(coalesce(e.surveyor_name, ''))) = lower(btrim(coalesce(k.surveyor_name, '')))
     AND right(regexp_replace(coalesce(e.surveyor_contact, ''), '\D', '', 'g'), 10) = right(regexp_replace(coalesce(k.surveyor_contact, ''), '\D', '', 'g'), 10)
     AND btrim(coalesce(k.surveyor_name, '') || coalesce(k.surveyor_contact, '')) <> ''
     AND lower(btrim(coalesce(o.insurance_company, ''))) = lower(btrim(coalesce(k.insurance_company, '')))
   ORDER BY e.created_at DESC LIMIT 1;
  RETURN QUERY SELECT v_email, CASE WHEN v_email IS NULL THEN 'none' ELSE 'last_used' END, k.surveyor_name, k.surveyor_contact;
END $$;

-- ── 7. Automatic sending ────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.bodyshop_invoice_mail_auto (
  repair_card_id integer PRIMARY KEY REFERENCES public.bodyshop_repair_cards(id) ON DELETE CASCADE,
  status text NOT NULL CHECK (status IN ('waiting', 'sending', 'sent', 'failed')),
  attempts integer NOT NULL DEFAULT 0,
  next_try_at timestamptz NOT NULL DEFAULT now(),
  note text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.bodyshop_invoice_mail_auto IS
  'Automatic invoice / DO mail per car: waiting (no address yet, see note), sending, sent, failed. Written only by the sender. DBL-0295.';
ALTER TABLE public.bodyshop_invoice_mail_auto ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS bodyshop_invoice_mail_auto_select ON public.bodyshop_invoice_mail_auto;
CREATE POLICY bodyshop_invoice_mail_auto_select ON public.bodyshop_invoice_mail_auto FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.bodyshop_repair_cards c WHERE c.id = repair_card_id));
REVOKE ALL ON public.bodyshop_invoice_mail_auto FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.bodyshop_invoice_mail_auto TO authenticated;
GRANT ALL ON public.bodyshop_invoice_mail_auto TO service_role;

-- Cars whose invoice mail should go now, with the addresses found (to_emails empty = nobody to send to).
CREATE OR REPLACE FUNCTION public.bodyshop_invoice_mail_due()
RETURNS TABLE (card_id integer, to_emails text[]) LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  WITH cfg AS (
    SELECT (c.surveyor_mail->>'auto_from')::timestamptz AS since FROM public.bodyshop_step_config c
     WHERE c.id = 1 AND c.surveyor_mail->>'auto' = 'true' AND c.surveyor_mail->>'auto_from' IS NOT NULL
  )
  SELECT k.id, ARRAY(
           SELECT DISTINCT lower(btrim(x)) FROM (
             SELECT p.email AS x FROM public.bodyshop_surveyor_email_pick(k.surveyor_name, k.surveyor_contact, k.insurance_company) p WHERE p.confident
             UNION ALL
             SELECT unnest(string_to_array(i.claim_email, ',')) FROM public.settings_insurance_companies i
              WHERE i.id = public.resolve_settings_insurance_company_id(k.insurance_company)
           ) a WHERE btrim(x) ~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' ORDER BY 1)
    FROM cfg
    JOIN public.bodyshop_repair_card_documents d ON d.doc_key = 'doc_invoice' AND d.uploaded_at >= cfg.since
     AND d.uploaded_at <= now() - interval '10 minutes'          -- time to replace a wrong file
    JOIN public.bodyshop_repair_cards k ON k.id = d.repair_card_id
    JOIN LATERAL (SELECT * FROM public.bodyshop_settlements s WHERE s.repair_card_id = k.id ORDER BY s.updated_at DESC NULLS LAST LIMIT 1) s ON true
    LEFT JOIN public.bodyshop_invoice_mail_auto q ON q.repair_card_id = k.id
   WHERE k.overall_status = 'active' AND coalesce(k.payment_type, 'insurance') = 'insurance'
     AND lower(btrim(coalesce(k.customer_type, ''))) NOT IN ('cash', 'foc')
     AND btrim(coalesce(s.invoice_number, '')) <> '' AND coalesce(s.invoice_amount, 0) > 0
     AND s.invoice_date >= (cfg.since AT TIME ZONE 'Asia/Kolkata')::date
     AND s.updated_at <= now() - interval '10 minutes'
     AND s.do_amount IS NULL AND k.do_amount IS NULL
     AND NOT EXISTS (SELECT 1 FROM public.bodyshop_surveyor_emails e WHERE e.repair_card_id = k.id AND e.kind = 'invoice_do' AND e.status = 'sent')
     AND (q.repair_card_id IS NULL OR q.status = 'waiting'
          OR (q.status = 'failed' AND q.attempts < 4 AND q.next_try_at <= now())
          OR (q.status = 'sending' AND q.attempts < 4 AND q.updated_at < now() - interval '15 minutes'))
$$;

-- Everything one mail needs.
CREATE OR REPLACE FUNCTION public.bodyshop_invoice_mail_job(p_card_id integer, p_to text[])
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  k public.bodyshop_repair_cards;
  s public.bodyshop_settlements;
  v_cfg jsonb;
BEGIN
  SELECT surveyor_mail INTO v_cfg FROM public.bodyshop_step_config WHERE id = 1;
  SELECT * INTO k FROM public.bodyshop_repair_cards WHERE id = p_card_id;
  SELECT * INTO s FROM public.bodyshop_settlements x WHERE x.repair_card_id = p_card_id ORDER BY x.updated_at DESC NULLS LAST LIMIT 1;
  RETURN jsonb_build_object(
      'card_id', k.id, 'to', to_jsonb(p_to), 'cc', coalesce(v_cfg->'cc', '[]'::jsonb), 'reply_to', v_cfg->>'reply_to',
      'reg_number', k.reg_number, 'job_card_no', k.job_card_no, 'customer_name', k.customer_name,
      'insurance_company', k.insurance_company, 'claim_no', k.claim_intimation_no,
      'invoice_number', s.invoice_number, 'invoice_date', s.invoice_date, 'invoice_amount', s.invoice_amount,
      'invoice', (SELECT to_jsonb(d) FROM (SELECT storage_bucket, storage_path, drive_url, drive_file_id, file_name, file_size_bytes AS bytes
                    FROM public.bodyshop_repair_card_documents WHERE repair_card_id = k.id AND doc_key = 'doc_invoice' ORDER BY uploaded_at DESC LIMIT 1) d),
      'photos', coalesce((SELECT jsonb_agg(to_jsonb(p)) FROM (
          (SELECT 'after' AS "when", ph.id, ph.storage_bucket, ph.storage_path, ph.drive_url, ph.drive_file_id, ph.file_size_bytes AS bytes
             FROM public.bodyshop_floor_role_daily_logs l JOIN public.bodyshop_floor_role_daily_log_photos ph ON ph.log_id = l.id
            WHERE l.repair_card_id = k.id OR (btrim(coalesce(k.job_card_no, '')) <> '' AND upper(btrim(l.job_card_number)) = upper(btrim(k.job_card_no)))
            ORDER BY ph.created_at DESC LIMIT 20)
          UNION ALL
          (SELECT 'before', v.id, v.storage_bucket, v.storage_path, v.drive_url, v.drive_file_id, v.file_size_bytes
             FROM public.bodyshop_intake_vehicle_photos v WHERE v.repair_card_id = k.id ORDER BY v.uploaded_at LIMIT 8)) p), '[]'::jsonb));
END $$;

-- Takes up to p_limit cars for sending and returns all the mail needs. Two runs never take the same car.
CREATE OR REPLACE FUNCTION public.bodyshop_invoice_mail_claim(p_limit integer DEFAULT 3)
RETURNS SETOF jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  r record;
  v_test jsonb;
  v_n integer := 0;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtext('bodyshop_invoice_mail_claim')) THEN RETURN; END IF;
  -- One trial: surveyor_mail.test = {"card_id": 1, "to": "me@…"} mails that car to that address only, and logs nothing.
  SELECT surveyor_mail->'test' INTO v_test FROM public.bodyshop_step_config WHERE id = 1;
  IF v_test IS NOT NULL THEN
    UPDATE public.bodyshop_step_config SET surveyor_mail = surveyor_mail - 'test' WHERE id = 1;
    RETURN NEXT public.bodyshop_invoice_mail_job((v_test->>'card_id')::integer, ARRAY[v_test->>'to']) || '{"test": true, "cc": []}'::jsonb;
    RETURN;
  END IF;
  FOR r IN SELECT * FROM public.bodyshop_invoice_mail_due() LOOP
    IF cardinality(r.to_emails) = 0 THEN
      INSERT INTO public.bodyshop_invoice_mail_auto AS q (repair_card_id, status, note)
      VALUES (r.card_id, 'waiting', 'No sure email for this surveyor and insurance company. Add it in Settings, or send by hand.')
      ON CONFLICT (repair_card_id) DO UPDATE SET status = 'waiting', note = excluded.note, updated_at = now() WHERE q.status <> 'waiting';
      CONTINUE;
    END IF;
    EXIT WHEN v_n >= p_limit;
    v_n := v_n + 1;
    INSERT INTO public.bodyshop_invoice_mail_auto AS q (repair_card_id, status, attempts) VALUES (r.card_id, 'sending', 1)
    ON CONFLICT (repair_card_id) DO UPDATE SET status = 'sending', attempts = q.attempts + 1, note = NULL, updated_at = now();
    RETURN NEXT public.bodyshop_invoice_mail_job(r.card_id, r.to_emails);
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.bodyshop_invoice_mail_finish(
  p_card_id integer, p_to text[], p_cc text[], p_subject text, p_body_text text, p_attachments jsonb, p_error text DEFAULT NULL
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  INSERT INTO public.bodyshop_surveyor_emails (repair_card_id, kind, status, to_emails, cc_emails, subject, body_text, attachments,
                                               surveyor_name, surveyor_contact, error, sent_by)
  SELECT k.id, 'invoice_do', CASE WHEN p_error IS NULL THEN 'sent' ELSE 'failed' END, p_to, coalesce(p_cc, '{}'), p_subject,
         left(p_body_text, 20000), coalesce(p_attachments, '[]'::jsonb), k.surveyor_name, k.surveyor_contact, left(p_error, 2000), NULL
    FROM public.bodyshop_repair_cards k WHERE k.id = p_card_id;
  UPDATE public.bodyshop_invoice_mail_auto SET
      status = CASE WHEN p_error IS NULL THEN 'sent' ELSE 'failed' END,
      note = CASE WHEN p_error IS NOT NULL THEN 'Automatic mail failed: ' || left(p_error, 300) END,
      next_try_at = now() + attempts * interval '30 minutes', updated_at = now()
   WHERE repair_card_id = p_card_id;
END $$;

-- Calls the sender only when there is something to do.
CREATE OR REPLACE FUNCTION public.bodyshop_invoice_mail_tick()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.bodyshop_invoice_mail_due() d LEFT JOIN public.bodyshop_invoice_mail_auto q ON q.repair_card_id = d.card_id
                  WHERE cardinality(d.to_emails) > 0 OR q.repair_card_id IS NULL) THEN RETURN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net') THEN RETURN; END IF;
  PERFORM net.http_post(
    url := 'https://jmdndcphkmaljhwgzqxq.supabase.co/functions/v1/bodyshop-invoice-mail',
    headers := jsonb_build_object('Content-Type', 'application/json'), body := '{}'::jsonb, timeout_milliseconds := 120000);
END $$;

REVOKE ALL ON FUNCTION public.bodyshop_invoice_mail_due() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.bodyshop_invoice_mail_job(integer, text[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.bodyshop_invoice_mail_claim(integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.bodyshop_invoice_mail_finish(integer, text[], text[], text, text, jsonb, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.bodyshop_invoice_mail_tick() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bodyshop_invoice_mail_due() TO service_role;
GRANT EXECUTE ON FUNCTION public.bodyshop_invoice_mail_claim(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.bodyshop_invoice_mail_finish(integer, text[], text[], text, text, jsonb, text) TO service_role;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule('bodyshop-invoice-mail-tick', '*/5 * * * *', 'SELECT public.bodyshop_invoice_mail_tick();');
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
