-- DBL-0218: Invoice resolution performance (avoid full-table extract in WHERE),
-- indexed VRN lookup, batched NO_CARD / identity refresh entry points.

CREATE OR REPLACE FUNCTION public.insurance_recon_identity_resolver_revision()
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path TO 'public'
AS $$
  SELECT '20261214-dbl-0218';
$$;

CREATE INDEX IF NOT EXISTS idx_insurance_recon_events_reg_norm_active
  ON public.insurance_recon_events (public._recon_reg_norm(vehicle))
  WHERE effective_status = 'active'
    AND nullif(btrim(vehicle), '') IS NOT NULL;

COMMENT ON INDEX public.idx_insurance_recon_events_reg_norm_active IS
  'DBL-0218: VRN-scoped mailbox invoice resolution without sequential scans.';

CREATE OR REPLACE FUNCTION public.insurance_recon_payload_has_invoice_candidate(p_payload jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path TO 'public'
AS $$
  SELECT COALESCE(
    nullif(btrim(p_payload->>'invoice_number'), '') IS NOT NULL
    OR nullif(btrim(p_payload->>'invoice_no'), '') IS NOT NULL
    OR nullif(btrim(p_payload->>'invoice'), '') IS NOT NULL
    OR nullif(btrim(p_payload->'extracted_payment'->>'invoice'), '') IS NOT NULL
    OR nullif(btrim(p_payload->'extracted_payment'->>'invoice_no_raw'), '') IS NOT NULL
    OR (p_payload->'extracted_payment'->'source_facts' ?| array['invoice', 'invoice_number'])
    OR (
      jsonb_typeof(p_payload->'extracted_payment'->'attachment_native_read') = 'array'
      AND jsonb_array_length(p_payload->'extracted_payment'->'attachment_native_read') > 0
    )
    OR nullif(btrim(p_payload->'source_workbook'->>'bill_no'), '') IS NOT NULL,
    false
  );
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_extract_invoice_from_payload(p_payload jsonb)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SET search_path TO 'public'
AS $$
DECLARE
  v text;
  elem jsonb;
BEGIN
  v := nullif(btrim(coalesce(
    p_payload->>'invoice_number',
    p_payload->>'invoice_no',
    p_payload->>'invoice',
    p_payload->'extracted_payment'->>'invoice',
    p_payload->'extracted_payment'->>'invoice_no_raw',
    p_payload->'extracted_payment'->'source_facts'->>'invoice',
    p_payload->'extracted_payment'->'source_facts'->>'invoice_number',
    p_payload->'source_workbook'->>'bill_no'
  )), '');
  IF v IS NOT NULL THEN
    RETURN v;
  END IF;

  IF jsonb_typeof(p_payload->'extracted_payment'->'attachment_native_read') = 'array' THEN
    FOR elem IN
      SELECT value
      FROM jsonb_array_elements(p_payload->'extracted_payment'->'attachment_native_read')
    LOOP
      v := nullif(btrim(elem->>'invoice_no'), '');
      IF v IS NOT NULL THEN
        RETURN v;
      END IF;
    END LOOP;
  END IF;

  RETURN NULL;
END;
$$;

COMMENT ON FUNCTION public.insurance_recon_extract_invoice_from_payload(jsonb) IS
  'DBL-0218: Short-circuit invoice extract; attachment array scanned only when needed.';

CREATE OR REPLACE FUNCTION public.insurance_recon_mailbox_invoice_for_vrn(p_reg_norm text)
RETURNS text
LANGUAGE plpgsql
STABLE
PARALLEL SAFE
SET search_path TO 'public'
AS $$
DECLARE
  v_reg text := nullif(btrim(p_reg_norm), '');
  v_inv text;
  r record;
BEGIN
  IF v_reg IS NULL THEN
    RETURN NULL;
  END IF;

  FOR r IN
    SELECT e.payload, e.event_type, e.email_date_ist, e.ingested_at
    FROM public.insurance_recon_events e
    WHERE e.effective_status = 'active'
      AND public._recon_reg_norm(e.vehicle) = v_reg
      AND public.insurance_recon_payload_has_invoice_candidate(e.payload)
    ORDER BY
      CASE e.event_type WHEN 'insurance_do' THEN 0 WHEN 'payment_advisory' THEN 1 ELSE 2 END,
      e.email_date_ist DESC NULLS LAST,
      e.ingested_at DESC
    LIMIT 120
  LOOP
    v_inv := public.insurance_recon_extract_invoice_from_payload(r.payload);
    IF v_inv IS NOT NULL THEN
      RETURN v_inv;
    END IF;
  END LOOP;

  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_resolve_match_identity(p_match_key text)
RETURNS TABLE(
  insurer text,
  claim_norm text,
  vehicle text,
  invoice text
)
LANGUAGE plpgsql
STABLE
SET search_path TO 'public'
AS $$
DECLARE
  v_key text := nullif(btrim(p_match_key), '');
  v_insurer text;
  v_claim_norm text;
  v_vehicle text;
  v_invoice text;
  v_reg_norm text;
  r record;
BEGIN
  IF v_key IS NULL THEN
    RETURN;
  END IF;

  SELECT e.insurer INTO v_insurer
  FROM public.insurance_recon_events e
  WHERE e.match_key = v_key AND e.effective_status = 'active' AND nullif(btrim(e.insurer), '') IS NOT NULL
  ORDER BY CASE e.event_type WHEN 'insurance_do' THEN 0 WHEN 'payment_advisory' THEN 1 WHEN 'exception' THEN 2 ELSE 3 END,
    e.ingested_at DESC NULLS LAST
  LIMIT 1;

  SELECT coalesce(
    (SELECT e.claim_norm FROM public.insurance_recon_events e
     WHERE e.match_key = v_key AND e.effective_status = 'active' AND nullif(btrim(e.claim_norm), '') IS NOT NULL
     ORDER BY e.ingested_at DESC LIMIT 1),
    nullif(btrim(split_part(v_key, '|', 2)), '')
  ) INTO v_claim_norm;

  SELECT e.vehicle INTO v_vehicle
  FROM public.insurance_recon_events e
  WHERE e.match_key = v_key AND e.effective_status = 'active'
    AND nullif(btrim(e.vehicle), '') IS NOT NULL
    AND NOT public.insurance_recon_is_placeholder_vehicle_reg(e.vehicle)
  ORDER BY CASE e.event_type WHEN 'insurance_do' THEN 0 WHEN 'payment_advisory' THEN 1 ELSE 2 END,
    length(public._recon_reg_norm(e.vehicle)) DESC, e.ingested_at DESC
  LIMIT 1;

  FOR r IN
    SELECT e.payload, e.event_type, e.ingested_at
    FROM public.insurance_recon_events e
    WHERE e.match_key = v_key
      AND e.effective_status = 'active'
      AND public.insurance_recon_payload_has_invoice_candidate(e.payload)
    ORDER BY CASE e.event_type WHEN 'insurance_do' THEN 0 WHEN 'payment_advisory' THEN 1 ELSE 2 END,
      e.ingested_at DESC
  LOOP
    v_invoice := public.insurance_recon_extract_invoice_from_payload(r.payload);
    IF v_invoice IS NOT NULL THEN
      EXIT;
    END IF;
  END LOOP;

  v_reg_norm := public.insurance_recon_reg_norm_for_card_link(v_vehicle);
  IF v_invoice IS NULL AND v_reg_norm <> '' THEN
    v_invoice := public.insurance_recon_mailbox_invoice_for_vrn(v_reg_norm);
  END IF;

  RETURN QUERY SELECT v_insurer, v_claim_norm, v_vehicle, v_invoice;
END;
$$;

CREATE OR REPLACE FUNCTION public.refresh_insurance_recon_match_card_link_backfill_batch(
  p_limit integer DEFAULT 25,
  p_after_match_key text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_key text;
  v_before_card integer;
  v_after_card integer;
  v_restored integer := 0;
  v_refreshed integer := 0;
  v_samples jsonb := '[]'::jsonb;
  v_after_cursor text := p_after_match_key;
  v_lim integer := greatest(coalesce(p_limit, 25), 1);
BEGIN
  PERFORM set_config('bodyshop.insurance_recon_skip_auto_sync', '1', true);

  FOR v_key IN
    SELECT cs.match_key
    FROM public.insurance_recon_claim_status cs
    WHERE cs.repair_card_id IS NULL
      AND 'NO_CARD' = ANY (cs.exception_codes)
      AND EXISTS (
        SELECT 1 FROM public.insurance_recon_events e
        WHERE e.match_key = cs.match_key AND e.effective_status = 'active'
      )
      AND (p_after_match_key IS NULL OR cs.match_key > p_after_match_key)
    ORDER BY cs.match_key
    LIMIT v_lim
  LOOP
    SELECT cs.repair_card_id INTO v_before_card
    FROM public.insurance_recon_claim_status cs WHERE cs.match_key = v_key;

    PERFORM public.refresh_insurance_recon_match(v_key);
    v_refreshed := v_refreshed + 1;
    v_after_cursor := v_key;

    SELECT cs.repair_card_id INTO v_after_card
    FROM public.insurance_recon_claim_status cs WHERE cs.match_key = v_key;

    IF v_before_card IS NULL AND v_after_card IS NOT NULL THEN
      v_restored := v_restored + 1;
      IF jsonb_array_length(v_samples) < 40 THEN
        v_samples := v_samples || jsonb_build_array(jsonb_build_object(
          'match_key', v_key, 'repair_card_id', v_after_card
        ));
      END IF;
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'refreshed_keys', v_refreshed,
    'restored_links', v_restored,
    'after_match_key', v_after_cursor,
    'auto_sync', 'skipped_during_refresh',
    'sample_restored', v_samples,
    'revision', public.insurance_recon_identity_resolver_revision()
  );
END;
$$;

COMMENT ON FUNCTION public.refresh_insurance_recon_match_card_link_backfill_batch(integer, text) IS
  'DBL-0218: Bounded NO_CARD matcher refresh; use repeated calls with after_match_key until refreshed_keys=0.';

CREATE OR REPLACE FUNCTION public.insurance_recon_refresh_identity_invoice_keys_batch(
  p_limit integer DEFAULT 40,
  p_after_match_key text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_key text;
  v_n integer := 0;
  v_after text := p_after_match_key;
  v_lim integer := greatest(coalesce(p_limit, 40), 1);
BEGIN
  PERFORM set_config('bodyshop.insurance_recon_skip_auto_sync', '1', true);

  FOR v_key IN
    SELECT DISTINCT e.match_key
    FROM public.insurance_recon_events e
    WHERE e.effective_status = 'active'
      AND nullif(btrim(e.match_key), '') IS NOT NULL
      AND (
        e.payload->'extracted_payment'->'source_facts' ? 'invoice'
        OR e.payload->'extracted_payment'->'source_facts' ? 'invoice_number'
        OR jsonb_typeof(e.payload->'extracted_payment'->'attachment_native_read') = 'array'
        OR public.insurance_recon_payload_has_invoice_candidate(e.payload)
      )
      AND (p_after_match_key IS NULL OR e.match_key > p_after_match_key)
    ORDER BY e.match_key
    LIMIT v_lim
  LOOP
    PERFORM public.refresh_insurance_recon_match(v_key);
    v_n := v_n + 1;
    v_after := v_key;
  END LOOP;

  RETURN jsonb_build_object(
    'refreshed_keys', v_n,
    'after_match_key', v_after,
    'revision', public.insurance_recon_identity_resolver_revision()
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_refresh_nocard_eligible_batch(
  p_limit integer DEFAULT 40,
  p_after_match_key text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_key text;
  v_reason text;
  v_n integer := 0;
  v_after text := p_after_match_key;
  v_lim integer := greatest(coalesce(p_limit, 40), 1);
  v_last_scanned text;
  v_scanned integer := 0;
BEGIN
  PERFORM set_config('bodyshop.insurance_recon_skip_auto_sync', '1', true);

  FOR v_key IN
    SELECT cs.match_key
    FROM public.insurance_recon_claim_status cs
    WHERE cs.action_code = 'NO_CARD'
      AND (p_after_match_key IS NULL OR cs.match_key > p_after_match_key)
    ORDER BY cs.match_key
    LIMIT greatest(v_lim * 5, v_lim)
  LOOP
    EXIT WHEN v_n >= v_lim;
    v_last_scanned := v_key;
    v_scanned := v_scanned + 1;
    v_reason := public.insurance_recon_classify_nocard_reason(v_key);
    IF v_reason IN ('linkable_invoice_vrn_settlement', 'has_effective_main_needs_match_refresh') THEN
      PERFORM public.refresh_insurance_recon_match(v_key);
      v_n := v_n + 1;
      v_after := v_key;
    END IF;
  END LOOP;

  IF v_n = 0 AND v_last_scanned IS NOT NULL THEN
    v_after := v_last_scanned;
  END IF;

  IF v_scanned = 0 THEN
    v_after := p_after_match_key;
  END IF;

  RETURN jsonb_build_object(
    'refreshed_keys', v_n,
    'after_match_key', v_after,
    'revision', public.insurance_recon_identity_resolver_revision()
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_bridge_backfill_null_match_keys(p_limit integer DEFAULT 5000, p_dry_run boolean DEFAULT true)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_rec record;
  v_bridged text;
  v_n integer := 0;
  v_updated integer := 0;
  v_claim text;
  v_insurer text;
BEGIN
  PERFORM set_config('bodyshop.insurance_recon_skip_auto_sync', '1', true);

  FOR v_rec IN
    SELECT e.id, e.insurer, e.vehicle, e.payload
    FROM public.insurance_recon_events e
    WHERE e.effective_status = 'active'
      AND nullif(btrim(e.match_key), '') IS NULL
      AND nullif(btrim(e.vehicle), '') IS NOT NULL
      AND public.insurance_recon_payload_has_invoice_candidate(e.payload)
    ORDER BY e.ingested_at
    LIMIT greatest(coalesce(p_limit, 500), 1)
  LOOP
    v_n := v_n + 1;
    v_bridged := public.insurance_recon_try_infer_match_key_from_bridge(
      v_rec.insurer, v_rec.vehicle, v_rec.payload
    );
    IF v_bridged IS NULL THEN
      CONTINUE;
    END IF;

    v_claim := nullif(btrim(split_part(v_bridged, '|', 2)), '');
    v_insurer := nullif(btrim(split_part(v_bridged, '|', 1)), '');

    IF NOT p_dry_run THEN
      UPDATE public.insurance_recon_events
      SET match_key = v_bridged,
          claim_norm = coalesce(claim_norm, v_claim),
          claim_raw = coalesce(claim_raw, v_claim),
          insurer = coalesce(insurer, v_insurer),
          payload = coalesce(payload, '{}'::jsonb) || jsonb_build_object(
            'match_key', v_bridged,
            'claim_norm', v_claim,
            'match_key_bridge_inferred', true
          )
      WHERE id = v_rec.id;
      INSERT INTO public.insurance_recon_claim_status (match_key, last_event_at, updated_at)
      VALUES (v_bridged, now(), now())
      ON CONFLICT (match_key) DO UPDATE SET updated_at = now();
      PERFORM public.refresh_insurance_recon_match(v_bridged);
    END IF;
    v_updated := v_updated + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'scanned', v_n,
    'bridge_updated', v_updated,
    'dry_run', p_dry_run,
    'identity_revision', public.insurance_recon_identity_resolver_revision()
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_reprocess_audit_corrections(
  p_dry_run boolean DEFAULT true,
  p_enqueue_sync boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_bridge jsonb;
  v_key text;
  v_linked_n integer := 0;
  v_alt_n integer := 0;
  v_nocard_before integer;
  v_nocard_after integer;
  v_tp_main_before numeric;
  v_tp_main_after numeric;
  v_card integer;
  v_rec record;
BEGIN
  PERFORM set_config('bodyshop.insurance_recon_skip_auto_sync', '1', true);

  SELECT count(*) INTO v_nocard_before
  FROM public.insurance_recon_claim_status cs WHERE cs.action_code = 'NO_CARD';

  v_tp_main_before := coalesce(public.sum_insurance_recon_effective_component('Tata AIG|TP20043762', 'MAIN'), 0);

  v_bridge := public.insurance_recon_bridge_backfill_null_match_keys(5000, p_dry_run);

  IF NOT p_dry_run THEN
    RAISE NOTICE
      'DBL-0218: historical refresh is batched — run insurance_recon_refresh_identity_invoice_keys_batch, refresh_insurance_recon_match_card_link_backfill_batch, insurance_recon_refresh_nocard_eligible_batch via ops script.';
  END IF;

  FOR v_rec IN
    SELECT DISTINCT i.repair_card_id AS rid, c.claim_intimation_no AS prior_claim
    FROM public.bodyshop_claim_intimation_import_rows i
    INNER JOIN public.bodyshop_repair_cards c ON c.id = i.repair_card_id
    WHERE i.result_status = 'skipped_conflict'
      AND public.normalize_insurance_claim_no(i.ic_claim_number) IS DISTINCT FROM
          public.normalize_insurance_claim_no(c.claim_intimation_no)
      AND EXISTS (
        SELECT 1 FROM public.insurance_recon_events e
        WHERE e.claim_norm = public.normalize_insurance_claim_no(i.ic_claim_number)
          AND e.effective_status = 'active'
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.insurance_recon_events e2
        WHERE e2.claim_norm = public.normalize_insurance_claim_no(c.claim_intimation_no)
          AND e2.effective_status = 'active'
      )
  LOOP
    IF NOT p_dry_run THEN
      PERFORM public.bodyshop_insurance_recon_refresh_match_keys_for_card(
        v_rec.rid, v_rec.prior_claim
      );
    END IF;
    v_alt_n := v_alt_n + 1;
  END LOOP;

  IF NOT p_dry_run THEN
    FOR v_card, v_key IN
      SELECT DISTINCT cs.repair_card_id, cs.match_key
      FROM public.insurance_recon_claim_status cs
      WHERE cs.repair_card_id IS NOT NULL
        AND cs.action_code <> 'NO_CARD'
        AND (
          cs.match_key = 'Tata AIG|TP20043762'
          OR EXISTS (
            SELECT 1 FROM public.insurance_recon_events e
            WHERE e.match_key = cs.match_key AND e.effective_status = 'active'
              AND coalesce(e.payload->>'match_key_bridge_inferred', 'false') = 'true'
          )
        )
    LOOP
      IF p_enqueue_sync THEN
        PERFORM public.insurance_recon_enqueue_deferred_card_sync(
          v_card, v_key, 'dbl_0218_reprocess_enqueue'
        );
      END IF;
      v_linked_n := v_linked_n + 1;
    END LOOP;
  END IF;

  v_tp_main_after := coalesce(public.sum_insurance_recon_effective_component('Tata AIG|TP20043762', 'MAIN'), 0);

  SELECT count(*) INTO v_nocard_after
  FROM public.insurance_recon_claim_status cs WHERE cs.action_code = 'NO_CARD';

  RETURN jsonb_build_object(
    'dry_run', p_dry_run,
    'bridge', v_bridge,
    'alt_id_cards_refreshed', v_alt_n,
    'ledger_sync_enqueued', v_linked_n,
    'nocard_before', v_nocard_before,
    'nocard_after', v_nocard_after,
    'tp20043762_main_before', v_tp_main_before,
    'tp20043762_main_after', v_tp_main_after,
    'identity_revision', public.insurance_recon_identity_resolver_revision(),
    'batch_entry_points', jsonb_build_array(
      'insurance_recon_refresh_identity_invoice_keys_batch',
      'refresh_insurance_recon_match_card_link_backfill_batch',
      'insurance_recon_refresh_nocard_eligible_batch'
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.refresh_insurance_recon_match_card_link_backfill_batch(integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.refresh_insurance_recon_match_card_link_backfill_batch(integer, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.insurance_recon_refresh_identity_invoice_keys_batch(integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.insurance_recon_refresh_identity_invoice_keys_batch(integer, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.insurance_recon_refresh_nocard_eligible_batch(integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.insurance_recon_refresh_nocard_eligible_batch(integer, text) TO authenticated, service_role;