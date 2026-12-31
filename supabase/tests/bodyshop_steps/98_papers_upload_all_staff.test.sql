-- DBL-0397: who can open the car and may change it can upload its papers, with any or no dealer code
BEGIN;
CREATE OR REPLACE FUNCTION pg_temp.can(p_sql text) RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN EXECUTE p_sql; RETURN true; EXCEPTION WHEN insufficient_privilege THEN RETURN false; END $$;
DO $$ DECLARE a int; b int; BEGIN
  INSERT INTO public.test_permissions (user_id, module, can_view, can_modify) VALUES
    ('98000000-0000-0000-0000-000000000001', 'bodyshop_repair', true, true),
    ('98000000-0000-0000-0000-000000000002', 'bodyshop_repair', true, false);
  SELECT min(id), max(id) INTO a, b FROM public.bodyshop_repair_cards;
  ASSERT a < b, 'two cars needed';
  ALTER TABLE public.bodyshop_repair_cards DISABLE TRIGGER USER;
  UPDATE public.bodyshop_repair_cards SET branch = CASE WHEN id = a THEN 'JP1' ELSE 'JP2' END WHERE id IN (a, b);
  ALTER TABLE public.bodyshop_repair_cards ENABLE TRIGGER USER;
  DELETE FROM public.bodyshop_repair_card_documents WHERE repair_card_id IN (a, b);
  PERFORM set_config('t.a', a::text, true), set_config('t.b', b::text, true);
END $$;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"98000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
DO $$ DECLARE a text := current_setting('t.a'); b text := current_setting('t.b'); f text := 'INSERT INTO storage.objects (bucket_id, name) VALUES (%L, %L)';
  d text := 'INSERT INTO public.bodyshop_repair_card_documents (dealer_code, repair_card_id, doc_key, storage_path) VALUES (''TATA_DEFAULT'', %s, ''doc_rc'', %L) ON CONFLICT (repair_card_id, doc_key) DO UPDATE SET storage_path = excluded.storage_path RETURNING id';
BEGIN
  ASSERT pg_temp.can(format(f, 'autodoc', 'TATA_DEFAULT/service-advisor-bodyshop-docs/' || a || '/doc_rc/1.jpg')), 'own car, no dealer code: file';
  ASSERT (SELECT count(*) = 1 FROM storage.objects), 'and the file can be read';
  ASSERT pg_temp.can(format(d, a, 'one')) AND pg_temp.can(format(d, a, 'two')), 'the row, first and replaced';
  ASSERT (SELECT storage_path = 'two' FROM public.bodyshop_repair_card_documents WHERE repair_card_id = a::int), 'the new file counts';
  ASSERT NOT pg_temp.can(format(f, 'autodoc', 'TATA_DEFAULT/service-advisor-bodyshop-docs/' || b || '/doc_rc/1.jpg')), 'a car the person cannot open: file';
  ASSERT NOT pg_temp.can(format(d, b, 'x')), 'a car the person cannot open: row';
  ASSERT NOT pg_temp.can(format(f, 'other', 'X/service-advisor-bodyshop-docs/' || a || '/1.jpg')), 'another bucket';
  ASSERT NOT pg_temp.can(format(f, 'autodoc', 'X/invoices/' || a || '/1.jpg')), 'another folder';
  ASSERT NOT pg_temp.can(format(f, 'autodoc', 'X/service-advisor-bodyshop-docs/abc/1.jpg')), 'no car number: refused, not an error';
END $$;
SELECT set_config('request.jwt.claims', '{"sub":"98000000-0000-0000-0000-000000000002","role":"authenticated"}', true);
DO $$ DECLARE a text := current_setting('t.a'); BEGIN
  ASSERT (SELECT count(*) = 1 FROM storage.objects), 'view right: reads';
  ASSERT NOT pg_temp.can(format('INSERT INTO storage.objects (bucket_id, name) VALUES (''autodoc'', %L)', 'X/service-advisor-bodyshop-docs/' || a || '/2.jpg')), 'view right: no upload';
END $$;
SELECT set_config('request.jwt.claims', '{"sub":"98000000-0000-0000-0000-000000000003","role":"authenticated"}', true);
DO $$ BEGIN ASSERT (SELECT count(*) = 0 FROM storage.objects) AND (SELECT count(*) = 0 FROM public.bodyshop_repair_card_documents), 'no right: nothing'; END $$;
ROLLBACK;
\echo 98 papers upload ok
