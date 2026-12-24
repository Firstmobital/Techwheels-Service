-- Rollback of DBL-0293.
BEGIN;

DO $mig$
DECLARE d text; o text;
BEGIN
  d := pg_get_functiondef('public._payment_inbox_do_rows()'::regprocedure);
  o := d; d := replace(d, $a$    LEFT JOIN cards ac ON ac.card_id = a.repair_card_id
    LEFT JOIN LATERAL (
      SELECT jsonb_build_object('job_card_no', o.job_card_number, 'branch', o.branch, 'closed_on', (o.closed_date_time AT TIME ZONE 'Asia/Kolkata')::date,
                                'bill', round(o.bill, 2), 'customer_name', o.customer) AS v
        FROM old_jobs o
       WHERE t.card_id IS NULL AND o.reg_norm = b.any_reg AND o.reg_norm <> ''
         AND NOT EXISTS (SELECT 1 FROM file_regs f WHERE f.reg_norm = b.any_reg)
         -- the mail came around the repair; when its date was not saved, the bill must fit the DO
         AND CASE WHEN b.sent_at IS NOT NULL THEN b.sent_at BETWEEN o.created_date_time - interval '5 days' AND o.closed_date_time + interval '90 days'
                  ELSE o.bill BETWEEN b.amount * 0.98 AND b.amount * 1.5 END
       ORDER BY (o.bill BETWEEN b.amount * 0.98 AND b.amount * 1.5) DESC NULLS LAST, o.closed_date_time DESC LIMIT 1) oj ON true
$a$, $b$    LEFT JOIN cards ac ON ac.card_id = a.repair_card_id
$b$);
  IF d = o THEN RAISE EXCEPTION 'anchor missing: %', left($a$    LEFT JOIN cards ac ON ac.card_id = a.repair_card_id
    LEFT JOIN LATERAL (
      SELECT jsonb_build_object('job_card_no', o.job_card_number, 'branch', o.branch, 'closed_on', (o.closed_date_time AT TIME ZONE 'Asia/Kolkata')::date,
                                'bill', round(o.bill, 2), 'customer_name', o.customer) AS v
        FROM old_jobs o
       WHERE t.card_id IS NULL AND o.reg_norm = b.any_reg AND o.reg_norm <> ''
         AND NOT EXISTS (SELECT 1 FROM file_regs f WHERE f.reg_norm = b.any_reg)
         -- the mail came around the repair; when its date was not saved, the bill must fit the DO
         AND CASE WHEN b.sent_at IS NOT NULL THEN b.sent_at BETWEEN o.created_date_time - interval '5 days' AND o.closed_date_time + interval '90 days'
                  ELSE o.bill BETWEEN b.amount * 0.98 AND b.amount * 1.5 END
       ORDER BY (o.bill BETWEEN b.amount * 0.98 AND b.amount * 1.5) DESC NULLS LAST, o.closed_date_time DESC LIMIT 1) oj ON true
$a$, 60); END IF;
  o := d; d := replace(d, $a$              ELSE 'differs' END,
         CASE WHEN t.card_id IS NULL THEN oj.v END, b.sent_at IS NOT NULL
$a$, $b$              ELSE 'differs' END
$b$);
  IF d = o THEN RAISE EXCEPTION 'anchor missing: %', left($a$              ELSE 'differs' END,
         CASE WHEN t.card_id IS NULL THEN oj.v END, b.sent_at IS NOT NULL
$a$, 60); END IF;
  o := d; d := replace(d, $a$              WHEN t.card_id IS NULL AND oj.v IS NOT NULL THEN 'old'
              WHEN t.card_id IS NULL THEN 'no_file'
$a$, $b$              WHEN t.card_id IS NULL THEN 'no_file'
$b$);
  IF d = o THEN RAISE EXCEPTION 'anchor missing: %', left($a$              WHEN t.card_id IS NULL AND oj.v IS NOT NULL THEN 'old'
              WHEN t.card_id IS NULL THEN 'no_file'
$a$, 60); END IF;
  o := d; d := replace(d, $a$     ORDER BY h.k, h.score DESC, (c.do_amount IS NULL) DESC, c.received_at DESC
  ), old_jobs AS MATERIALIZED (
    -- DBL-0293: accident jobs billed before Bodyshop files were kept in this app (first file: 2 June 2026)
    SELECT public._recon_reg_norm(j.vehicle_registration_number) AS reg_norm, j.job_card_number, j.branch, j.created_date_time, j.closed_date_time,
           j.total_invoice_amount AS bill, nullif(btrim(concat_ws(' ', nullif(j.first_name, '.'), nullif(j.last_name, '.'))), '') AS customer
      FROM public.job_card_closed_data j
     WHERE j.sr_type = 'Accident' AND j.closed_date_time < '2026-06-02 00:00+05:30'
  ), file_regs AS MATERIALIZED (
    SELECT DISTINCT public.insurance_recon_reg_norm_for_card_link(c.reg_number) AS reg_norm FROM public.bodyshop_repair_cards c
  )
$a$, $b$     ORDER BY h.k, h.score DESC, (c.do_amount IS NULL) DESC, c.received_at DESC
  )
$b$);
  IF d = o THEN RAISE EXCEPTION 'anchor missing: %', left($a$     ORDER BY h.k, h.score DESC, (c.do_amount IS NULL) DESC, c.received_at DESC
  ), old_jobs AS MATERIALIZED (
    -- DBL-0293: accident jobs billed before Bodyshop files were kept in this app (first file: 2 June 2026)
    SELECT public._recon_reg_norm(j.vehicle_registration_number) AS reg_norm, j.job_card_number, j.branch, j.created_date_time, j.closed_date_time,
           j.total_invoice_amount AS bill, nullif(btrim(concat_ws(' ', nullif(j.first_name, '.'), nullif(j.last_name, '.'))), '') AS customer
      FROM public.job_card_closed_data j
     WHERE j.sr_type = 'Accident' AND j.closed_date_time < '2026-06-02 00:00+05:30'
  ), file_regs AS MATERIALIZED (
    SELECT DISTINCT public.insurance_recon_reg_norm_for_card_link(c.reg_number) AS reg_norm FROM public.bodyshop_repair_cards c
  )
$a$, 60); END IF;
  o := d; d := replace(d, $a$state text, old_job jsonb, mail_dated boolean)$a$, $b$state text)$b$);
  IF d = o THEN RAISE EXCEPTION 'anchor missing: %', left($a$state text, old_job jsonb, mail_dated boolean)$a$, 60); END IF;
  DROP FUNCTION public._payment_inbox_do_rows();  -- it returns two columns less
  EXECUTE d;
  d := pg_get_functiondef('public.payment_inbox_list_dos(text,text,integer,integer,boolean)'::regprocedure);
  o := d; d := replace(d, $a$'action_id', action_id, 'state', state, 'old_job', old_job, 'mail_dated', mail_dated,
$a$, $b$'action_id', action_id, 'state', state,
$b$);
  IF d = o THEN RAISE EXCEPTION 'anchor missing: %', left($a$'action_id', action_id, 'state', state, 'old_job', old_job, 'mail_dated', mail_dated,
$a$, 60); END IF;
  o := d; d := replace(d, $a$              'state', row ->> 'state',
              'old_job', nullif(row -> 'old_job', 'null'::jsonb),
              'mail_dated', (row ->> 'mail_dated')::boolean,
$a$, $b$              'state', row ->> 'state',
$b$);
  IF d = o THEN RAISE EXCEPTION 'anchor missing: %', left($a$              'state', row ->> 'state',
              'old_job', nullif(row -> 'old_job', 'null'::jsonb),
              'mail_dated', (row ->> 'mail_dated')::boolean,
$a$, 60); END IF;
  EXECUTE d;
END $mig$;
REVOKE ALL ON FUNCTION public._payment_inbox_do_rows() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._payment_inbox_do_rows() TO service_role;
SELECT public._payment_inbox_refresh_do_list_cache();

COMMIT;
