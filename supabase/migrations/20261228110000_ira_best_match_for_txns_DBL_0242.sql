-- DBL-0242 — Insurance Renewal Accounts: best renewal match for many bank lines in one call.
-- Used by the Bank Statement screen (Payment Inbox style list): for each credit it returns the
-- best-scoring open renewal, the runner-up score and how many renewals could fit. Read-only; it reuses
-- ira_suggest_for_txn (same scoring, same accounts-only check and branch visibility).
-- Additive and reversible: DROP FUNCTION public.ira_best_match_for_txns(bigint[]);
BEGIN;

CREATE OR REPLACE FUNCTION public.ira_best_match_for_txns(p_txn_ids bigint[])
RETURNS TABLE (txn_id bigint, renewal_id bigint, score integer, reasons text[], outstanding numeric,
               claim_id bigint, runner_up integer, candidates integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE v_id bigint; s record; v_n int; v_second int;
BEGIN
  PERFORM public.ira_assert(public.ira_is_accounts(), 'Only accounts');
  FOR v_id IN SELECT DISTINCT x FROM unnest((coalesce(p_txn_ids, '{}'::bigint[]))[1:500]) x WHERE x IS NOT NULL LOOP
    v_n := 0; v_second := NULL;
    txn_id := v_id; renewal_id := NULL; score := NULL; reasons := NULL; outstanding := NULL; claim_id := NULL;
    FOR s IN SELECT * FROM public.ira_suggest_for_txn(v_id, 50) LOOP
      v_n := v_n + 1;
      IF v_n = 1 THEN
        renewal_id := s.renewal_id; score := s.score; reasons := s.reasons; outstanding := s.outstanding; claim_id := s.claim_id;
      ELSIF v_n = 2 THEN
        v_second := s.score;
      END IF;
    END LOOP;
    runner_up := v_second; candidates := v_n;
    RETURN NEXT;
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION public.ira_best_match_for_txns(bigint[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ira_best_match_for_txns(bigint[]) TO authenticated;

COMMIT;
