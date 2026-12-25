-- Local-only stand-ins for DBL-0306 (shapes copied from production, 25 Dec 2026).
CREATE TABLE IF NOT EXISTS public.gmail_messages (id bigserial PRIMARY KEY, mailbox text NOT NULL, gmail_message_id text, gmail_thread_id text,
  rfc_message_id text, from_address text, from_name text, subject text, body_text text, body_html text, labels text[], is_sent boolean DEFAULT false,
  status text DEFAULT 'stored', received_at timestamptz);
CREATE TABLE IF NOT EXISTS public.gmail_attachments (id bigserial PRIMARY KEY, message_id bigint, position integer, file_name text, content_type text,
  content_id text, size_bytes bigint, storage_bucket text, storage_path text);
CREATE OR REPLACE FUNCTION public.bodyshop_surveyor_name_parts(p text) RETURNS text[] LANGUAGE sql IMMUTABLE AS $$
  SELECT coalesce(array_agg(left(w, 1) || regexp_replace(regexp_replace(translate(substr(w, 2), 'w', 'v'), '[aeiouyh]', '', 'g'), '(.)\1+', '\1', 'g') ORDER BY o), '{}')
    FROM regexp_split_to_table(btrim(regexp_replace(lower(coalesce(p, '')), '[^a-z]+', ' ', 'g')), ' ') WITH ORDINALITY t(w, o)
   WHERE w <> '' AND w NOT IN ('ji', 'mr', 'mrs', 'shri', 'sir', 'dr') $$;
