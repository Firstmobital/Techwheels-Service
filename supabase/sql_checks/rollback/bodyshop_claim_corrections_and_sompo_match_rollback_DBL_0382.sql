-- Rollback for DBL-0382. Puts the old values back on cards that nobody changed since, and restores _payment_inbox_cards().
-- Payments posted in the meantime are not reversed (also those on cards 1610 and 1219: reverse them before their claim no. goes back). The table is kept as the record of what was changed.
BEGIN;

SELECT set_config('bodyshop.bypass_operational_write_guard', '1', true);
UPDATE public.bodyshop_repair_cards c
   SET claim_intimation_no = k.old_claim_no, insurance_policy_no = k.old_policy_no, insurance_company = k.old_insurance_company, updated_at = now()
  FROM public.bodyshop_card_claim_corrections k
 WHERE k.batch = 'DBL-0382' AND k.repair_card_id = c.id
   AND c.claim_intimation_no IS NOT DISTINCT FROM k.new_claim_no
   AND c.insurance_policy_no IS NOT DISTINCT FROM k.new_policy_no
   AND c.insurance_company IS NOT DISTINCT FROM k.new_insurance_company;

CREATE OR REPLACE FUNCTION public._payment_inbox_cards()
 RETURNS TABLE(card_id integer, reg_norm text, claim_norm text, claim_digits text, insurer text, account text, received_at timestamp with time zone, do_amount numeric, invoice_amount numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT c.id, public.insurance_recon_reg_norm_for_card_link(c.reg_number),
         CASE WHEN NOT public.insurance_recon_claim_intimation_is_placeholder(c.claim_intimation_no)
              THEN public.normalize_insurance_claim_no(c.claim_intimation_no) END,
         CASE WHEN length(regexp_replace(coalesce(c.claim_intimation_no, ''), '\D', '', 'g')) >= 8
              THEN regexp_replace(c.claim_intimation_no, '\D', '', 'g') END,
         c.insurance_company, s.invoice_account, coalesce(c.received_at, c.created_at),
         coalesce(s.do_amount, c.do_amount), coalesce(s.invoice_amount, c.billed_amount)
    FROM public.bodyshop_repair_cards c
    LEFT JOIN public.bodyshop_settlements s ON s.repair_card_id = c.id
   WHERE coalesce(c.overall_status, '') <> 'cancelled'
$function$;

COMMIT;
