-- DBL-0382: claim and policy corrections on repair cards, and Universal Sompo payment matching.
--   1. Table public.bodyshop_card_claim_corrections: old and new values of each corrected card, so a correction can be undone.
--      The corrected values themselves are customer data: they are in production only, not in this file.
--   2. public._payment_inbox_cards(): the portal and the cards say CL12345678/00001, Universal Sompo's payment mails say CL12345678.
--      The part after the slash is left out when payments are matched. The card keeps the full number.
-- Rollback: supabase/sql_checks/rollback/bodyshop_claim_corrections_and_sompo_match_rollback_DBL_0382.sql

CREATE TABLE IF NOT EXISTS public.bodyshop_card_claim_corrections (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  batch text NOT NULL,
  repair_card_id integer NOT NULL REFERENCES public.bodyshop_repair_cards(id) ON DELETE CASCADE,
  old_claim_no text, new_claim_no text,
  old_policy_no text, new_policy_no text,
  old_insurance_company text, new_insurance_company text,
  source text NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (batch, repair_card_id)
);
ALTER TABLE public.bodyshop_card_claim_corrections ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.bodyshop_card_claim_corrections FROM PUBLIC, anon, authenticated;
CREATE INDEX IF NOT EXISTS bodyshop_card_claim_corrections_card_idx ON public.bodyshop_card_claim_corrections (repair_card_id);
COMMENT ON TABLE public.bodyshop_card_claim_corrections IS 'DBL-0382: old and new claim no., policy no. and insurer of repair cards corrected in bulk. No access from the app.';

CREATE OR REPLACE FUNCTION public._payment_inbox_cards()
 RETURNS TABLE(card_id integer, reg_norm text, claim_norm text, claim_digits text, insurer text, account text, received_at timestamp with time zone, do_amount numeric, invoice_amount numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT c.id, public.insurance_recon_reg_norm_for_card_link(c.reg_number),
         CASE WHEN NOT public.insurance_recon_claim_intimation_is_placeholder(c.claim_intimation_no)
              -- DBL-0382: Universal Sompo's payment mails leave out the /00001
              THEN regexp_replace(public.normalize_insurance_claim_no(c.claim_intimation_no), '^(CL\d{8})[^0-9A-Za-z]*0000\d$', '\1') END,
         CASE WHEN length(regexp_replace(coalesce(c.claim_intimation_no, ''), '\D', '', 'g')) >= 8
              THEN regexp_replace(c.claim_intimation_no, '\D', '', 'g') END,
         c.insurance_company, s.invoice_account, coalesce(c.received_at, c.created_at),
         coalesce(s.do_amount, c.do_amount), coalesce(s.invoice_amount, c.billed_amount)
    FROM public.bodyshop_repair_cards c
    LEFT JOIN public.bodyshop_settlements s ON s.repair_card_id = c.id
   WHERE coalesce(c.overall_status, '') <> 'cancelled'
$function$;
