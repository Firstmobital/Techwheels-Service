-- DBL-0326: "Job card pending" list and phone alerts for accident cars the EV / PV job card employees could not finish.
-- * One trigger reads the notes both employees already write to ai_os_activity. Their own functions are not changed.
-- * Alert (staff app) to the car's service advisor and to access.job_card_alerts.user_ids: once per kind of problem, then one
--   summary each morning (10:07 IST) until the job card number is on Reception.
-- * Reception shows the list; "Fixed, check now" starts the employee at once, never after a New button was already clicked.
-- Rollback: supabase/sql_checks/rollback/ai_job_card_pending_rollback_DBL_0326.sql
BEGIN;

CREATE TABLE IF NOT EXISTS public.ai_job_card_blocks (
  reception_entry_id bigint PRIMARY KEY REFERENCES public.service_reception_entries(id) ON DELETE CASCADE,
  employee text NOT NULL CHECK (employee IN ('EV', 'PV')),
  code text NOT NULL,
  reason text NOT NULL,
  blocked_since timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  alerted_code text
);
ALTER TABLE public.ai_job_card_blocks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ai_job_card_blocks FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.ai_job_card_blocks TO service_role;
COMMENT ON TABLE public.ai_job_card_blocks IS 'Accident cars whose job card the EV/PV AI employee could not open (DBL-0326). Read through ai_job_card_pending().';

-- What staff should do, by kind of problem.
CREATE OR REPLACE FUNCTION public.ai_job_card_todo(p_code text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO '' AS $function$
  SELECT CASE p_code
    WHEN 'km' THEN 'Fill the KM reading on the Reception entry. The AI then starts by itself.'
    WHEN 'model' THEN 'Fill the model on the Reception entry. The AI then starts by itself.'
    WHEN 'chassis' THEN 'Check the registration number. If it is right, open the job card in DMS and type its number on Reception.'
    WHEN 'hand' THEN 'Open the job card in DMS by hand and type its number on Reception.'
    WHEN 'clicked' THEN 'An SR or job card may already exist. Check DMS first, then type the job card number on Reception. Do not make a second one.'
    WHEN 'gate_wait' THEN 'Nothing to do yet. The AI checks again by itself.'
    WHEN 'session' THEN 'Someone is signed in to DMS with the login of the AI. Sign out there. The AI checks again by itself.'
    WHEN 'paused' THEN 'The AI employee is paused. Open the job card by hand, or ask an admin to start it.'
    WHEN 'dms' THEN 'Correct this in DMS, then press "Fixed, check now" on Reception.'
    ELSE 'A person must check this car in DMS. After correcting it, press "Fixed, check now" on Reception, or type the job card number there.'
  END
$function$;
REVOKE ALL ON FUNCTION public.ai_job_card_todo(text) FROM PUBLIC, anon, authenticated;

-- Queues one push for the staff phones of these users. Returns the number of phones.
CREATE OR REPLACE FUNCTION public.ai_job_card_push(p_key text, p_users uuid[], p_title text, p_body text)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE n int;
BEGIN
  INSERT INTO public.customer_push_outbox (event_key, token_id, title, body, data)
  SELECT p_key, t.id, left(p_title, 120), left(p_body, 240), jsonb_build_object('type', 'job_card_alert', 'audience', 'staff')
    FROM public.device_push_tokens t JOIN public.users u ON u.id = t.user_id AND u.is_active
   WHERE t.audience = 'staff' AND t.is_active AND t.user_id = ANY (p_users)
  ON CONFLICT (event_key, token_id) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n > 0 THEN
    BEGIN PERFORM public.invoke_send_chat_push(); EXCEPTION WHEN OTHERS THEN NULL; END;
  END IF;
  RETURN n;
END $function$;
REVOKE ALL ON FUNCTION public.ai_job_card_push(text, uuid[], text, text) FROM PUBLIC, anon, authenticated;

-- The service advisor of the entry, and the people named in access.job_card_alerts.user_ids of that AI employee.
CREATE OR REPLACE FUNCTION public.ai_job_card_alert_users(p_employee text, p_sa_code text)
RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $function$
  SELECT coalesce(array_agg(DISTINCT x.id), '{}') FROM (
    SELECT r.user_id AS id FROM public.bodyshop_alert_recipients('employee:' || coalesce(p_sa_code, '')) r WHERE r.user_id IS NOT NULL
    UNION ALL
    SELECT v.id::uuid FROM public.ai_control_agent_registry a,
           LATERAL jsonb_array_elements_text(coalesce(a.access->'job_card_alerts'->'user_ids', '[]'::jsonb)) v(id)
     WHERE a.id = CASE p_employee WHEN 'EV' THEN 'e7a0c0de-0310-4000-a000-000000000001'::uuid ELSE 'e7a0c0de-0322-4000-a000-000000000001'::uuid END
  ) x
$function$;
REVOKE ALL ON FUNCTION public.ai_job_card_alert_users(text, text) FROM PUBLIC, anon, authenticated;

-- Puts a car on the list and sends the first alert for this kind of problem.
CREATE OR REPLACE FUNCTION public.ai_job_card_block(p_entry bigint, p_employee text, p_code text, p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE e public.service_reception_entries; b public.ai_job_card_blocks; v_todo text := public.ai_job_card_todo(p_code);
BEGIN
  SELECT * INTO e FROM public.service_reception_entries WHERE id = p_entry;
  IF e.id IS NULL OR nullif(btrim(e.jc_number), '') IS NOT NULL THEN RETURN; END IF;
  INSERT INTO public.ai_job_card_blocks AS x (reception_entry_id, employee, code, reason) VALUES (p_entry, p_employee, p_code, p_reason)
  ON CONFLICT (reception_entry_id) DO UPDATE SET employee = excluded.employee, code = excluded.code, reason = excluded.reason, updated_at = now()
  RETURNING * INTO b;
  -- These two usually clear by themselves: only the list and the morning summary show them.
  IF p_code IN ('gate_wait', 'session') OR b.alerted_code IS NOT DISTINCT FROM p_code THEN RETURN; END IF;
  UPDATE public.ai_job_card_blocks SET alerted_code = p_code WHERE reception_entry_id = p_entry;
  PERFORM public.ai_job_card_push('ai_jc:' || p_entry || ':' || p_code || ':' || extract(epoch FROM clock_timestamp())::bigint,
    public.ai_job_card_alert_users(p_employee, e.sa_employee_code),
    'Job card not opened: ' || upper(regexp_replace(e.reg_number, '[^A-Za-z0-9]', '', 'g')),
    left(p_reason, greatest(236 - length(v_todo), 60)) || '. ' || v_todo);
END $function$;
REVOKE ALL ON FUNCTION public.ai_job_card_block(bigint, text, text, text) FROM PUBLIC, anon, authenticated;

-- Reads the note an employee wrote. A problem here must never stop the employee or Reception.
CREATE OR REPLACE FUNCTION public.trg_ai_job_card_note()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  v_kind text := split_part(NEW.action, '.', 2);
  v_msg text := regexp_replace(coalesce(NEW.summary, ''), '^[A-Za-z0-9]+: ', '');
  v_code text;
BEGIN
  IF v_kind = 'saved' THEN
    DELETE FROM public.ai_job_card_blocks WHERE reception_entry_id = NEW.entity_id::bigint;
    RETURN NULL;
  END IF;
  v_code := CASE
    WHEN v_msg ~* 'already clicked|was clicked' THEN 'clicked'
    WHEN v_msg ~* 'KM reading is missing' THEN 'km'
    WHEN v_msg ~* 'model is missing' THEN 'model'
    WHEN v_msg ~* 'chassis number is not known' THEN 'chassis'
    WHEN v_msg ~* 'employee is paused' THEN 'paused'
    WHEN v_msg ~* 'by hand|no DMS login' THEN 'hand'
    WHEN v_kind = 'blocked' AND v_msg ~* 'no gate SR yet' THEN 'gate_wait'
    WHEN v_kind = 'blocked' AND v_msg ~* 'session warning|another .*session|active session' THEN 'session'
    WHEN v_kind = 'blocked' THEN 'dms'
    ELSE 'check' END;
  v_msg := regexp_replace(regexp_replace(v_msg, '^job card not started, ', ''), ' / next(:| check) .*$', '');
  v_msg := regexp_replace(btrim(v_msg), '\.+$', '');
  PERFORM public.ai_job_card_block(NEW.entity_id::bigint, upper(left(NEW.action, 2)), v_code, upper(left(v_msg, 1)) || substr(v_msg, 2));
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'ai_job_card_note (%): %', NEW.entity_id, sqlerrm;
  RETURN NULL;
END $function$;
REVOKE ALL ON FUNCTION public.trg_ai_job_card_note() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS ai_job_card_note ON public.ai_os_activity;
CREATE TRIGGER ai_job_card_note AFTER INSERT ON public.ai_os_activity
  FOR EACH ROW WHEN (NEW.entity_type = 'reception_entry' AND NEW.action ~ '^(ev|pv)_job_card\.(waiting|blocked|needs_person|saved)$')
  EXECUTE FUNCTION public.trg_ai_job_card_note();

-- Still open: no job card number, still an Accident entry, not older than 15 days.
CREATE OR REPLACE FUNCTION public.ai_job_card_open()
RETURNS TABLE (block public.ai_job_card_blocks, entry public.service_reception_entries)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $function$
  SELECT b, e FROM public.ai_job_card_blocks b JOIN public.service_reception_entries e ON e.id = b.reception_entry_id
   WHERE nullif(btrim(e.jc_number), '') IS NULL AND lower(btrim(e.service_type)) = 'accident' AND e.created_at > now() - interval '15 days'
$function$;
REVOKE ALL ON FUNCTION public.ai_job_card_open() FROM PUBLIC, anon, authenticated;

-- One message per person, not one per car.
CREATE OR REPLACE FUNCTION public.ai_job_card_morning_reminder()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE r record; n int := 0;
BEGIN
  FOR r IN
    SELECT u.id, count(*) AS cars, string_agg(upper(btrim((o.entry).reg_number)), ', ' ORDER BY (o.entry).created_at) AS regs
      FROM public.ai_job_card_open() o, LATERAL unnest(public.ai_job_card_alert_users((o.block).employee, (o.entry).sa_employee_code)) u(id)
     GROUP BY u.id
  LOOP
    n := n + public.ai_job_card_push('ai_jc_morning:' || to_char(now() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD'), ARRAY[r.id],
      r.cars || CASE WHEN r.cars = 1 THEN ' job card pending' ELSE ' job cards pending' END,
      left(r.regs, 150) || '. Open Reception, "Job card pending", to see what to do.');
  END LOOP;
  RETURN n;
END $function$;
REVOKE ALL ON FUNCTION public.ai_job_card_morning_reminder() FROM PUBLIC, anon, authenticated;

-- The list on Reception (web and app): own dealer for Reception, own cars for a service advisor.
CREATE OR REPLACE FUNCTION public.ai_job_card_pending()
RETURNS TABLE (reception_entry_id bigint, reg_number text, model text, sa_name text, employee text, reason text, todo text,
               can_check boolean, checking boolean, next_check_at timestamptz, blocked_since timestamptz, entry_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $function$
  SELECT (o.entry).id, (o.entry).reg_number, (o.entry).model, coalesce((o.entry).sa_display_name, (o.entry).sa_name), (o.block).employee,
         (o.block).reason, public.ai_job_card_todo((o.block).code),
         (o.block).code IN ('dms', 'check', 'session', 'gate_wait') AND (public.is_admin()
           OR (public.has_module_modify('reception') AND public.dealer_code_in_scope((o.entry).dealer_code))
           OR (public.has_module_modify('service_advisor') AND public.user_has_employee_code((o.entry).sa_employee_code))),
         coalesce(t.running, false), CASE WHEN NOT t.running THEN t.not_before END, (o.block).blocked_since, (o.entry).created_at
    FROM public.ai_job_card_open() o
    LEFT JOIN LATERAL (SELECT k.not_before, (k.status <> 'queued' OR coalesce(k.not_before, now()) <= now()) AS running
                         FROM public.ai_os_tasks k
                        WHERE k.agent_id IN ('e7a0c0de-0310-4000-a000-000000000001', 'e7a0c0de-0322-4000-a000-000000000001')
                          AND k.input->>'subject' = lower((o.block).employee) || '-jc:' || (o.entry).id
                          AND k.status NOT IN ('completed', 'failed', 'cancelled')
                        ORDER BY k.created_at DESC LIMIT 1) t ON true
   WHERE auth.uid() IS NOT NULL AND (public.is_admin()
      OR (public.has_module_view('reception') AND public.dealer_code_in_scope((o.entry).dealer_code))
      OR (public.has_module_view('service_advisor') AND public.user_has_employee_code((o.entry).sa_employee_code)))
   ORDER BY (o.block).blocked_since
$function$;
REVOKE ALL ON FUNCTION public.ai_job_card_pending() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ai_job_card_pending() TO authenticated, service_role;

-- "Fixed, check now". Returns 'queued', or the reason it cannot start.
CREATE OR REPLACE FUNCTION public.ai_job_card_check_now(p_entry bigint)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE p record; v text;
BEGIN
  SELECT * INTO p FROM public.ai_job_card_pending() x WHERE x.reception_entry_id = p_entry;
  IF NOT FOUND THEN RETURN 'This car is not on the pending list any more.'; END IF;
  IF p.checking THEN RETURN 'queued'; END IF;
  IF NOT p.can_check THEN RAISE EXCEPTION 'The AI cannot check this car again. %', p.todo USING ERRCODE = '42501'; END IF;
  v := CASE p.employee WHEN 'EV' THEN public.ai_os_ev_job_card_queue(p_entry) ELSE public.ai_os_pv_job_card_queue(p_entry) END;
  RETURN CASE v WHEN 'already_queued' THEN 'queued' WHEN 'off' THEN 'The AI employee is switched off.'
                WHEN 'not_applicable' THEN 'The AI does not handle this entry. Open the job card by hand.' ELSE v END;
END $function$;
REVOKE ALL ON FUNCTION public.ai_job_card_check_now(bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ai_job_card_check_now(bigint) TO authenticated, service_role;

-- Besides the service advisor: the owner.
UPDATE public.ai_control_agent_registry
   SET access = jsonb_set(access, '{job_card_alerts}', '{"user_ids": ["6b0e74f4-1b43-43d0-990a-fe9d96aa6495"]}'::jsonb)
 WHERE id IN ('e7a0c0de-0310-4000-a000-000000000001', 'e7a0c0de-0322-4000-a000-000000000001') AND access->'job_card_alerts' IS NULL;

SELECT cron.schedule('ai-job-card-morning-reminder', '37 4 * * *', 'SELECT public.ai_job_card_morning_reminder();');

COMMIT;
