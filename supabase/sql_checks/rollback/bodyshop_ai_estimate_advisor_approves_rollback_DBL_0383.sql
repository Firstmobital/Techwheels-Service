-- Rollback of DBL-0383: approval rights, approve and alert as before (DBL-0328); the draft print is gone.

CREATE OR REPLACE FUNCTION public.bodyshop_ai_estimate_can_approve(p_card_id integer, p_total numeric)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT public.bodyshop_ai_estimate_can_edit(p_card_id) AND (public.is_admin()
      OR coalesce(auth.uid() = ANY (s.approver_user_ids), false)
      OR (public.bodyshop_is_step_manager() AND p_total <= s.manager_limit))
    FROM public.bodyshop_ai_estimate_settings s WHERE s.id = 1 $$;

CREATE OR REPLACE FUNCTION public.bodyshop_ai_estimate_approve(p_card_id integer, p_rev integer, p_total numeric)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE e public.bodyshop_ai_estimates; k public.bodyshop_repair_cards; r record; v_ch text[]; v_total numeric; v_reg text;
BEGIN
  SELECT * INTO e FROM public.bodyshop_ai_estimates WHERE repair_card_id = p_card_id FOR UPDATE;
  v_total := (e.totals->>'total')::numeric;
  IF NOT coalesce(public.bodyshop_ai_estimate_can_approve(p_card_id, v_total), false) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'You cannot approve an estimate of this amount.'); END IF;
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
  v_reg := upper(regexp_replace(coalesce(k.reg_number, ''), '[^A-Za-z0-9]', '', 'g'));
  SELECT x.model, x.km_reading INTO r FROM public.service_reception_entries x WHERE x.id = k.reception_entry_id;
  SELECT array_agg(DISTINCT upper(btrim(a.chassis_no))) FILTER (WHERE btrim(coalesce(a.chassis_no, '')) <> '') INTO v_ch
    FROM public.all_service_data a WHERE v_reg <> '' AND upper(btrim(a.vehicle_registration_number)) = v_reg;
  RETURN jsonb_build_object('ok', true, 'version', e.version, 'dealer', public.my_dealer_code(), 'estimate', jsonb_build_object(
    'number', 'EST-' || lpad(e.id::text, 5, '0'), 'version', e.version, 'approved_at', e.approved_at, 'approved_by', e.approved_by_name,
    'lines', e.lines, 'totals', e.totals,
    'customer_name', k.customer_name, 'customer_phone', k.customer_phone, 'payment_type', k.payment_type, 'insurer', k.insurance_company,
    'claim_no', k.claim_intimation_no, 'reg_number', v_reg, 'model', r.model, 'km', r.km_reading, 'chassis', CASE WHEN cardinality(v_ch) = 1 THEN v_ch[1] END,
    'job_card_no', k.job_card_no, 'received_at', k.received_at, 'branch', k.branch,
    'address', (SELECT nullif(concat_ws(', ', nullif(btrim(w.address), ''), nullif(btrim(w.city), ''), nullif(btrim(w.state), ''), nullif(btrim(w.pincode), '')), '')
                  FROM public.bodyshop_workshop_settings w WHERE lower(btrim(w.branch)) = lower(btrim(coalesce(k.branch, ''))) LIMIT 1)));
END $$;

CREATE OR REPLACE FUNCTION public.bodyshop_ai_estimate_alert(p_estimate_id bigint, p_kind text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE e public.bodyshop_ai_estimates; k public.bodyshop_repair_cards; s public.bodyshop_ai_estimate_settings; v_users uuid[]; n integer;
BEGIN
  SELECT * INTO e FROM public.bodyshop_ai_estimates WHERE id = p_estimate_id;
  SELECT * INTO k FROM public.bodyshop_repair_cards WHERE id = e.repair_card_id;
  SELECT * INTO s FROM public.bodyshop_ai_estimate_settings WHERE id = 1;
  -- draft: the people who can approve; needs staff: the advisor of the car and the managers
  SELECT array_agg(DISTINCT u) INTO v_users FROM (
    SELECT r.user_id AS u FROM public.bodyshop_alert_recipients('managers') r
    UNION ALL SELECT unnest(s.approver_user_ids) WHERE p_kind = 'draft'
    UNION ALL SELECT r.user_id FROM public.bodyshop_alert_recipients('employee:' || coalesce(k.sa_employee_code, '')) r WHERE p_kind = 'needs_staff') x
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

DROP FUNCTION IF EXISTS public.bodyshop_ai_estimate_preview(integer, integer);
DROP FUNCTION IF EXISTS public.bodyshop_ai_estimate_pdf_data(integer);
DROP FUNCTION IF EXISTS public.bodyshop_ai_estimate_is_my_car(integer);
