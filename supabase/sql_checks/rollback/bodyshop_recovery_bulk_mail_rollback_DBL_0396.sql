-- Rollback of DBL-0396. Sent mails stay in bodyshop_surveyor_emails; payments already in the Payment Inbox stay there.
SET LOCAL lock_timeout = '10s';
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'bodyshop-recovery-worker-tick';
  END IF;
END $$;
DROP FUNCTION IF EXISTS public.bodyshop_recovery_worker_tick(), public.bodyshop_recovery_reply_handled(bigint), public.bodyshop_recovery_replies_list(integer[]),
  public.bodyshop_recovery_reply_answered(bigint), public.bodyshop_recovery_reply_context(bigint), public._bodyshop_recovery_reply_cc(bigint),
  public._bodyshop_recovery_can_answer(public.bodyshop_recovery_replies),
  public.bodyshop_recovery_reply_finish(bigint, jsonb, text), public.bodyshop_recovery_reply_take(), public.bodyshop_recovery_reply_new(),
  public._bodyshop_recovery_from_insurer(integer, text), public.bodyshop_recovery_bulk_finish(bigint, text, jsonb, text), public.bodyshop_recovery_bulk_take(),
  public.bodyshop_recovery_bulk_status(), public._bodyshop_recovery_mails_left(), public.bodyshop_recovery_bulk_cancel(),
  public.bodyshop_recovery_bulk_queue(integer[], integer, numeric, integer), public.bodyshop_recovery_bulk_preview(integer[], integer, numeric, integer),
  public._bodyshop_recovery_bulk_rows(integer[], integer, numeric, integer), public._bodyshop_recovery_insurer_id(integer), public._bodyshop_recovery_bulk_require();
DROP TABLE IF EXISTS public.bodyshop_recovery_replies, public.bodyshop_recovery_mail_queue;
DELETE FROM public.insurance_recon_settings WHERE key IN ('recovery_bulk_mail', 'recovery_reply_read', 'recovery_mail_daily_cap');
