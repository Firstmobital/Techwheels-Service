-- DBL-0365: Step 2 AI estimate — service advisors may edit (photos, AI path, lines), same dealer scope as repair-card updates.
-- Rollback: supabase/sql_checks/rollback/bodyshop_ai_estimate_sa_can_edit_rollback_DBL_0365.sql

SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public.bodyshop_ai_estimate_card_in_scope(p_card public.bodyshop_repair_cards)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT
    public.dealer_code_in_scope(split_part(coalesce(p_card.sa_employee_code, ''), '_', 1))
    OR public.dealer_code_in_scope(split_part(coalesce(p_card.sa_employee_code, ''), '_', 2))
    OR (
      p_card.reception_entry_id IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM public.service_reception_entries sre
        WHERE sre.id = p_card.reception_entry_id
          AND public.dealer_code_in_scope(sre.dealer_code)
      )
    );
$$;

CREATE OR REPLACE FUNCTION public.bodyshop_ai_estimate_can_edit(p_card_id integer)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.bodyshop_repair_cards c
    WHERE c.id = p_card_id
      AND (
        public.is_admin()
        OR (
          (
            public.has_module_modify('bodyshop_repair')
            OR public.has_module_modify('service_advisor')
          )
          AND public.bodyshop_ai_estimate_card_in_scope(c)
        )
      )
  );
$$;

REVOKE ALL ON FUNCTION public.bodyshop_ai_estimate_card_in_scope(public.bodyshop_repair_cards) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bodyshop_ai_estimate_card_in_scope(public.bodyshop_repair_cards) TO authenticated, service_role;