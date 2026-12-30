-- DBL-0372: RJ14 after browser_login lease agent-id fix.
BEGIN;

DELETE FROM public.ai_os_credential_leases WHERE name = 'tata-pv-dms-workshop';

UPDATE public.ai_job_card_blocks SET code = 'dms', updated_at = now(),
  reason = 'browser_login used workshop session id as lease agent; fixed in agent-server.'
 WHERE reception_entry_id = 16338;

DO $rj$ BEGIN
  PERFORM public.ai_os_pv_job_card_queue(16338, now() + interval '1 minute', jsonb_build_object('force', true, 'reason', 'DBL-0372 lease agent id'));
  PERFORM public.ai_os_kick_runner('dbl-0372-rj14', true);
END $rj$;

COMMIT;