-- DBL-0383: the advisor a car is allotted to approves its AI estimate (any amount), and can print the draft first.
-- The PDF follows the DMS "Estimate" print, so it also needs the job card date, address, customer GSTIN and warranty.
-- Rollback: supabase/sql_checks/rollback/bodyshop_ai_estimate_advisor_approves_rollback_DBL_0383.sql
SET LOCAL lock_timeout = '10s';

-- Is the signed-in person the advisor of this car?
CREATE OR REPLACE FUNCTION public.bodyshop_ai_estimate_is_my_car(p_card_id integer)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT EXISTS (SELECT 1 FROM public.bodyshop_repair_cards c
    JOIN public.user_employee_links l ON upper(btrim(l.employee_code)) = upper(btrim(c.sa_employee_code))
   WHERE c.id = p_card_id AND btrim(coalesce(c.sa_employee_code, '')) <> '' AND l.user_id = auth.uid() AND l.is_active) $$;

CREATE OR REPLACE FUNCTION public.bodyshop_ai_estimate_can_approve(p_card_id integer, p_total numeric)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT public.bodyshop_ai_estimate_can_edit(p_card_id) AND (public.is_admin()
      OR coalesce(auth.uid() = ANY (s.approver_user_ids), false)
      OR public.bodyshop_ai_estimate_is_my_car(p_card_id)
      OR (public.bodyshop_is_step_manager() AND p_total <= s.manager_limit))
    FROM public.bodyshop_ai_estimate_settings s WHERE s.id = 1 $$;

-- Everything the PDF prints, for the approved estimate and for the draft.
CREATE OR REPLACE FUNCTION public.bodyshop_ai_estimate_pdf_data(p_card_id integer)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE e public.bodyshop_ai_estimates; k public.bodyshop_repair_cards; r record; w record; v_ch text[]; v_reg text; v_addr text; v_gst text; v_jc timestamptz;
BEGIN
  SELECT * INTO e FROM public.bodyshop_ai_estimates WHERE repair_card_id = p_card_id;
  SELECT * INTO k FROM public.bodyshop_repair_cards WHERE id = p_card_id;
  v_reg := upper(regexp_replace(coalesce(k.reg_number, ''), '[^A-Za-z0-9]', '', 'g'));
  SELECT x.model, x.km_reading INTO r FROM public.service_reception_entries x WHERE x.id = k.reception_entry_id;
  SELECT array_agg(DISTINCT upper(btrim(a.chassis_no))) FILTER (WHERE btrim(coalesce(a.chassis_no, '')) <> '') INTO v_ch
    FROM public.all_service_data a WHERE v_reg <> '' AND upper(btrim(a.vehicle_registration_number)) = v_reg;
  -- the warranty end the DMS gave us; unknown stays empty
  SELECT max(a.extended_warranty_end_date) AS until INTO w
    FROM public.all_service_data a WHERE v_reg <> '' AND upper(btrim(a.vehicle_registration_number)) = v_reg;
  SELECT o.created_date_time INTO v_jc FROM public.open_job_cards o WHERE upper(o.job_card_number) = upper(btrim(k.job_card_no)) LIMIT 1;
  -- RC address, only when the RC owner is this customer (the car may have been sold)
  SELECT btrim(q.addr) INTO v_addr FROM (
    SELECT i.present_address AS addr, i.owner_name AS owner, 1 AS n FROM public.rto_idspay i WHERE lower(btrim(i.registration_no)) = lower(v_reg)
    UNION ALL SELECT c.api_rc_present_address, c.api_rc_owner, 2 FROM public.rto_cache c WHERE lower(btrim(c.registration_no)) = lower(v_reg)) q
   WHERE length(btrim(coalesce(q.addr, ''))) > 10
     AND upper(split_part(btrim(regexp_replace(q.owner, '^\s*(mr|mrs|ms|m/s)[. ]+', '', 'i')), ' ', 1))
       = upper(split_part(btrim(regexp_replace(k.customer_name, '^\s*(mr|mrs|ms|m/s)[. ]+', '', 'i')), ' ', 1))
   ORDER BY q.n LIMIT 1;
  SELECT nullif(btrim(a.gstin), '') INTO v_gst FROM public.accounts_customers a
   WHERE length(regexp_replace(coalesce(k.customer_phone, ''), '\D', '', 'g')) >= 10
     AND right(regexp_replace(a.phone, '\D', '', 'g'), 10) = right(regexp_replace(k.customer_phone, '\D', '', 'g'), 10) AND btrim(coalesce(a.gstin, '')) <> '' LIMIT 1;
  RETURN jsonb_build_object(
    'number', 'EST-' || lpad(e.id::text, 5, '0'), 'version', e.version, 'approved_at', CASE WHEN e.status = 'draft' THEN now() ELSE e.approved_at END,
    'approved_by', CASE WHEN e.status <> 'draft' THEN e.approved_by_name END, 'draft', e.status = 'draft', 'lines', e.lines, 'totals', e.totals,
    'customer_name', k.customer_name, 'customer_phone', k.customer_phone, 'customer_address', v_addr, 'customer_gstin', v_gst,
    'payment_type', k.payment_type, 'insurer', k.insurance_company, 'claim_no', k.claim_intimation_no,
    'reg_number', v_reg, 'model', r.model, 'km', r.km_reading, 'chassis', CASE WHEN cardinality(v_ch) = 1 THEN v_ch[1] END,
    'job_card_no', k.job_card_no, 'job_card_date', coalesce(v_jc, k.received_at), 'received_at', k.received_at, 'branch', k.branch,
    'warranty_expired', w.until < (now() AT TIME ZONE 'Asia/Kolkata')::date);
END $$;

CREATE OR REPLACE FUNCTION public.bodyshop_ai_estimate_approve(p_card_id integer, p_rev integer, p_total numeric)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE e public.bodyshop_ai_estimates; k public.bodyshop_repair_cards; v_total numeric;
BEGIN
  SELECT * INTO e FROM public.bodyshop_ai_estimates WHERE repair_card_id = p_card_id FOR UPDATE;
  v_total := (e.totals->>'total')::numeric;
  IF NOT coalesce(public.bodyshop_ai_estimate_can_approve(p_card_id, v_total), false) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'You cannot approve this estimate. The advisor of this car, a manager (up to the limit) or the owner can.'); END IF;
  IF e.status = 'done' THEN RETURN jsonb_build_object('ok', true, 'done', true, 'version', e.version); END IF;
  IF e.status NOT IN ('draft', 'approved') THEN RETURN jsonb_build_object('ok', false, 'error', 'There is no draft to approve.'); END IF;
  IF e.rev IS DISTINCT FROM p_rev OR v_total IS DISTINCT FROM p_total THEN
    RETURN jsonb_build_object('ok', false, 'code', 'changed', 'error', 'The estimate changed since you opened it. Check it again.'); END IF;
  SELECT * INTO k FROM public.bodyshop_repair_cards WHERE id = p_card_id;
  IF k.overall_status <> 'active' THEN RETURN jsonb_build_object('ok', false, 'error', 'This repair is not active.'); END IF;
  IF e.status = 'draft' THEN
    IF (e.totals->>'lines')::int = 0 OR v_total <= 0 THEN RETURN jsonb_build_object('ok', false, 'error', 'Add at least one line with a rate.'); END IF;
    IF (e.totals->>'missing_rates')::int > 0 THEN RETURN jsonb_build_object('ok', false, 'error', (e.totals->>'missing_rates') || ' line(s) have no rate. Fill them in first.'); END IF;
    UPDATE public.bodyshop_ai_estimates SET status = 'approved', version = version + 1, approved_by = auth.uid(),
           approved_by_name = public.bodyshop_ai_estimate_my_name(), approved_at = now(), updated_at = now() WHERE id = e.id RETURNING * INTO e;
    INSERT INTO public.bodyshop_ai_estimate_versions (estimate_id, version, lines, totals, approved_by, approved_by_name, approved_at)
    VALUES (e.id, e.version, e.lines, e.totals, e.approved_by, e.approved_by_name, e.approved_at);
  END IF;
  RETURN jsonb_build_object('ok', true, 'version', e.version, 'dealer', public.my_dealer_code(), 'estimate', public.bodyshop_ai_estimate_pdf_data(p_card_id));
END $$;

-- The estimate as it stands, to print and check. Changes nothing.
CREATE OR REPLACE FUNCTION public.bodyshop_ai_estimate_preview(p_card_id integer, p_rev integer)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE e public.bodyshop_ai_estimates;
BEGIN
  IF NOT coalesce(public.bodyshop_ai_estimate_can_edit(p_card_id), false) THEN RETURN jsonb_build_object('ok', false, 'error', 'You do not have permission for this car.'); END IF;
  SELECT * INTO e FROM public.bodyshop_ai_estimates WHERE repair_card_id = p_card_id;
  IF e.status IS NULL OR e.status NOT IN ('draft', 'approved', 'done') THEN RETURN jsonb_build_object('ok', false, 'error', 'There is no estimate to print yet.'); END IF;
  IF e.rev IS DISTINCT FROM p_rev THEN RETURN jsonb_build_object('ok', false, 'code', 'changed', 'error', 'The estimate changed since you opened it. It is loaded again; print it once more.'); END IF;
  RETURN jsonb_build_object('ok', true, 'estimate', public.bodyshop_ai_estimate_pdf_data(p_card_id));
END $$;

-- "Estimate to check" also goes to the advisor of the car, who can now approve it.
CREATE OR REPLACE FUNCTION public.bodyshop_ai_estimate_alert(p_estimate_id bigint, p_kind text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE e public.bodyshop_ai_estimates; k public.bodyshop_repair_cards; s public.bodyshop_ai_estimate_settings; v_users uuid[]; n integer;
BEGIN
  SELECT * INTO e FROM public.bodyshop_ai_estimates WHERE id = p_estimate_id;
  SELECT * INTO k FROM public.bodyshop_repair_cards WHERE id = e.repair_card_id;
  SELECT * INTO s FROM public.bodyshop_ai_estimate_settings WHERE id = 1;
  -- the advisor of the car and the managers; a draft also to the named approvers
  SELECT array_agg(DISTINCT u) INTO v_users FROM (
    SELECT r.user_id AS u FROM public.bodyshop_alert_recipients('managers') r
    UNION ALL SELECT unnest(s.approver_user_ids) WHERE p_kind = 'draft'
    UNION ALL SELECT r.user_id FROM public.bodyshop_alert_recipients('employee:' || coalesce(k.sa_employee_code, '')) r) x
   WHERE u IS NOT NULL;
  INSERT INTO public.customer_push_outbox (event_key, token_id, title, body, data)
  SELECT 'ai_estimate:' || e.id || ':' || p_kind || ':' || e.rev || ':' || e.attempts, t.id,
         left(CASE p_kind WHEN 'draft' THEN 'Estimate to check: ' ELSE 'Estimate needs you: ' END || coalesce(k.reg_number, k.job_card_no), 120),
         left(CASE p_kind WHEN 'draft' THEN 'Rs. ' || to_char((e.totals->>'total')::numeric, 'FM99,99,99,990.00')
                || CASE WHEN (e.totals->>'missing_rates')::int > 0 THEN ', ' || (e.totals->>'missing_rates') || ' rate(s) to fill' ELSE '' END || '. Open it to approve.'
              ELSE coalesce(e.staff_reason, 'Open the car to see what is needed.') END, 240),
         jsonb_build_object('type', 'bodyshop_estimate', 'audience', 'staff', 'repair_card_id', k.id::text)
    FROM public.device_push_tokens t JOIN public.users u ON u.id = t.user_id AND u.is_active
   WHERE t.audience = 'staff' AND t.is_active AND t.user_id = ANY (coalesce(v_users, '{}'))
  ON CONFLICT (event_key, token_id) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n > 0 THEN PERFORM public.invoke_send_chat_push(); END IF;
EXCEPTION WHEN OTHERS THEN RAISE WARNING 'bodyshop_ai_estimate_alert: %', SQLERRM;  -- an alert never stops the work
END $$;

REVOKE ALL ON FUNCTION public.bodyshop_ai_estimate_is_my_car(integer), public.bodyshop_ai_estimate_pdf_data(integer),
  public.bodyshop_ai_estimate_preview(integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bodyshop_ai_estimate_preview(integer, integer) TO authenticated;
