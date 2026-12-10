CREATE OR REPLACE FUNCTION public.sync_bodyshop_insurance_recon_validated_gap_apply(
  p_dry_run boolean DEFAULT true,
  p_only_with_gaps boolean DEFAULT true,
  p_limit integer DEFAULT 500
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_card integer;
  v_n integer := 0;
  v_synced integer := 0;
  v_flagged integer := 0;
  v_aligned integer := 0;
  v_gap_total numeric := 0;
  v_sync jsonb;
  v_excess numeric;
  v_key text;
  v_rec record;
BEGIN
  PERFORM set_config('bodyshop.insurance_recon_skip_auto_sync', '1', true);

  FOR v_rec IN
    SELECT DISTINCT cs.repair_card_id AS rid, cs.match_key AS mk
    FROM public.insurance_recon_claim_status cs
    INNER JOIN public.bodyshop_repair_cards c ON c.id = cs.repair_card_id
    WHERE cs.repair_card_id IS NOT NULL
      AND public.bodyshop_recon_has_validated_payment_advice(cs.match_key)
      AND coalesce(c.overall_status, 'active') <> 'cancelled'
      AND NOT public.bodyshop_recon_card_is_cash_or_foc(cs.repair_card_id)
      AND (
        coalesce(public.insurance_recon_partial_do_bridge_excess_inr(cs.match_key), 0) <= 0.05
        OR coalesce(cs.mail_do_inr, 0) <= 0.01
      )
    ORDER BY 1
    LIMIT greatest(coalesce(p_limit, 500), 1)
  LOOP
    v_card := v_rec.rid;
    v_key := v_rec.mk;
    v_n := v_n + 1;
    PERFORM public.refresh_insurance_recon_match(v_key);

    v_excess := coalesce(public.insurance_recon_partial_do_bridge_excess_inr(v_key), 0);
    IF v_excess > 0.05 THEN
      v_flagged := v_flagged + 1;
      CONTINUE;
    END IF;

    v_sync := public.sync_bodyshop_insurance_recon_for_card(v_card, p_dry_run, false);

    IF coalesce(v_sync->>'outcome', '') = 'flagged' THEN
      v_flagged := v_flagged + 1;
    ELSIF coalesce(v_sync->>'outcome', '') IN ('eligible', 'processed') THEN
      IF p_only_with_gaps THEN
        IF coalesce((v_sync->'gaps'->>'main')::numeric, 0)
          + coalesce((v_sync->'gaps'->>'gst')::numeric, 0)
          + coalesce((v_sync->'gaps'->>'tds')::numeric, 0) > 0.005
          OR coalesce((v_sync->>'ledger_aligned')::boolean, false) THEN
          v_synced := v_synced + 1;
          IF NOT p_dry_run THEN
            v_gap_total := v_gap_total
              + coalesce((v_sync->'gaps'->>'main')::numeric, 0)
              + coalesce((v_sync->'gaps'->>'gst')::numeric, 0)
              + coalesce((v_sync->'gaps'->>'tds')::numeric, 0);
          ELSE
            v_gap_total := v_gap_total
              + coalesce((v_sync->'gaps'->>'main')::numeric, 0)
              + coalesce((v_sync->'gaps'->>'gst')::numeric, 0)
              + coalesce((v_sync->'gaps'->>'tds')::numeric, 0);
          END IF;
        END IF;
      ELSE
        v_synced := v_synced + 1;
      END IF;
      IF coalesce((v_sync->>'ledger_aligned')::boolean, false) THEN
        v_aligned := v_aligned + 1;
      END IF;
    END IF;
  END LOOP;

  PERFORM set_config('bodyshop.insurance_recon_skip_auto_sync', '0', true);

  RETURN jsonb_build_object(
    'dry_run', p_dry_run,
    'cards_considered', v_n,
    'sync_eligible_or_processed', v_synced,
    'ledger_aligned', v_aligned,
    'flagged_or_excess', v_flagged,
    'scoped_gap_inr_sum', round(v_gap_total, 2),
    'only_with_gaps', p_only_with_gaps,
    'limit', p_limit
  );
END;
$$;