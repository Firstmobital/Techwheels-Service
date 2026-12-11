-- DBL-0192: Evidence-based repair card identity matching (extend DBL-0180 authorities).
-- Placeholder claims, insurer identity vs C/O billing text, unique-claim repair, guarded VRN/date + mailbox invoice.
-- No ingest/Dot/payload/exclusion changes.

CREATE OR REPLACE FUNCTION public.insurance_recon_claim_intimation_is_placeholder(p_claim text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path TO 'public'
AS $$
  SELECT CASE
    WHEN nullif(btrim(p_claim), '') IS NULL THEN true
    WHEN upper(btrim(p_claim)) IN (
      'BY MAIL', 'BY MAIL.', 'BYMAIL', 'MAIL CLAIM', 'MAIL', 'BY EMAIL', 'BYEMAIL',
      'TBA', 'NA', 'N/A', 'PENDING', 'UNKNOWN', 'NIL'
    ) THEN true
    ELSE upper(regexp_replace(btrim(p_claim), '[^0-9A-Z]', '', 'g')) IN (
      'BYMAIL', 'MAILCLAIM', 'MAIL', 'BYEMAIL', 'TBA', 'NA', 'PENDING', 'UNKNOWN', 'NIL'
    )
  END;
$$;

COMMENT ON FUNCTION public.insurance_recon_claim_intimation_is_placeholder(text) IS
  'True when repair-card claim_intimation is missing or a known non-claim placeholder (DBL-0192).';

CREATE OR REPLACE FUNCTION public.insurance_recon_repair_card_claim_compatible(
  p_card_id integer,
  p_claim_norm text
)
RETURNS boolean
LANGUAGE sql
STABLE
PARALLEL SAFE
SET search_path TO 'public'
AS $$
  SELECT CASE
    WHEN p_card_id IS NULL OR p_card_id <= 0 THEN false
    WHEN nullif(btrim(p_claim_norm), '') IS NULL THEN true
    ELSE COALESCE((
      SELECT
        public.insurance_recon_claim_intimation_is_placeholder(c.claim_intimation_no)
        OR public.normalize_insurance_claim_no(c.claim_intimation_no) = btrim(p_claim_norm)
      FROM public.bodyshop_repair_cards c
      WHERE c.id = p_card_id
    ), false)
  END;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_repair_card_identity_eligible(p_card_id integer)
RETURNS boolean
LANGUAGE sql
STABLE
PARALLEL SAFE
SET search_path TO 'public'
AS $$
  SELECT
    p_card_id IS NOT NULL
    AND p_card_id > 0
    AND EXISTS (
      SELECT 1
      FROM public.bodyshop_repair_cards c
      WHERE c.id = p_card_id
        AND coalesce(c.overall_status, 'active') <> 'cancelled'
        AND NOT public.bodyshop_recon_card_is_cash_or_foc(p_card_id)
    );
$$;

COMMENT ON FUNCTION public.insurance_recon_repair_card_identity_eligible(integer) IS
  'Active, non-cancelled, non-cash/FOC repair cards eligible for insurance identity link (DBL-0192).';

CREATE OR REPLACE FUNCTION public.insurance_recon_insurer_identity_compatible(
  p_mail_insurer text,
  p_card_insurer text DEFAULT NULL,
  p_invoice_account text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SET search_path TO 'public'
AS $$
DECLARE
  v_mail_canon text;
  v_card_canon text;
  v_mail_root text;
  v_card_blob text;
  v_card_root text;
  v_mail_alias text;
  v_card_alias text;
BEGIN
  v_mail_canon := public.normalize_insurer_for_recon(p_mail_insurer);
  v_card_canon := public.normalize_insurer_for_recon(
    coalesce(nullif(btrim(p_card_insurer), ''), nullif(btrim(p_invoice_account), ''))
  );
  IF v_mail_canon IS NOT NULL AND v_card_canon IS NOT NULL AND v_mail_canon = v_card_canon THEN
    RETURN true;
  END IF;

  v_mail_root := regexp_replace(lower(coalesce(v_mail_canon, p_mail_insurer, '')), '[^a-z0-9]', '', 'g');
  v_card_blob := lower(coalesce(p_card_insurer, '') || ' ' || coalesce(p_invoice_account, ''));
  v_card_root := regexp_replace(v_card_blob, '[^a-z0-9]', '', 'g');

  IF v_mail_root = '' OR v_card_root = '' THEN
    RETURN false;
  END IF;

  IF position(v_mail_root in v_card_root) > 0 OR position(v_card_root in v_mail_root) > 0 THEN
    RETURN true;
  END IF;

  SELECT a.canonical_insurer INTO v_mail_alias
  FROM public.insurance_recon_insurer_aliases a
  WHERE regexp_replace(a.alias_key, '[^a-z0-9]', '', 'g') = v_mail_root
     OR a.canonical_insurer = v_mail_canon
     OR position(regexp_replace(a.alias_key, '[^a-z0-9]', '', 'g') in v_mail_root) > 0
     OR position(v_mail_root in regexp_replace(a.alias_key, '[^a-z0-9]', '', 'g')) > 0
  ORDER BY length(a.alias_key) DESC
  LIMIT 1;

  IF v_mail_alias IS NOT NULL THEN
    SELECT a.canonical_insurer INTO v_card_alias
    FROM public.insurance_recon_insurer_aliases a
    WHERE position(regexp_replace(a.alias_key, '[^a-z0-9]', '', 'g') in v_card_root) > 0
       OR position(v_card_root in regexp_replace(a.alias_key, '[^a-z0-9]', '', 'g')) > 0
       OR position(regexp_replace(lower(a.canonical_insurer), '[^a-z0-9]', '', 'g') in v_card_root) > 0
    ORDER BY length(a.alias_key) DESC
    LIMIT 1;
    IF v_card_alias IS NULL
      AND position(regexp_replace(lower(v_mail_alias), '[^a-z0-9]', '', 'g') in v_card_root) > 0 THEN
      RETURN true;
    END IF;
    IF v_card_alias IS NOT NULL AND v_card_alias = v_mail_alias THEN
      RETURN true;
    END IF;
  END IF;

  RETURN false;
END;
$$;

COMMENT ON FUNCTION public.insurance_recon_insurer_identity_compatible(text, text, text) IS
  'Mail insurer vs card/DMS billing text — canonical or substring identity, not raw C/O equality (DBL-0192).';

CREATE OR REPLACE FUNCTION public.insurance_recon_mailbox_invoice_for_vrn(p_reg_norm text)
RETURNS text
LANGUAGE sql
STABLE
PARALLEL SAFE
SET search_path TO 'public'
AS $$
  SELECT nullif(btrim(coalesce(
    e.payload->'extracted_payment'->>'invoice',
    e.payload->>'invoice_number'
  )), '')
  FROM public.insurance_recon_events e
  WHERE e.event_type = 'mailbox_evidence'
    AND e.effective_status = 'active'
    AND nullif(btrim(p_reg_norm), '') IS NOT NULL
    AND public._recon_reg_norm(e.vehicle) = p_reg_norm
    AND nullif(btrim(coalesce(
      e.payload->'extracted_payment'->>'invoice',
      e.payload->>'invoice_number'
    )), '') IS NOT NULL
  ORDER BY e.email_date_ist DESC NULLS LAST, e.ingested_at DESC
  LIMIT 1;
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

  SELECT nullif(btrim(s.inv), '') INTO v_invoice
  FROM (
    SELECT COALESCE(
      e.payload->>'invoice_number', e.payload->>'invoice_no', e.payload->>'invoice',
      e.payload->'extracted_payment'->>'invoice', e.payload->'extracted_payment'->>'invoice_no_raw',
      e.payload->'source_workbook'->>'bill_no'
    ) AS inv, e.event_type, e.ingested_at
    FROM public.insurance_recon_events e
    WHERE e.match_key = v_key AND e.effective_status = 'active'
  ) s
  WHERE nullif(btrim(s.inv), '') IS NOT NULL
  ORDER BY CASE s.event_type WHEN 'insurance_do' THEN 0 WHEN 'payment_advisory' THEN 1 ELSE 2 END,
    s.ingested_at DESC
  LIMIT 1;

  v_reg_norm := public.insurance_recon_reg_norm_for_card_link(v_vehicle);
  IF v_invoice IS NULL AND v_reg_norm <> '' THEN
    v_invoice := public.insurance_recon_mailbox_invoice_for_vrn(v_reg_norm);
  END IF;

  RETURN QUERY SELECT v_insurer, v_claim_norm, v_vehicle, v_invoice;
END;
$$;

CREATE OR REPLACE FUNCTION public.resolve_bodyshop_card_for_recon(
  p_insurer text,
  p_claim_norm text,
  p_reg text DEFAULT NULL,
  p_invoice text DEFAULT NULL,
  p_mail_date date DEFAULT NULL,
  p_window_days integer DEFAULT 15,
  p_match_key text DEFAULT NULL
)
RETURNS integer
LANGUAGE plpgsql
STABLE
SET search_path TO 'public'
AS $$
DECLARE
  v_id integer;
  v_reg_norm text;
  v_window integer;
  v_match_key text;
  v_claim_count integer;
  v_candidate_ids integer[];
  v_mail_invoice text;
BEGIN
  v_window := GREATEST(1, LEAST(COALESCE(p_window_days, 15), 45));
  v_match_key := nullif(btrim(p_match_key), '');
  v_reg_norm := public.insurance_recon_reg_norm_for_card_link(p_reg);

  IF nullif(btrim(p_invoice), '') IS NOT NULL THEN
    SELECT s.repair_card_id INTO v_id
    FROM public.bodyshop_settlements s
    INNER JOIN public.bodyshop_repair_cards c ON c.id = s.repair_card_id
    WHERE upper(btrim(s.invoice_number)) = upper(btrim(p_invoice))
      AND public.insurance_recon_repair_card_identity_eligible(s.repair_card_id)
      AND (
        v_reg_norm = ''
        OR public._recon_reg_norm(c.reg_number) = v_reg_norm
      )
    ORDER BY s.updated_at DESC
    LIMIT 1;
    IF v_id IS NOT NULL
      AND public.insurance_recon_repair_card_claim_compatible(v_id, p_claim_norm) THEN
      RETURN v_id;
    END IF;
  END IF;

  IF nullif(btrim(p_claim_norm), '') IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT c.id INTO v_id
  FROM public.bodyshop_repair_cards c
  LEFT JOIN public.bodyshop_settlements s ON s.repair_card_id = c.id
  WHERE public.normalize_insurance_claim_no(c.claim_intimation_no) = btrim(p_claim_norm)
    AND public.insurance_recon_repair_card_identity_eligible(c.id)
    AND (
      v_reg_norm = ''
      OR public._recon_reg_norm(c.reg_number) = v_reg_norm
    )
  ORDER BY CASE WHEN s.id IS NOT NULL THEN 0 ELSE 1 END, c.updated_at DESC NULLS LAST
  LIMIT 1;

  IF v_id IS NOT NULL THEN
    IF public.insurance_recon_insurer_identity_compatible(
      p_insurer, (SELECT insurance_company FROM bodyshop_repair_cards WHERE id = v_id),
      (SELECT invoice_account FROM bodyshop_settlements WHERE repair_card_id = v_id ORDER BY updated_at DESC LIMIT 1)
    ) THEN
      RETURN v_id;
    END IF;
    v_id := NULL;
  END IF;

  SELECT count(*)::integer, coalesce(array_agg(q.id ORDER BY q.has_settlement DESC, q.updated_at DESC), '{}'::integer[])
  INTO v_claim_count, v_candidate_ids
  FROM (
    SELECT c.id, c.updated_at, (s.id IS NOT NULL) AS has_settlement
    FROM public.bodyshop_repair_cards c
    LEFT JOIN public.bodyshop_settlements s ON s.repair_card_id = c.id
    WHERE public.normalize_insurance_claim_no(c.claim_intimation_no) = btrim(p_claim_norm)
      AND public.insurance_recon_repair_card_identity_eligible(c.id)
      AND public.insurance_recon_insurer_identity_compatible(
        p_insurer, c.insurance_company,
        (SELECT invoice_account FROM bodyshop_settlements WHERE repair_card_id = c.id ORDER BY updated_at DESC LIMIT 1)
      )
  ) q;

  IF v_id IS NULL AND v_claim_count = 1 AND coalesce(array_length(v_candidate_ids, 1), 0) = 1 THEN
    RETURN v_candidate_ids[1];
  END IF;

  IF v_reg_norm <> '' AND v_match_key IS NOT NULL THEN
    v_mail_invoice := public.insurance_recon_mailbox_invoice_for_vrn(v_reg_norm);
    IF nullif(btrim(coalesce(p_invoice, v_mail_invoice)), '') IS NOT NULL THEN
      SELECT s.repair_card_id INTO v_id
      FROM public.bodyshop_settlements s
      INNER JOIN public.bodyshop_repair_cards c ON c.id = s.repair_card_id
      WHERE upper(btrim(s.invoice_number)) = upper(btrim(coalesce(p_invoice, v_mail_invoice)))
        AND public._recon_reg_norm(c.reg_number) = v_reg_norm
        AND public.insurance_recon_repair_card_identity_eligible(c.id)
        AND public.insurance_recon_repair_card_claim_compatible(c.id, p_claim_norm)
      ORDER BY abs(
        coalesce(p_mail_date, (
          SELECT min(coalesce(e.payment_date, e.email_date_ist))
          FROM insurance_recon_events e WHERE e.match_key = v_match_key AND e.effective_status = 'active'
        ), s.invoice_date) - s.invoice_date
      )
      LIMIT 1;
      IF v_id IS NOT NULL THEN
        RETURN v_id;
      END IF;
    END IF;
  END IF;

  IF v_reg_norm <> '' AND (v_match_key IS NOT NULL OR p_mail_date IS NOT NULL) THEN
    SELECT coalesce(array_agg(sub.id ORDER BY sub.invoice_date DESC, sub.updated_at DESC), '{}'::integer[])
    INTO v_candidate_ids
    FROM (
      SELECT DISTINCT c.id, s.invoice_date, c.updated_at
      FROM public.bodyshop_repair_cards c
      INNER JOIN public.bodyshop_settlements s ON s.repair_card_id = c.id
      WHERE public._recon_reg_norm(c.reg_number) = v_reg_norm
        AND (
          public.insurance_recon_claim_intimation_is_placeholder(c.claim_intimation_no)
          OR public.normalize_insurance_claim_no(c.claim_intimation_no) = btrim(p_claim_norm)
        )
        AND public.insurance_recon_repair_card_identity_eligible(c.id)
        AND public.insurance_recon_insurer_identity_compatible(p_insurer, c.insurance_company, s.invoice_account)
        AND s.invoice_date IS NOT NULL
        AND (
          (
            v_match_key IS NOT NULL
            AND EXISTS (
              SELECT 1 FROM public.insurance_recon_events e
              WHERE e.match_key = v_match_key AND e.effective_status = 'active'
                AND public.insurance_recon_event_is_operational(e.source_event_id)
                AND public.insurance_recon_mail_date_within_invoice_window(
                  coalesce(e.payment_date, e.email_date_ist, (timezone('Asia/Kolkata', e.ingested_at))::date),
                  s.invoice_date, v_window
                )
            )
          )
          OR (
            v_match_key IS NULL AND p_mail_date IS NOT NULL
            AND public.insurance_recon_mail_date_within_invoice_window(p_mail_date, s.invoice_date, v_window)
          )
        )
    ) sub;

    IF coalesce(array_length(v_candidate_ids, 1), 0) = 1 THEN
      RETURN v_candidate_ids[1];
    END IF;
  END IF;

  RETURN NULL;
END;
$$;

COMMENT ON FUNCTION public.resolve_bodyshop_card_for_recon(text, text, text, text, date, integer, text) IS
  'DBL-0192: invoice+VRN → claim (VRN or unique under insurer) → mailbox invoice → unique VRN/date without raw C/O insurer equality.';

CREATE OR REPLACE FUNCTION public.insurance_recon_match_repair_card_id(
  p_insurer text,
  p_claim_norm text,
  p_reg text DEFAULT NULL,
  p_invoice text DEFAULT NULL,
  p_mail_date date DEFAULT NULL,
  p_window_days integer DEFAULT 15,
  p_match_key text DEFAULT NULL
)
RETURNS integer
LANGUAGE plpgsql
STABLE
SET search_path TO 'public'
AS $$
DECLARE
  v_id integer;
BEGIN
  v_id := public.resolve_bodyshop_card_for_recon(
    p_insurer, p_claim_norm, p_reg, p_invoice, p_mail_date, p_window_days, p_match_key
  );
  IF v_id IS NOT NULL
    AND NOT public.insurance_recon_repair_card_claim_compatible(v_id, p_claim_norm) THEN
    RETURN NULL;
  END IF;
  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.refresh_insurance_recon_match_card_link_backfill()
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
    ORDER BY cs.match_key
  LOOP
    SELECT cs.repair_card_id INTO v_before_card
    FROM public.insurance_recon_claim_status cs WHERE cs.match_key = v_key;

    PERFORM public.refresh_insurance_recon_match(v_key);
    v_refreshed := v_refreshed + 1;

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

  PERFORM set_config('bodyshop.insurance_recon_skip_auto_sync', '0', true);

  RETURN jsonb_build_object(
    'refreshed_keys', v_refreshed,
    'restored_links', v_restored,
    'auto_sync', 'skipped_during_refresh',
    'sample_restored', v_samples,
    'revision', '20261211-dbl-0192'
  );
END;
$$;

-- Backfill: run via scripts/run-dbl-0192-card-link-backfill.mjs (avoids migration statement timeout).