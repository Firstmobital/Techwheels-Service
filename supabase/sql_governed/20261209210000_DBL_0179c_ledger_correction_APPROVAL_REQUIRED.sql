-- DBL-0179c governed ledger correction — DUPLICATE TDS reversal only.
-- REQUIRES explicit Accounts + Admin approval. Do not apply without sign-off on
-- BODYSHOP-INS-RECON-001_DBL_0179C_LEDGER_CORRECTION_PLAN.md
--
-- Excess total: INR 1,984.40 (lines 3874 + 3869 + 3873).
-- Preserves: 1392 TDS 3740, 1580 TDS 3258, 1685 TDS 3872, all MAIN lines.

BEGIN;

PERFORM set_config('bodyshop.insurance_recon_skip_auto_sync', '1', true);

DO $$
DECLARE
  v_reason text := 'DBL-0179c governed correction: duplicate TDS vs payment advisory (engine corroboration 0179c/d)';
  v_line bigint;
  v_card integer;
  v_posted numeric;
  v_tgt numeric;
BEGIN
  FOREACH v_line IN ARRAY ARRAY[3874::bigint, 3869::bigint, 3873::bigint]
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM public.bodyshop_settlement_lines l
      WHERE l.id = v_line AND l.party = 'insurance' AND l.component = 'TDS'
        AND NOT l.is_reversed
    ) THEN
      RAISE EXCEPTION 'expected active insurance TDS line %', v_line;
    END IF;
  END LOOP;

  SELECT repair_card_id INTO v_card FROM public.bodyshop_settlement_lines WHERE id = 3874;
  IF v_card <> 1392 THEN RAISE EXCEPTION '3874 card mismatch'; END IF;
  SELECT repair_card_id INTO v_card FROM public.bodyshop_settlement_lines WHERE id = 3869;
  IF v_card <> 1580 THEN RAISE EXCEPTION '3869 card mismatch'; END IF;
  SELECT repair_card_id INTO v_card FROM public.bodyshop_settlement_lines WHERE id = 3873;
  IF v_card <> 1685 THEN RAISE EXCEPTION '3873 card mismatch'; END IF;

  PERFORM public._bodyshop_insurance_recon_system_reverse_line(3874, v_reason);
  PERFORM public._bodyshop_insurance_recon_system_reverse_line(3869, v_reason);
  PERFORM public._bodyshop_insurance_recon_system_reverse_line(3873, v_reason);

  -- Post-check posted vs advised TDS
  SELECT cs.repair_card_id,
         public._bodyshop_insurance_recon_posted_component(cs.repair_card_id, 'TDS'),
         (SELECT a.tds_inr FROM public.bodyshop_recon_advised_components(cs.match_key) a LIMIT 1)
    INTO v_card, v_posted, v_tgt
    FROM public.insurance_recon_claim_status cs
   WHERE cs.repair_card_id = 1392;
  IF abs(v_posted - coalesce(v_tgt, 0)) > 0.02 THEN
    RAISE EXCEPTION '1392 post-check failed posted=% tgt=%', v_posted, v_tgt;
  END IF;

  SELECT cs.repair_card_id,
         public._bodyshop_insurance_recon_posted_component(cs.repair_card_id, 'TDS'),
         (SELECT a.tds_inr FROM public.bodyshop_recon_advised_components(cs.match_key) a LIMIT 1)
    INTO v_card, v_posted, v_tgt
    FROM public.insurance_recon_claim_status cs
   WHERE cs.repair_card_id = 1580;
  IF abs(v_posted - coalesce(v_tgt, 0)) > 0.02 THEN
    RAISE EXCEPTION '1580 post-check failed posted=% tgt=%', v_posted, v_tgt;
  END IF;

  SELECT cs.repair_card_id,
         public._bodyshop_insurance_recon_posted_component(cs.repair_card_id, 'TDS'),
         (SELECT a.tds_inr FROM public.bodyshop_recon_advised_components(cs.match_key) a LIMIT 1)
    INTO v_card, v_posted, v_tgt
    FROM public.insurance_recon_claim_status cs
   WHERE cs.repair_card_id = 1685;
  IF abs(v_posted - coalesce(v_tgt, 0)) > 0.02 THEN
    RAISE EXCEPTION '1685 post-check failed posted=% tgt=%', v_posted, v_tgt;
  END IF;
END $$;

COMMIT;