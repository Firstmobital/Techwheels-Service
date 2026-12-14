-- DBL-0203: Mailbox ingest timeout guards (skip live card sync + deferred drain queue),
-- DBL-0202 partial_component overload fix, SBI CMP + Lifekaplan capture semantics,
-- matcher refresh backfill for affected keys.

CREATE OR REPLACE FUNCTION public.insurance_recon_mailbox_capture_semantics_revision()
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path TO 'public'
AS $$
  SELECT '20261214-dbl-0203';
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_ingest_timeout_guard_revision()
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path TO 'public'
AS $$
  SELECT '20261214-dbl-0203';
$$;

CREATE TABLE IF NOT EXISTS public.insurance_recon_deferred_card_sync_queue (
  repair_card_id integer NOT NULL,
  match_key text,
  reason text NOT NULL DEFAULT 'deferred',
  requested_at timestamptz NOT NULL DEFAULT now(),
  attempt_count integer NOT NULL DEFAULT 0,
  last_error text,
  completed_at timestamptz,
  CONSTRAINT insurance_recon_deferred_card_sync_queue_pkey PRIMARY KEY (repair_card_id),
  CONSTRAINT insurance_recon_deferred_card_sync_queue_card_fkey
    FOREIGN KEY (repair_card_id) REFERENCES public.bodyshop_repair_cards(id) ON DELETE CASCADE
);

COMMENT ON TABLE public.insurance_recon_deferred_card_sync_queue IS
  'Cards pending ledger auto-sync after mailbox ingest with skip_auto_sync (DBL-0203). Drained by pg_cron.';

CREATE OR REPLACE FUNCTION public.insurance_recon_enqueue_deferred_card_sync(
  p_repair_card_id integer,
  p_match_key text DEFAULT NULL,
  p_reason text DEFAULT 'mailbox_ingest'
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
BEGIN
  IF p_repair_card_id IS NULL OR p_repair_card_id <= 0 THEN
    RETURN;
  END IF;
  INSERT INTO public.insurance_recon_deferred_card_sync_queue (
    repair_card_id, match_key, reason, requested_at, attempt_count, last_error, completed_at
  ) VALUES (
    p_repair_card_id,
    nullif(btrim(p_match_key), ''),
    coalesce(nullif(btrim(p_reason), ''), 'mailbox_ingest'),
    now(),
    0,
    NULL,
    NULL
  )
  ON CONFLICT (repair_card_id) DO UPDATE SET
    match_key = COALESCE(EXCLUDED.match_key, insurance_recon_deferred_card_sync_queue.match_key),
    reason = EXCLUDED.reason,
    requested_at = now(),
    completed_at = NULL;
END;
$$;

COMMENT ON FUNCTION public.insurance_recon_enqueue_deferred_card_sync(integer, text, text) IS
  'Queue card for post-mailbox ledger auto-sync (DBL-0203).';

CREATE OR REPLACE FUNCTION public.insurance_recon_drain_deferred_card_sync(
  p_limit integer DEFAULT 5,
  p_max_ms integer DEFAULT 50000
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_started timestamptz := clock_timestamp();
  v_card integer;
  v_sync jsonb;
  v_processed integer := 0;
  v_ok integer := 0;
  v_err integer := 0;
  v_samples jsonb := '[]'::jsonb;
BEGIN
  PERFORM set_config('bodyshop.insurance_recon_skip_auto_sync', '0', true);

  FOR v_card IN
    SELECT q.repair_card_id
    FROM public.insurance_recon_deferred_card_sync_queue q
    WHERE q.completed_at IS NULL
    ORDER BY q.requested_at
    LIMIT greatest(p_limit, 1)
  LOOP
  EXIT WHEN p_max_ms IS NOT NULL
    AND extract(epoch FROM (clock_timestamp() - v_started)) * 1000 >= p_max_ms;

    v_processed := v_processed + 1;
    BEGIN
      v_sync := public.sync_bodyshop_insurance_recon_for_card(v_card, false, false);
      PERFORM public._bodyshop_insurance_recon_try_clear_accounts_review(v_card);
      DELETE FROM public.insurance_recon_deferred_card_sync_queue
      WHERE repair_card_id = v_card;

      v_ok := v_ok + 1;
      IF jsonb_array_length(v_samples) < 6 THEN
        v_samples := v_samples || jsonb_build_array(jsonb_build_object(
          'repair_card_id', v_card,
          'outcome', coalesce(v_sync->>'outcome', 'unknown')
        ));
      END IF;
    EXCEPTION
      WHEN OTHERS THEN
        v_err := v_err + 1;
        UPDATE public.insurance_recon_deferred_card_sync_queue
        SET attempt_count = attempt_count + 1,
            last_error = left(SQLERRM, 500)
        WHERE repair_card_id = v_card;
    END;
  END LOOP;

  RETURN jsonb_build_object(
    'revision', public.insurance_recon_ingest_timeout_guard_revision(),
    'processed', v_processed,
    'synced_ok', v_ok,
    'errors', v_err,
    'remaining', (
      SELECT count(*) FROM public.insurance_recon_deferred_card_sync_queue WHERE completed_at IS NULL
    ),
    'samples', v_samples
  );
END;
$$;

COMMENT ON FUNCTION public.insurance_recon_drain_deferred_card_sync(integer, integer) IS
  'Drain deferred card sync queue (DBL-0203). Called by pg_cron every minute.';

CREATE OR REPLACE FUNCTION public.insurance_recon_reschedule_deferred_card_sync_cron()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_jobid integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE NOTICE 'pg_cron not installed — skipping insurance-recon-deferred-card-sync';
    RETURN;
  END IF;

  FOR v_jobid IN
    SELECT jobid FROM cron.job WHERE jobname = 'insurance-recon-deferred-card-sync-ist'
  LOOP
    PERFORM cron.unschedule(v_jobid);
  END LOOP;

  PERFORM cron.schedule(
    'insurance-recon-deferred-card-sync-ist',
    '* * * * *',
    $cron$SELECT public.insurance_recon_drain_deferred_card_sync(4, 48000);$cron$
  );
END;
$$;

CREATE OR REPLACE FUNCTION public._insurance_recon_post_ingest_card_sync(p_match_key text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_card integer;
BEGIN
  IF coalesce(current_setting('bodyshop.insurance_recon_sync_depth', true), '') = '1' THEN
    RETURN;
  END IF;
  IF nullif(btrim(p_match_key), '') IS NULL THEN
    RETURN;
  END IF;

  SELECT cs.repair_card_id INTO v_card
    FROM public.insurance_recon_claim_status cs
   WHERE cs.match_key = btrim(p_match_key)
   ORDER BY cs.updated_at DESC
   LIMIT 1;

  IF coalesce(current_setting('bodyshop.insurance_recon_skip_auto_sync', true), '') = '1' THEN
    IF v_card IS NOT NULL THEN
      PERFORM public.insurance_recon_enqueue_deferred_card_sync(
        v_card, btrim(p_match_key), 'ingest_skip_auto_sync'
      );
    END IF;
    RETURN;
  END IF;

  IF v_card IS NOT NULL THEN
    PERFORM public.sync_bodyshop_insurance_recon_for_card(v_card, false, false);
    PERFORM public._bodyshop_insurance_recon_try_clear_accounts_review(v_card);
  END IF;
END;
$$;

COMMENT ON FUNCTION public._insurance_recon_post_ingest_card_sync(text) IS
  'Live auto-sync after matcher refresh; defers to queue when skip_auto_sync=1 (DBL-0203).';

CREATE OR REPLACE FUNCTION public.trg_insurance_recon_event_schedule_card_sync()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_card integer;
  v_key text;
BEGIN
  IF coalesce(current_setting('bodyshop.insurance_recon_skip_auto_sync', true), '') = '1' THEN
    v_key := nullif(btrim(NEW.match_key), '');
    IF v_key IS NOT NULL AND NEW.effective_status = 'active' THEN
      SELECT cs.repair_card_id INTO v_card
        FROM public.insurance_recon_claim_status cs
       WHERE cs.match_key = v_key AND cs.repair_card_id IS NOT NULL
       ORDER BY cs.updated_at DESC
       LIMIT 1;
      IF v_card IS NULL AND NEW.match_key IS NOT NULL THEN
        SELECT cs.repair_card_id INTO v_card
          FROM public.insurance_recon_claim_status cs
         WHERE cs.match_key = v_key
         LIMIT 1;
      END IF;
      IF v_card IS NOT NULL THEN
        PERFORM public.insurance_recon_enqueue_deferred_card_sync(v_card, v_key, 'event_trigger_skip');
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE'
     AND NEW.match_key IS NOT DISTINCT FROM OLD.match_key
     AND NEW.effective_status IS NOT DISTINCT FROM OLD.effective_status
     AND coalesce(NEW.excluded_from_post, false) IS NOT DISTINCT FROM coalesce(OLD.excluded_from_post, false)
     AND NEW.event_type IS NOT DISTINCT FROM OLD.event_type
     AND coalesce(NEW.net_inr, 0) IS NOT DISTINCT FROM coalesce(OLD.net_inr, 0)
     AND coalesce(NEW.do_amount_inr, 0) IS NOT DISTINCT FROM coalesce(OLD.do_amount_inr, 0) THEN
    RETURN NEW;
  END IF;

  v_key := nullif(btrim(NEW.match_key), '');
  IF v_key IS NULL OR NEW.effective_status IS DISTINCT FROM 'active' THEN
    RETURN NEW;
  END IF;

  SELECT cs.repair_card_id INTO v_card
    FROM public.insurance_recon_claim_status cs
   WHERE cs.match_key = v_key
     AND cs.repair_card_id IS NOT NULL
   ORDER BY cs.updated_at DESC
   LIMIT 1;

  IF v_card IS NOT NULL THEN
    PERFORM public.bodyshop_insurance_recon_schedule_card_recon(v_card, NULL, true);
  END IF;
  RETURN NEW;
END;
$$;

DROP FUNCTION IF EXISTS public.insurance_recon_derive_mailbox_extract_semantics(jsonb, text, text, numeric);

-- Full 5-arg semantics (DBL-0194 base + DBL-0203 capture rules)
CREATE OR REPLACE FUNCTION public.insurance_recon_derive_mailbox_extract_semantics(
  p_extracted jsonb,
  p_evidence_type text DEFAULT NULL,
  p_gmail text DEFAULT NULL,
  p_mail_do_inr numeric DEFAULT NULL,
  p_claim_norm text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SET search_path TO 'public'
AS $$
DECLARE
  v_out jsonb;
  v_main numeric;
  v_tds numeric;
  v_base numeric;
  v_def numeric;
  v_gst_paid numeric;
  v_status text;
  v_mail_do numeric;
  v_net jsonb;
  v_sf jsonb;
  v_advised numeric;
  v_doc_kind text;
  v_released numeric;
BEGIN
  IF p_extracted IS NULL THEN
    RETURN NULL;
  END IF;

  v_out := p_extracted;
  v_main := nullif(btrim(v_out->>'main_inr'), '')::numeric;
  v_tds := nullif(btrim(v_out->>'tds_inr'), '')::numeric;
  v_def := coalesce(
    nullif(btrim(v_out->>'deferred_gst_liability_inr'), '')::numeric,
    nullif(btrim(v_out->>'deferred_gst_raw'), '')::numeric
  );
  v_status := lower(btrim(coalesce(v_out->>'gst_payment_status', '')));
  v_mail_do := p_mail_do_inr;

  IF v_main IS NOT NULL AND v_main > 0.01 THEN
    NULL;
  ELSIF jsonb_typeof(v_out->'rows') = 'array' AND jsonb_array_length(v_out->'rows') > 0 THEN
    SELECT
      round(coalesce(sum(public._insurance_recon_parse_amount_text(elem->>'payment_amount_printed')), 0), 2),
      round(coalesce(sum(public._insurance_recon_parse_amount_text(elem->>'tds_printed')), 0), 2),
      round(coalesce(sum(
        CASE
          WHEN coalesce(public._insurance_recon_parse_amount_text(elem->>'gst_paid_printed'), 0) <= 0.01 THEN
            coalesce(
              public._insurance_recon_parse_amount_text(elem->>'gst_hold_printed'),
              public._insurance_recon_parse_amount_text(elem->>'service_tax_gst_printed'),
              0
            )
          ELSE 0
        END
      ), 0), 2),
      round(coalesce(sum(public._insurance_recon_parse_amount_text(elem->>'gst_paid_printed')), 0), 2)
    INTO v_main, v_tds, v_def, v_gst_paid
    FROM jsonb_array_elements(v_out->'rows') AS elem;

    IF coalesce(v_main, 0) <= 0.01 THEN
      RETURN v_out;
    END IF;

    v_out := v_out || jsonb_build_object(
      'main_inr', v_main,
      'engine_semantics_rule', 'bajaj_workbook_payment_lines'
    );
    IF coalesce(v_tds, 0) > 0.01 THEN
      v_out := v_out || jsonb_build_object('tds_inr', v_tds);
    END IF;
    IF coalesce(v_gst_paid, 0) > 0.01 THEN
      v_out := v_out
        || jsonb_build_object('gst_payment_inr', v_gst_paid, 'gst_payment_status', 'paid');
    ELSIF coalesce(v_def, 0) > 0.01 THEN
      v_out := v_out || jsonb_build_object(
        'deferred_gst_liability_inr', v_def,
        'gst_payment_inr', 0,
        'gst_payment_status', coalesce(nullif(v_status, ''), 'deferred_liability_only')
      );
    END IF;
    RETURN v_out;
  ELSIF jsonb_typeof(v_out->'source_report_rows') = 'array'
    AND jsonb_array_length(v_out->'source_report_rows') > 0
    AND coalesce(jsonb_array_length(COALESCE(v_out->'rows', '[]'::jsonb)), 0) = 0 THEN
    SELECT
      round(coalesce(sum(
        CASE
          WHEN jsonb_typeof(row) = 'array' AND jsonb_array_length(row) >= 5
            THEN public._insurance_recon_parse_amount_text(row->>4)
          ELSE NULL
        END
      ), 0), 2),
      round(coalesce(sum(
        CASE
          WHEN jsonb_typeof(row) = 'array' AND jsonb_array_length(row) >= 5
            THEN public._insurance_recon_parse_amount_text(row->>3)
          ELSE NULL
        END
      ), 0), 2),
      round(coalesce(sum(
        CASE
          WHEN jsonb_typeof(row) = 'array' AND jsonb_array_length(row) >= 5
            THEN public._insurance_recon_parse_amount_text(row->>2)
          ELSE NULL
        END
      ), 0), 2)
    INTO v_main, v_tds, v_def
    FROM jsonb_array_elements(v_out->'source_report_rows') AS row;

    IF coalesce(v_main, 0) <= 0.01 THEN
      RETURN v_out;
    END IF;

    v_out := v_out || jsonb_build_object(
      'main_inr', v_main,
      'engine_semantics_rule', 'bank_payee_source_report_rows'
    );
    IF coalesce(v_tds, 0) > 0.01 THEN
      v_out := v_out || jsonb_build_object('tds_inr', v_tds);
    END IF;
    IF coalesce(v_def, 0) > 0.01 THEN
      v_out := v_out || jsonb_build_object(
        'deferred_gst_liability_inr', v_def,
        'gst_payment_inr', 0,
        'gst_payment_status', 'deferred_liability_only'
      );
    END IF;
    RETURN v_out;
  ELSIF v_out ? 'source_facts' THEN
    v_net := public.insurance_recon_derive_validated_net_from_source_facts(v_out, p_claim_norm);
    IF v_net IS NOT NULL AND nullif(btrim(v_net->>'main_inr'), '')::numeric > 0.01 THEN
      RETURN v_net;
    END IF;

    v_sf := v_out->'source_facts';
    v_advised := nullif(btrim(v_sf->>'advised_amount_inr'), '')::numeric;
    v_doc_kind := lower(btrim(coalesce(v_sf->>'document_kind', '')));
    IF coalesce(v_advised, 0) > 0.01
      AND coalesce(v_main, 0) <= 0.01
      AND lower(btrim(coalesce(v_sf->>'source_role', ''))) = 'bank'
      AND v_doc_kind = ''
      AND nullif(btrim(p_claim_norm), '') IS NOT NULL
      AND (
        lower(btrim(coalesce(p_evidence_type, ''))) IN ('bank_only_advice', 'bank_advice')
        OR (v_sf ? 'cmp_reference')
        OR (v_sf ? 'e_cheque_no')
      )
    THEN
      RETURN v_out || jsonb_build_object(
        'main_inr', round(v_advised, 2),
        'engine_semantics_rule', 'sbi_cmp_bank_advised_single_claim',
        'gst_payment_status', coalesce(nullif(v_status, ''), 'unknown'),
        'mailbox_capture_semantics_revision', public.insurance_recon_mailbox_capture_semantics_revision()
      );
    END IF;
    RETURN v_out;
  ELSIF coalesce(nullif(btrim(v_out->>'released_as_printed'), '')::numeric, 0) > 0.01
    AND coalesce(v_main, 0) <= 0.01
    AND nullif(btrim(p_claim_norm), '') IS NOT NULL
    AND (v_out ? 'policy_no')
    AND lower(coalesce(v_out->>'parse_status', '')) = 'parsed'
    AND NOT (
      v_out ? 'source_facts'
      AND coalesce(nullif(btrim(v_out->'source_facts'->>'advised_amount_inr'), '')::numeric, 0) > 0.01
    )
  THEN
    v_released := nullif(btrim(v_out->>'released_as_printed'), '')::numeric;
    RETURN v_out || jsonb_build_object(
      'main_inr', round(v_released, 2),
      'engine_semantics_rule', 'lifekaplan_released_as_printed_single_claim',
      'gst_payment_status', coalesce(nullif(v_status, ''), 'unknown'),
      'mailbox_capture_semantics_revision', public.insurance_recon_mailbox_capture_semantics_revision()
    );
  ELSIF nullif(btrim(v_out->>'base_amount_paid_labeled_raw'), '')::numeric IS NOT NULL
    AND v_def IS NOT NULL AND v_def > 0.01 THEN
    v_base := nullif(btrim(v_out->>'base_amount_paid_labeled_raw'), '')::numeric;
    IF v_mail_do IS NOT NULL AND v_mail_do > 0.01
      AND abs((v_base + v_def) - v_mail_do) <= 1.00 THEN
      v_main := v_base;
      v_out := v_out || jsonb_build_object(
        'deferred_gst_liability_inr', v_def,
        'gst_payment_status', coalesce(nullif(v_status, ''), 'deferred_liability_only'),
        'engine_semantics_rule', 'icici_base_plus_deferred_corroborates_mail_do'
      );
    ELSE
      RETURN v_out;
    END IF;
  ELSE
    RETURN v_out;
  END IF;

  IF v_tds IS NULL OR v_tds <= 0 THEN
    v_tds := nullif(btrim(v_out->>'tds_raw'), '')::numeric;
  END IF;
  IF v_tds IS NOT NULL AND v_tds > 0.01 THEN
    v_out := v_out || jsonb_build_object('tds_inr', v_tds);
    IF v_main IS NOT NULL AND v_main > v_tds + 0.01
      AND nullif(btrim(v_out->>'base_amount_paid_labeled_raw'), '') IS NOT NULL THEN
      v_main := round(v_main - v_tds, 2);
      v_out := v_out || jsonb_build_object(
        'main_inr', v_main,
        'engine_semantics_rule',
        coalesce(v_out->>'engine_semantics_rule', 'icici_base_plus_deferred_corroborates_mail_do') || ';main_net_of_tds_on_tranche'
      );
    ELSIF v_main IS NOT NULL AND v_main > 0.01 THEN
      v_out := v_out || jsonb_build_object('main_inr', v_main);
    END IF;
  ELSIF v_main IS NOT NULL AND v_main > 0.01 THEN
    v_out := v_out || jsonb_build_object('main_inr', v_main);
  END IF;

  RETURN v_out;
END;
$$;

COMMENT ON FUNCTION public.insurance_recon_derive_mailbox_extract_semantics(jsonb, text, text, numeric, text) IS
  'Engine mailbox semantics: NEFT validated net, SBI CMP advised, Lifekaplan released (DBL-0203).';

-- DBL-0202 partial path: fix ambiguous derive_mailbox overload (NULL::numeric + claim_norm).
-- (partial_component + ingest patch appended via same file below)
CREATE OR REPLACE FUNCTION public.insurance_recon_event_partial_component_inr(
  p_component text,
  p_event_type text,
  p_excluded_from_post boolean,
  p_evidence_type text,
  p_net_inr numeric,
  p_net_advised_inr numeric,
  p_gst_inr numeric,
  p_tds_inr numeric,
  p_payment_component text,
  p_gmail_references text,
  p_payment_notes text,
  p_payload jsonb,
  p_utr text,
  p_p2_inferred text,
  p_p5_on boolean
)
RETURNS numeric
LANGUAGE plpgsql
STABLE
PARALLEL SAFE
SET search_path TO 'public'
AS $$
DECLARE
  v_comp text := upper(btrim(p_component));
  v_match text;
  v_claim text;
  v_mail_do numeric;
  v_notes text := lower(coalesce(p_payment_notes, '') || ' ' || coalesce(p_gmail_references, '') || ' ' || coalesce(p_evidence_type, ''));
  v_xp jsonb;
  v_synth jsonb;
  v_main_net numeric;
  v_cand numeric;
BEGIN
  IF NOT public.insurance_recon_cumulative_partial_payment_active() THEN
    RETURN NULL;
  END IF;

  IF p_event_type = 'payment_advisory' AND coalesce(p_excluded_from_post, false) THEN
    IF lower(btrim(coalesce(p_evidence_type, ''))) IN ('batch control', 'bank advice only') THEN
      RETURN NULL;
    END IF;

    IF v_comp = 'MAIN' THEN
      v_cand := NULL;
      IF coalesce(p_net_inr, 0) > 0.01 AND coalesce(p_gst_inr, 0) <= 0.01
        AND (
          v_notes LIKE '%stated base%'
          OR v_notes LIKE '%base amount paid%'
          OR v_notes LIKE '%defers gst%'
          OR v_notes LIKE '%deferred gst%'
          OR coalesce(p_evidence_type, '') ILIKE '%stated base%'
          OR nullif(btrim(p_utr), '') IS NOT NULL
        )
        AND NOT (v_notes LIKE '%not an exact verified main net%') THEN
        v_cand := coalesce(p_net_advised_inr, p_net_inr);
      END IF;
      IF v_cand IS NOT NULL THEN
        v_match := nullif(btrim(p_payload->>'match_key'), '');
        IF v_match IS NOT NULL THEN
          RETURN public.insurance_recon_finalize_main_component_inr(
            v_match, v_cand, p_net_inr, p_net_advised_inr, p_tds_inr, p_gst_inr,
            p_evidence_type, p_payment_notes, p_gmail_references
          );
        END IF;
        v_main_net := public.insurance_recon_partial_gross_base_main_inr(
          p_net_inr, p_net_advised_inr, p_tds_inr, p_gst_inr,
          p_evidence_type, p_payment_notes, p_gmail_references
        );
        IF v_main_net IS NOT NULL THEN
          RETURN v_main_net;
        END IF;
        RETURN round(v_cand, 2);
      END IF;

      IF coalesce(p_gst_inr, 0) > 0.01 THEN
        RETURN NULL;
      END IF;

      v_match := nullif(btrim(p_payload->>'match_key'), '');
      IF v_match IS NULL THEN
        RETURN NULL;
      END IF;

      IF NOT (
        nullif(btrim(p_utr), '') IS NOT NULL
        OR v_notes LIKE '%base amount paid%'
        OR v_notes LIKE '%main/base%'
        OR v_notes LIKE '%deferred gst%'
        OR v_notes LIKE '%defers gst%'
        OR coalesce(p_payload->>'gross_inr', '') <> ''
        OR public.insurance_recon_normalize_extracted_payment(p_payload) IS NOT NULL
      ) THEN
        RETURN NULL;
      END IF;

      v_mail_do := public._insurance_recon_effective_mail_do(v_match);
      v_claim := public.normalize_insurance_claim_no(
        nullif(split_part(v_match, '|', 2), '')
      );

      v_synth := public.insurance_recon_synthetic_extract_for_excluded_payment_advisory(
        coalesce(p_payload, '{}'::jsonb) || jsonb_build_object('match_key', v_match),
        p_tds_inr,
        p_utr,
        p_gmail_references,
        p_evidence_type
      );
      IF v_synth IS NULL THEN
        RETURN NULL;
      END IF;

      v_xp := public.insurance_recon_derive_mailbox_extract_semantics(
        v_synth,
        p_evidence_type,
        p_gmail_references,
        v_mail_do,
        v_claim
      );
      v_main_net := nullif(btrim(v_xp->>'main_inr'), '')::numeric;
      IF v_main_net IS NOT NULL AND v_main_net > 0.01 THEN
        IF coalesce(v_xp->>'engine_semantics_rule', '') LIKE '%main_net_of_tds%' THEN
          RETURN round(v_main_net, 2);
        END IF;
        RETURN public.insurance_recon_finalize_main_component_inr(
          v_match,
          v_main_net,
          coalesce(nullif(p_net_inr, 0), nullif(btrim(v_xp->>'base_amount_paid_labeled_raw'), '')::numeric),
          p_net_advised_inr,
          p_tds_inr,
          p_gst_inr,
          p_evidence_type,
          p_payment_notes,
          p_gmail_references
        );
      END IF;

      RETURN NULL;
    ELSIF v_comp = 'TDS' THEN
      IF coalesce(p_tds_inr, 0) > 0.01 THEN
        RETURN round(p_tds_inr, 2);
      END IF;
      RETURN NULL;
    ELSIF v_comp = 'GST' THEN
      RETURN NULL;
    END IF;
    RETURN NULL;
  END IF;

  IF p_event_type IN ('mailbox_evidence', 'exception') THEN
    v_claim := public.normalize_insurance_claim_no(
      coalesce(
        nullif(btrim(p_payload->>'claim_norm'), ''),
        nullif(split_part(nullif(btrim(p_payload->>'match_key'), ''), '|', 2), '')
      )
    );
    v_xp := public.insurance_recon_derive_mailbox_extract_semantics(
      public.insurance_recon_normalize_extracted_payment(p_payload),
      p_evidence_type,
      p_gmail_references,
      NULL::numeric,
      v_claim
    );
    IF v_xp IS NULL THEN
      RETURN NULL;
    END IF;
    IF v_comp = 'MAIN' THEN
      IF nullif(btrim(v_xp->>'main_inr'), '')::numeric > 0.01 THEN
        RETURN round((v_xp->>'main_inr')::numeric, 2);
      END IF;
    ELSIF v_comp = 'TDS' THEN
      IF nullif(btrim(v_xp->>'tds_inr'), '')::numeric > 0.01 THEN
        RETURN round((v_xp->>'tds_inr')::numeric, 2);
      END IF;
    ELSIF v_comp = 'GST' THEN
      RETURN public.insurance_recon_extracted_gst_effective_inr(v_xp);
    END IF;
  END IF;

  RETURN NULL;
END;
$$;

COMMENT ON FUNCTION public.insurance_recon_event_partial_component_inr(text, text, boolean, text, numeric, numeric, numeric, numeric, text, text, text, jsonb, text, text, boolean) IS
  'Per-event partial MAIN/TDS; DBL-0203 fixes mailbox derive overload.';


CREATE OR REPLACE FUNCTION public.ingest_insurance_recon_event(p_payload jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    SET row_security TO 'off'
    AS $$
DECLARE
  v_existing bigint;
  v_id bigint;
  v_event_type text;
  v_claim_raw text;
  v_claim_norm text;
  v_insurer text;
  v_match_key text;
  v_evidence text;
  v_source_event_id text;
  v_excluded boolean;
  v_payment_component text;
  v_email_date date;
  v_email_received_at timestamptz;
  v_email_precision text := 'unknown';
  v_supersedes bigint;
  v_component_inferred text;
  v_strict_infer boolean;
  v_canonical_ingest boolean;
  v_enrich jsonb;
  v_utr_enrich jsonb;
  v_extract_enrich jsonb;
  v_warn_missing_email_ts boolean := false;
  v_parsed record;
BEGIN
  v_source_event_id := nullif(btrim(p_payload->>'source_event_id'), '');
  IF v_source_event_id IS NULL THEN
    RAISE EXCEPTION 'source_event_id is required' USING ERRCODE = '23514';
  END IF;

  SELECT id INTO v_existing
  FROM public.insurance_recon_events
  WHERE source_event_id = v_source_event_id;

  IF v_existing IS NOT NULL THEN
    v_enrich := public.insurance_recon_try_enrich_event_email_received(v_existing, p_payload);
    v_utr_enrich := public.insurance_recon_try_enrich_event_payment_reference(v_existing, p_payload);
    v_extract_enrich := public.insurance_recon_try_enrich_event_extracted_payment(v_existing, p_payload);
    RETURN jsonb_build_object(
      'status', 'duplicate',
      'event_id', v_existing,
      'source_event_id', v_source_event_id,
      'email_metadata_enrich', v_enrich,
      'payment_reference_enrich', v_utr_enrich,
      'extracted_payment_enrich', v_extract_enrich,
      'readback', public.verify_insurance_recon_ingest_readback(v_existing)
    );
  END IF;

  v_strict_infer := public.insurance_recon_strict_payment_component_ingest_enabled();
  v_canonical_ingest := public.insurance_recon_match_key_canonical_ingest_enabled();

  v_event_type := lower(btrim(COALESCE(p_payload->>'event_type', 'payment_advisory')));
  IF v_event_type NOT IN ('payment_advisory', 'insurance_do', 'exception', 'mailbox_evidence') THEN
    RAISE EXCEPTION 'invalid event_type' USING ERRCODE = '23514';
  END IF;

  IF v_event_type = 'mailbox_evidence' THEN
    PERFORM set_config('bodyshop.insurance_recon_skip_auto_sync', '1', true);
  END IF;

  v_insurer := nullif(btrim(p_payload->>'insurer'), '');
  v_claim_raw := nullif(btrim(p_payload->>'claim_raw'), '');
  IF v_claim_raw IS NULL THEN
    v_claim_raw := nullif(btrim(p_payload->>'claim_number'), '');
  END IF;
  v_claim_norm := public.normalize_insurance_claim_no(
    COALESCE(nullif(btrim(p_payload->>'claim_norm'), ''), v_claim_raw)
  );

  IF v_canonical_ingest AND v_insurer IS NOT NULL AND v_claim_norm IS NOT NULL THEN
    v_match_key := public.insurance_recon_build_match_key(v_insurer, v_claim_norm);
  ELSE
    v_match_key := nullif(btrim(p_payload->>'match_key'), '');
    IF v_match_key IS NULL AND v_insurer IS NOT NULL AND v_claim_norm IS NOT NULL THEN
      v_match_key := v_insurer || '|' || v_claim_norm;
    END IF;
  END IF;

  IF v_match_key IS NULL THEN
    v_match_key := nullif(btrim(p_payload->>'match_key'), '');
  END IF;

  v_evidence := nullif(btrim(COALESCE(p_payload->>'evidence_type', p_payload->>'source_type')), '');
  v_excluded := public._insurance_recon_infer_excluded(
    v_evidence, p_payload->>'source_type', v_event_type, v_claim_norm
  );
  IF v_event_type = 'mailbox_evidence' THEN
    v_excluded := true;
  END IF;
  IF p_payload ? 'excluded_from_post' AND jsonb_typeof(p_payload->'excluded_from_post') = 'boolean' THEN
    v_excluded := (p_payload->>'excluded_from_post')::boolean;
    IF v_event_type = 'mailbox_evidence' THEN
      v_excluded := true;
    END IF;
  END IF;

  SELECT * INTO v_parsed FROM public.insurance_recon_parse_email_received(p_payload) LIMIT 1;
  v_email_received_at := v_parsed.received_at;
  v_email_precision := COALESCE(v_parsed.received_precision, 'unknown');

  v_email_date := COALESCE(
    public.insurance_recon_sync_email_date_columns(v_email_received_at, v_email_precision),
    (nullif(p_payload->>'source_email_date', ''))::date,
    (nullif(p_payload->>'email_date_ist', ''))::date
  );
  IF v_email_date IS NOT NULL AND v_email_received_at IS NULL THEN
    v_email_received_at := (to_char(v_email_date, 'YYYY-MM-DD') || ' 12:00:00')::timestamp AT TIME ZONE 'Asia/Kolkata';
    v_email_precision := 'date_only';
  END IF;

  IF v_email_date IS NOT NULL AND v_email_date > (current_date + 1) THEN
    RAISE EXCEPTION 'source email date cannot be in the future' USING ERRCODE = '23514';
  END IF;
  IF v_email_received_at IS NOT NULL AND v_email_received_at > (now() + interval '36 hours') THEN
    RAISE EXCEPTION 'source email received timestamp cannot be in the future' USING ERRCODE = '23514';
  END IF;

  v_payment_component := nullif(btrim(p_payload->>'payment_component'), '');
  IF v_strict_infer AND v_event_type NOT IN ('mailbox_evidence') THEN
    v_component_inferred := public.insurance_recon_infer_payment_component(
      v_event_type,
      (nullif(p_payload->>'net_inr', ''))::numeric,
      (nullif(p_payload->>'gst_inr', ''))::numeric,
      v_excluded
    );
    IF v_payment_component IS NULL THEN
      v_payment_component := v_component_inferred;
    END IF;
  END IF;

  v_supersedes := (nullif(p_payload->>'supersedes_event_id', ''))::bigint;

  IF v_event_type IN ('payment_advisory', 'insurance_do')
    AND NOT v_excluded
    AND v_email_received_at IS NULL
    AND public.insurance_recon_event_is_operational(v_source_event_id) THEN
    v_warn_missing_email_ts := true;
  END IF;

  INSERT INTO public.insurance_recon_events (
    batch_id, source_event_id, source_system, schema_version, event_type, ingested_at,
    insurer, claim_raw, claim_norm, match_key, vehicle, insured_name,
    payment_date, email_date_ist, net_inr, gross_inr, gst_inr, tds_inr, other_deductions_inr,
    do_amount_inr, utr, evidence_type, source_type, payment_notes, excluded_from_post,
    gmail_references, email_subject, source_attachment, exception_category, exception_detail, payload,
    payment_component, liability_amount_inr, gross_advised_inr, net_advised_inr,
    source_email_date, idempotency_key, supersedes_event_id,
    source_email_received_at, email_received_precision
  ) VALUES (
    (nullif(p_payload->>'batch_id', ''))::bigint,
    v_source_event_id,
    COALESCE(nullif(btrim(p_payload->>'source_system'), ''), 'chatgpt_dot'),
    COALESCE((p_payload->>'schema_version')::smallint, 2),
    v_event_type,
    COALESCE((nullif(p_payload->>'ingested_at', ''))::timestamptz, now()),
    v_insurer, v_claim_raw, v_claim_norm, v_match_key,
    nullif(btrim(p_payload->>'vehicle'), ''),
    nullif(btrim(p_payload->>'insured_name'), ''),
    (nullif(p_payload->>'payment_date', ''))::date,
    v_email_date,
    (nullif(p_payload->>'net_inr', ''))::numeric,
    (nullif(p_payload->>'gross_inr', ''))::numeric,
    (nullif(p_payload->>'gst_inr', ''))::numeric,
    (nullif(p_payload->>'tds_inr', ''))::numeric,
    (nullif(p_payload->>'other_deductions_inr', ''))::numeric,
    (nullif(p_payload->>'do_amount_inr', ''))::numeric,
    nullif(btrim(p_payload->>'utr'), ''),
    v_evidence,
    nullif(btrim(p_payload->>'source_type'), ''),
    nullif(btrim(p_payload->>'payment_notes'), ''),
    v_excluded,
    nullif(btrim(p_payload->>'gmail_references'), ''),
    nullif(btrim(p_payload->>'email_subject'), ''),
    nullif(btrim(p_payload->>'source_attachment'), ''),
    nullif(btrim(p_payload->>'exception_category'), ''),
    nullif(btrim(p_payload->>'exception_detail'), ''),
    COALESCE(p_payload, '{}'::jsonb),
    v_payment_component,
    (nullif(p_payload->>'liability_amount_inr', ''))::numeric,
    (nullif(p_payload->>'gross_advised_inr', ''))::numeric,
    (nullif(p_payload->>'net_advised_inr', ''))::numeric,
    v_email_date,
    COALESCE(nullif(btrim(p_payload->>'idempotency_key'), ''), v_source_event_id),
    v_supersedes,
    v_email_received_at,
    v_email_precision
  )
  RETURNING id INTO v_id;

  IF v_supersedes IS NOT NULL THEN
    UPDATE public.insurance_recon_events
    SET effective_status = 'superseded', record_version = record_version + 1
    WHERE id = v_supersedes AND effective_status = 'active';
  END IF;

  IF v_match_key IS NOT NULL THEN
    INSERT INTO public.insurance_recon_claim_status (match_key, last_event_at, updated_at)
    VALUES (v_match_key, now(), now())
    ON CONFLICT (match_key) DO UPDATE
    SET last_event_at = GREATEST(insurance_recon_claim_status.last_event_at, EXCLUDED.last_event_at),
        updated_at = now();
    PERFORM public.refresh_insurance_recon_match(v_match_key);
  END IF;

  RETURN jsonb_build_object(
    'status', 'created',
    'event_id', v_id,
    'source_event_id', v_source_event_id,
    'match_key', v_match_key,
    'excluded_from_post', v_excluded,
    'payment_component', v_payment_component,
    'source_email_received_at', v_email_received_at,
    'email_received_precision', v_email_precision,
    'warn_missing_email_received', v_warn_missing_email_ts,
    'readback', public.verify_insurance_recon_ingest_readback(v_id)
  );
END;
$$;

ALTER TABLE public.insurance_recon_deferred_card_sync_queue ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS insurance_recon_deferred_card_sync_queue_select ON public.insurance_recon_deferred_card_sync_queue;
CREATE POLICY insurance_recon_deferred_card_sync_queue_select ON public.insurance_recon_deferred_card_sync_queue
  FOR SELECT TO authenticated USING (public.insurance_recon_can_view());

DROP POLICY IF EXISTS admin_unrestricted_all_ops_v1 ON public.insurance_recon_deferred_card_sync_queue;
CREATE POLICY admin_unrestricted_all_ops_v1 ON public.insurance_recon_deferred_card_sync_queue
  TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());

GRANT SELECT ON public.insurance_recon_deferred_card_sync_queue TO authenticated;
GRANT ALL ON public.insurance_recon_deferred_card_sync_queue TO service_role;

REVOKE ALL ON FUNCTION public.insurance_recon_enqueue_deferred_card_sync(integer, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.insurance_recon_enqueue_deferred_card_sync(integer, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.insurance_recon_drain_deferred_card_sync(integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.insurance_recon_drain_deferred_card_sync(integer, integer) TO service_role;

REVOKE ALL ON FUNCTION public.insurance_recon_reschedule_deferred_card_sync_cron() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.insurance_recon_reschedule_deferred_card_sync_cron() TO service_role;

SELECT public.insurance_recon_reschedule_deferred_card_sync_cron();

SELECT public.refresh_insurance_recon_match('SBI General|MVO4400336');
SELECT public.refresh_insurance_recon_match('Shriram General|100003127N0138677');
