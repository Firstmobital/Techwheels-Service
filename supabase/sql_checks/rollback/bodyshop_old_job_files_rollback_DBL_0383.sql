-- Rollback for DBL-0383. Cancels the cards made for old jobs that have no money on them; a card with posted payments stays and is listed as a notice
-- (undo its payments in Payment Inbox first, then run this again). Then the Payment Inbox stops reading second claim numbers.
-- The two tables are kept as the record of what was made.
BEGIN;

DO $do$
DECLARE x record; d text;
BEGIN
  FOR x IN SELECT id, repair_card_id FROM public.bodyshop_old_job_files WHERE undone_at IS NULL ORDER BY id LOOP
    BEGIN
      PERFORM public._bodyshop_undo_old_job_file(x.id);
    EXCEPTION WHEN check_violation THEN
      RAISE NOTICE '%', SQLERRM;
    END;
  END LOOP;

  d := pg_get_functiondef('public._payment_inbox_disbursement_rows(boolean)'::regprocedure);
  d := replace(d, '    -- DBL-0383: another claim no. of the same repair' || chr(10)
      || '    UNION ALL SELECT b.id, oc.repair_card_id, 98 FROM best b JOIN public.bodyshop_card_other_claims oc ON oc.claim_norm = b.claim_norm' || chr(10), '');
  IF d ~ 'bodyshop_card_other_claims' THEN RAISE EXCEPTION '_payment_inbox_disbursement_rows was not restored'; END IF;
  EXECUTE d;

  d := pg_get_functiondef('public._payment_inbox_clear_matches(boolean)'::regprocedure);
  d := replace(d, chr(10) || '           OR EXISTS (SELECT 1 FROM public.bodyshop_card_other_claims oc WHERE oc.claim_norm = q.cn AND oc.repair_card_id = q.card_id) AS sure  -- DBL-0383', ' AS sure');
  d := replace(d, '            OR EXISTS (SELECT 1 FROM public.bodyshop_card_other_claims oc WHERE oc.claim_norm = q.cn AND oc.repair_card_id = q.card_id)' || chr(10), '');
  IF d ~ 'bodyshop_card_other_claims' THEN RAISE EXCEPTION '_payment_inbox_clear_matches was not restored'; END IF;
  EXECUTE d;
END $do$;

COMMIT;
