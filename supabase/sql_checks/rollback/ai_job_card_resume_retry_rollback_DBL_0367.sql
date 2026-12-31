BEGIN;
DROP FUNCTION IF EXISTS public.ai_job_card_resume_retry(bigint);
-- Restore pending from DBL-0366 (without can_resume); restore ai_job_card_block from DBL-0326 if needed manually.
COMMIT;