-- Rollback of DBL-0328 (AI estimate, step 2). Quick stop without rollback:
--   UPDATE public.bodyshop_ai_estimate_settings SET enabled = false;
-- Amounts and estimate files already on the cars stay. Photos, videos, drafts and approved versions are deleted from
-- the database (the files stay in storage): export the four tables first if they are needed.
-- Execution: This file can be run in one go.
BEGIN;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'bodyshop-ai-estimate-sweep';
  END IF;
END $$;
DROP TRIGGER IF EXISTS zzzz_bodyshop_ai_estimate_card ON public.bodyshop_repair_cards;
DROP TRIGGER IF EXISTS zz_bodyshop_ai_estimate_task ON public.ai_os_tasks;
DROP TABLE IF EXISTS public.bodyshop_ai_estimate_versions, public.bodyshop_estimate_media, public.bodyshop_ai_estimates, public.bodyshop_ai_estimate_settings CASCADE;
DO $$ DECLARE f text; BEGIN
  FOR f IN SELECT p.oid::regprocedure::text FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
     AND (p.proname LIKE 'bodyshop\_ai\_estimate\_%' OR p.proname IN ('bodyshop_estimate_add_media', 'bodyshop_estimate_voice_claim', 'bodyshop_estimate_voice_finish')
          OR p.proname LIKE 'trg\_bodyshop\_ai\_estimate\_%') LOOP
    EXECUTE 'DROP FUNCTION IF EXISTS ' || f || ' CASCADE';
  END LOOP;
END $$;
COMMIT;
