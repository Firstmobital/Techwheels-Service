-- DBL-0393: "Receive the car" (Repair Tracker step 1) asks less, and the claim intimation mail can go out from it.
-- Fix: the mobile number shown from the card counted as not filled until it was typed again. Email is optional. "What is damaged",
-- "Was the car parked" and the other-party questions are no longer needed. Type of loss takes several answers (loss_types);
-- loss_type and third_party, which the printed forms read, follow from it. The claim mail opens with the answers of step 1.
-- The old fields are still taken, so a phone app that is not updated yet keeps working. Needs DBL-0392. Safe to run again.
-- Rollback: supabase/sql_checks/rollback/bodyshop_receive_shorter_rollback_DBL_0393.sql
SET LOCAL lock_timeout = '10s';

-- [{part: car|accident|driver|odometer|finish, key, label, item}]; item = the step 1 checklist item it belongs to
CREATE OR REPLACE FUNCTION public.bodyshop_receive_left(p_card public.bodyshop_repair_cards) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  d jsonb; r jsonb; v_km integer; v_ins boolean; v_other boolean; v_phone text; v_fir boolean; v_off text[];
  v_today date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
  v_rows jsonb;
BEGIN
  SELECT accident_data, rc_data INTO d, r FROM public.claim_intimation_applications WHERE repair_card_id = p_card.id;
  d := coalesce(d, '{}'::jsonb); r := coalesce(r, '{}'::jsonb);
  IF p_card.reception_entry_id IS NOT NULL THEN
    SELECT km_reading INTO v_km FROM public.service_reception_entries WHERE id = p_card.reception_entry_id;
  END IF;
  v_ins := coalesce(p_card.payment_type, 'insurance') = 'insurance';
  v_other := d->>'driver_type' = 'other';
  v_phone := right(regexp_replace(coalesce(p_card.customer_phone, ''), '\D', '', 'g'), 10);
  v_fir := d->>'police_case' = 'yes';
  SELECT coalesce(array_agg(it->>'key'), '{}') INTO v_off
    FROM public.bodyshop_step_settings s, jsonb_array_elements(s.required_items) it WHERE s.step = 1 AND it->>'off' = 'true';

  SELECT coalesce(jsonb_agg(jsonb_build_object('part', x.part, 'key', x.key, 'label', x.label, 'item', x.item) ORDER BY x.n), '[]'::jsonb) INTO v_rows
  FROM (VALUES
    -- car, papers, customer
    (1,  'car', 'job_card_no',      'Job card no.',            'job_card_no',    true,  public.bodyshop_job_card_no_ok(p_card.job_card_no)),
    (2,  'car', 'payment_type',     'Who pays?',               'payment_type',   true,  p_card.payment_type IS NOT NULL),
    (3,  'car', 'customer_group',   'Individual or Firm',      'customer_group', true,  p_card.customer_group IS NOT NULL),
    (4,  'car', 'rc_details',       'Details of the car',      'receive_car',    v_ins, btrim(coalesce(r->>'owner_name', '')) <> '' AND btrim(coalesce(r->>'chassis', '')) <> '' AND btrim(coalesce(r->>'engine', '')) <> ''),
    (5,  'car', 'insurance_company', 'Insurance company',      'receive_car',    v_ins, btrim(coalesce(p_card.insurance_company, '')) <> ''),
    (6,  'car', 'insurance_policy_no', 'Policy no.',           'receive_car',    v_ins, btrim(coalesce(p_card.insurance_policy_no, '')) <> ''),
    (7,  'car', 'insurance_valid_date', 'Policy valid till',   'receive_car',    v_ins, p_card.insurance_valid_date IS NOT NULL),
    (8,  'car', 'doc_rc',           'RC front',                'receive_car',    true,  coalesce(p_card.doc_rc, false)),
    (9,  'car', 'doc_dl',           'Licence front',           'receive_car',    v_ins, coalesce(p_card.doc_dl, false)),
    (10, 'car', 'doc_insurance',    'Policy',                  'receive_car',    v_ins, coalesce(p_card.doc_insurance, false)),
    (11, 'car', 'customer_mobile',  'Mobile no.',              'receive_car',    true,  coalesce(d->>'customer_mobile', v_phone) ~ '^[6-9]\d{9}$'),   -- as shown: typed, else the number on the card
    (12, 'car', 'customer_email',   'Email',                   'receive_car',    btrim(coalesce(d->>'customer_email', '')) <> '', coalesce(d->>'customer_email', '') ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
    (13, 'car', 'insurance_type',   'Policy type',             'receive_car',    v_ins, coalesce(p_card.insurance_type, '') IN ('TMI', 'Non-TMI')),
    -- accident
    (20, 'accident', 'cause_of_loss',    'How did the accident happen? (20 letters or more)', 'receive_accident', v_ins, length(btrim(coalesce(d->>'cause_of_loss', ''))) >= 20),
    (21, 'accident', 'accident_date',    'Date',                 'receive_accident', v_ins, coalesce(public.bodyshop_receive_date(d->>'accident_date') <= v_today, false)),
    (22, 'accident', 'accident_time',    'Time',                 'receive_accident', v_ins, coalesce(d->>'accident_time', '') ~ '^([01]\d|2[0-3]):[0-5]\d$'),
    (23, 'accident', 'accident_place',   'Place',                'receive_accident', v_ins, length(btrim(coalesce(d->>'accident_place', ''))) >= 3),
    (24, 'accident', 'accident_pincode', 'Pincode',              'receive_accident', v_ins, coalesce(d->>'accident_pincode', '') ~ '^[1-9]\d{5}$'),
    (25, 'accident', 'accident_city',    'City',                 'receive_accident', v_ins, btrim(coalesce(d->>'accident_city', '')) <> ''),
    (26, 'accident', 'accident_state',   'State',                'receive_accident', v_ins, btrim(coalesce(d->>'accident_state', '')) <> ''),
    (28, 'accident', 'loss_type',        'Type of loss',         'receive_accident', v_ins, coalesce(jsonb_typeof(d->'loss_types') = 'array' AND d->'loss_types' <> '[]'::jsonb, false) OR coalesce(d->>'loss_type', '') IN ('partial', 'total', 'theft')),   -- the second: from a phone app that is not updated yet
    (35, 'accident', 'police_case',      'Police FIR / GD?',     'receive_accident', v_ins, coalesce(d->>'police_case', '') IN ('yes', 'no')),
    (36, 'accident', 'police_fir_no',    'FIR / GD no.',         'receive_accident', v_ins AND v_fir, btrim(coalesce(d->>'police_fir_no', '')) <> ''),
    (37, 'accident', 'police_fir_date',  'FIR date',             'receive_accident', v_ins AND v_fir, coalesce(public.bodyshop_receive_date(d->>'police_fir_date') <= v_today, false)),
    (38, 'accident', 'police_station',   'Police station',       'receive_accident', v_ins AND v_fir, btrim(coalesce(d->>'police_station', '')) <> ''),
    -- driver
    (40, 'driver', 'driver_type',     'Who was driving?',       'receive_driver', v_ins, coalesce(d->>'driver_type', '') IN ('owner', 'other')),
    (41, 'driver', 'driver_name',     'Driver''s name',         'receive_driver', v_ins AND v_other, btrim(coalesce(d->>'driver_name', '')) <> ''),
    (42, 'driver', 'driver_relation', 'Relation to owner',      'receive_driver', v_ins AND v_other, btrim(coalesce(d->>'driver_relation', '')) <> ''),
    (43, 'driver', 'driver_mobile',   'Driver''s mobile no.',   'receive_driver', v_ins AND v_other, coalesce(d->>'driver_mobile', '') ~ '^[6-9]\d{9}$'),
    (44, 'driver', 'driver_address',  'Driver''s address',      'receive_driver', v_ins AND v_other, btrim(coalesce(d->>'driver_address', '')) <> ''),
    (45, 'driver', 'dl_no',           'Licence no.',            'receive_driver', v_ins, length(btrim(coalesce(d->>'dl_no', ''))) >= 5),
    (46, 'driver', 'dl_valid_till',   'Licence valid till',     'receive_driver', v_ins, public.bodyshop_receive_date(d->>'dl_valid_till') IS NOT NULL),
    (47, 'driver', 'driver_dob',      'Date of birth',          'receive_driver', v_ins, coalesce(public.bodyshop_receive_date(d->>'driver_dob') < v_today, false)),
    (48, 'driver', 'dl_issuing_rto',  'Licence issued by (RTO)', 'receive_driver', v_ins, btrim(coalesce(d->>'dl_issuing_rto', '')) <> ''),
    (49, 'driver', 'persons_in_car',  'People in the car',      'receive_driver', v_ins, coalesce(d->>'persons_in_car', '') ~ '^\d{1,2}$'),
    (50, 'driver', 'vehicle_use',     'Car used for',           'receive_driver', v_ins, btrim(coalesce(d->>'vehicle_use', '')) <> ''),
    -- odometer
    (60, 'odometer', 'odometer_km',   'Odometer reading',       'receive_odometer', true, coalesce(d->>'odometer_km', '') ~ '^[1-9]\d{0,6}$' OR coalesce(v_km, 0) > 0),
    -- finish
    (70, 'finish', 'doc_claim_form',  'Signed claim form',      'claim_form', v_ins, coalesce(p_card.doc_claim_form, false)),
    (71, 'finish', 'promised_delivery', 'Promised delivery',    'promised_delivery', true, public.bodyshop_promised_delivery_ok(p_card))
  ) AS x(n, part, key, label, item, needed, ok)
  WHERE x.needed AND NOT coalesce(x.ok, false) AND NOT x.item = ANY (v_off);
  RETURN v_rows;
END $$;

-- Saves only what is sent. p_details: the typed answers. p_rc: {replace, source, fetched_at, rto_idspay_id, data}. p_policy: {company, no, valid_till, type}.
CREATE OR REPLACE FUNCTION public.bodyshop_receive_save(p_card_id integer, p_details jsonb DEFAULT NULL, p_rc jsonb DEFAULT NULL, p_policy jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path TO 'public' AS $$
DECLARE
  k public.bodyshop_repair_cards; a public.claim_intimation_applications; d jsonb; r jsonb; v_reg text; v_bad text; v_sides jsonb; v_phone text; v_loss jsonb;
  v_keys CONSTANT text[] := ARRAY['customer_mobile', 'customer_email', 'cause_of_loss', 'accident_date', 'accident_time', 'accident_place', 'accident_pincode',
    'accident_city', 'accident_state', 'loss_types', 'damaged_parts', 'loss_type', 'vehicle_parked', 'third_party', 'tp_vehicle_no', 'tp_name', 'tp_mobile', 'tp_injured',
    'police_case', 'police_fir_no', 'police_fir_date', 'police_station', 'driver_type', 'driver_name', 'driver_relation', 'driver_mobile', 'driver_address',
    'dl_no', 'dl_valid_till', 'driver_dob', 'dl_issuing_rto', 'persons_in_car', 'vehicle_use', 'customer_pan', 'customer_occupation', 'odometer_km'];
BEGIN
  IF NOT coalesce(public.bodyshop_step_can_act(p_card_id, 1), false) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'You do not have permission to change this car.');
  END IF;
  SELECT * INTO k FROM public.bodyshop_repair_cards WHERE id = p_card_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'Repair card not found.'); END IF;
  IF k.overall_status <> 'active' THEN RETURN jsonb_build_object('ok', false, 'error', 'This repair is closed.'); END IF;
  SELECT x INTO v_bad FROM jsonb_object_keys(coalesce(p_details, '{}'::jsonb)) x WHERE NOT x = ANY (v_keys) LIMIT 1;
  IF v_bad IS NOT NULL THEN RETURN jsonb_build_object('ok', false, 'error', 'Unknown field: ' || v_bad); END IF;
  IF length(coalesce(p_details, '{}'::jsonb)::text) > 10000 OR length(coalesce(p_rc, '{}'::jsonb)::text) > 200000 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'The text is too long.');
  END IF;

  IF p_policy IS NOT NULL THEN
    UPDATE public.bodyshop_repair_cards SET
      insurance_company = CASE WHEN p_policy ? 'company' THEN nullif(btrim(p_policy->>'company'), '') ELSE insurance_company END,
      insurance_policy_no = CASE WHEN p_policy ? 'no' THEN nullif(btrim(p_policy->>'no'), '') ELSE insurance_policy_no END,
      insurance_valid_date = CASE WHEN p_policy ? 'valid_till' THEN public.bodyshop_receive_date(p_policy->>'valid_till') ELSE insurance_valid_date END,
      insurance_type = CASE WHEN p_policy ? 'type' THEN nullif(p_policy->>'type', '') ELSE insurance_type END,
      updated_at = now()
     WHERE id = p_card_id RETURNING * INTO k;
    IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'You do not have permission to change this car.'); END IF;
  END IF;

  v_reg := regexp_replace(upper(coalesce(k.reg_number, '')), '[^A-Z0-9]', '', 'g');
  IF v_reg !~ '^[A-Z0-9]{4,15}$' THEN RETURN jsonb_build_object('ok', false, 'error', 'The car number is not right. Change it in Reception.'); END IF;
  INSERT INTO public.claim_intimation_applications (repair_card_id, reg_no, created_by) VALUES (p_card_id, v_reg, auth.uid())
    ON CONFLICT (repair_card_id) DO NOTHING;
  SELECT * INTO a FROM public.claim_intimation_applications WHERE repair_card_id = p_card_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'You do not have permission to change this car.'); END IF;

  d := a.accident_data || coalesce(p_details, '{}'::jsonb);
  r := CASE WHEN coalesce((p_rc->>'replace')::boolean, false) THEN '{}'::jsonb ELSE a.rc_data END || coalesce(p_rc->'data', '{}'::jsonb);
  -- the policy on the card is the one printed on the form
  r := r || jsonb_strip_nulls(jsonb_build_object('vehicle_insurance_company_name', k.insurance_company,
    'vehicle_insurance_policy_number', k.insurance_policy_no, 'vehicle_insurance_upto', k.insurance_valid_date));
  -- the number shown from the card is the one printed, until another one is typed
  v_phone := right(regexp_replace(coalesce(k.customer_phone, ''), '\D', '', 'g'), 10);
  IF NOT d ? 'customer_mobile' AND v_phone ~ '^[6-9]\d{9}$' THEN d := d || jsonb_build_object('customer_mobile', v_phone); END IF;
  -- type of loss: several answers; what the printed forms and older screens read follows from them
  IF p_details ? 'loss_type' AND NOT p_details ? 'loss_types' THEN d := d - 'loss_types'; END IF;
  v_loss := d->'loss_types';
  IF v_loss IS NOT NULL THEN
    IF jsonb_typeof(v_loss) <> 'array' OR NOT v_loss <@ '["own_damage", "third_party", "body_injury", "property", "partial", "total", "theft"]'::jsonb THEN
      RETURN jsonb_build_object('ok', false, 'error', 'Type of loss is not right.');
    END IF;
    IF p_details ? 'loss_types' THEN
      d := d || jsonb_build_object(
        'loss_type', CASE WHEN v_loss ? 'theft' THEN 'theft' WHEN v_loss ? 'total' THEN 'total' WHEN v_loss ?| ARRAY['own_damage', 'partial'] THEN 'partial' ELSE '' END,
        -- only a body injury: it may be somebody in the car, so another party is neither Yes nor No
        'third_party', CASE WHEN v_loss ?| ARRAY['third_party', 'property'] THEN 'yes' WHEN v_loss = '[]'::jsonb OR v_loss ? 'body_injury' THEN '' ELSE 'no' END);
    END IF;
  END IF;
  -- damaged side from the damaged parts
  SELECT coalesce(jsonb_agg(DISTINCT s), '[]'::jsonb) INTO v_sides
    FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(d->'damaged_parts') = 'array' THEN d->'damaged_parts' ELSE '[]'::jsonb END) p,
    LATERAL unnest(CASE
      WHEN p IN ('Front Bumper', 'Bonnet / Hood', 'Front Windshield', 'Headlights / Grille') THEN ARRAY['front']
      WHEN p IN ('Rear Bumper', 'Tailgate / Boot', 'Rear Glass') THEN ARRAY['rear']
      WHEN p = 'Left Side / Doors' THEN ARRAY['front_left', 'rear_left']
      WHEN p = 'Right Side / Doors' THEN ARRAY['front_right', 'rear_right']
      WHEN p = 'Roof' THEN ARRAY['roof'] ELSE '{}'::text[] END) s;
  d := d || jsonb_build_object('damage_sides', v_sides, 'policy_type', coalesce(k.insurance_type, ''),
    'police_reported', coalesce(d->>'police_case', '') = 'yes', 'third_party_injury', coalesce(d->>'third_party', '') = 'yes',
    'driver_same_as_owner', coalesce(d->>'driver_type', '') = 'owner', 'workshop_branch', coalesce(nullif(btrim(k.branch), ''), 'Sitapura'));
  IF d->>'driver_type' = 'owner' THEN d := d || jsonb_build_object('driver_name', coalesce(r->>'owner_name', '')); END IF;

  UPDATE public.claim_intimation_applications SET
    reg_no = v_reg, accident_data = d, rc_data = r,
    rc_source = CASE WHEN p_rc->>'source' IN ('rto_idspay', 'live', 'manual') THEN p_rc->>'source' ELSE rc_source END,
    rc_fetched_at = coalesce(nullif(p_rc->>'fetched_at', '')::timestamptz, rc_fetched_at),
    rto_idspay_id = coalesce(nullif(p_rc->>'rto_idspay_id', '')::uuid, rto_idspay_id),
    insurer_company_id = public.resolve_settings_insurance_company_id(k.insurance_company)::integer, insurer_display_name = k.insurance_company,
    owner_name = nullif(r->>'owner_name', ''), model = nullif(r->>'model', ''), chassis = nullif(r->>'chassis', ''), engine = nullif(r->>'engine', ''),
    policy_no = k.insurance_policy_no, policy_valid_upto = k.insurance_valid_date::text, rc_financer = nullif(r->>'rc_financer', ''),
    customer_phone = CASE WHEN d->>'customer_mobile' ~ '^[6-9]\d{9}$' THEN d->>'customer_mobile' ELSE customer_phone END,
    updated_by = auth.uid()
   WHERE id = a.id;
  IF p_details ? 'odometer_km' THEN PERFORM public.bodyshop_receive_set_km(p_card_id); END IF;
  RETURN public.bodyshop_receive_get(p_card_id);
END $$;

-- the claim intimation mail (DBL-0302) gets the answers of step 1, and the step: before the estimate the mail may go without it
DO $do$
DECLARE d text := pg_get_functiondef('public.bodyshop_claim_intimation_facts(integer,uuid)'::regprocedure);
  o text := $o$    'suggest', jsonb_build_object('make_model', v_model,$o$;
BEGIN
  IF position('-- DBL-0393' IN d) > 0 THEN RETURN; END IF;
  IF (length(d) - length(replace(d, o, ''))) / length(o) <> 1 THEN RAISE EXCEPTION 'DBL-0393: bodyshop_claim_intimation_facts is not as expected'; END IF;
  EXECUTE replace(d, o, $n$    'step', coalesce(k.step, 1),   -- DBL-0393
    'receive', (SELECT a.accident_data || jsonb_build_object('owner_name', a.owner_name) FROM public.claim_intimation_applications a WHERE a.repair_card_id = k.id),
$n$ || o);
END $do$;

UPDATE public.bodyshop_step_settings s SET updated_at = now(), required_items = (
  SELECT jsonb_agg(CASE it->>'key'
    WHEN 'receive_car' THEN it || '{"hint":"Details of the car, RC, licence, policy, mobile no."}'
    WHEN 'receive_accident' THEN it || '{"hint":"What happened, when, where, type of loss, police"}' ELSE it END ORDER BY ord)
  FROM jsonb_array_elements(s.required_items) WITH ORDINALITY AS x(it, ord))
 WHERE s.step = 1 AND s.required_items @> '[{"key":"receive_car","hint":"Details of the car, RC, licence, policy, mobile no., email"}]';
