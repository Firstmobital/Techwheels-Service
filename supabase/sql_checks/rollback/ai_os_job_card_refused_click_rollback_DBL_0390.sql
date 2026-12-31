-- Rollback of DBL-0390. The migration changes exact pieces of live functions: apply each pair in it the other way round
-- (new text back to old text) for ai_os_job_card_finish, ai_os_ev_job_card_queue, ai_os_pv_job_card_queue, ai_job_card_check_now,
-- ai_job_card_resume_retry, trg_ai_job_card_note, ai_job_card_todo and ai_job_card_pending, then:
DROP FUNCTION IF EXISTS public.ai_os_job_card_refusal(text);
