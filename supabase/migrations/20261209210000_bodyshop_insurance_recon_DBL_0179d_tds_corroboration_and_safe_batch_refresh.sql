-- DBL-0179d — TDS corroboration pairing (not blanket null-UTR suppress); safe batch interpreted-key refresh.

CREATE OR REPLACE FUNCTION public.insurance_recon_extracted_payment_utr(p_payload jsonb)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT nullif(btrim(
    coalesce(
      p_payload->'extracted_payment'->>'utr',
      p_payload->>'utr'
    )
  ), '');
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_extracted_payment_date(p_payload jsonb)
RETURNS date
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT nullif(btrim(p_payload->'extracted_payment'->>'payment_date'), '')::date;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_mailbox_extract_corroborates_advisory(
  p_mailbox_event_id bigint,
  p_advisory_event_id bigint
)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.insurance_recon_events mb
    INNER JOIN public.insurance_recon_events a ON a.id = p_advisory_event_id
    WHERE mb.id = p_mailbox_event_id
      AND mb.match_key IS NOT DISTINCT FROM a.match_key
      AND mb.event_type IN ('mailbox_evidence', 'exception')
      AND mb.effective_status = 'active'
      AND a.event_type = 'payment_advisory'
      AND a.effective_status = 'active'
      AND NOT coalesce(a.excluded_from_post, false)
      AND public.insurance_recon_event_is_operational(mb.source_event_id)
      AND public.insurance_recon_event_is_operational(a.source_event_id)
      AND abs(
        coalesce(nullif(btrim(mb.payload->'extracted_payment'->>'tds_inr'), '')::numeric, 0)
        - coalesce(a.tds_inr, 0)
      ) <= 0.02
      AND (
        (
          public.insurance_recon_extracted_payment_utr(mb.payload) IS NOT NULL
          AND nullif(btrim(a.utr), '') IS NOT NULL
          AND upper(public.insurance_recon_extracted_payment_utr(mb.payload))
            = upper(btrim(a.utr))
        )
        OR split_part(mb.source_event_id, ':', 2) = split_part(a.source_event_id, ':', 2)
        OR (
          public.insurance_recon_extracted_payment_date(mb.payload) IS NOT NULL
          AND a.payment_date IS NOT NULL
          AND public.insurance_recon_extracted_payment_date(mb.payload) = a.payment_date
        )
        OR (
          (
            SELECT count(*)::integer
            FROM public.insurance_recon_events a2
            WHERE a2.match_key = a.match_key
              AND a2.event_type = 'payment_advisory'
              AND a2.effective_status = 'active'
              AND NOT coalesce(a2.excluded_from_post, false)
              AND public.insurance_recon_event_is_operational(a2.source_event_id)
              AND coalesce(a2.tds_inr, 0) > 0.01
              AND abs(coalesce(a2.tds_inr, 0) - coalesce(a.tds_inr, 0)) <= 0.02
          ) = 1
        )
      )
  );
$$;

COMMENT ON FUNCTION public.insurance_recon_mailbox_extract_corroborates_advisory(bigint, bigint) IS
  'DBL-0179d: corroborating mailbox extracted TDS vs a postable payment_advisory (UTR, same Gmail id, payment_date, or single-advice tranche).';

CREATE OR REPLACE FUNCTION public.sum_insurance_recon_engine_extracted_component(
  p_match_key text,
  p_component text
)
RETURNS numeric
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  WITH extracted AS (
    SELECT
      e.id,
      e.utr,
      e.payment_date,
      e.payment_component,
      e.payload,
      public.insurance_recon_normalize_extracted_payment(e.payload) AS xp
    FROM public.insurance_recon_events e
    WHERE e.match_key = btrim(p_match_key)
      AND e.effective_status = 'active'
      AND public.insurance_recon_event_is_operational(e.source_event_id)
      AND e.event_type IN ('mailbox_evidence', 'exception')
      AND public.insurance_recon_normalize_extracted_payment(e.payload) IS NOT NULL
      AND public.insurance_recon_engine_interpret_extracted_enabled()
  ),
  shaped AS (
    SELECT
      x.id,
      x.utr,
      x.payment_date,
      x.payment_component,
      x.payload,
      nullif(x.xp->>'main_inr', '')::numeric AS main_inr,
      nullif(x.xp->>'tds_inr', '')::numeric AS tds_inr,
      public.insurance_recon_extracted_gst_effective_inr(x.xp) AS gst_effective,
      public.insurance_recon_financial_duplicate_fingerprint(
        coalesce(public.insurance_recon_extracted_payment_utr(x.payload), x.utr),
        nullif(x.xp->>'main_inr', '')::numeric,
        public.insurance_recon_extracted_gst_effective_inr(x.xp),
        'MAIN',
        coalesce(public.insurance_recon_extracted_payment_date(x.payload), x.payment_date)
      ) AS fin_fp
    FROM extracted x
  ),
  advisory_fp AS (
    SELECT DISTINCT public.insurance_recon_financial_duplicate_fingerprint(
      e.utr, e.net_inr, e.gst_inr, e.payment_component, e.payment_date
    ) AS fin_fp
    FROM public.insurance_recon_events e
    WHERE e.match_key = btrim(p_match_key)
      AND e.event_type = 'payment_advisory'
      AND e.effective_status = 'active'
      AND NOT e.excluded_from_post
      AND public.insurance_recon_event_is_operational(e.source_event_id)
  ),
  deduped AS (
    SELECT s.*
    FROM shaped s
    WHERE NOT EXISTS (
      SELECT 1
      FROM public.insurance_recon_events a
      WHERE a.match_key = btrim(p_match_key)
        AND a.event_type = 'payment_advisory'
        AND a.effective_status = 'active'
        AND NOT a.excluded_from_post
        AND public.insurance_recon_event_is_operational(a.source_event_id)
        AND coalesce(s.main_inr, 0) > 0.01
        AND abs(coalesce(a.net_inr, 0) - coalesce(s.main_inr, 0)) <= 0.01
        AND (
          public.insurance_recon_extracted_payment_utr(s.payload) IS NULL
          OR a.utr IS NULL
          OR upper(public.insurance_recon_extracted_payment_utr(s.payload)) = upper(btrim(a.utr))
        )
    )
    AND NOT (
      coalesce(s.tds_inr, 0) > 0.01
      AND EXISTS (
        SELECT 1
        FROM public.insurance_recon_events a
        WHERE a.match_key = btrim(p_match_key)
          AND a.event_type = 'payment_advisory'
          AND a.effective_status = 'active'
          AND NOT a.excluded_from_post
          AND public.insurance_recon_event_is_operational(a.source_event_id)
          AND coalesce(a.tds_inr, 0) > 0.01
          AND public.insurance_recon_mailbox_extract_corroborates_advisory(s.id, a.id)
      )
    )
    AND (
      NOT public.insurance_recon_financial_duplicate_dedup_enabled()
      OR s.fin_fp IS NULL
      OR s.fin_fp NOT IN (SELECT fin_fp FROM advisory_fp WHERE fin_fp IS NOT NULL)
      OR s.id = (
        SELECT min(s2.id) FROM shaped s2
        WHERE s2.fin_fp IS NOT NULL AND s2.fin_fp = s.fin_fp
      )
    )
  )
  SELECT coalesce(sum(
    CASE p_component
      WHEN 'MAIN' THEN coalesce(d.main_inr, 0)
      WHEN 'TDS' THEN coalesce(d.tds_inr, 0)
      WHEN 'GST' THEN d.gst_effective
      ELSE 0
    END
  ), 0)
  FROM deduped d
  WHERE CASE WHEN p_component = 'GST' THEN d.gst_effective IS NOT NULL ELSE true END;
$$;

COMMENT ON FUNCTION public.sum_insurance_recon_engine_extracted_component(text, text) IS
  'DBL-0179 engine extract sums. 0179b MAIN dedup; 0179c/d TDS corroboration vs postable payment_advisory (Dot still stores all facts).';

CREATE OR REPLACE FUNCTION public.sync_bodyshop_insurance_recon_interpreted_keys(p_limit integer DEFAULT 500)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_key text;
  v_n integer := 0;
BEGIN
  PERFORM set_config('bodyshop.insurance_recon_skip_auto_sync', '1', true);
  FOR v_key IN
    SELECT DISTINCT e.match_key
    FROM public.insurance_recon_events e
    WHERE e.match_key IS NOT NULL
      AND e.effective_status = 'active'
      AND e.event_type IN ('mailbox_evidence', 'exception')
      AND public.insurance_recon_normalize_extracted_payment(e.payload) IS NOT NULL
    ORDER BY 1
    LIMIT greatest(p_limit, 1)
  LOOP
    PERFORM public.refresh_insurance_recon_match(v_key);
    v_n := v_n + 1;
  END LOOP;
  PERFORM set_config('bodyshop.insurance_recon_skip_auto_sync', '0', true);
  RETURN jsonb_build_object(
    'refreshed_match_keys', v_n,
    'auto_sync', 'skipped',
    'note', 'Matcher/KPI refresh only; ledger auto-sync disabled for this batch (DBL-0179d).'
  );
END;
$$;

COMMENT ON FUNCTION public.sync_bodyshop_insurance_recon_interpreted_keys(integer) IS
  'Batch refresh_insurance_recon_match for keys with mailbox/exception extracted_payment. Does NOT run ledger auto-sync (sets bodyshop.insurance_recon_skip_auto_sync for the batch). Updates insurance_recon_claim_status.';