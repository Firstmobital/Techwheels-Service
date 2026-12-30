-- Rollback DBL-0365: restore bodyshop_ai_estimate_can_edit from DBL-0328 (bodyshop_repair modify only).

SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public.bodyshop_ai_estimate_can_edit(p_card_id integer)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT EXISTS (SELECT 1 FROM public.bodyshop_repair_cards c WHERE c.id = p_card_id AND (public.is_admin()
    OR (public.has_module_modify('bodyshop_repair')
        AND (public.dealer_code_in_scope(split_part(coalesce(c.sa_employee_code, ''), '_', 1))
             OR public.dealer_code_in_scope(split_part(coalesce(c.sa_employee_code, ''), '_', 2)))))) $$;

DROP FUNCTION IF EXISTS public.bodyshop_ai_estimate_card_in_scope(public.bodyshop_repair_cards);