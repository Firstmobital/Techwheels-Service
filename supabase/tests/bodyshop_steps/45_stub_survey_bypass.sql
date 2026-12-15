-- DBL-0235 test stubs: production pieces the customer-approval bypass touches that the main stub does not have.
-- Shapes copied from production (jmdndcphkmaljhwgzqxq, 15 Dec 2026); the projection / label helpers are stubs.
CREATE TABLE IF NOT EXISTS public.customer_portal_approval_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  repair_card_id bigint REFERENCES public.bodyshop_repair_cards(id) ON DELETE SET NULL,
  reg_number text, approval_kind text NOT NULL, event_type text NOT NULL, doc_key text,
  file_name text, storage_bucket text, storage_path text, drive_url text, document_uploaded_at timestamptz,
  customer_decision text, customer_reason text, estimate_id text, metadata jsonb DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT customer_portal_approval_history_approval_kind_check CHECK (approval_kind = ANY (ARRAY['survey'::text, 'service_estimate'::text])),
  CONSTRAINT customer_portal_approval_history_event_type_check CHECK (event_type = ANY (ARRAY['document_replaced'::text, 'customer_approved'::text, 'customer_rejected'::text]))
);
CREATE OR REPLACE FUNCTION public.bodyshop_should_advance_stage_after_survey_customer_approve(p_card public.bodyshop_repair_cards)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT
    COALESCE(p_card.current_stage, 1) <= 9
    AND lower(btrim(COALESCE(p_card.bodyshop_floor, ''))) IN ('floor 2', 'floor 3')
    AND p_card.survey_date IS NOT NULL
    AND lower(btrim(COALESCE(p_card.survey_status, ''))) IN ('hold', 'approved')
    AND (lower(btrim(COALESCE(p_card.survey_status, ''))) <> 'hold' OR btrim(COALESCE(p_card.survey_hold_reason, '')) <> '');
$$;
CREATE OR REPLACE FUNCTION public.customer_bodyshop_stage_label(p integer) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT 'Stage ' || p $$;
CREATE OR REPLACE FUNCTION public.recompute_bodyshop_stage_worklist_projection_for_card(p_card integer, p_from integer, p_to integer, p_src text)
RETURNS void LANGUAGE sql AS $$ SELECT $$;
-- production history trigger (as before DBL-0235), so the test sees the change
CREATE OR REPLACE FUNCTION public.trg_bodyshop_card_log_survey_decision_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'UPDATE' OR OLD.customer_survey_approval_status IS NOT DISTINCT FROM NEW.customer_survey_approval_status
     OR NEW.customer_survey_approval_status NOT IN ('approved', 'rejected') THEN RETURN NEW; END IF;
  INSERT INTO public.customer_portal_approval_history (repair_card_id, reg_number, approval_kind, event_type, doc_key, customer_decision, customer_reason, metadata)
  VALUES (NEW.id, NEW.reg_number, 'survey',
    CASE WHEN NEW.customer_survey_approval_status = 'approved' THEN 'customer_approved' ELSE 'customer_rejected' END,
    'doc_survey_approval', NEW.customer_survey_approval_status, NEW.customer_survey_rejection_reason,
    jsonb_build_object('source', 'bodyshop_repair_cards_trigger'));
  RETURN NEW;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'bodyshop_repair_cards_survey_decision_history_trg') THEN
    CREATE TRIGGER bodyshop_repair_cards_survey_decision_history_trg
      AFTER UPDATE OF customer_survey_approval_status, customer_survey_rejection_reason ON public.bodyshop_repair_cards
      FOR EACH ROW EXECUTE FUNCTION public.trg_bodyshop_card_log_survey_decision_history();
  END IF;
END $$;
