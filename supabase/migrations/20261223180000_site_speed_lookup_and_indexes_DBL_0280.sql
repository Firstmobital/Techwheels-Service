-- DBL-0280 — Site speed 1/2: "canceling statement due to statement timeout" on many screens.
-- 1) insurance_recon_mailbox_invoice_for_vrn read and parsed every insurance mail (about 1 s) for one car. The existing index
--    idx_insurance_recon_events_reg_norm_active only covers rows with a vehicle, so the query must say so. Same result:
--    a non-empty registration can never match an empty vehicle. 1,032 ms -> 5 ms.
-- 2) Indexes for the customer app lookups (car and phone) and for floor assignments by job card.
-- No data and no result changes.
-- Rollback: supabase/sql_checks/rollback/20261223180000_site_speed_rollback_DBL_0280_0281.sql
SET lock_timeout = '3s';

CREATE OR REPLACE FUNCTION public.insurance_recon_mailbox_invoice_for_vrn(p_reg_norm text)
 RETURNS text
 LANGUAGE plpgsql
 STABLE PARALLEL SAFE
 SET search_path TO 'public'
AS $function$
DECLARE
  v_reg text := nullif(btrim(p_reg_norm), '');
  v_inv text;
  r record;
BEGIN
  IF v_reg IS NULL THEN
    RETURN NULL;
  END IF;

  FOR r IN
    SELECT e.payload, e.event_type, e.email_date_ist, e.ingested_at
    FROM public.insurance_recon_events e
    WHERE e.effective_status = 'active'
      AND nullif(btrim(e.vehicle), '') IS NOT NULL  -- lets the partial index be used (DBL-0280)
      AND public._recon_reg_norm(e.vehicle) = v_reg
      AND public.insurance_recon_payload_has_invoice_candidate(e.payload)
    ORDER BY
      CASE e.event_type WHEN 'insurance_do' THEN 0 WHEN 'payment_advisory' THEN 1 ELSE 2 END,
      e.email_date_ist DESC NULLS LAST,
      e.ingested_at DESC
    LIMIT 120
  LOOP
    v_inv := public.insurance_recon_extract_invoice_from_payload(r.payload);
    IF v_inv IS NOT NULL THEN
      RETURN v_inv;
    END IF;
  END LOOP;

  RETURN NULL;
END;
$function$;

CREATE INDEX IF NOT EXISTS idx_sre_customer_norm_reg ON public.service_reception_entries (public.customer_norm_reg(reg_number));
CREATE INDEX IF NOT EXISTS idx_sre_owner_phone10 ON public.service_reception_entries (public.customer_last10_digits(owner_phone));
CREATE INDEX IF NOT EXISTS idx_brc_customer_norm_reg ON public.bodyshop_repair_cards (public.customer_norm_reg(reg_number));
CREATE INDEX IF NOT EXISTS idx_brc_customer_phone10 ON public.bodyshop_repair_cards (public.customer_last10_digits(customer_phone));
CREATE INDEX IF NOT EXISTS idx_post_feedback_bot_mode_created ON public.post_feedback_bot_data (mode, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_technician_assignments_job_card_number ON public.technician_assignments (job_card_number);

ANALYZE public.service_reception_entries;
ANALYZE public.bodyshop_repair_cards;
ANALYZE public.post_feedback_bot_data;
ANALYZE public.technician_assignments;
RESET lock_timeout;
