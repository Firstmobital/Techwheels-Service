-- Only what DBL-0396 touches, with the columns and rules of production.
DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE ROLE service_role; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE SCHEMA auth;
GRANT USAGE ON SCHEMA auth, public TO authenticated, anon, service_role;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid', true), '')::uuid $$;
CREATE FUNCTION is_admin() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
CREATE FUNCTION has_module_modify(text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT coalesce(current_setting('test.may', true), '') = 'yes' $$;
CREATE TABLE insurance_recon_settings (key text PRIMARY KEY, value text, updated_at timestamptz DEFAULT now());
CREATE TABLE audit_logs (actor_id uuid, action text, resource_type text, resource_id text, details jsonb);
CREATE TABLE settings_insurance_companies (id bigint PRIMARY KEY, display_name text, claim_email text, intimation_email text, is_active boolean DEFAULT true);
CREATE TABLE settings_bodyshop_surveyors (id serial, surveyor_name text, surveyor_contact_number text, surveyor_email text);
CREATE TABLE bodyshop_repair_cards (id integer PRIMARY KEY, job_card_no text, reg_number text, insurance_company text, insurance_policy_no text, claim_intimation_no text,
  surveyor_name text, surveyor_contact text, surveyor_email text, overall_status text DEFAULT 'delivered');
CREATE TABLE bodyshop_settlements (repair_card_id integer, invoice_number text, invoice_date date, do_amount numeric, insurance_due_amount numeric, do_recovery_remark text, updated_by text, updated_at timestamptz);
CREATE TABLE bodyshop_settlement_lines (repair_card_id integer, amount numeric, is_reversed boolean DEFAULT false, party text, line_type text);
CREATE TABLE bodyshop_insurer_identity (repair_card_id integer, business_company_id bigint);
CREATE TABLE bodyshop_repair_card_documents (repair_card_id integer, doc_key text, storage_bucket text, storage_path text, file_name text, drive_file_id text, drive_url text);
CREATE TABLE bodyshop_insurance_recovery_state (repair_card_id integer PRIMARY KEY, recovery_thread_message_id text, sent_count integer NOT NULL DEFAULT 0, last_sent_at timestamptz, sending_until timestamptz, updated_at timestamptz DEFAULT now());
CREATE TABLE bodyshop_surveyor_emails (id bigserial, repair_card_id integer, kind text, status text, to_emails text[], cc_emails text[], subject text, body_text text, attachments jsonb, error text, sent_by uuid,
  created_at timestamptz DEFAULT now(), gmail_message_id text, gmail_in_reply_to text);
CREATE TABLE gmail_messages (id bigserial PRIMARY KEY, mailbox text DEFAULT 'bodyshop.techwheels@gmail.com', gmail_message_id text, gmail_thread_id text, rfc_message_id text, from_name text, from_address text,
  to_addresses jsonb, cc_addresses jsonb, subject text, received_at timestamptz, labels text[], is_sent boolean DEFAULT false, body_text text, body_html text, status text DEFAULT 'stored');
CREATE TABLE gmail_attachments (message_id bigint, position integer, file_name text, content_type text, size_bytes bigint, storage_bucket text, storage_path text);
CREATE FUNCTION resolve_settings_insurance_company_id(p text) RETURNS bigint LANGUAGE sql STABLE AS $$ SELECT id FROM public.settings_insurance_companies WHERE display_name = p $$;
CREATE FUNCTION normalize_insurer_for_recon(p text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT p $$;
CREATE FUNCTION normalize_insurance_claim_no(p text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT nullif(upper(regexp_replace(coalesce(p, ''), '[^0-9A-Za-z]', '', 'g')), '') $$;
-- records what the mail reader hands over
CREATE TABLE test_events (id bigserial, payload jsonb);
-- production refuses any other source_system
ALTER TABLE test_events ADD CHECK (payload->>'source_system' IN ('chatgpt_dot', 'xlsx_upload', 'manual'));
CREATE FUNCTION ingest_insurance_recon_event(p jsonb) RETURNS jsonb LANGUAGE sql AS $$ INSERT INTO public.test_events (payload) VALUES (p) RETURNING jsonb_build_object('event_id', id) $$;
CREATE FUNCTION bodyshop_mail_list(p text) RETURNS text[] LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN bool_and(x ~ '^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$') IS NOT FALSE THEN coalesce(array_agg(x ORDER BY o), '{}') END
    FROM (SELECT lower(t.x) AS x, min(t.o) AS o FROM regexp_split_to_table(coalesce(p, ''), '[,;\s]+') WITH ORDINALITY t(x, o) WHERE t.x <> '' GROUP BY 1) s $$;
CREATE FUNCTION bodyshop_surveyor_name_parts(p text) RETURNS text[] LANGUAGE sql IMMUTABLE AS $$
  SELECT coalesce(array_agg(w), '{}') FROM regexp_split_to_table(btrim(lower(coalesce(p, ''))), ' +') w WHERE w <> '' $$;

-- the Payment Inbox: what DBL-0398 reads, and the one line of the clear matches it changes
CREATE TABLE test_inbox (utr text, card_id integer, net_amount numeric, gst_amount numeric, tds_amount numeric);
CREATE FUNCTION _payment_inbox_disbursement_rows() RETURNS SETOF test_inbox LANGUAGE sql STABLE AS $$ SELECT * FROM public.test_inbox $$;
CREATE TABLE insurance_recon_events (id bigint, payload jsonb);
CREATE TABLE test_clear (event_id bigint, what text, paid_on date, mains integer);
CREATE FUNCTION _payment_inbox_clear_matches(p_files boolean) RETURNS SETOF bigint LANGUAGE sql STABLE AS $$
  SELECT one.event_id FROM public.test_clear one WHERE (one.what = 'on_file' OR one.paid_on IS NOT NULL AND one.mains <= 1) $$;
