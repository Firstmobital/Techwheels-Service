-- DBL-0233 / IMPORT-PSF-DMS-001 — PSF Revenue Report (DMS) import reliability.
-- Bulk import RPC: upsert only inside the transaction; defer bodyshop reconcile,
-- mechanical voucher assignment, and bill-to sync to a durable per-JC queue + drain
-- (cron + Import page). Non-import writers keep synchronous statement triggers.

CREATE TABLE IF NOT EXISTS public.psf_revenue_dms_downstream_queue (
  job_card_number text NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  attempt_count integer NOT NULL DEFAULT 0,
  last_error text,
  CONSTRAINT psf_revenue_dms_downstream_queue_pkey PRIMARY KEY (job_card_number),
  CONSTRAINT psf_revenue_dms_downstream_queue_jc_nonempty CHECK (NULLIF(btrim(job_card_number), '') IS NOT NULL)
);

COMMENT ON TABLE public.psf_revenue_dms_downstream_queue IS
  'DBL-0233: Durable downstream work after PSF DMS bulk import (bodyshop bill-to + reconcile + mechanical vouchers). One row per JC; drain is idempotent.';

ALTER TABLE public.psf_revenue_dms_downstream_queue ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.psf_revenue_dms_downstream_queue FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.psf_revenue_dms_downstream_queue TO service_role;

CREATE OR REPLACE FUNCTION public.psf_revenue_dms_enqueue_downstream_queue(p_job_card_numbers text[])
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_count integer := 0;
BEGIN
  IF p_job_card_numbers IS NULL OR array_length(p_job_card_numbers, 1) IS NULL THEN
    RETURN 0;
  END IF;

  INSERT INTO public.psf_revenue_dms_downstream_queue AS q (job_card_number, requested_at, completed_at, attempt_count, last_error)
  SELECT DISTINCT upper(btrim(jc)), now(), NULL::timestamptz, 0, NULL::text
  FROM unnest(p_job_card_numbers) AS u(jc)
  WHERE NULLIF(btrim(jc), '') IS NOT NULL
  ON CONFLICT (job_card_number) DO UPDATE SET
    requested_at = EXCLUDED.requested_at,
    completed_at = NULL::timestamptz,
    attempt_count = 0,
    last_error = NULL::text;

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

COMMENT ON FUNCTION public.psf_revenue_dms_enqueue_downstream_queue(text[]) IS
  'DBL-0233: (Re)queue downstream bodyshop + mechanical work for job cards touched by a DMS import batch.';

CREATE OR REPLACE FUNCTION public.psf_revenue_dms_drain_downstream_queue(
  p_limit integer DEFAULT 25,
  p_max_ms integer DEFAULT 120000
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_started timestamptz := clock_timestamp();
  v_jc text;
  v_processed integer := 0;
  v_ok integer := 0;
  v_err integer := 0;
  v_pending bigint;
  v_limit integer := greatest(1, least(coalesce(p_limit, 25), 100));
BEGIN
  PERFORM set_config('statement_timeout', '120s', true);

  SELECT count(*) INTO v_pending
  FROM public.psf_revenue_dms_downstream_queue q
  WHERE q.completed_at IS NULL;

  IF coalesce(v_pending, 0) = 0 THEN
    RETURN jsonb_build_object(
      'revision', 'dbl-0233',
      'outcome', 'empty',
      'pending', 0,
      'processed', 0
    );
  END IF;

  FOR v_jc IN
    SELECT q.job_card_number
    FROM public.psf_revenue_dms_downstream_queue q
    WHERE q.completed_at IS NULL
    ORDER BY q.requested_at ASC, q.job_card_number ASC
    LIMIT v_limit
  LOOP
  EXIT WHEN extract(epoch FROM (clock_timestamp() - v_started)) * 1000 >= coalesce(p_max_ms, 120000);
    v_processed := v_processed + 1;
    BEGIN
      PERFORM public.sync_bodyshop_invoice_account_from_dms(ARRAY[v_jc]);
      PERFORM public.reconcile_bodyshop_invoice_from_dms(ARRAY[v_jc]);
      PERFORM public.accounts_mechanical_assign_eligible_null_vouchers(NULL, v_jc);

      UPDATE public.psf_revenue_dms_downstream_queue
         SET completed_at = now(),
             last_error = NULL
       WHERE job_card_number = v_jc;

      v_ok := v_ok + 1;
    EXCEPTION
      WHEN OTHERS THEN
        v_err := v_err + 1;
        UPDATE public.psf_revenue_dms_downstream_queue
           SET attempt_count = attempt_count + 1,
               last_error = left(SQLERRM, 500)
         WHERE job_card_number = v_jc;
    END;
  END LOOP;

  SELECT count(*) INTO v_pending
  FROM public.psf_revenue_dms_downstream_queue q
  WHERE q.completed_at IS NULL;

  RETURN jsonb_build_object(
    'revision', 'dbl-0233',
    'outcome', 'drained',
    'pending', coalesce(v_pending, 0),
    'processed', v_processed,
    'ok', v_ok,
    'errors', v_err,
    'elapsed_ms', round(extract(epoch FROM (clock_timestamp() - v_started)) * 1000)::integer
  );
END;
$$;

COMMENT ON FUNCTION public.psf_revenue_dms_drain_downstream_queue(integer, integer) IS
  'DBL-0233: Process queued downstream work for DMS import (bodyshop + mechanical). Safe to retry; uses existing reconcile + voucher assign RPCs.';

REVOKE ALL ON FUNCTION public.psf_revenue_dms_enqueue_downstream_queue(text[]) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.psf_revenue_dms_drain_downstream_queue(integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.psf_revenue_dms_enqueue_downstream_queue(text[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.psf_revenue_dms_drain_downstream_queue(integer, integer) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.run_psf_revenue_dms_import_batch(p_rows jsonb, p_sync_job_cards boolean DEFAULT false)
RETURNS TABLE(processed_rows integer, inserted_rows integer, updated_rows integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_processed integer := 0;
  v_inserted integer := 0;
  v_updated integer := 0;
  v_jcs text[];
BEGIN
  PERFORM set_config('statement_timeout', '120s', true);

  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' OR jsonb_array_length(p_rows) = 0 THEN
    RETURN QUERY SELECT 0, 0, 0;
    RETURN;
  END IF;

  ALTER TABLE public.psf_revenue_dms DISABLE TRIGGER trg_refresh_job_card_closed_dms_revenue;
  ALTER TABLE public.psf_revenue_dms DISABLE TRIGGER trg_sync_bodyshop_invoice_account_ins;
  ALTER TABLE public.psf_revenue_dms DISABLE TRIGGER trg_sync_bodyshop_invoice_account_upd;
  ALTER TABLE public.psf_revenue_dms DISABLE TRIGGER trg_psf_revenue_dms_assign_mechanical_vouchers;

  SELECT coalesce(array_agg(DISTINCT upper(btrim(r.job_card_number))), ARRAY[]::text[])
    INTO v_jcs
    FROM jsonb_to_recordset(p_rows) AS r(
      branch text,
      location text,
      portal text,
      job_card_number text,
      invoice_date date
    )
   WHERE nullif(btrim(r.location), '') IS NOT NULL
     AND nullif(btrim(r.portal), '') IS NOT NULL
     AND nullif(btrim(r.job_card_number), '') IS NOT NULL
     AND r.invoice_date IS NOT NULL
     AND coalesce(nullif(btrim(r.branch), ''), nullif(btrim(r.location), '')) IS NOT NULL;

  WITH src AS (
    SELECT
      coalesce(nullif(btrim(r.branch), ''), nullif(btrim(r.location), '')) AS branch,
      nullif(btrim(r.location), '') AS location,
      nullif(btrim(r.portal), '') AS portal,
      nullif(btrim(r.invoice_number), '') AS invoice_number,
      r.invoice_date,
      nullif(btrim(r.account), '') AS account,
      nullif(btrim(r.first_name), '') AS first_name,
      nullif(btrim(r.last_name), '') AS last_name,
      nullif(btrim(r.invoice_type), '') AS invoice_type,
      nullif(btrim(r.invoice_format), '') AS invoice_format,
      nullif(btrim(r.invoice_status), '') AS invoice_status,
      r.final_labour_amount,
      r.final_spares_amount,
      r.total_invoice_amount,
      upper(nullif(btrim(r.job_card_number), '')) AS job_card_number,
      nullif(btrim(r.sr_number), '') AS sr_number,
      upper(nullif(btrim(r.chassis_number), '')) AS chassis_number,
      nullif(btrim(r.vehicle_registration_number), '') AS vehicle_registration_number,
      nullif(btrim(r.irn), '') AS irn,
      r.irn_date,
      nullif(btrim(r.irn_status), '') AS irn_status,
      r.irn_cancellation_date,
      r.tcs_percent,
      r.tcs_assessable_amount,
      r.final_tcs_amount,
      nullif(btrim(r.cancellation_reason), '') AS cancellation_reason,
      nullif(btrim(r.arn), '') AS arn,
      nullif(btrim(r.crn), '') AS crn,
      nullif(btrim(r.contact_home_phone), '') AS contact_home_phone,
      nullif(btrim(r.account_phone_number), '') AS account_phone_number,
      nullif(btrim(r.contact_cell_phone), '') AS contact_cell_phone,
      nullif(btrim(r.contact_work_phone), '') AS contact_work_phone,
      nullif(btrim(r.jc_supervisor), '') AS jc_supervisor,
      r.delivery_date,
      nullif(btrim(r.reason_for_delay), '') AS reason_for_delay,
      nullif(btrim(r.sr_type), '') AS sr_type,
      r.kms_run,
      nullif(btrim(r.sr_assigned_to), '') AS sr_assigned_to,
      nullif(btrim(r.employee_code), '') AS employee_code,
      r.discounts_labour,
      r.other_charges_labour,
      r.service_tax,
      r.swachh_bharat_cess_amount,
      r.krishi_kalyan_cess_amount,
      r.wct,
      r.education_cess,
      r.discounts_parts,
      r.other_charges_parts,
      r.tax_parts,
      nullif(btrim(r.mode_of_payment), '') AS mode_of_payment,
      r.invoice_cancellation_date,
      nullif(btrim(r.prolife_flag), '') AS prolife_flag
    FROM jsonb_to_recordset(p_rows) AS r(
      branch text,
      location text,
      portal text,
      invoice_number text,
      invoice_date date,
      account text,
      first_name text,
      last_name text,
      invoice_type text,
      invoice_format text,
      invoice_status text,
      final_labour_amount numeric,
      final_spares_amount numeric,
      total_invoice_amount numeric,
      job_card_number text,
      sr_number text,
      chassis_number text,
      vehicle_registration_number text,
      irn text,
      irn_date date,
      irn_status text,
      irn_cancellation_date date,
      tcs_percent numeric,
      tcs_assessable_amount numeric,
      final_tcs_amount numeric,
      cancellation_reason text,
      arn text,
      crn text,
      contact_home_phone text,
      account_phone_number text,
      contact_cell_phone text,
      contact_work_phone text,
      jc_supervisor text,
      delivery_date date,
      reason_for_delay text,
      sr_type text,
      kms_run numeric,
      sr_assigned_to text,
      employee_code text,
      discounts_labour numeric,
      other_charges_labour numeric,
      service_tax numeric,
      swachh_bharat_cess_amount numeric,
      krishi_kalyan_cess_amount numeric,
      wct numeric,
      education_cess numeric,
      discounts_parts numeric,
      other_charges_parts numeric,
      tax_parts numeric,
      mode_of_payment text,
      invoice_cancellation_date date,
      prolife_flag text
    )
  ),
  eligible AS (
    SELECT *
    FROM src
    WHERE location IS NOT NULL
      AND portal IS NOT NULL
      AND job_card_number IS NOT NULL
      AND invoice_date IS NOT NULL
      AND branch IS NOT NULL
  ),
  upserted AS (
    INSERT INTO public.psf_revenue_dms AS t (
      branch,
      location,
      portal,
      invoice_number,
      invoice_date,
      account,
      first_name,
      last_name,
      invoice_type,
      invoice_format,
      invoice_status,
      final_labour_amount,
      final_spares_amount,
      total_invoice_amount,
      job_card_number,
      sr_number,
      chassis_number,
      vehicle_registration_number,
      irn,
      irn_date,
      irn_status,
      irn_cancellation_date,
      tcs_percent,
      tcs_assessable_amount,
      final_tcs_amount,
      cancellation_reason,
      arn,
      crn,
      contact_home_phone,
      account_phone_number,
      contact_cell_phone,
      contact_work_phone,
      jc_supervisor,
      delivery_date,
      reason_for_delay,
      sr_type,
      kms_run,
      sr_assigned_to,
      employee_code,
      discounts_labour,
      other_charges_labour,
      service_tax,
      swachh_bharat_cess_amount,
      krishi_kalyan_cess_amount,
      wct,
      education_cess,
      discounts_parts,
      other_charges_parts,
      tax_parts,
      mode_of_payment,
      invoice_cancellation_date,
      prolife_flag
    )
    SELECT
      branch,
      location,
      portal,
      invoice_number,
      invoice_date,
      account,
      first_name,
      last_name,
      invoice_type,
      invoice_format,
      invoice_status,
      final_labour_amount,
      final_spares_amount,
      total_invoice_amount,
      job_card_number,
      sr_number,
      chassis_number,
      vehicle_registration_number,
      irn,
      irn_date,
      irn_status,
      irn_cancellation_date,
      tcs_percent,
      tcs_assessable_amount,
      final_tcs_amount,
      cancellation_reason,
      arn,
      crn,
      contact_home_phone,
      account_phone_number,
      contact_cell_phone,
      contact_work_phone,
      jc_supervisor,
      delivery_date,
      reason_for_delay,
      sr_type,
      kms_run,
      sr_assigned_to,
      employee_code,
      discounts_labour,
      other_charges_labour,
      service_tax,
      swachh_bharat_cess_amount,
      krishi_kalyan_cess_amount,
      wct,
      education_cess,
      discounts_parts,
      other_charges_parts,
      tax_parts,
      mode_of_payment,
      invoice_cancellation_date,
      prolife_flag
    FROM eligible
    ON CONFLICT ON CONSTRAINT uq_psf_revenue_dms_location_portal_job_card_invoice_date
    DO UPDATE SET
      branch = EXCLUDED.branch,
      invoice_number = EXCLUDED.invoice_number,
      account = EXCLUDED.account,
      first_name = EXCLUDED.first_name,
      last_name = EXCLUDED.last_name,
      invoice_type = EXCLUDED.invoice_type,
      invoice_format = EXCLUDED.invoice_format,
      invoice_status = EXCLUDED.invoice_status,
      final_labour_amount = EXCLUDED.final_labour_amount,
      final_spares_amount = EXCLUDED.final_spares_amount,
      total_invoice_amount = EXCLUDED.total_invoice_amount,
      sr_number = EXCLUDED.sr_number,
      chassis_number = EXCLUDED.chassis_number,
      vehicle_registration_number = EXCLUDED.vehicle_registration_number,
      irn = EXCLUDED.irn,
      irn_date = EXCLUDED.irn_date,
      irn_status = EXCLUDED.irn_status,
      irn_cancellation_date = EXCLUDED.irn_cancellation_date,
      tcs_percent = EXCLUDED.tcs_percent,
      tcs_assessable_amount = EXCLUDED.tcs_assessable_amount,
      final_tcs_amount = EXCLUDED.final_tcs_amount,
      cancellation_reason = EXCLUDED.cancellation_reason,
      arn = EXCLUDED.arn,
      crn = EXCLUDED.crn,
      contact_home_phone = EXCLUDED.contact_home_phone,
      account_phone_number = EXCLUDED.account_phone_number,
      contact_cell_phone = EXCLUDED.contact_cell_phone,
      contact_work_phone = EXCLUDED.contact_work_phone,
      jc_supervisor = EXCLUDED.jc_supervisor,
      delivery_date = EXCLUDED.delivery_date,
      reason_for_delay = EXCLUDED.reason_for_delay,
      sr_type = EXCLUDED.sr_type,
      kms_run = EXCLUDED.kms_run,
      sr_assigned_to = EXCLUDED.sr_assigned_to,
      employee_code = EXCLUDED.employee_code,
      discounts_labour = EXCLUDED.discounts_labour,
      other_charges_labour = EXCLUDED.other_charges_labour,
      service_tax = EXCLUDED.service_tax,
      swachh_bharat_cess_amount = EXCLUDED.swachh_bharat_cess_amount,
      krishi_kalyan_cess_amount = EXCLUDED.krishi_kalyan_cess_amount,
      wct = EXCLUDED.wct,
      education_cess = EXCLUDED.education_cess,
      discounts_parts = EXCLUDED.discounts_parts,
      other_charges_parts = EXCLUDED.other_charges_parts,
      tax_parts = EXCLUDED.tax_parts,
      mode_of_payment = EXCLUDED.mode_of_payment,
      invoice_cancellation_date = EXCLUDED.invoice_cancellation_date,
      prolife_flag = EXCLUDED.prolife_flag,
      updated_at = now()
    RETURNING (xmax = 0) AS inserted_flag, job_card_number, location, portal
  )
  SELECT
    count(*)::integer,
    count(*) FILTER (WHERE inserted_flag)::integer,
    count(*) FILTER (WHERE NOT inserted_flag)::integer
  INTO v_processed, v_inserted, v_updated
  FROM upserted;

  PERFORM public.psf_revenue_dms_enqueue_downstream_queue(v_jcs);

  ALTER TABLE public.psf_revenue_dms ENABLE TRIGGER trg_refresh_job_card_closed_dms_revenue;
  ALTER TABLE public.psf_revenue_dms ENABLE TRIGGER trg_sync_bodyshop_invoice_account_ins;
  ALTER TABLE public.psf_revenue_dms ENABLE TRIGGER trg_sync_bodyshop_invoice_account_upd;
  ALTER TABLE public.psf_revenue_dms ENABLE TRIGGER trg_psf_revenue_dms_assign_mechanical_vouchers;

  IF p_sync_job_cards THEN
    PERFORM public.refresh_job_card_closed_dms_revenue_batch(p_rows);
  END IF;

  RETURN QUERY SELECT v_processed, v_inserted, v_updated;
EXCEPTION
  WHEN OTHERS THEN
    ALTER TABLE public.psf_revenue_dms ENABLE TRIGGER trg_refresh_job_card_closed_dms_revenue;
    ALTER TABLE public.psf_revenue_dms ENABLE TRIGGER trg_sync_bodyshop_invoice_account_ins;
    ALTER TABLE public.psf_revenue_dms ENABLE TRIGGER trg_sync_bodyshop_invoice_account_upd;
    ALTER TABLE public.psf_revenue_dms ENABLE TRIGGER trg_psf_revenue_dms_assign_mechanical_vouchers;
    RAISE;
END;
$$;

COMMENT ON FUNCTION public.run_psf_revenue_dms_import_batch(p_rows jsonb, p_sync_job_cards boolean) IS
  'DBL-0233: Bulk upsert psf_revenue_dms. Defers bodyshop reconcile + mechanical vouchers to psf_revenue_dms_downstream_queue; JCC mirror optional via p_sync_job_cards.';

DO $$
DECLARE
  v_jobid integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RETURN;
  END IF;

  FOR v_jobid IN
    SELECT jobid FROM cron.job WHERE jobname = 'psf-revenue-dms-downstream-drain-ist'
  LOOP
    PERFORM cron.unschedule(v_jobid);
  END LOOP;

  PERFORM cron.schedule(
    'psf-revenue-dms-downstream-drain-ist',
    '*/2 * * * *',
    $cron$SELECT public.psf_revenue_dms_drain_downstream_queue(20, 110000);$cron$
  );
END;
$$;