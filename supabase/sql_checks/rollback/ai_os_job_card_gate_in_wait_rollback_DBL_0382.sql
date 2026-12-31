-- Rollback of DBL-0382. Run the CREATE FUNCTION statements of the earlier versions again:
--   ai_os_job_card_finish: 20261232070000_ai_os_one_dms_session_and_recovery_DBL_0378.sql / 20261232080000_ai_os_job_card_proven_draft_DBL_0380.sql
--   trg_ai_job_card_note, ai_job_card_todo, ai_job_card_pending: the newest migration before 20261232090000 that creates them
-- then put the old sentences back:
UPDATE public.ai_control_agent_registry
   SET instructions = replace(replace(instructions,
       'If Gate In stays empty, DMS refuses the job card: do not click New Job Card, report WAITING with REASON "gate-in missing".',
       'If it is read-only or refused, leave it empty and go on: this is never a reason for HOLD.'),
       ' (or gate-in is missing).', '.')
 WHERE id = 'e7a0c0de-0322-4000-a000-000000000001';
