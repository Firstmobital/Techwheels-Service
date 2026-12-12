-- DBL-0206 · Bodyshop Repair Tracker redesign, phase 5: Manager control figures.
-- Needs 20261219100000_bodyshop_steps_v1_schema.sql (DBL-0204). Read-only: one function, no tables.
-- NOT APPLIED — the owner applies migrations by hand.
--
-- bodyshop_manager_control(p_from, p_to, p_branch) → jsonb with:
--   kpis      car in → out days, steps finished on time, promised delivery missed, QC fails, short payment
--   by_step   cars now / overdue now per step, average finished time and on-time % in the period
--   advisors  active / overdue cars, car in → estimate, share told before repair, data problems
--   floor     per person: jobs now, done in the period, QC fails in the period
--   holds     cars on hold by reason with the longest hold
--   overdue   overdue cars now with how far over and how many alerts were queued
--   surveyors cars surveyed in the period, car in → survey, invoice → DO, short payment % of invoice
-- VOLATILE only because it fills ON COMMIT DROP temp tables; it changes no data.
-- SECURITY INVOKER: every figure only counts cards the manager can see (card RLS, dealer scope).

CREATE OR REPLACE FUNCTION public.bodyshop_manager_control(
  p_from timestamptz DEFAULT date_trunc('month', now()),
  p_to timestamptz DEFAULT now(),
  p_branch text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path TO 'public' AS $$
DECLARE
  cfg public.bodyshop_step_config;
  v_now timestamptz := now();
  v_out jsonb := '{}'::jsonb;
BEGIN
  IF NOT public.bodyshop_is_step_manager() THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Only a manager can open Manager control.');
  END IF;
  SELECT * INTO cfg FROM public.bodyshop_step_config WHERE id = 1;

  -- cards in scope (RLS applies)
  CREATE TEMP TABLE IF NOT EXISTS _mc_cards ON COMMIT DROP AS SELECT * FROM public.bodyshop_repair_cards WITH NO DATA;
  TRUNCATE _mc_cards;
  INSERT INTO _mc_cards SELECT b.* FROM public.bodyshop_repair_cards b WHERE p_branch IS NULL OR b.branch = p_branch;

  -- current timing of active cards
  CREATE TEMP TABLE IF NOT EXISTS _mc_now (card_id integer, step integer, used integer, lim integer, status text, on_hold boolean) ON COMMIT DROP;
  TRUNCATE _mc_now;
  INSERT INTO _mc_now
  SELECT c.id, t.step, t.used_minutes, t.limit_minutes, t.status, t.on_hold
    FROM _mc_cards c CROSS JOIN LATERAL public.bodyshop_step_timing(c.id, v_now) t
   WHERE c.overall_status = 'active';

  -- finished step visits in the period (from the step history)
  CREATE TEMP TABLE IF NOT EXISTS _mc_visits (card_id integer, step integer, started timestamptz, ended timestamptz, used integer, lim integer) ON COMMIT DROP;
  TRUNCATE _mc_visits;
  INSERT INTO _mc_visits
  SELECT v.repair_card_id, v.to_step, v.created_at, v.next_at,
         greatest(0, public.bodyshop_working_minutes(v.created_at, v.next_at)
                     - CASE WHEN cfg.pause_on_hold THEN public.bodyshop_card_held_working_minutes(v.repair_card_id, v.created_at, v.next_at) ELSE 0 END),
         s.limit_minutes
    FROM (
      SELECT m.repair_card_id, m.to_step, m.created_at,
             lead(m.created_at) OVER w AS next_at,
             lead(m.direction) OVER w AS next_dir
        FROM public.bodyshop_step_moves m
        JOIN _mc_cards c ON c.id = m.repair_card_id
      WINDOW w AS (PARTITION BY m.repair_card_id ORDER BY m.created_at, m.id)
    ) v
    JOIN public.bodyshop_step_settings s ON s.step = v.to_step
   WHERE v.next_at >= p_from AND v.next_at < p_to AND v.next_dir = 'forward';

  -- KPIs
  v_out := v_out || jsonb_build_object('kpis', (
    SELECT jsonb_build_object(
      'delivered', count(*) FILTER (WHERE d),
      'avg_days_in_out', round(avg(extract(epoch FROM (c.delivered_at - coalesce(c.received_at, c.created_at))) / 86400.0) FILTER (WHERE d)::numeric, 1),
      'promised_known', count(*) FILTER (WHERE d AND c.promised_delivery_at IS NOT NULL),
      'promised_missed', count(*) FILTER (WHERE d AND c.promised_delivery_at IS NOT NULL AND c.delivered_at > c.promised_delivery_at),
      'steps_finished', (SELECT count(*) FROM _mc_visits),
      'steps_on_time_pct', (SELECT round(100.0 * count(*) FILTER (WHERE used <= lim) / nullif(count(*), 0)) FROM _mc_visits),
      'qc_fail_cards', (SELECT count(DISTINCT q.repair_card_id) FROM public.bodyshop_floor_worker_role_qc q
                          JOIN _mc_cards x ON x.id = q.repair_card_id
                         WHERE lower(coalesce(q.qc_status, '')) LIKE 'fail%' AND q.checked_at >= p_from AND q.checked_at < p_to),
      'qc_top_reason', (SELECT q.fail_reason FROM public.bodyshop_floor_worker_role_qc q
                          JOIN _mc_cards x ON x.id = q.repair_card_id
                         WHERE lower(coalesce(q.qc_status, '')) LIKE 'fail%' AND q.checked_at >= p_from AND q.checked_at < p_to
                           AND coalesce(btrim(q.fail_reason), '') <> ''
                         GROUP BY q.fail_reason ORDER BY count(*) DESC LIMIT 1),
      'short_total', (SELECT coalesce(sum(r.amount), 0) FROM public.bodyshop_short_payment_reasons r
                        JOIN _mc_cards x ON x.id = r.repair_card_id
                       WHERE r.replaced_at IS NULL AND r.created_at >= p_from AND r.created_at < p_to),
      'short_top_reason', (SELECT public.bodyshop_short_payment_label(r.reason_code) FROM public.bodyshop_short_payment_reasons r
                             JOIN _mc_cards x ON x.id = r.repair_card_id
                            WHERE r.replaced_at IS NULL AND r.created_at >= p_from AND r.created_at < p_to
                            GROUP BY r.reason_code ORDER BY sum(r.amount) DESC LIMIT 1)
    )
    FROM _mc_cards c
    CROSS JOIN LATERAL (SELECT c.overall_status = 'delivered' AND c.closed_by_migration_at IS NULL
                               AND c.delivered_at >= p_from AND c.delivered_at < p_to AS d) dd
  ));

  -- by step
  v_out := v_out || jsonb_build_object('by_step', (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'step', s.step, 'label', s.label, 'owner', s.owner_label, 'limit_minutes', s.limit_minutes,
      'cars_now', (SELECT count(*) FROM _mc_now n WHERE n.step = s.step),
      'overdue_now', (SELECT count(*) FROM _mc_now n WHERE n.step = s.step AND n.status = 'overdue'),
      'finished', (SELECT count(*) FROM _mc_visits v WHERE v.step = s.step),
      'avg_minutes', (SELECT round(avg(v.used)) FROM _mc_visits v WHERE v.step = s.step),
      'on_time_pct', (SELECT round(100.0 * count(*) FILTER (WHERE v.used <= v.lim) / nullif(count(*), 0)) FROM _mc_visits v WHERE v.step = s.step)
    ) ORDER BY s.step), '[]'::jsonb)
    FROM public.bodyshop_step_settings s
  ));

  -- advisors
  v_out := v_out || jsonb_build_object('advisors', (
    WITH probs AS (
      SELECT coalesce(nullif(btrim(p.sa_name), ''), '—') AS sa, count(DISTINCT p.repair_card_id) AS n
        FROM public.bodyshop_step_data_problems(p_branch) p GROUP BY 1
    ), base AS (
      SELECT coalesce(nullif(btrim(c.sa_name), ''), '—') AS sa, c.*
        FROM _mc_cards c
    )
    SELECT coalesce(jsonb_agg(x ORDER BY (x->>'active')::int DESC, x->>'name'), '[]'::jsonb) FROM (
      SELECT jsonb_build_object(
        'name', b.sa,
        'active', count(*) FILTER (WHERE b.overall_status = 'active'),
        'overdue', count(*) FILTER (WHERE n.status = 'overdue'),
        'in_to_estimate_minutes', round(avg(public.bodyshop_working_minutes(coalesce(b.received_at, b.created_at), b.estimation_at))
                                         FILTER (WHERE b.estimation_at IS NOT NULL AND coalesce(b.received_at, b.created_at) >= p_from
                                                 AND coalesce(b.received_at, b.created_at) < p_to AND b.estimation_at > coalesce(b.received_at, b.created_at))),
        'told_pct', round(100.0 * count(*) FILTER (WHERE b.payment_type = 'insurance' AND b.overall_status = 'active' AND b.step >= 5 AND b.customer_told_share_at IS NOT NULL)
                     / nullif(count(*) FILTER (WHERE b.payment_type = 'insurance' AND b.overall_status = 'active' AND b.step >= 5), 0)),
        'data_problems', coalesce(max(pr.n), 0)
      ) AS x
        FROM base b
        LEFT JOIN _mc_now n ON n.card_id = b.id
        LEFT JOIN probs pr ON pr.sa = b.sa
       GROUP BY b.sa
      HAVING count(*) FILTER (WHERE b.overall_status = 'active') > 0
          OR count(*) FILTER (WHERE coalesce(b.received_at, b.created_at) >= p_from AND coalesce(b.received_at, b.created_at) < p_to) > 0
    ) t
  ));

  -- floor team (one row per person and role)
  v_out := v_out || jsonb_build_object('floor', (
    WITH r AS (
      SELECT ba.repair_card_id, ba.is_active, c.overall_status = 'active' AS card_active, x.role, x.code, x.name, x.status, x.out_ts
        FROM public.bodyshop_assignments ba
        JOIN _mc_cards c ON c.id = ba.repair_card_id
        CROSS JOIN LATERAL (VALUES
          ('Floor incharge', ba.supervisor_employee_code, ba.supervisor_employee_name, ba.supervisor_work_status, ba.supervisor_out_ts),
          ('Denter', ba.dentor_employee_code, ba.dentor_employee_name, ba.dentor_work_status, ba.dentor_out_ts),
          ('Denter helper', ba.dentor_helper_employee_code, ba.dentor_helper_employee_name, ba.dentor_helper_work_status, ba.dentor_helper_out_ts),
          ('Painter', ba.painter_employee_code, ba.painter_employee_name, ba.painter_work_status, ba.painter_out_ts),
          ('Painter helper', ba.painter_helper_employee_code, ba.painter_helper_employee_name, ba.painter_helper_work_status, ba.painter_helper_out_ts),
          ('Technician', ba.technician_employee_code, ba.technician_employee_name, ba.technician_work_status, ba.technician_out_ts),
          ('Electrician', ba.electrician_employee_code, ba.electrician_employee_name, ba.electrician_work_status, ba.electrician_out_ts),
          ('Rubbing', ba.rubbing_employee_code, ba.rubbing_employee_name, ba.rubbing_work_status, ba.rubbing_out_ts),
          ('Detailing', ba.det_employee_code, ba.det_employee_name, ba.det_work_status, ba.det_out_ts)
        ) x(role, code, name, status, out_ts)
       WHERE coalesce(btrim(x.code), '') <> '' OR coalesce(btrim(x.name), '') <> ''
    )
    SELECT coalesce(jsonb_agg(y ORDER BY (y->>'jobs_now')::int DESC, y->>'name'), '[]'::jsonb) FROM (
      SELECT jsonb_build_object(
        'name', coalesce(max(r.name), max(r.code)),
        'code', max(r.code),
        'role', r.role,
        'jobs_now', count(*) FILTER (WHERE r.is_active AND r.card_active AND r.out_ts IS NULL AND lower(coalesce(r.status, '')) NOT IN ('completed', 'not_required')),
        'done_in_period', count(*) FILTER (WHERE r.out_ts >= p_from AND r.out_ts < p_to),
        'qc_fails', (SELECT count(*) FROM public.bodyshop_floor_worker_role_qc q
                      WHERE q.employee_code = max(r.code) AND lower(coalesce(q.qc_status, '')) LIKE 'fail%'
                        AND q.checked_at >= p_from AND q.checked_at < p_to)
      ) AS y
        FROM r
       GROUP BY coalesce(nullif(btrim(r.code), ''), upper(btrim(r.name))), r.role
      HAVING count(*) FILTER (WHERE r.is_active AND r.card_active AND r.out_ts IS NULL AND lower(coalesce(r.status, '')) NOT IN ('completed', 'not_required')) > 0 OR count(*) FILTER (WHERE r.out_ts >= p_from AND r.out_ts < p_to) > 0
    ) t
  ));

  -- holds
  v_out := v_out || jsonb_build_object('holds', (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'reason', h.code,
      'cars', (SELECT count(*) FROM _mc_cards c WHERE c.overall_status = 'active' AND c.hold_reason_code = h.code),
      'longest_minutes', (SELECT round(max(extract(epoch FROM (v_now - c.hold_started_at)) / 60)) FROM _mc_cards c
                           WHERE c.overall_status = 'active' AND c.hold_reason_code = h.code AND c.hold_started_at IS NOT NULL)
    ) ORDER BY h.ord), '[]'::jsonb)
    FROM (VALUES ('parts', 1), ('insurance_approval', 2), ('customer_approval', 3), ('surveyor', 4), ('payment', 5), ('other', 6)) h(code, ord)
  ));

  -- overdue now
  v_out := v_out || jsonb_build_object('overdue', (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'repair_card_id', c.id, 'reg_number', c.reg_number, 'job_card_no', c.job_card_no, 'sa_name', c.sa_name,
      'step', n.step, 'hold_reason', c.hold_reason_code, 'over_minutes', n.used - n.lim,
      'alerts', (SELECT count(*) FROM public.bodyshop_alert_log a WHERE a.repair_card_id = c.id AND a.alert_type = 'overdue' AND a.step = n.step)
    ) ORDER BY n.used - n.lim DESC), '[]'::jsonb)
    FROM _mc_now n JOIN _mc_cards c ON c.id = n.card_id
   WHERE n.status = 'overdue'
  ));

  -- surveyors
  v_out := v_out || jsonb_build_object('surveyors', (
    WITH s AS (
      SELECT upper(btrim(c.surveyor_name)) AS k, c.surveyor_name, c.surveyor_contact, c.id, c.survey_date,
             coalesce(c.received_at, c.created_at) AS received,
             st.invoice_date, st.invoice_amount, coalesce(st.do_amount, c.do_amount) AS do_amount,
             (SELECT min(l.txn_date) FROM public.bodyshop_settlement_lines l
               WHERE l.repair_card_id = c.id AND l.party = 'insurance' AND l.line_type = 'do_component' AND NOT l.is_reversed) AS do_paid
        FROM _mc_cards c
        LEFT JOIN LATERAL (SELECT * FROM public.bodyshop_settlements x WHERE x.repair_card_id = c.id ORDER BY x.updated_at DESC NULLS LAST LIMIT 1) st ON true
       WHERE coalesce(btrim(c.surveyor_name), '') <> ''
         AND c.survey_date >= (p_from AT TIME ZONE 'Asia/Kolkata')::date AND c.survey_date < (p_to AT TIME ZONE 'Asia/Kolkata')::date + 1
    )
    SELECT coalesce(jsonb_agg(z ORDER BY (z->>'cars')::int DESC), '[]'::jsonb) FROM (
      SELECT jsonb_build_object(
        'name', max(s.surveyor_name), 'phone', max(s.surveyor_contact), 'cars', count(*),
        'in_to_survey_days', round(avg(s.survey_date - (s.received AT TIME ZONE 'Asia/Kolkata')::date)::numeric, 1),
        'invoice_to_do_days', round(avg(s.do_paid - s.invoice_date) FILTER (WHERE s.do_paid IS NOT NULL AND s.invoice_date IS NOT NULL)::numeric, 1),
        'short_pct', round(100.0 * sum(s.invoice_amount - s.do_amount) FILTER (WHERE s.invoice_amount > 0 AND s.do_amount IS NOT NULL)
                     / nullif(sum(s.invoice_amount) FILTER (WHERE s.invoice_amount > 0 AND s.do_amount IS NOT NULL), 0), 1)
      ) AS z
        FROM s GROUP BY s.k
    ) t
  ));

  RETURN v_out || jsonb_build_object('ok', true, 'from', p_from, 'to', p_to, 'branch', p_branch);
END $$;

REVOKE ALL ON FUNCTION public.bodyshop_manager_control(timestamptz, timestamptz, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bodyshop_manager_control(timestamptz, timestamptz, text) TO authenticated, service_role;
