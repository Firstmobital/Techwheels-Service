-- Accounts desk v2, Phase 1: proves the RLS clean-up migration changes nobody's access.
--
-- Run as a superuser (session_replication_role is used to keep triggers out of the
-- UPDATE/DELETE probes) on a database that has 00_seed_synthetic.sql loaded and does
-- NOT yet have 20261213110000_accounts_desk_v2_rls_cleanup.sql applied. From the repo root:
--   psql "postgresql://supabase_admin:postgres@127.0.0.1:54322/postgres" -X \
--        -f supabase/tests/accounts_desk/20_rls_visibility.test.sql
-- The migration is applied inside the test transaction and rolled back at the end.
-- Runtime on the synthetic seed: ~10 minutes (the old per-row policies are slow; see notes).
--
-- For every persona (12 seeded users + anon) and every table the migration touches:
--   1. what a real SELECT returns (row set fingerprint), and how many rows a real
--      UPDATE (no-op) and DELETE would hit, run as that user and rolled back;
--   2. for SELECT / INSERT / UPDATE / DELETE, which rows pass the table's combined
--      USING and WITH CHECK, evaluated row by row (covers INSERT, which cannot be probed
--      by writing). Fingerprints before and after must be identical.
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET LOCAL search_path TO public, extensions;
SET LOCAL session_replication_role TO replica;

-- pk: ordering key; upd: a plain column for the no-op UPDATE probe;
-- sample: the probes look at ~400 sampled rows per table, named by primary key.
-- (Old per-row policies on service_reception_entries cost ~3 ms a row. A pk = ANY(...)
-- filter is leakproof, so Postgres applies it before the RLS policy; a hash-based filter
-- would not be, and every probe would evaluate the policy on the whole table.)
CREATE TEMP TABLE rls_tables(tbl text PRIMARY KEY, pk text, pktype text, upd text, sample text) ON COMMIT DROP;
INSERT INTO rls_tables(tbl, pk, pktype, upd)
SELECT c.relname, a.attname, format_type(a.atttypid, a.atttypmod),
       (SELECT u.attname FROM pg_attribute u
         WHERE u.attrelid = c.oid AND u.attnum > 0 AND NOT u.attisdropped
           AND u.attidentity = '' AND u.attgenerated = ''
         ORDER BY u.attnum LIMIT 1)
  FROM unnest(ARRAY['users','user_module_permissions','modules','user_employee_links','nav_groups',
                    'nav_module_groups','complaint_notifications','staff_tasks','service_reception_entries',
                    'accounts_mechanical_invoices','accounts_mechanical_payment_lines','bodyshop_settlements',
                    'bodyshop_settlement_lines','bodyshop_repair_cards','audit_logs','sa_earnings_settings',
                    'insurance_renewal_assignments','parts_requests']) t(name)
  JOIN pg_class c ON c.relname = t.name AND c.relnamespace = 'public'::regnamespace
  JOIN pg_index i ON i.indrelid = c.oid AND i.indisprimary
  JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = i.indkey[0];

DO $$
DECLARE t record; v text;
BEGIN
  FOR t IN SELECT * FROM rls_tables LOOP
    EXECUTE format('SELECT COALESCE(array_agg(%1$I ORDER BY %1$I), ''{}'')::text FROM (SELECT %1$I FROM public.%2$I ORDER BY md5(%1$I::text) LIMIT 400) s', t.pk, t.tbl) INTO v;
    UPDATE rls_tables SET sample = format('%I = ANY (%L::%s[])', t.pk, v, t.pktype) WHERE tbl = t.tbl;
  END LOOP;
END $$;

CREATE TEMP TABLE rls_personas(persona text PRIMARY KEY, uid uuid, db_role text) ON COMMIT DROP;
INSERT INTO rls_personas
SELECT 'p' || right(id::text, 2), id, 'authenticated'
  FROM public.users WHERE id::text LIKE '00000000-0000-4000-a000-0000000000%';
INSERT INTO rls_personas VALUES ('anon', NULL, 'anon');

CREATE TEMP TABLE rls_snap(phase text, persona text, tbl text, probe text, val text,
                           PRIMARY KEY (phase, persona, tbl, probe)) ON COMMIT DROP;

-- Combined USING / CHECK expression a role gets on a table for a command.
CREATE FUNCTION pg_temp.rls_expr(p_tbl text, p_role text, p_cmd text, p_check boolean) RETURNS text
LANGUAGE sql STABLE AS $$
  WITH pol AS (
    SELECT permissive, CASE WHEN p_check THEN COALESCE(with_check, qual) ELSE qual END AS e
      FROM pg_policies
     WHERE schemaname = 'public' AND tablename = p_tbl
       AND cmd IN (p_cmd, 'ALL')
       AND roles && ARRAY[p_role, 'public']::name[]
  )
  SELECT '(' || COALESCE((SELECT string_agg('COALESCE((' || e || '), false)', ' OR ') FROM pol WHERE permissive = 'PERMISSIVE' AND e IS NOT NULL), 'false') || ')'
      || COALESCE((SELECT ' AND ' || string_agg('COALESCE((' || e || '), false)', ' AND ') FROM pol WHERE permissive = 'RESTRICTIVE' AND e IS NOT NULL), '');
$$;

CREATE FUNCTION pg_temp.rls_snapshot(p_phase text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  p record; t record; c text; v text; n bigint;
  probes text[] := ARRAY['SELECT:using', 'INSERT:check', 'UPDATE:using', 'UPDATE:check', 'DELETE:using'];
  pr text;
BEGIN
  FOR p IN SELECT * FROM rls_personas ORDER BY persona LOOP
    PERFORM set_config('request.jwt.claims',
      CASE WHEN p.uid IS NULL THEN '{"role":"anon"}'
           ELSE json_build_object('sub', p.uid, 'role', 'authenticated')::text END, true);
    FOR t IN SELECT * FROM rls_tables ORDER BY tbl LOOP
      -- 2. row-by-row policy evaluation (as superuser, so every row is examined)
      FOREACH pr IN ARRAY probes LOOP
        EXECUTE format('SELECT md5(COALESCE(string_agg(%I::text, '','' ORDER BY %I), '''')) FROM public.%I WHERE %s AND %s',
                       t.pk, t.pk, t.tbl, t.sample,
                       pg_temp.rls_expr(t.tbl, p.db_role, split_part(pr, ':', 1), split_part(pr, ':', 2) = 'check'))
          INTO v;
        INSERT INTO rls_snap VALUES (p_phase, p.persona, t.tbl, 'expr:' || pr, v);
      END LOOP;

      -- 1. real statements as the user
      PERFORM set_config('role', p.db_role, true);
      BEGIN
        EXECUTE format('SELECT count(*) || '':'' || md5(COALESCE(string_agg(%I::text, '','' ORDER BY %I), '''')) FROM public.%I WHERE %s', t.pk, t.pk, t.tbl, t.sample) INTO v;
      EXCEPTION WHEN insufficient_privilege THEN v := 'denied';
      END;
      PERFORM set_config('role', 'supabase_admin', true);
      INSERT INTO rls_snap VALUES (p_phase, p.persona, t.tbl, 'real:select', v);

      FOREACH c IN ARRAY ARRAY['update', 'delete'] LOOP
        PERFORM set_config('role', p.db_role, true);
        BEGIN
          IF c = 'update' THEN
            EXECUTE format('UPDATE public.%I SET %I = %I WHERE %s', t.tbl, t.upd, t.upd, t.sample);
          ELSE
            EXECUTE format('DELETE FROM public.%I WHERE %s', t.tbl, t.sample);
          END IF;
          GET DIAGNOSTICS n = ROW_COUNT;
          v := n::text;
          RAISE EXCEPTION USING ERRCODE = 'P0099';  -- undo the probe
        EXCEPTION
          WHEN SQLSTATE 'P0099' THEN NULL;
          WHEN OTHERS THEN v := 'error:' || SQLSTATE;
        END;
        PERFORM set_config('role', 'supabase_admin', true);
        INSERT INTO rls_snap VALUES (p_phase, p.persona, t.tbl, 'real:' || c, v);
      END LOOP;
    END LOOP;
  END LOOP;
END $$;

SELECT pg_temp.rls_snapshot('before');

\ir ../../migrations/20261213110000_accounts_desk_v2_rls_cleanup.sql
SET LOCAL search_path TO public, extensions;
SET LOCAL session_replication_role TO replica;

SELECT pg_temp.rls_snapshot('after');

SELECT plan(6);

SELECT cmp_ok((SELECT count(*) FROM rls_snap WHERE phase = 'before'), '>=', 13 * 18 * 8::bigint,
  'snapshot covers 13 personas x 18 tables x 8 probes');

SELECT cmp_ok((SELECT count(DISTINCT val) FROM rls_snap WHERE phase = 'before' AND probe = 'real:select' AND tbl = 'service_reception_entries'),
  '>=', 4::bigint, 'personas really see different service_reception_entries rows (the test can tell them apart)');

SELECT is_empty($$
  SELECT b.persona, b.tbl, b.probe, b.val AS before, a.val AS after
    FROM rls_snap b JOIN rls_snap a USING (persona, tbl, probe)
   WHERE b.phase = 'before' AND a.phase = 'after' AND b.probe LIKE 'real:%'
     AND b.val IS DISTINCT FROM a.val
$$, 'real SELECT / UPDATE / DELETE results are identical for every persona and table');

SELECT is_empty($$
  SELECT b.persona, b.tbl, b.probe
    FROM rls_snap b JOIN rls_snap a USING (persona, tbl, probe)
   WHERE b.phase = 'before' AND a.phase = 'after' AND b.probe LIKE 'expr:%'
     AND b.val IS DISTINCT FROM a.val
$$, 'row-by-row USING / WITH CHECK results are identical for every persona, table and command');

SELECT is_empty($$
  SELECT tablename, cmd, count(*)
    FROM pg_policies p, LATERAL unnest(CASE WHEN p.cmd = 'ALL' THEN ARRAY['SELECT','INSERT','UPDATE','DELETE'] ELSE ARRAY[p.cmd] END) c(cmd2)
   WHERE schemaname = 'public' AND tablename IN (SELECT tbl FROM rls_tables)
     AND roles = ARRAY['authenticated']::name[] AND policyname <> 'admin_unrestricted_all_ops_v1'
   GROUP BY tablename, cmd, c.cmd2 HAVING count(*) > 1
$$, 'at most one authenticated policy per command besides the admin bypass');

SELECT is_empty($$
  SELECT tablename, policyname FROM pg_policies
   WHERE schemaname = 'public' AND tablename IN (SELECT tbl FROM rls_tables)
     AND regexp_replace(COALESCE(qual, '') || ' ' || COALESCE(with_check, ''),
                        'SELECT (auth\.|public\.)?(uid|jwt|role|is_admin)\(\)', '', 'g')
         ~ '\m(uid|jwt|role|is_admin)\(\)'
$$, 'no per-row auth.uid()/jwt()/role()/is_admin() calls left');

SELECT * FROM finish();
ROLLBACK;
