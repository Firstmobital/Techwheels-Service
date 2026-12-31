-- DBL-0397: papers of a car (Repair Tracker) could not be uploaded by staff whose login has no dealer code, or another one than the
-- papers already there: "new row violates row-level security policy". The folder and the row were checked by dealer code only.
-- Now it is enough that the person can open the car and has the right to change it. The older policies stay.
-- Additive and safe to run again. Rollback: supabase/sql_checks/rollback/bodyshop_papers_upload_rollback_DBL_0397.sql
SET LOCAL lock_timeout = '5s';

-- files: <dealer>/service-advisor-bodyshop-docs/<repair card id>/... ; the card is looked up with the person's own access
DROP POLICY IF EXISTS "autodoc objects: car papers insert" ON storage.objects;
CREATE POLICY "autodoc objects: car papers insert" ON storage.objects FOR INSERT TO authenticated WITH CHECK (
  bucket_id = 'autodoc' AND split_part(objects.name, '/', 2) = 'service-advisor-bodyshop-docs'
  AND ((SELECT public.has_module_modify('bodyshop_repair')) OR (SELECT public.has_module_modify('service_advisor')) OR (SELECT public.has_module_modify('reception')))
  AND EXISTS (SELECT 1 FROM public.bodyshop_repair_cards c
    WHERE c.id = CASE WHEN split_part(objects.name, '/', 3) ~ '^\d{1,9}$' THEN split_part(objects.name, '/', 3)::integer END));

DROP POLICY IF EXISTS "autodoc objects: car papers read" ON storage.objects;
CREATE POLICY "autodoc objects: car papers read" ON storage.objects FOR SELECT TO authenticated USING (
  bucket_id = 'autodoc' AND split_part(objects.name, '/', 2) = 'service-advisor-bodyshop-docs'
  AND ((SELECT public.has_module_view('bodyshop_repair')) OR (SELECT public.has_module_view('service_advisor')) OR (SELECT public.has_module_view('reception')))
  AND EXISTS (SELECT 1 FROM public.bodyshop_repair_cards c
    WHERE c.id = CASE WHEN split_part(objects.name, '/', 3) ~ '^\d{1,9}$' THEN split_part(objects.name, '/', 3)::integer END));

-- the list of papers
DROP POLICY IF EXISTS bodyshop_repair_card_documents_car_select ON public.bodyshop_repair_card_documents;
CREATE POLICY bodyshop_repair_card_documents_car_select ON public.bodyshop_repair_card_documents FOR SELECT TO authenticated USING (
  ((SELECT public.has_module_view('bodyshop_repair')) OR (SELECT public.has_module_view('service_advisor')) OR (SELECT public.has_module_view('reception')))
  AND repair_card_id IN (SELECT c.id FROM public.bodyshop_repair_cards c));

DROP POLICY IF EXISTS bodyshop_repair_card_documents_car_insert ON public.bodyshop_repair_card_documents;
CREATE POLICY bodyshop_repair_card_documents_car_insert ON public.bodyshop_repair_card_documents FOR INSERT TO authenticated WITH CHECK (
  ((SELECT public.has_module_modify('bodyshop_repair')) OR (SELECT public.has_module_modify('service_advisor')) OR (SELECT public.has_module_modify('reception')))
  AND EXISTS (SELECT 1 FROM public.bodyshop_repair_cards c WHERE c.id = repair_card_id));

DROP POLICY IF EXISTS bodyshop_repair_card_documents_car_update ON public.bodyshop_repair_card_documents;
CREATE POLICY bodyshop_repair_card_documents_car_update ON public.bodyshop_repair_card_documents FOR UPDATE TO authenticated USING (
  ((SELECT public.has_module_modify('bodyshop_repair')) OR (SELECT public.has_module_modify('service_advisor')) OR (SELECT public.has_module_modify('reception')))
  AND EXISTS (SELECT 1 FROM public.bodyshop_repair_cards c WHERE c.id = repair_card_id)
) WITH CHECK (
  ((SELECT public.has_module_modify('bodyshop_repair')) OR (SELECT public.has_module_modify('service_advisor')) OR (SELECT public.has_module_modify('reception')))
  AND EXISTS (SELECT 1 FROM public.bodyshop_repair_cards c WHERE c.id = repair_card_id));
