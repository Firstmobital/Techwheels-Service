-- DBL-0278 checks (read-only).
-- Execution: This file can be run in one go.
-- Execution option: You may also run section-by-section for investigation; expected validation is against full-run output.

-- 1. Expect every column true.
SELECT
  (SELECT count(*) = 3 AND bool_and(relrowsecurity) FROM pg_class
    WHERE oid IN ('public.gmail_sync_state'::regclass, 'public.gmail_messages'::regclass, 'public.gmail_attachments'::regclass)) AS rls_on,
  NOT has_table_privilege('anon', 'public.gmail_messages', 'SELECT') AS anon_cannot_read,
  NOT has_table_privilege('authenticated', 'public.gmail_messages', 'INSERT, UPDATE, DELETE') AS users_cannot_write,
  NOT has_function_privilege('authenticated', 'public.gmail_sync_claim(text)', 'EXECUTE') AS users_cannot_claim,
  NOT has_function_privilege('anon', 'public.gmail_mail_sync_tick()', 'EXECUTE') AS anon_cannot_tick,
  (SELECT NOT public FROM storage.buckets WHERE id = 'gmail-attachments') AS bucket_private;

-- 2. Progress. Expect last_ok_at within the last 10 minutes and last_error empty.
SELECT mailbox, enabled, fetch_from, last_uid, last_run_at, last_ok_at, last_error, last_error_at FROM public.gmail_sync_state;

-- 3. What was copied.
SELECT mailbox, status, count(*) AS mails, sum(attachment_count) AS files, min(received_at) AS first_mail, max(received_at) AS last_mail
  FROM public.gmail_messages GROUP BY 1, 2 ORDER BY 1, 2;

-- 4. Compare with the ChatGPT Dot, per day: mails the Dot listed that this copy does not have (expect 0 once caught up;
--    mails since deleted or moved to Spam are the exception).
WITH dot AS (
  SELECT DISTINCT substring(source_event_id FROM '^[0-9a-f]{16}:([0-9a-f]{16})(?::|$)') AS id, source_email_received_at AS at
    FROM public.insurance_recon_events
   WHERE event_type = 'mailbox_evidence' AND gmail_references ~* 'bodyshop(\.|%2E)techwheels(@|%40)gmail'
)
SELECT (d.at AT TIME ZONE 'Asia/Kolkata')::date AS day, count(*) AS dot_mails, count(*) FILTER (WHERE m.id IS NULL) AS missing_here
  FROM dot d
  LEFT JOIN public.gmail_messages m ON m.mailbox = 'bodyshop.techwheels@gmail.com' AND m.gmail_message_id = d.id
 WHERE d.at >= (SELECT fetch_from FROM public.gmail_sync_state WHERE mailbox = 'bodyshop.techwheels@gmail.com')
 GROUP BY 1 ORDER BY 1;
