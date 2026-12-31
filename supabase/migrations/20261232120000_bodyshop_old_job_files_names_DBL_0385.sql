-- DBL-0385: the rest of the old repairs in the Payment Inbox get a repair file (made with DBL-0383's function).
--
-- 1. An old job may have no claim no. (the insurer's delivery order names only the car).
-- 2. customer_name: the name in the insurance portal (TMI) list. Without it, the name on the car's nearest other DMS visit is used,
--    because old accident jobs came from the DMS without a name.
-- The rows hold customer data, so they are NOT in this file (the repository is public).
ALTER TABLE public.bodyshop_old_job_files ALTER COLUMN claim_no DROP NOT NULL;
ALTER TABLE public.bodyshop_old_job_files ADD COLUMN IF NOT EXISTS customer_name text;
COMMENT ON COLUMN public.bodyshop_old_job_files.customer_name IS 'DBL-0385: customer name in the insurance portal list, when the DMS job has none.';

DO $do$
DECLARE d text; a text;
BEGIN
  d := pg_get_functiondef('public._bodyshop_make_old_job_file(bigint)'::regprocedure);
  IF d ~ 'customer_name' THEN RETURN; END IF;
  a := 'nullif(btrim(concat_ws('' '', nullif(btrim(j.first_name), ''''), nullif(btrim(j.last_name), ''''))), ''''),';
  IF length(d) - length(replace(d, a, '')) <> length(a) THEN RAISE EXCEPTION 'DBL-0385: _bodyshop_make_old_job_file has changed'; END IF;
  EXECUTE replace(d, a, 'coalesce(' || left(a, -1) || ', nullif(btrim(o.customer_name), ''''),  -- DBL-0385' || chr(10)
    || '        (SELECT btrim(concat_ws('' '', nullif(btrim(v.first_name), ''''), nullif(btrim(v.last_name), ''''))) FROM public.job_card_closed_data v' || chr(10)
    || '          WHERE v.vehicle_registration_number = j.vehicle_registration_number AND nullif(btrim(v.first_name), '''') IS NOT NULL' || chr(10)
    || '          ORDER BY abs(extract(epoch FROM v.created_date_time - j.created_date_time)) LIMIT 1)),');
END $do$;
