-- P6 local/dev: after ingest, enqueue recalc (refresh only when phase2_p6_recalc_queue_active).
-- Safe on production with gate false — only upserts queue row metadata.

CREATE OR REPLACE FUNCTION public.insurance_recon_trg_after_event_ingest()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF NEW.match_key IS NOT NULL AND NEW.effective_status = 'active' THEN
    PERFORM public.insurance_recon_enqueue_recalc(NEW.match_key, 'ingest:' || NEW.id::text);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS insurance_recon_after_event_ingest_enqueue ON public.insurance_recon_events;
CREATE TRIGGER insurance_recon_after_event_ingest_enqueue
  AFTER INSERT ON public.insurance_recon_events
  FOR EACH ROW
  EXECUTE FUNCTION public.insurance_recon_trg_after_event_ingest();