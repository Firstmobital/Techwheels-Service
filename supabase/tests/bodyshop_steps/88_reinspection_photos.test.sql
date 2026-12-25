-- DBL-0307: re-inspection photos (step 6). Photos stay linked to the right card, job card and vehicle;
-- only people who can see the card can read them and only card writers can add / remove them; never deleted.
-- Run with supabase/tests/bodyshop_steps/run_local.sh (after the DBL-0307 migration). One transaction, rolled back.
\set ON_ERROR_STOP 1
\o /dev/null
BEGIN;
CREATE TEMP TABLE _results (n serial, name text, passed boolean);
GRANT ALL ON _results TO authenticated;
GRANT USAGE ON SEQUENCE _results_n_seq TO authenticated;
CREATE OR REPLACE FUNCTION pg_temp.ok(p boolean, p_name text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO _results (name, passed) VALUES (p_name, coalesce(p, false));
  IF NOT coalesce(p, false) THEN RAISE EXCEPTION 'FAILED: %', p_name; END IF;
END $$;
CREATE OR REPLACE FUNCTION pg_temp.act_as(p_uid uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  PERFORM set_config('role', 'authenticated', true);
END $$;
CREATE OR REPLACE FUNCTION pg_temp.act_reset() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('role', 'postgres', true);
  PERFORM set_config('request.jwt.claims', '', true);
END $$;
-- runs one statement as the user; returns the SQLSTATE it failed with, or 'ok'
CREATE OR REPLACE FUNCTION pg_temp.try_as(p_uid uuid, p_sql text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v text := 'ok';
BEGIN
  BEGIN
    PERFORM pg_temp.act_as(p_uid);
    EXECUTE p_sql;
    PERFORM pg_temp.act_reset();
  EXCEPTION WHEN others THEN v := SQLSTATE;
  END;
  PERFORM pg_temp.act_reset();
  RETURN v;
END $$;

-- production has this helper; the stub schema does not (used only for bodyshop SA / EDP / SURVEY staff)
CREATE OR REPLACE FUNCTION public.employee_has_any_business_role(p_role text, p_roles text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$ SELECT upper(btrim(coalesce(p_role, ''))) = ANY (p_roles) $$;

-- people --------------------------------------------------------------------------------------------
INSERT INTO public.users (id, role) VALUES
 ('00000000-0000-4000-a000-000000000881', 'admin'),
 ('00000000-0000-4000-a000-000000000882', 'staff'),   -- card editor (bodyshop_repair modify)
 ('00000000-0000-4000-a000-000000000883', 'staff'),   -- view only, no bodyshop role
 ('00000000-0000-4000-a000-000000000884', 'staff');   -- view + bodyshop EDP (document writers)
INSERT INTO public.test_permissions VALUES
 ('00000000-0000-4000-a000-000000000882', 'bodyshop_repair', true, true),
 ('00000000-0000-4000-a000-000000000883', 'bodyshop_repair', true, false),
 ('00000000-0000-4000-a000-000000000884', 'bodyshop_repair', true, false);
INSERT INTO public.test_employee_roles VALUES ('00000000-0000-4000-a000-000000000884', 'EDP');

INSERT INTO bodyshop_repair_cards (id, job_card_no, reg_number, customer_name, branch, current_stage, payment_type, customer_group, received_at)
VALUES (881, 'JC-MBTPLT-JP1-2627-088101', 'RJ14RI0881', 'INS', 'JP1', 11, 'insurance', 'individual', now()),
       (882, 'JC-MBTPLT-JP2-2627-088201', 'RJ14RI0882', 'OTHER BRANCH', 'JP2', 11, 'insurance', 'individual', now());

-- table shape ---------------------------------------------------------------------------------------
SELECT pg_temp.ok((SELECT relrowsecurity FROM pg_class WHERE oid = 'public.bodyshop_reinspection_photos'::regclass), 'row level security is on');
SELECT pg_temp.ok(EXISTS (SELECT 1 FROM pg_indexes WHERE tablename = 'bodyshop_reinspection_photos' AND indexdef LIKE '%(repair_card_id)%'), 'index on repair_card_id');
SELECT pg_temp.ok(NOT has_table_privilege('authenticated', 'public.bodyshop_reinspection_photos', 'DELETE'), 'app users cannot delete photos');
SELECT pg_temp.ok(NOT has_table_privilege('anon', 'public.bodyshop_reinspection_photos', 'SELECT'), 'anon cannot read photos');
SELECT pg_temp.ok(NOT has_column_privilege('authenticated', 'public.bodyshop_reinspection_photos', 'storage_path', 'UPDATE'), 'the file path cannot be changed after upload');

-- card editor adds photos ----------------------------------------------------------------------------
SELECT pg_temp.ok(pg_temp.try_as('00000000-0000-4000-a000-000000000882',
  $q$INSERT INTO bodyshop_reinspection_photos (repair_card_id, job_card_no, reg_number, storage_path, source, uploaded_by_name)
     VALUES (881, 'WRONG-JC', 'WRONG REG', 'MBTPLT/service-advisor-bodyshop-docs/881/reinspection_photo/1_a.jpg', 'gallery', 'PRATEEK MAMODIA'),
            (881, NULL, NULL, 'MBTPLT/service-advisor-bodyshop-docs/881/reinspection_photo/2_b.jpg', 'camera', 'PRATEEK MAMODIA')$q$) = 'ok',
  'card editor adds a gallery and a camera photo');
SELECT pg_temp.ok((SELECT count(*) = 2 AND bool_and(job_card_no = 'JC-MBTPLT-JP1-2627-088101' AND reg_number = 'RJ14RI0881')
                     FROM bodyshop_reinspection_photos WHERE repair_card_id = 881), 'job card and vehicle come from the card, not from the app');
SELECT pg_temp.ok((SELECT bool_and(uploaded_by = '00000000-0000-4000-a000-000000000882' AND is_active AND created_at IS NOT NULL)
                     FROM bodyshop_reinspection_photos WHERE repair_card_id = 881), 'who and when are saved; photos start active');

SELECT pg_temp.ok(pg_temp.try_as('00000000-0000-4000-a000-000000000882',
  $q$INSERT INTO bodyshop_reinspection_photos (repair_card_id, storage_path, source, uploaded_by)
     VALUES (881, 'MBTPLT/service-advisor-bodyshop-docs/881/reinspection_photo/3.jpg', 'camera', '00000000-0000-4000-a000-000000000881')$q$) = '42501',
  'cannot upload in someone else''s name');
SELECT pg_temp.ok(pg_temp.try_as('00000000-0000-4000-a000-000000000882',
  $q$INSERT INTO bodyshop_reinspection_photos (repair_card_id, storage_path, source)
     VALUES (881, 'MBTPLT/service-advisor-bodyshop-docs/999/reinspection_photo/3.jpg', 'camera')$q$) = '23514',
  'the file must be in this card''s re-inspection folder');
SELECT pg_temp.ok(pg_temp.try_as('00000000-0000-4000-a000-000000000882',
  $q$INSERT INTO bodyshop_reinspection_photos (repair_card_id, storage_path, source)
     VALUES (881, 'MBTPLT/service-advisor-bodyshop-docs/881/reinspection_photo/3.jpg', 'scanner')$q$) = '23514',
  'source is gallery or camera');
SELECT pg_temp.ok(pg_temp.try_as('00000000-0000-4000-a000-000000000882',
  $q$INSERT INTO bodyshop_reinspection_photos (repair_card_id, storage_path, source)
     VALUES (882, 'MBTPLT/service-advisor-bodyshop-docs/882/reinspection_photo/1.jpg', 'camera')$q$) = '42501',
  'cannot add photos to a card the user cannot see');

-- view-only user and document writer ----------------------------------------------------------------
SELECT pg_temp.ok(pg_temp.try_as('00000000-0000-4000-a000-000000000883',
  $q$DO $d$ BEGIN IF (SELECT count(*) FROM bodyshop_reinspection_photos) <> 2 THEN RAISE EXCEPTION 'count'; END IF; END $d$$q$) = 'ok',
  'view-only user sees the card''s photos');
SELECT pg_temp.ok(pg_temp.try_as('00000000-0000-4000-a000-000000000883',
  $q$INSERT INTO bodyshop_reinspection_photos (repair_card_id, storage_path, source)
     VALUES (881, 'MBTPLT/service-advisor-bodyshop-docs/881/reinspection_photo/4.jpg', 'camera')$q$) = '42501',
  'view-only user cannot add photos');
SELECT pg_temp.ok(pg_temp.try_as('00000000-0000-4000-a000-000000000884',
  $q$INSERT INTO bodyshop_reinspection_photos (repair_card_id, storage_path, source)
     VALUES (881, 'MBTPLT/service-advisor-bodyshop-docs/881/reinspection_photo/5.jpg', 'gallery')$q$) = 'ok',
  'bodyshop EDP (may write card documents) can add photos');

INSERT INTO bodyshop_reinspection_photos (repair_card_id, storage_path, source)
VALUES (882, 'MBTPLT/service-advisor-bodyshop-docs/882/reinspection_photo/1.jpg', 'camera');
SELECT pg_temp.ok(pg_temp.try_as('00000000-0000-4000-a000-000000000882',
  $q$DO $d$ BEGIN IF EXISTS (SELECT 1 FROM bodyshop_reinspection_photos WHERE repair_card_id = 882) THEN RAISE EXCEPTION 'seen'; END IF; END $d$$q$) = 'ok',
  'photos of a card the user cannot see stay hidden');

-- remove = is_active false; nothing else changes ------------------------------------------------------
SELECT pg_temp.ok(pg_temp.try_as('00000000-0000-4000-a000-000000000883',
  $q$DO $d$ BEGIN UPDATE bodyshop_reinspection_photos SET is_active = false WHERE source = 'gallery';
     IF FOUND THEN RAISE EXCEPTION 'changed'; END IF; END $d$$q$) = 'ok',
  'view-only user cannot remove photos');
SELECT pg_temp.ok(pg_temp.try_as('00000000-0000-4000-a000-000000000882',
  $q$UPDATE bodyshop_reinspection_photos SET is_active = false WHERE storage_path LIKE '%/1_a.jpg'$q$) = 'ok',
  'card editor removes a photo');
SELECT pg_temp.ok((SELECT NOT is_active FROM bodyshop_reinspection_photos WHERE storage_path LIKE '%/1_a.jpg'), 'removed photo is kept, marked not active');
SELECT pg_temp.ok(pg_temp.try_as('00000000-0000-4000-a000-000000000882',
  $q$DELETE FROM bodyshop_reinspection_photos$q$) = '42501', 'delete is refused');
SELECT pg_temp.ok(pg_temp.try_as('00000000-0000-4000-a000-000000000882',
  $q$UPDATE bodyshop_reinspection_photos SET repair_card_id = 882$q$) = '42501', 'photo cannot be moved to another card');
UPDATE bodyshop_reinspection_photos SET repair_card_id = 882, job_card_no = 'X', storage_path = 'x', is_active = true WHERE storage_path LIKE '%/1_a.jpg';
SELECT pg_temp.ok((SELECT repair_card_id = 881 AND job_card_no = 'JC-MBTPLT-JP1-2627-088101' AND storage_path LIKE '%/881/reinspection_photo/1_a.jpg' AND is_active
                     FROM bodyshop_reinspection_photos WHERE storage_path LIKE '%/1_a.jpg'), 'even the owner can only change the active flag');
SELECT pg_temp.ok((SELECT count(*) FROM bodyshop_reinspection_photos) = 4, 'no rows lost');

-- the re-inspection itself is unchanged: still the card columns -------------------------------------------
SELECT pg_temp.ok(pg_temp.try_as('00000000-0000-4000-a000-000000000882',
  $q$UPDATE bodyshop_repair_cards SET reinspection_status = 'completed', reinspection_type = 'floor_incharge',
     reinspection_by = 'PRATEEK MAMODIA', reinspection_at = now() WHERE id = 881$q$) = 'ok', 'saving the re-inspection works as before');
SELECT pg_temp.ok((SELECT reinspection_by = 'PRATEEK MAMODIA' AND reinspection_type = 'floor_incharge' FROM bodyshop_repair_cards WHERE id = 881), 'name and type saved on the card');
SELECT pg_temp.ok(pg_temp.try_as('00000000-0000-4000-a000-000000000882',
  $q$UPDATE bodyshop_reinspection_photos SET is_active = false WHERE repair_card_id = 881 AND is_active$q$) = 'P0001',
  'after a floor incharge re-inspection is done its photos cannot be removed');
SELECT pg_temp.ok((SELECT count(*) FROM bodyshop_reinspection_photos WHERE repair_card_id = 881 AND is_active) >= 1, 'the done re-inspection still has its photos');

\o
SELECT count(*) AS reinspection_photo_checks_passed FROM _results WHERE passed;
ROLLBACK;
