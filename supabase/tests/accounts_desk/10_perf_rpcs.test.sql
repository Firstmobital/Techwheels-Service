-- Accounts desk v2, Phase 1: paged list / summary / export / nav badge RPCs.
-- Run against a local stack that has 00_seed_synthetic.sql loaded:
--   psql "$DB_URL" -X -f supabase/tests/accounts_desk/00_seed_synthetic.sql
--   psql "$DB_URL" -X -f supabase/tests/accounts_desk/10_perf_rpcs.test.sql
-- Everything runs in one transaction and is rolled back.
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path TO public, extensions;

SELECT plan(22);

-- helpers --------------------------------------------------------------------
CREATE OR REPLACE FUNCTION pg_temp.act_as(p_uid uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  PERFORM set_config('role', 'authenticated', true);
END $$;
CREATE OR REPLACE FUNCTION pg_temp.act_reset() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('role', 'postgres', true);
END $$;

-- accounts persona
SELECT pg_temp.act_as('00000000-0000-4000-a000-000000000002');

CREATE TEMP TABLE old_m ON COMMIT DROP AS
  SELECT r FROM jsonb_array_elements(public.list_accounts_mechanical_cases()) r(r);
CREATE TEMP TABLE new_m ON COMMIT DROP AS
  SELECT r FROM jsonb_array_elements(public.export_accounts_mechanical_cases(NULL, NULL)->'cases') r(r);
CREATE TEMP TABLE old_b ON COMMIT DROP AS
  SELECT r FROM jsonb_array_elements(public.list_accounts_bodyshop_cases()) r(r);
CREATE TEMP TABLE new_b ON COMMIT DROP AS
  SELECT r FROM jsonb_array_elements(public.export_accounts_bodyshop_cases(NULL, NULL, p_require_invoice_period => false)->'cases') r(r);

-- 1-4 mechanical: same rows as the old RPC (which has a fixed 2026-09-11 start)
SELECT cmp_ok((SELECT count(*) FROM old_m), '>', 0::bigint, 'seed has mechanical cases');
SELECT is(
  (SELECT count(*) FROM new_m WHERE (r->>'invoice_done_at')::timestamptz >= '2026-09-11 00:00+05:30'),
  (SELECT count(*) FROM old_m),
  'v2 returns the same number of mechanical cases for the old window');
SELECT is(
  (SELECT count(*) FROM old_m o WHERE NOT EXISTS (SELECT 1 FROM new_m n WHERE n.r->'reception_entry_id' = o.r->'reception_entry_id')),
  0::bigint, 'every old mechanical case is in v2');
-- Since Phase 2 a booked round-off settles the case: v2 shows remaining 0 / reason 'paid' where the
-- old RPC (which reads amount_received, now without round-off) still shows the round-off as owed.
SELECT is(
  (SELECT count(*) FROM old_m o JOIN new_m n ON n.r->'reception_entry_id' = o.r->'reception_entry_id',
          LATERAL jsonb_object_keys(o.r) k
    WHERE (o.r->k) IS DISTINCT FROM (n.r->k)
      AND NOT (k IN ('remaining_amount', 'gatepass_reason')
               AND (n.r->>'round_off_amount')::numeric > 0
               AND (o.r->>'remaining_amount')::numeric = (n.r->>'remaining_amount')::numeric + (n.r->>'round_off_amount')::numeric)),
  0::bigint, 'every old mechanical field has the same value in v2 (round-off rows: remaining less the round-off)');

-- 5-6 bodyshop parity
SELECT is((SELECT count(*) FROM new_b), (SELECT count(*) FROM old_b), 'v2 returns the same bodyshop cases');
SELECT is(
  (SELECT count(*) FROM old_b o JOIN new_b n ON n.r->'repair_card_id' = o.r->'repair_card_id',
          LATERAL jsonb_object_keys(o.r) k
    WHERE (o.r->k) IS DISTINCT FROM (n.r->k)),
  0::bigint, 'every old bodyshop field has the same value in v2');

-- 7-8 paging: limit clamp and full coverage without duplicates
SELECT is(jsonb_array_length(public.list_accounts_mechanical_cases_v2(NULL, NULL, p_limit => 10000)->'rows'), 500,
  'page size is capped at 500');
SELECT is(
  (SELECT count(DISTINCT r->>'reception_entry_id')
     FROM generate_series(0, 40) g,
          jsonb_array_elements(public.list_accounts_mechanical_cases_v2('2026-09-01', '2026-12-14', p_limit => 200, p_offset => g * 200)->'rows') r),
  (public.list_accounts_mechanical_cases_v2('2026-09-01', '2026-12-14')->>'total')::bigint,
  'walking all pages returns each case exactly once');

-- 9 half-open period: [from, to)
SELECT is(
  (public.list_accounts_mechanical_cases_v2('2026-10-01 00:00+05:30', '2026-11-01 00:00+05:30')->>'total')::bigint,
  (SELECT count(*) FROM new_m WHERE (r->>'invoice_done_at')::timestamptz >= '2026-10-01 00:00+05:30'
                                AND (r->>'invoice_done_at')::timestamptz <  '2026-11-01 00:00+05:30'),
  'period filter uses Mark Done time, half-open');

-- 10 status filter
SELECT is(
  (public.list_accounts_mechanical_cases_v2(NULL, NULL, ARRAY['partial'])->>'total')::bigint,
  (SELECT count(*) FROM new_m WHERE r->>'payment_status' = 'partial'),
  'status filter');

-- 11-12 search: matches JC / VRN / invoice / owner and treats % and _ literally
SELECT is(
  (public.list_accounts_mechanical_cases_v2(NULL, NULL, p_search => 'rj14')->>'total')::bigint,
  (SELECT count(*) FROM new_m WHERE r->>'jc_number' ILIKE '%rj14%' OR r->>'reg_number' ILIKE '%rj14%'
                                 OR r->>'invoice_number' ILIKE '%rj14%' OR r->>'owner_name' ILIKE '%rj14%'),
  'search is case-insensitive over JC, VRN, invoice and owner');
SELECT is((public.list_accounts_mechanical_cases_v2(NULL, NULL, p_search => '%')->>'total')::bigint, 0::bigint,
  'a % in the search box is matched literally');

-- 13 SA key filter
SELECT is(
  (public.list_accounts_mechanical_cases_v2(NULL, NULL, p_sa => (SELECT k->>'key' FROM jsonb_array_elements(public.accounts_sa_options()->'mechanical') k LIMIT 1))->>'total')::bigint,
  (SELECT count(*) FROM new_m WHERE public.accounts_mechanical_sa_key(r->>'sa_employee_code', r->>'sa_display_name', r->>'sa_name')
                                   = (SELECT k->>'key' FROM jsonb_array_elements(public.accounts_sa_options()->'mechanical') k LIMIT 1)),
  'SA filter');

-- 14-16 summary tiles equal the page's own arithmetic
SELECT is(
  public.accounts_mechanical_summary('2026-10-01 00:00+05:30', '2026-11-01 00:00+05:30') - 'modes' - 'by_status' - 'desk' - 'received' - 'round_off' - 'on_credit_count' - 'on_credit_amount',
  (SELECT jsonb_build_object(
            'count', count(*),
            'billed', round(sum(COALESCE((r->>'billed_amount')::numeric, 0)), 2),
            'remaining', round(sum(COALESCE((r->>'remaining_amount')::numeric, 0)), 2))
     FROM new_m WHERE (r->>'invoice_done_at')::timestamptz >= '2026-10-01 00:00+05:30'
                  AND (r->>'invoice_done_at')::timestamptz <  '2026-11-01 00:00+05:30'),
  'summary count / billed / remaining');
SELECT is(
  (public.accounts_mechanical_summary('2026-10-01 00:00+05:30', '2026-11-01 00:00+05:30')->'modes'->>'cash')::numeric,
  (SELECT COALESCE(round(sum(l.amount), 2), 0) FROM public.accounts_mechanical_payment_lines l
     JOIN new_m m ON (m.r->>'reception_entry_id')::bigint = l.reception_entry_id
    WHERE lower(l.payment_mode) = 'cash' AND lower(btrim(COALESCE(l.reference, ''))) <> 'discount'
      AND COALESCE(l.payment_received_date, (l.posted_at AT TIME ZONE 'Asia/Kolkata')::date) BETWEEN '2026-10-01' AND '2026-10-31'),
  'summary cash uses receipt date, excludes discount lines');
SELECT is(
  (public.accounts_mechanical_summary(NULL, NULL)->>'on_credit_count')::bigint,
  (SELECT count(*) FROM public.accounts_mechanical_invoices i
    WHERE public.accounts_mechanical_keep_on_credit_valid(i.keep_on_credit, i.keep_on_credit_reason, i.keep_on_credit_approved_by, i.keep_on_credit_approved_at)
      AND public.accounts_mechanical_remaining_amount(i.billed_amount, i.amount_received) > 0),
  'summary on-credit count');

-- 17 bodyshop summary agrees with the bodyshop list
SELECT is(
  (public.accounts_bodyshop_summary('2026-09-01', '2026-12-14')->>'count')::bigint,
  (public.list_accounts_bodyshop_cases_v2('2026-09-01', '2026-12-14')->>'total')::bigint,
  'bodyshop summary count equals list total');

-- 18 nav badges equal the separate calls
SELECT is(
  public.get_nav_badges()->>'complaints',
  public.get_unread_complaint_notification_count()::text,
  'get_nav_badges complaints = get_unread_complaint_notification_count');

-- 19-20 tasks persona
SELECT pg_temp.act_reset();
SELECT pg_temp.act_as('00000000-0000-4000-a000-00000000000a');
SELECT is(public.get_nav_badges()->'tasks', public.staff_task_nav_counts(), 'get_nav_badges tasks = staff_task_nav_counts');

-- no-access persona is refused
SELECT pg_temp.act_reset();
SELECT pg_temp.act_as('00000000-0000-4000-a000-00000000000b');
SELECT throws_ok($$ SELECT public.list_accounts_mechanical_cases_v2(NULL, NULL) $$, '42501', NULL,
  'user without Accounts access is refused');

-- 21 internal helpers are not callable by API roles
SELECT ok(NOT EXISTS (SELECT 1 FROM pg_proc
                      WHERE proname = 'accounts_mechanical_filtered'
                        AND pronamespace = 'public'::regnamespace
                        AND has_function_privilege('authenticated', oid, 'EXECUTE')),
  'internal filter helper is not executable by authenticated');

-- 22 anon cannot call the badge RPC
SELECT ok(NOT has_function_privilege('anon', 'public.get_nav_badges()', 'EXECUTE'), 'anon cannot call get_nav_badges');

SELECT * FROM finish();
ROLLBACK;
