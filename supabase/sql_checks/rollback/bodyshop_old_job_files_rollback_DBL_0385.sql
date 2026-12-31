-- Rollback for DBL-0385. Cancels the cards of this batch that have no money on them; a card with posted payments stays and is listed as a
-- notice (undo its payments in Payment Inbox first, then run this again). The columns stay: DBL-0383 works with them.
BEGIN;
DO $do$
DECLARE x record;
BEGIN
  FOR x IN SELECT id FROM public.bodyshop_old_job_files WHERE undone_at IS NULL AND batch LIKE 'DBL-0385%' ORDER BY id LOOP
    BEGIN
      PERFORM public._bodyshop_undo_old_job_file(x.id);
    EXCEPTION WHEN check_violation THEN
      RAISE NOTICE '%', SQLERRM;
    END;
  END LOOP;
END $do$;
COMMIT;
