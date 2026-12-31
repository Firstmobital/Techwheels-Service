-- DBL-0361: DMS login contention auto-retry, clear blocks when JC filled, Siebel LOV pick guidance.
BEGIN;

CREATE OR REPLACE FUNCTION public.ai_os_job_card_login_contention(p_text text)
RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path TO '' AS $$
  SELECT coalesce(p_text, '') ~* 'another AI employee is signed in|two sessions on one login|login is in use|lease.*wait';
$$;

CREATE OR REPLACE FUNCTION public.ai_os_credential_release(p_name text, p_agent_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
BEGIN
  DELETE FROM public.ai_os_credential_leases WHERE name = p_name AND agent_id = p_agent_id;
END $function$;
REVOKE ALL ON FUNCTION public.ai_os_credential_release(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ai_os_credential_release(text, uuid) TO service_role;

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
  IF public.ai_os_job_card_unsaved_draft(v_msg) THEN
    v_code := 'dms';
  ELSIF public.ai_os_job_card_login_contention(v_msg) THEN
    v_code := 'session';
  ELSE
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
  END IF;
  v_msg := regexp_replace(regexp_replace(v_msg, '^job card not started, ', ''), ' / next(:| check) .*$', '');
  v_msg := regexp_replace(btrim(v_msg), '\.+$', '');
  PERFORM public.ai_job_card_block(NEW.entity_id::bigint, upper(left(NEW.action, 2)), v_code, upper(left(v_msg, 1)) || substr(v_msg, 2));
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'ai_job_card_note (%): %', NEW.entity_id, sqlerrm;
  RETURN NULL;
END $function$;

-- Clear pending list when Reception already has a job card number.
CREATE OR REPLACE FUNCTION public.trg_ai_os_pv_job_card_stop()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
BEGIN
  IF nullif(btrim(NEW.jc_number), '') IS NOT NULL THEN
    DELETE FROM public.ai_job_card_blocks WHERE reception_entry_id = NEW.id;
  END IF;
  UPDATE public.ai_os_tasks t SET status = 'cancelled', finished_at = now(), error = 'Not needed any more: job card number filled or not an Accident entry'
   WHERE t.agent_id = 'e7a0c0de-0322-4000-a000-000000000001' AND t.input->>'subject' = 'pv-jc:' || NEW.id AND t.status = 'queued';
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'ai_os_pv_job_card_stop (%): %', NEW.id, sqlerrm;
  RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION public.trg_ai_os_ev_job_card_stop()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
BEGIN
  IF nullif(btrim(NEW.jc_number), '') IS NOT NULL THEN
    DELETE FROM public.ai_job_card_blocks WHERE reception_entry_id = NEW.id;
  END IF;
  UPDATE public.ai_os_tasks t SET status = 'cancelled', finished_at = now(), error = 'Not needed any more: job card number filled or not an Accident entry'
   WHERE t.agent_id = 'e7a0c0de-0310-4000-a000-000000000001' AND t.input->>'subject' = 'ev-jc:' || NEW.id AND t.status = 'queued';
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'ai_os_ev_job_card_stop (%): %', NEW.id, sqlerrm;
  RETURN NULL;
END $function$;

DO $patch$
DECLARE d text; fn text; v_ins text;
BEGIN
  v_ins := $i$
  ELSIF NEW.status = 'completed' AND upper(v_res) = 'HOLD' AND NOT v_clicked
        AND public.ai_os_job_card_login_contention(coalesce(v_reason, o)) THEN
    v_res := 'WAITING';
    v_first := coalesce((NEW.input->'wait'->>'since')::timestamptz, now());
    v_checks := coalesce((NEW.input->'wait'->>'checks')::int, 0) + 1;
    v_next := public.ai_os_wait_next(NEW.agent_id, v_first, v_checks);
    v_msg := CASE WHEN v_next IS NULL THEN 'still blocked after the last check, open it by hand'
      ELSE CASE NEW.agent_id::text WHEN 'e7a0c0de-0310-4000-a000-000000000001' THEN public.ai_os_ev_job_card_queue(v_id, v_next, jsonb_build_object('since', v_first, 'checks', v_checks, 'reason', left(v_reason, 500)))
           ELSE public.ai_os_pv_job_card_queue(v_id, v_next, jsonb_build_object('since', v_first, 'checks', v_checks, 'reason', left(v_reason, 500))) END END;
    v_action := CASE NEW.agent_id::text WHEN 'e7a0c0de-0310-4000-a000-000000000001' THEN 'ev_job_card.blocked' ELSE 'pv_job_card.blocked' END;
    v_msg := left(coalesce(nullif(v_reason, ''), 'DMS login busy'), 400) || ' / '
             || CASE WHEN v_msg = 'queued' THEN 'next check ' || to_char(v_next AT TIME ZONE 'Asia/Kolkata', 'DD Mon HH24:MI') ELSE v_msg END;
$i$;
  FOREACH fn IN ARRAY ARRAY['public.trg_ai_os_ev_job_card_done()', 'public.trg_ai_os_pv_job_card_done()'] LOOP
    d := pg_get_functiondef(fn::regprocedure);
    IF strpos(d, 'ai_os_job_card_login_contention') > 0 THEN CONTINUE; END IF;
    IF strpos(d, 'ELSIF NEW.status = ''completed'' AND public.ai_os_job_card_unsaved_draft(o)') = 0 THEN
      RAISE EXCEPTION 'job_card_done anchor missing in %', fn;
    END IF;
    d := replace(d, E'  ELSIF NEW.status = ''completed'' AND public.ai_os_job_card_unsaved_draft(o)', v_ins || E'\n  ELSIF NEW.status = ''completed'' AND public.ai_os_job_card_unsaved_draft(o)');
    EXECUTE d;
  END LOOP;
END $patch$;

DO $instr$
DECLARE t text; old text; new text;
BEGIN
  SELECT instructions INTO t FROM public.ai_control_agent_registry WHERE id = 'e7a0c0de-0322-4000-a000-000000000001';
  old := $o$   Mode = Workshop; Service Type (SR type) = Accident; Chassis No. = CHASSIS; Current KM = KM; Pickup & Drop = Not Required.$o$;
  new := $n$   Mode = Workshop; Service Type (SR type) = Accident; Chassis No. = CHASSIS; Current KM = KM; Pickup & Drop = Not Required.
   In Siebel LOV fields (Service Type, Mode, Pickup & Drop): open the pick list (drop-down / pick icon), then choose the value. Do not type free text alone; "No search results" usually means the value was typed instead of picked, not that Accident is forbidden.$n$;
  IF strpos(t, new) = 0 AND strpos(t, old) > 0 THEN
    UPDATE public.ai_control_agent_registry SET instructions = replace(t, old, new) WHERE id = 'e7a0c0de-0322-4000-a000-000000000001';
  END IF;
END $instr$;

DO $reconcile$ BEGIN
  DELETE FROM public.ai_job_card_blocks WHERE reception_entry_id = 16299;
  UPDATE public.ai_os_txn_ledger SET status = 'cleared', cleared_reason = 'JC on Reception (DBL-0361)', updated_at = now()
   WHERE lower(subject) = 'pv-jc:16299' AND status <> 'cleared';
  UPDATE public.ai_job_card_blocks SET code = 'session'
   WHERE reception_entry_id = 16338 AND public.ai_os_job_card_login_contention(reason);
  PERFORM public.ai_os_pv_job_card_queue(16338, now(), NULL);
  PERFORM public.ai_os_kick_runner('dms-login-recovery', true);
END $reconcile$;

COMMIT;