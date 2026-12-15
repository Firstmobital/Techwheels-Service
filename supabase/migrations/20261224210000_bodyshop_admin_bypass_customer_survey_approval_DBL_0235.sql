-- DBL-0235: an admin can bypass the customer's app approval of the approval copy (owner, 15 Dec 2026:
-- "sometimes customer fails to give approval on app, so we need a option to bypass this approval which can be
-- only bypass by admin roles").
--
-- How it works
--   * New RPC bodyshop_admin_bypass_customer_survey_approval(card, reason). Only public.is_admin() may call it
--     (users.role admin / super_admin and active). It needs an uploaded approval copy and a reason.
--   * It marks the approval done exactly the way the customer's own "Approve" does
--     (customer_survey_approval_status = 'approved', doc_survey_approval = true, same stage advance), so every
--     existing gate follows with no other change: the floor block, step 4's "Approval copy uploaded" tick,
--     Send to floor (web and app), the stage projection.
--   * It also records who, when and why in four new card columns, and writes an audit row in
--     bodyshop_repair_card_stage_history.
--   * The customer-visible history gets a new event 'admin_bypassed' (shown as "Approved by the workshop"),
--     never 'customer_approved', so the customer is not told they approved. The reason stays in the row's
--     metadata, which the customer app does not read.
--   * A guard trigger: only the RPC can fill the bypass columns (staff can update the card row directly under
--     RLS, so without it anyone could fake a bypass record). When the approval goes back to pending / rejected
--     (a new copy uploaded, "Send to customer again"), the bypass record is cleared automatically: a bypass
--     never carries over to a new approval copy.
--
-- Additive only: four new nullable columns, one CHECK widened (a new allowed value), new functions / triggers,
-- and one existing trigger function redefined (the history logger; behaviour for customer decisions unchanged).
-- Nothing is deleted. Rollback: re-run trg_bodyshop_card_log_survey_decision_history from
-- 20261031130000_customer_approval_document_history.sql and disable the new trigger; the columns can stay.

ALTER TABLE public.bodyshop_repair_cards
  ADD COLUMN IF NOT EXISTS customer_survey_bypassed_at timestamptz,
  ADD COLUMN IF NOT EXISTS customer_survey_bypassed_by uuid,
  ADD COLUMN IF NOT EXISTS customer_survey_bypassed_by_name text,
  ADD COLUMN IF NOT EXISTS customer_survey_bypass_reason text;

COMMENT ON COLUMN public.bodyshop_repair_cards.customer_survey_bypassed_at IS
  'DBL-0235: when an admin marked the approval copy approved on the customer''s behalf (customer app approval bypassed). NULL = not bypassed.';
COMMENT ON COLUMN public.bodyshop_repair_cards.customer_survey_bypass_reason IS
  'DBL-0235: why the admin bypassed the customer app approval.';

-- customer-visible history: allow the new event (widening only; existing rows keep their values)
ALTER TABLE public.customer_portal_approval_history
  DROP CONSTRAINT IF EXISTS customer_portal_approval_history_event_type_check;
ALTER TABLE public.customer_portal_approval_history
  ADD CONSTRAINT customer_portal_approval_history_event_type_check
  CHECK (event_type = ANY (ARRAY['document_replaced'::text, 'customer_approved'::text, 'customer_rejected'::text, 'admin_bypassed'::text]));

-- guard: only the RPC fills the bypass columns; going back to pending / rejected clears them
CREATE OR REPLACE FUNCTION public.trg_bodyshop_survey_bypass_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO public
AS $$
DECLARE
  v_rpc boolean := coalesce(current_setting('bodyshop.survey_admin_bypass', true), '0') = '1';
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT v_rpc AND (NEW.customer_survey_bypassed_at IS NOT NULL OR NEW.customer_survey_bypassed_by IS NOT NULL
        OR NEW.customer_survey_bypassed_by_name IS NOT NULL OR NEW.customer_survey_bypass_reason IS NOT NULL) THEN
      RAISE EXCEPTION 'Only an admin can bypass the customer approval (use the bypass button).' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  -- the approval went back to pending / rejected (new copy, "Send to customer again"): the bypass no longer applies
  IF NOT v_rpc
     AND OLD.customer_survey_bypassed_at IS NOT NULL
     AND lower(coalesce(NEW.customer_survey_approval_status, '')) <> 'approved' THEN
    NEW.customer_survey_bypassed_at := NULL;
    NEW.customer_survey_bypassed_by := NULL;
    NEW.customer_survey_bypassed_by_name := NULL;
    NEW.customer_survey_bypass_reason := NULL;
    RETURN NEW;
  END IF;

  -- setting or changing a bypass value outside the RPC is refused (clearing to NULL is allowed)
  IF NOT v_rpc AND (
       (NEW.customer_survey_bypassed_at IS NOT NULL AND NEW.customer_survey_bypassed_at IS DISTINCT FROM OLD.customer_survey_bypassed_at)
    OR (NEW.customer_survey_bypassed_by IS NOT NULL AND NEW.customer_survey_bypassed_by IS DISTINCT FROM OLD.customer_survey_bypassed_by)
    OR (NEW.customer_survey_bypassed_by_name IS NOT NULL AND NEW.customer_survey_bypassed_by_name IS DISTINCT FROM OLD.customer_survey_bypassed_by_name)
    OR (NEW.customer_survey_bypass_reason IS NOT NULL AND NEW.customer_survey_bypass_reason IS DISTINCT FROM OLD.customer_survey_bypass_reason)
  ) THEN
    RAISE EXCEPTION 'Only an admin can bypass the customer approval (use the bypass button).' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'bodyshop_survey_bypass_guard_trg' AND tgrelid = 'public.bodyshop_repair_cards'::regclass
  ) THEN
    CREATE TRIGGER bodyshop_survey_bypass_guard_trg
      BEFORE INSERT OR UPDATE ON public.bodyshop_repair_cards
      FOR EACH ROW EXECUTE FUNCTION public.trg_bodyshop_survey_bypass_guard();
  END IF;
END $$;

-- history logger: a bypass is logged as 'admin_bypassed', never as the customer's own approval
CREATE OR REPLACE FUNCTION public.trg_bodyshop_card_log_survey_decision_history()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO public, extensions
AS $$
DECLARE
  v_doc record;
  v_bypass boolean := coalesce(current_setting('bodyshop.survey_admin_bypass', true), '0') = '1';
BEGIN
  IF TG_OP <> 'UPDATE' THEN RETURN NEW; END IF;
  IF OLD.customer_survey_approval_status IS NOT DISTINCT FROM NEW.customer_survey_approval_status THEN
    RETURN NEW;
  END IF;
  IF NEW.customer_survey_approval_status NOT IN ('approved', 'rejected') THEN
    RETURN NEW;
  END IF;
  SELECT d.file_name, d.storage_bucket, d.storage_path, d.drive_url, d.uploaded_at
  INTO v_doc
  FROM public.bodyshop_repair_card_documents d
  WHERE d.repair_card_id = NEW.id AND d.doc_key = 'doc_survey_approval'
  ORDER BY d.uploaded_at DESC NULLS LAST, d.id DESC
  LIMIT 1;
  INSERT INTO public.customer_portal_approval_history (
    repair_card_id, reg_number, approval_kind, event_type, doc_key,
    file_name, storage_bucket, storage_path, drive_url, document_uploaded_at,
    customer_decision, customer_reason, metadata
  ) VALUES (
    NEW.id, NEW.reg_number, 'survey',
    CASE
      WHEN v_bypass AND NEW.customer_survey_approval_status = 'approved' THEN 'admin_bypassed'
      WHEN NEW.customer_survey_approval_status = 'approved' THEN 'customer_approved'
      ELSE 'customer_rejected'
    END,
    'doc_survey_approval', v_doc.file_name, v_doc.storage_bucket, v_doc.storage_path, v_doc.drive_url, v_doc.uploaded_at,
    NEW.customer_survey_approval_status,
    CASE WHEN v_bypass THEN NULL ELSE NEW.customer_survey_rejection_reason END,
    CASE
      WHEN v_bypass THEN jsonb_build_object(
        'source', 'admin_bypass',
        'bypassed_by', NEW.customer_survey_bypassed_by,
        'bypassed_by_name', NEW.customer_survey_bypassed_by_name,
        'reason', NEW.customer_survey_bypass_reason)
      ELSE jsonb_build_object('source', 'bodyshop_repair_cards_trigger')
    END
  );
  RETURN NEW;
END;
$$;

-- the admin bypass
CREATE OR REPLACE FUNCTION public.bodyshop_admin_bypass_customer_survey_approval(p_card_id integer, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO public
SET row_security TO off
AS $$
DECLARE
  v_card public.bodyshop_repair_cards%ROWTYPE;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_email text := lower(btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_name text;
  v_now timestamptz := now();
  v_advance boolean;
BEGIN
  IF NOT public.is_admin() THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Only an admin can bypass the customer approval.');
  END IF;

  IF length(v_reason) < 5 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Write why you are bypassing the customer approval (at least 5 letters).');
  END IF;

  SELECT * INTO v_card FROM public.bodyshop_repair_cards WHERE id = p_card_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Car not found.');
  END IF;
  IF lower(coalesce(v_card.overall_status, '')) <> 'active' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'This car is not active.');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.bodyshop_repair_card_documents d
    WHERE d.repair_card_id = v_card.id AND d.doc_key = 'doc_survey_approval'
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Upload the approval copy first.');
  END IF;
  IF lower(coalesce(v_card.customer_survey_approval_status, '')) = 'approved' THEN
    RETURN jsonb_build_object('ok', false, 'error',
      CASE WHEN v_card.customer_survey_bypassed_at IS NOT NULL THEN 'Already bypassed by an admin.'
           ELSE 'The customer has already approved it.' END);
  END IF;

  SELECT nullif(btrim(u.full_name), '') INTO v_name FROM public.users u WHERE u.id = auth.uid();
  v_name := coalesce(v_name, nullif(v_email, ''), 'admin');

  -- same stage rule as the customer's own approval
  v_advance := public.bodyshop_should_advance_stage_after_survey_customer_approve(v_card);

  PERFORM set_config('bodyshop.survey_admin_bypass', '1', true);
  UPDATE public.bodyshop_repair_cards
  SET
    customer_survey_approval_status = 'approved',
    customer_survey_rejection_reason = NULL,
    customer_survey_decided_at = v_now,
    doc_survey_approval = true,
    customer_survey_bypassed_at = v_now,
    customer_survey_bypassed_by = auth.uid(),
    customer_survey_bypassed_by_name = v_name,
    customer_survey_bypass_reason = v_reason,
    updated_at = v_now,
    current_stage = CASE WHEN v_advance THEN GREATEST(COALESCE(current_stage, 1), 10) ELSE current_stage END,
    current_stage_name = CASE WHEN v_advance THEN public.customer_bodyshop_stage_label(10) ELSE current_stage_name END
  WHERE id = v_card.id;
  PERFORM set_config('bodyshop.survey_admin_bypass', '0', true);

  INSERT INTO public.bodyshop_repair_card_stage_history (repair_card_id, from_stage, to_stage, source, reason, actor)
  VALUES (
    v_card.id, v_card.current_stage,
    CASE WHEN v_advance THEN GREATEST(COALESCE(v_card.current_stage, 1), 10) ELSE v_card.current_stage END,
    'admin_bypass_customer_survey_approval',
    format('Customer app approval bypassed by %s: %s', v_name, v_reason),
    auth.uid()
  );

  PERFORM public.recompute_bodyshop_stage_worklist_projection_for_card(v_card.id, 9, 12, 'customer_survey_admin_bypass');

  RETURN jsonb_build_object('ok', true, 'bypassed_at', v_now, 'bypassed_by_name', v_name,
    'advanced_to_stage', CASE WHEN v_advance THEN 10 ELSE NULL END);
END;
$$;

REVOKE ALL ON FUNCTION public.bodyshop_admin_bypass_customer_survey_approval(integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bodyshop_admin_bypass_customer_survey_approval(integer, text) TO authenticated, service_role;
