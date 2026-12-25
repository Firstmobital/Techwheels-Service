-- DBL-0307: re-inspection photos (step 6). When the floor incharge records the re-inspection in the app,
-- they pick their name and add one or more photos (gallery or camera) before "Re-inspection done".
-- Card documents keep one file per (card, doc_key), so the photos get their own small table.
-- Additive only: new table, its policies, grants and one helper. No existing table, function or row changes.
-- Removing a photo sets is_active = false; rows are never deleted.
-- Safe to run twice. Rollback: supabase/sql_checks/rollback/bodyshop_reinspection_photos_rollback_DBL_0307.sql
SET LOCAL lock_timeout = '10s';

CREATE TABLE IF NOT EXISTS public.bodyshop_reinspection_photos (
  id bigserial PRIMARY KEY,
  repair_card_id integer NOT NULL REFERENCES public.bodyshop_repair_cards(id),
  job_card_no text,
  reg_number text,
  storage_path text NOT NULL,
  source text CHECK (source IN ('gallery', 'camera')),
  uploaded_by uuid DEFAULT auth.uid(),
  uploaded_by_name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  is_active boolean NOT NULL DEFAULT true,
  -- the file must sit in this card's re-inspection folder (same pattern as the app's other card files)
  CONSTRAINT bodyshop_reinspection_photos_path_check
    CHECK (storage_path LIKE '%/' || repair_card_id::text || '/reinspection_photo/%')
);

CREATE INDEX IF NOT EXISTS idx_bodyshop_reinspection_photos_card
  ON public.bodyshop_reinspection_photos (repair_card_id);

-- Vehicle and job card always come from the card itself, so a photo cannot be filed under another car.
CREATE OR REPLACE FUNCTION public.trg_bodyshop_reinspection_photos_fill()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    -- a finished floor incharge re-inspection keeps its photos (they are the proof of the re-inspection)
    IF OLD.is_active AND NOT NEW.is_active AND EXISTS (
         SELECT 1 FROM public.bodyshop_repair_cards c
          WHERE c.id = OLD.repair_card_id
            AND lower(coalesce(c.reinspection_status, '')) = 'completed'
            AND lower(coalesce(c.reinspection_type, '')) = 'floor_incharge') THEN
      RAISE EXCEPTION 'The re-inspection is already done; its photos cannot be removed.' USING ERRCODE = 'P0001';
    END IF;
    -- only the "removed" flag may change after upload
    NEW.repair_card_id := OLD.repair_card_id;
    NEW.job_card_no := OLD.job_card_no;
    NEW.reg_number := OLD.reg_number;
    NEW.storage_path := OLD.storage_path;
    NEW.source := OLD.source;
    NEW.uploaded_by := OLD.uploaded_by;
    NEW.uploaded_by_name := OLD.uploaded_by_name;
    NEW.created_at := OLD.created_at;
    RETURN NEW;
  END IF;
  SELECT c.job_card_no, c.reg_number INTO NEW.job_card_no, NEW.reg_number
    FROM public.bodyshop_repair_cards c WHERE c.id = NEW.repair_card_id;
  NEW.created_at := now();
  RETURN NEW;
END $$;

CREATE OR REPLACE TRIGGER trg_bodyshop_reinspection_photos_fill
  BEFORE INSERT OR UPDATE ON public.bodyshop_reinspection_photos
  FOR EACH ROW EXECUTE FUNCTION public.trg_bodyshop_reinspection_photos_fill();

-- Who may add or remove photos: the same people who may write the card's documents
-- (bodyshop_repair_card_documents insert/update policies) plus the floor editors who may update the card
-- (bodyshop_repair_cards update policy: bodyshop_floor_full_editor). Dealer scope comes from the card:
-- the policies below also need the card to be visible to the user (card RLS).
CREATE OR REPLACE FUNCTION public.bodyshop_reinspection_photo_can_write()
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path TO 'public' AS $$
BEGIN
  IF public.is_admin() OR public.bodyshop_floor_full_editor() THEN RETURN true; END IF;
  IF public.has_module_modify('service_advisor') OR public.has_module_modify('reception')
     OR public.has_module_modify('bodyshop_repair') OR public.has_module_modify('bodyshop_tracker') THEN
    RETURN true;
  END IF;
  RETURN EXISTS (
    SELECT 1 FROM public.get_my_bodyshop_employee_scope() s(employee_code, department, role, location, fuel_type)
     WHERE upper(replace(btrim(coalesce(s.department, '')), ' ', '')) = 'BODYSHOP'
       AND public.employee_has_any_business_role(s.role, ARRAY['SA'::text, 'EDP'::text, 'SURVEY'::text]));
END $$;

REVOKE ALL ON FUNCTION public.bodyshop_reinspection_photo_can_write() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bodyshop_reinspection_photo_can_write() TO authenticated;
REVOKE ALL ON FUNCTION public.trg_bodyshop_reinspection_photos_fill() FROM PUBLIC, anon, authenticated;

ALTER TABLE public.bodyshop_reinspection_photos ENABLE ROW LEVEL SECURITY;

DO $do$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'bodyshop_reinspection_photos' AND policyname = 'bodyshop_reinspection_photos_select') THEN
    CREATE POLICY bodyshop_reinspection_photos_select ON public.bodyshop_reinspection_photos
    FOR SELECT TO authenticated
    USING (EXISTS (SELECT 1 FROM public.bodyshop_repair_cards c WHERE c.id = repair_card_id));
  END IF;
END $do$;

DO $do$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'bodyshop_reinspection_photos' AND policyname = 'bodyshop_reinspection_photos_insert') THEN
    CREATE POLICY bodyshop_reinspection_photos_insert ON public.bodyshop_reinspection_photos
    FOR INSERT TO authenticated
    WITH CHECK (
      uploaded_by IS NOT DISTINCT FROM (SELECT auth.uid())
      AND is_active
      AND EXISTS (SELECT 1 FROM public.bodyshop_repair_cards c WHERE c.id = repair_card_id)
      AND (SELECT public.bodyshop_reinspection_photo_can_write()));
  END IF;
END $do$;

DO $do$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'bodyshop_reinspection_photos' AND policyname = 'bodyshop_reinspection_photos_update') THEN
    CREATE POLICY bodyshop_reinspection_photos_update ON public.bodyshop_reinspection_photos
    FOR UPDATE TO authenticated
    USING (EXISTS (SELECT 1 FROM public.bodyshop_repair_cards c WHERE c.id = repair_card_id)
           AND (SELECT public.bodyshop_reinspection_photo_can_write()))
    WITH CHECK (EXISTS (SELECT 1 FROM public.bodyshop_repair_cards c WHERE c.id = repair_card_id)
                AND (SELECT public.bodyshop_reinspection_photo_can_write()));
  END IF;
END $do$;

-- No DELETE for anyone in the app; only the "removed" flag can be changed.
REVOKE ALL ON public.bodyshop_reinspection_photos FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.bodyshop_reinspection_photos TO authenticated;
GRANT INSERT (repair_card_id, job_card_no, reg_number, storage_path, source, uploaded_by, uploaded_by_name)
  ON public.bodyshop_reinspection_photos TO authenticated;
GRANT UPDATE (is_active) ON public.bodyshop_reinspection_photos TO authenticated;
GRANT USAGE ON SEQUENCE public.bodyshop_reinspection_photos_id_seq TO authenticated;
