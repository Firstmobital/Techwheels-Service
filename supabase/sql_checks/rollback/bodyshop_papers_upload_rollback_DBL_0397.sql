-- Rollback of DBL-0397
DROP POLICY IF EXISTS "autodoc objects: car papers insert" ON storage.objects;
DROP POLICY IF EXISTS "autodoc objects: car papers read" ON storage.objects;
DROP POLICY IF EXISTS bodyshop_repair_card_documents_car_select ON public.bodyshop_repair_card_documents;
DROP POLICY IF EXISTS bodyshop_repair_card_documents_car_insert ON public.bodyshop_repair_card_documents;
DROP POLICY IF EXISTS bodyshop_repair_card_documents_car_update ON public.bodyshop_repair_card_documents;
