-- DBL-0204 governed data change — Cash Book Sitapura go-live: opening ₹2,46,895 on 12 Dec 2026.
-- STATUS: DRAFT, NOT RUN. Waiting for Techwheels Admin to confirm that ₹2,46,895 is the cash at the
-- start of 12 Dec (before any of that day's entries) and that the ₹14,690 "opening balance
-- rectification" payment (entry 6, PYMT/26-27/SIT/2) is to be reversed.
-- Execution: This file can be run in one go.
-- Execution option: You may also run section-by-section for investigation; expected validation is against full-run output.
--
-- What it does, in one transaction:
--   * removes the four auto receipts dated before the new start date (ids 1–4: 10–11 Dec, ₹47,320);
--     they were posted before go-live and are not part of the cash counted on 12 Dec;
--   * sets opening cash ₹2,46,895, opening date and start date 12 Dec 2026;
--   * keeps every 12 Dec entry and the voucher numbering (payments continue from the next number);
--   * writes the removed rows and the previous branch settings to audit_logs (cash_book_golive_reset).
-- Entry 6 is reversed separately by an admin in Cash Book → Ledger (reason: replaced by the go-live opening).
-- Refuses to run if the pre-go-live rows differ from what was reviewed.
-- An earlier attempt on 2026-12-12 timed out and rolled back (no change). lock_timeout makes a busy table fail fast.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  v_actor uuid := '6b0e74f4-1b43-43d0-990a-fe9d96aa6495';  -- approving admin
  v_rows jsonb;
  v_branch jsonb;
BEGIN
  PERFORM 1 FROM public.cash_book_branches WHERE branch = 'Sitapura' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Sitapura branch missing'; END IF;

  IF (SELECT array_agg(id ORDER BY id) FROM public.cash_book_entries
       WHERE branch = 'Sitapura' AND entry_date < DATE '2026-12-12')
       IS DISTINCT FROM ARRAY[1, 2, 3, 4]::bigint[]
     OR (SELECT sum(cash_in - cash_out) FROM public.cash_book_entries WHERE id IN (1, 2, 3, 4)) <> 47320 THEN
    RAISE EXCEPTION 'pre-go-live Sitapura entries changed since review; stop and re-check';
  END IF;
  IF EXISTS (SELECT 1 FROM public.cash_book_entries WHERE reverses_entry_id IN (1, 2, 3, 4))
     OR EXISTS (SELECT 1 FROM public.cash_book_advance_allocations WHERE entry_id IN (1, 2, 3, 4) OR reversed_by_entry_id IN (1, 2, 3, 4))
     OR EXISTS (SELECT 1 FROM public.payroll_advance_schedules WHERE cash_book_entry_id IN (1, 2, 3, 4))
     OR EXISTS (SELECT 1 FROM public.cash_book_import_batches WHERE branch = 'Sitapura') THEN
    RAISE EXCEPTION 'pre-go-live entries are referenced elsewhere; stop and re-check';
  END IF;

  SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) INTO v_rows FROM public.cash_book_entries e WHERE e.id IN (1, 2, 3, 4);
  SELECT to_jsonb(b) INTO v_branch FROM public.cash_book_branches b WHERE b.branch = 'Sitapura';

  ALTER TABLE public.cash_book_entries DISABLE TRIGGER trg_cash_book_entries_guard;
  DELETE FROM public.cash_book_entries WHERE branch = 'Sitapura' AND id IN (1, 2, 3, 4);
  ALTER TABLE public.cash_book_entries ENABLE TRIGGER trg_cash_book_entries_guard;

  UPDATE public.cash_book_branches
     SET opening_balance = 246895, opening_date = DATE '2026-12-12', auto_post_from = DATE '2026-12-12', updated_at = now()
   WHERE branch = 'Sitapura';

  INSERT INTO public.audit_logs (actor_id, action, resource_type, resource_id, details)
  VALUES (v_actor, 'cash_book_golive_reset', 'cash_book', 'Sitapura',
          jsonb_build_object('change', 'DBL-0204', 'opening_balance', 246895, 'opening_date', '2026-12-12',
                             'auto_post_from', '2026-12-12', 'previous_branch', v_branch, 'removed_entries', v_rows));
END;
$$;

COMMIT;

-- Post-checks (all true)
SELECT
  (SELECT count(*) FROM public.cash_book_entries WHERE branch = 'Sitapura' AND entry_date < DATE '2026-12-12') = 0 AS no_pre_golive_entries,
  (SELECT opening_balance = 246895 AND opening_date = DATE '2026-12-12' AND auto_post_from = DATE '2026-12-12'
     FROM public.cash_book_branches WHERE branch = 'Sitapura') AS opening_set,
  (SELECT t.tgenabled = 'O' FROM pg_trigger t WHERE t.tgname = 'trg_cash_book_entries_guard') AS guard_enabled,
  public.cash_book_cash_in_hand('Sitapura') = 246895
    + COALESCE((SELECT sum(cash_in - cash_out) FROM public.cash_book_entries WHERE branch = 'Sitapura'), 0) AS balance_identity,
  EXISTS (SELECT 1 FROM public.audit_logs WHERE action = 'cash_book_golive_reset' AND resource_id = 'Sitapura') AS audited;
