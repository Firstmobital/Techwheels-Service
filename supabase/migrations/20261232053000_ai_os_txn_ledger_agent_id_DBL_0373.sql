-- DBL-0373: Retry RJ14 after txn ledger uses agent uuid not browser session slug.
BEGIN;

UPDATE public.ai_job_card_blocks SET code = 'dms', updated_at = now(),
  reason = 'Txn ledger agent_id fixed (browser session slug was invalid uuid).'
 WHERE reception_entry_id = 16338;

DO $rj$ BEGIN
  PERFORM public.ai_os_pv_job_card_queue(16338, now() + interval '1 minute', jsonb_build_object('force', true, 'reason', 'DBL-0373 txn ledger agent id'));
  PERFORM public.ai_os_kick_runner('dbl-0373-rj14', true);
END $rj$;

COMMIT;