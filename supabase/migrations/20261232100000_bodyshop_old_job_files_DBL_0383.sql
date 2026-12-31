-- DBL-0383: repair files for insurer payments whose car was repaired before the app (June 2026).
--
-- The mails pay claims of jobs closed Dec 2025 - June 2026 that have no repair card, so the Payment Inbox shows "No file".
-- 1. bodyshop_old_job_files      : the list of old jobs, one row per DMS job card (claim <-> job is decided before a row goes in).
--                                  The rows hold customer data, so they are NOT in this file (the repository is public).
-- 2. bodyshop_card_other_claims  : a second claim no. of the same repair (Tata AIG pays the GST under 3000..., the rest under TP...).
-- 3. _bodyshop_make_old_job_file : makes one delivered card from a row. No customer message, no task, no invoice amount
--                                  (what the customer paid then is not known, so no customer due is shown; the DMS bill stays in the list).
-- 4. _bodyshop_undo_old_job_file : takes it back while no money or work is on it.
-- 5. The Payment Inbox reads the second claim no.

CREATE TABLE IF NOT EXISTS public.bodyshop_old_job_files (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  batch            text NOT NULL,
  job_card_no      text NOT NULL,
  claim_no         text NOT NULL,
  other_claim_no   text,
  insurer          text,
  policy_no        text,
  do_amount        numeric(14,2) CHECK (do_amount IS NULL OR do_amount > 0),
  bill_amount      numeric(14,2),
  why              text NOT NULL,
  reception_entry_id bigint,
  repair_card_id   integer,
  made_at          timestamptz,
  undone_at        timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_bodyshop_old_job_files_jc ON public.bodyshop_old_job_files (upper(btrim(job_card_no))) WHERE undone_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ux_bodyshop_old_job_files_claim ON public.bodyshop_old_job_files (claim_no) WHERE undone_at IS NULL;
ALTER TABLE public.bodyshop_old_job_files ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.bodyshop_old_job_files FROM PUBLIC, anon, authenticated;
COMMENT ON TABLE public.bodyshop_old_job_files IS 'DBL-0383: old jobs (before the app) that got a repair card because an insurer payment mail names their claim. bill_amount is the DMS bill; it is not on the card.';

CREATE TABLE IF NOT EXISTS public.bodyshop_card_other_claims (
  claim_norm     text PRIMARY KEY,
  repair_card_id integer NOT NULL REFERENCES public.bodyshop_repair_cards(id) ON DELETE CASCADE,
  note           text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_bodyshop_card_other_claims_card ON public.bodyshop_card_other_claims (repair_card_id);
ALTER TABLE public.bodyshop_card_other_claims ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.bodyshop_card_other_claims FROM PUBLIC, anon, authenticated;
COMMENT ON TABLE public.bodyshop_card_other_claims IS 'DBL-0383: another claim no. the insurer uses for the same repair. One claim no. belongs to one card.';

CREATE OR REPLACE FUNCTION public._bodyshop_make_old_job_file(p_id bigint)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  o public.bodyshop_old_job_files; j record; v_reg text; v_sa text; v_ins text; v_ev boolean;
  v_rec bigint; v_card integer; v_set bigint; v_actor constant text := 'old-job-import@system';
BEGIN
  SELECT * INTO o FROM public.bodyshop_old_job_files WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR o.undone_at IS NOT NULL THEN RAISE EXCEPTION 'old job % not found', p_id USING ERRCODE = 'P0002'; END IF;
  IF o.repair_card_id IS NOT NULL THEN RETURN o.repair_card_id; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('bodyshop_dms_import:' || upper(btrim(o.job_card_no)), 0));

  SELECT * INTO j FROM public.job_card_closed_data d
   WHERE upper(btrim(d.job_card_number)) = upper(btrim(o.job_card_no)) AND d.sr_type = 'Accident' AND d.closed_date_time IS NOT NULL
   ORDER BY d.closed_date_time DESC LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'no closed accident job %', o.job_card_no USING ERRCODE = 'P0002'; END IF;
  IF EXISTS (SELECT 1 FROM public.bodyshop_repair_cards c WHERE upper(btrim(c.job_card_no)) = upper(btrim(o.job_card_no)))
     OR EXISTS (SELECT 1 FROM public.service_reception_entries e WHERE upper(btrim(e.jc_number)) = upper(btrim(o.job_card_no))) THEN
    RAISE EXCEPTION 'job % is already in the app', o.job_card_no USING ERRCODE = '23505';
  END IF;
  IF EXISTS (SELECT 1 FROM public._payment_inbox_cards() c
              WHERE c.claim_norm IN (public.normalize_insurance_claim_no(o.claim_no), public.normalize_insurance_claim_no(o.other_claim_no))) THEN
    RAISE EXCEPTION 'claim of job % is already on a card', o.job_card_no USING ERRCODE = '23505';
  END IF;

  v_reg := upper(regexp_replace(j.vehicle_registration_number, '[^0-9A-Za-z]', '', 'g'));
  v_ev := upper(coalesce(j.portal, '')) = 'EV';
  SELECT em.employee_name INTO v_sa FROM public.employee_master em WHERE upper(em.employee_code) = upper(btrim(j.employee_code)) LIMIT 1;
  SELECT s.display_name INTO v_ins FROM public.settings_insurance_companies s WHERE s.id = public.resolve_settings_insurance_company_id(o.insurer);

  -- As in bodyshop_bootstrap_visit_from_dms_gap: with dms_import set the card triggers send no customer message.
  PERFORM set_config('bodyshop.dms_import', jsonb_build_object('step', 9, 'payment_type', 'insurance',
                      'customer_group', 'individual', 'insurance_company', coalesce(v_ins, o.insurer))::text, true);
  PERFORM set_config('bodyshop.step_manual', '1', true);
  PERFORM set_config('bodyshop.step_move_source', 'system', true);
  PERFORM set_config('bodyshop.step_move_reason', 'Old job, made for its insurer payment (DBL-0383)', true);
  PERFORM set_config('bodyshop.bypass_operational_write_guard', '1', true);
  PERFORM set_config('bodyshop.insurance_recon_defer', '1', true);
  PERFORM set_config('bodyshop.stage_reconcile_active', '1', true);  -- keep stage 17: the old steps were never filled in

  INSERT INTO public.service_reception_entries (reg_number, model, service_type, sa_employee_code, sa_name, sa_display_name, owner_name, owner_phone,
      source, jc_number, branch, portal, dealer_code, remark, created_by, created_at)
  VALUES (v_reg, nullif(btrim(j.parent_product_line), ''), 'Accident', nullif(upper(btrim(j.employee_code)), ''), coalesce(v_sa, 'Not known'), coalesce(v_sa, 'Not known'),
      nullif(btrim(concat_ws(' ', nullif(btrim(j.first_name), ''), nullif(btrim(j.last_name), ''))), ''),
      CASE WHEN j.account_phone_number ~ '^[0-9]{10}$' THEN j.account_phone_number END,
      'Old DMS job', upper(btrim(o.job_card_no)), j.branch, CASE WHEN v_ev THEN 'EV' ELSE 'PV' END, CASE WHEN v_ev THEN '500A840' ELSE '3000840' END,
      'Old job, made for its insurer payment (DBL-0383)', v_actor, j.created_date_time)
  RETURNING id INTO v_rec;

  SELECT c.id INTO v_card FROM public.bodyshop_repair_cards c WHERE c.reception_entry_id = v_rec;
  IF v_card IS NULL THEN RAISE EXCEPTION 'no card was made for job %', o.job_card_no; END IF;

  UPDATE public.bodyshop_repair_cards
     SET overall_status = 'delivered', closed_by_migration_at = now(), delivered_at = j.closed_date_time, delivery_status = 'done',
         current_stage = 17, current_stage_name = 'Payment', received_at = j.created_date_time,
         claim_intimation_no = o.claim_no, insurance_policy_no = nullif(btrim(o.policy_no), ''), created_by = NULL, updated_at = now()
   WHERE id = v_card;

  v_set := public._bodyshop_ensure_settlement(v_card);
  IF o.do_amount IS NOT NULL THEN
    UPDATE public.bodyshop_settlements SET do_amount = o.do_amount, do_status = 'received', do_reference = o.claim_no, updated_by = v_actor, updated_at = now() WHERE id = v_set;
  END IF;
  PERFORM public.recalc_bodyshop_settlement(v_set);

  IF o.other_claim_no IS NOT NULL THEN
    INSERT INTO public.bodyshop_card_other_claims (claim_norm, repair_card_id, note)
    VALUES (public.normalize_insurance_claim_no(o.other_claim_no), v_card, 'Second claim no. of the same repair');
  END IF;
  UPDATE public.bodyshop_old_job_files SET repair_card_id = v_card, reception_entry_id = v_rec, made_at = now() WHERE id = p_id;

  PERFORM set_config('bodyshop.dms_import', '', true);
  PERFORM set_config('bodyshop.step_manual', '0', true);
  PERFORM set_config('bodyshop.step_move_source', '', true);
  PERFORM set_config('bodyshop.step_move_reason', '', true);
  PERFORM set_config('bodyshop.stage_reconcile_active', '0', true);
  RETURN v_card;
END $function$;

-- The card is cancelled, not deleted, so the history stays.
CREATE OR REPLACE FUNCTION public._bodyshop_undo_old_job_file(p_id bigint)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE o public.bodyshop_old_job_files;
BEGIN
  SELECT * INTO o FROM public.bodyshop_old_job_files WHERE id = p_id AND undone_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'old job % not found', p_id USING ERRCODE = 'P0002'; END IF;
  IF o.repair_card_id IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM public.bodyshop_settlement_lines l WHERE l.repair_card_id = o.repair_card_id AND NOT l.is_reversed AND l.line_type <> 'reversal') THEN
      RAISE EXCEPTION 'card % has money on it: reverse it first', o.repair_card_id USING ERRCODE = '23514';
    END IF;
    PERFORM set_config('bodyshop.bypass_operational_write_guard', '1', true);
    PERFORM set_config('bodyshop.insurance_recon_defer', '1', true);
    DELETE FROM public.bodyshop_card_other_claims WHERE repair_card_id = o.repair_card_id;
    UPDATE public.bodyshop_repair_cards SET overall_status = 'cancelled', updated_at = now() WHERE id = o.repair_card_id;
  END IF;
  UPDATE public.bodyshop_old_job_files SET undone_at = now() WHERE id = p_id;
END $function$;

REVOKE ALL ON FUNCTION public._bodyshop_make_old_job_file(bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._bodyshop_undo_old_job_file(bigint) FROM PUBLIC, anon, authenticated;

-- 5. The Payment Inbox reads the second claim no. (edited in place: only these lines change)
DO $do$
DECLARE d text; a text; b text;
BEGIN
  d := pg_get_functiondef('public._payment_inbox_disbursement_rows(boolean)'::regprocedure);
  IF d !~ 'bodyshop_card_other_claims' THEN
    a := '    UNION ALL SELECT b.id, cs.repair_card_id, 95 FROM best b';
    IF length(d) - length(replace(d, a, '')) <> length(a) THEN RAISE EXCEPTION 'DBL-0383: _payment_inbox_disbursement_rows has changed'; END IF;
    EXECUTE replace(d, a, '    -- DBL-0383: another claim no. of the same repair' || chr(10)
      || '    UNION ALL SELECT b.id, oc.repair_card_id, 98 FROM best b JOIN public.bodyshop_card_other_claims oc ON oc.claim_norm = b.claim_norm' || chr(10) || a);
  END IF;

  d := pg_get_functiondef('public._payment_inbox_clear_matches(boolean)'::regprocedure);
  IF d !~ 'bodyshop_card_other_claims' THEN
    a := 'coalesce(q.claim_norm = q.cn OR q.claim_digits = q.cd, false) AS sure';
    b := '       AND (q.claim_norm = q.cn OR q.claim_digits = q.cd' || chr(10);
    IF length(d) - length(replace(d, a, '')) <> length(a) OR length(d) - length(replace(d, b, '')) <> length(b) THEN
      RAISE EXCEPTION 'DBL-0383: _payment_inbox_clear_matches has changed';
    END IF;
    d := replace(d, a, 'coalesce(q.claim_norm = q.cn OR q.claim_digits = q.cd, false)' || chr(10)
      || '           OR EXISTS (SELECT 1 FROM public.bodyshop_card_other_claims oc WHERE oc.claim_norm = q.cn AND oc.repair_card_id = q.card_id) AS sure  -- DBL-0383');
    d := replace(d, b, b || '            OR EXISTS (SELECT 1 FROM public.bodyshop_card_other_claims oc WHERE oc.claim_norm = q.cn AND oc.repair_card_id = q.card_id)' || chr(10));
    EXECUTE d;
  END IF;
END $do$;
