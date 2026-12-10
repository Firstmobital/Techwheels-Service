CREATE OR REPLACE FUNCTION public.refresh_insurance_recon_cumulative_tranche_backfill(p_limit integer DEFAULT 2000)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_key text;
  v_n integer := 0;
  v_fixed_double integer := 0;
  v_before numeric;
  v_after numeric;
  v_mail_do numeric;
BEGIN
  PERFORM set_config('bodyshop.insurance_recon_skip_auto_sync', '1', true);

  FOR v_key IN
    SELECT DISTINCT cs.match_key
    FROM public.insurance_recon_claim_status cs
    WHERE cs.match_key IS NOT NULL
      AND public.bodyshop_recon_has_validated_payment_advice(cs.match_key)
      AND NOT (
        coalesce(cs.mail_do_inr, 0) > 0.01
        AND coalesce(cs.effective_main, 0) + coalesce(cs.effective_tds, 0) + coalesce(cs.effective_gst, 0)
          <= cs.mail_do_inr + 0.05
        AND NOT EXISTS (
          SELECT 1 FROM public.insurance_recon_events ex
          WHERE ex.match_key = cs.match_key AND ex.effective_status = 'active'
            AND ex.event_type = 'payment_advisory' AND ex.excluded_from_post
            AND public.insurance_recon_excluded_payment_superseded_by_postable(cs.match_key, ex.id)
        )
      )
      AND (
        (
          coalesce(cs.mail_do_inr, 0) > 0.01
          AND coalesce(cs.effective_main, 0) + coalesce(cs.effective_tds, 0) + coalesce(cs.effective_gst, 0)
            > cs.mail_do_inr + 0.05
        )
        OR EXISTS (
          SELECT 1 FROM public.insurance_recon_events ex
          WHERE ex.match_key = cs.match_key AND ex.effective_status = 'active'
            AND ex.event_type = 'payment_advisory' AND ex.excluded_from_post
            AND public.insurance_recon_excluded_payment_superseded_by_postable(cs.match_key, ex.id)
        )
      )
    ORDER BY cs.match_key
    LIMIT greatest(coalesce(p_limit, 2000), 1)
  LOOP
    SELECT cs.mail_do_inr INTO v_mail_do FROM public.insurance_recon_claim_status cs WHERE cs.match_key = v_key;
    SELECT coalesce(cs.effective_main, 0) + coalesce(cs.effective_tds, 0) + coalesce(cs.effective_gst, 0)
    INTO v_before
    FROM public.insurance_recon_claim_status cs WHERE cs.match_key = v_key;

    PERFORM public.refresh_insurance_recon_match(v_key);

    SELECT coalesce(cs.effective_main, 0) + coalesce(cs.effective_tds, 0) + coalesce(cs.effective_gst, 0)
    INTO v_after
    FROM public.insurance_recon_claim_status cs WHERE cs.match_key = v_key;

    v_n := v_n + 1;

    IF coalesce(v_mail_do, 0) > 0.01 AND v_before > v_mail_do + 0.05 AND v_after <= v_mail_do + 0.05 THEN
      v_fixed_double := v_fixed_double + 1;
    END IF;

    UPDATE public.insurance_recon_claim_status cs
    SET integrity_flags = coalesce(cs.integrity_flags, '{}'::jsonb) || jsonb_build_object(
      'cumulative_tranche_revision', public.insurance_recon_cumulative_tranche_revision()
    )
    WHERE cs.match_key = v_key;
  END LOOP;

  PERFORM set_config('bodyshop.insurance_recon_skip_auto_sync', '0', true);

  RETURN jsonb_build_object(
    'refreshed_keys', v_n,
    'keys_brought_within_do_bridge', v_fixed_double,
    'revision', public.insurance_recon_cumulative_tranche_revision(),
    'auto_sync', 'skipped',
    'limit', p_limit
  );
END;
$$;