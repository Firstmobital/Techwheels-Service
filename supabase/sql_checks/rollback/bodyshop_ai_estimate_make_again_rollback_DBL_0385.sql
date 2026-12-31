-- Rollback of DBL-0385. Cars already sent back stay at step 2 and go on as usual.
DROP FUNCTION IF EXISTS public.bodyshop_ai_estimate_make_again(integer);
DROP FUNCTION IF EXISTS public.bodyshop_ai_estimate_back_to_media(integer, text);
