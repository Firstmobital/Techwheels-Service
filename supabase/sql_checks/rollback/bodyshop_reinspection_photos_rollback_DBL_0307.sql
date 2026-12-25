-- Rollback for DBL-0307 (re-inspection photos). Switches the feature off without removing any data:
-- the app and web can no longer read or add photos; the table, its rows and the files stay as they are.
-- To switch it back on, run supabase/migrations/20261231380000_bodyshop_reinspection_photos_DBL_0307.sql again.
SET LOCAL lock_timeout = '10s';

REVOKE ALL ON public.bodyshop_reinspection_photos FROM authenticated, anon;
REVOKE INSERT (repair_card_id, job_card_no, reg_number, storage_path, source, uploaded_by, uploaded_by_name)
  ON public.bodyshop_reinspection_photos FROM authenticated;
REVOKE UPDATE (is_active) ON public.bodyshop_reinspection_photos FROM authenticated;
REVOKE USAGE ON SEQUENCE public.bodyshop_reinspection_photos_id_seq FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.bodyshop_reinspection_photo_can_write() FROM authenticated;
