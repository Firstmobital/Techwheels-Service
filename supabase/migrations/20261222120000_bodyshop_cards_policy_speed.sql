-- DBL-0219: Repair Tracker speed: cheaper per-row branch-scope test on bodyshop_repair_cards.
--
-- The select and update policies decide whether a card is in the user's branch with
--   (reception_entry_id IS NOT NULL AND EXISTS (... service_reception_entries ... dealer_code_in_scope(sre.dealer_code)))
--   OR dealer_code_in_scope(split_part(sa_employee_code,'_',1))
--   OR dealer_code_in_scope(split_part(sa_employee_code,'_',2))
-- dealer_code_in_scope() rebuilds my_effective_dealer_codes() (JWT parsing plus a
-- user_employee_links lookup) on every call, and the reception-entry EXISTS runs first,
-- under the reception table's own (expensive) row policy. Both happen for every card row.
--
-- Rewrite, same meaning:
--   * dealer_code_in_scope(x)  ==  upper(btrim(coalesce(x,''))) = ANY ((SELECT my_effective_dealer_codes())::text[])
--     my_effective_dealer_codes() is never NULL and holds only non-empty upper(btrim()) codes,
--     so an empty x never matches (as before). The (SELECT ...) is computed once per query.
--   * The two cheap sa_employee_code tests run before the reception-entry EXISTS. OR is
--     commutative, so the result is the same.
--
-- Verified on production in a rolled-back transaction: 62 users across every role group
-- (plus users with no employee link), with their real login metadata, saw exactly the same
-- open cards before and after; total time for those 62 loads 36.1 s -> 1.1 s.
--
-- Only policy expressions change. No table, column or data change. The insert policy is
-- left as it is (one row per insert, so it is not a list-speed cost).

ALTER POLICY bodyshop_repair_cards_select_rbac_v2 ON public.bodyshop_repair_cards
USING (
  ( SELECT public.is_admin())
  OR ( SELECT public.has_module_view('admin'))
  OR ( SELECT public.has_module_modify('admin'))
  OR (( SELECT public.bodyshop_floor_full_editor()) AND (
       upper(btrim(split_part(COALESCE(sa_employee_code, ''), '_', 1))) = ANY (( SELECT public.my_effective_dealer_codes())::text[])
    OR upper(btrim(split_part(COALESCE(sa_employee_code, ''), '_', 2))) = ANY (( SELECT public.my_effective_dealer_codes())::text[])
    OR ((reception_entry_id IS NOT NULL) AND EXISTS (
         SELECT 1 FROM public.service_reception_entries sre
         WHERE sre.id = bodyshop_repair_cards.reception_entry_id
           AND upper(btrim(COALESCE(sre.dealer_code, ''))) = ANY (( SELECT public.my_effective_dealer_codes())::text[])))))
  OR ((( SELECT public.has_module_view('service_advisor'))
       OR ( SELECT public.has_module_view('reception'))
       OR ( SELECT public.has_module_view('bodyshop_floor'))
       OR ( SELECT public.has_module_view('bodyshop_repair'))
       OR ( SELECT public.has_module_view('bodyshop_tracker'))
       OR ( SELECT public.has_module_view('bodyshop_floor_work'))
       OR ( SELECT public.has_module_modify('bodyshop_floor_work')))
    AND (
       upper(btrim(split_part(COALESCE(sa_employee_code, ''), '_', 1))) = ANY (( SELECT public.my_effective_dealer_codes())::text[])
    OR upper(btrim(split_part(COALESCE(sa_employee_code, ''), '_', 2))) = ANY (( SELECT public.my_effective_dealer_codes())::text[])
    OR ((reception_entry_id IS NOT NULL) AND EXISTS (
         SELECT 1 FROM public.service_reception_entries sre
         WHERE sre.id = bodyshop_repair_cards.reception_entry_id
           AND upper(btrim(COALESCE(sre.dealer_code, ''))) = ANY (( SELECT public.my_effective_dealer_codes())::text[]))))
    AND ((NOT ( SELECT public.user_is_bodyshop_physical_floor_incharge()))
      OR (public.normalize_bodyshop_physical_floor(bodyshop_floor) = ( SELECT public.my_bodyshop_physical_floor()))
      OR (public.normalize_bodyshop_physical_floor(bodyshop_floor) IS NULL)))
);

ALTER POLICY bodyshop_repair_cards_update_rbac_v2 ON public.bodyshop_repair_cards
USING (
  ( SELECT public.bodyshop_floor_full_editor())
  OR ((( SELECT public.has_module_modify('service_advisor'))
       OR ( SELECT public.has_module_modify('reception'))
       OR ( SELECT public.has_module_modify('bodyshop_repair')))
    AND (
       upper(btrim(split_part(COALESCE(sa_employee_code, ''), '_', 1))) = ANY (( SELECT public.my_effective_dealer_codes())::text[])
    OR upper(btrim(split_part(COALESCE(sa_employee_code, ''), '_', 2))) = ANY (( SELECT public.my_effective_dealer_codes())::text[])
    OR ((reception_entry_id IS NOT NULL) AND EXISTS (
         SELECT 1 FROM public.service_reception_entries sre
         WHERE sre.id = bodyshop_repair_cards.reception_entry_id
           AND upper(btrim(COALESCE(sre.dealer_code, ''))) = ANY (( SELECT public.my_effective_dealer_codes())::text[])))))
)
WITH CHECK (
  ( SELECT public.bodyshop_floor_full_editor())
  OR ((( SELECT public.has_module_modify('service_advisor'))
       OR ( SELECT public.has_module_modify('reception'))
       OR ( SELECT public.has_module_modify('bodyshop_repair')))
    AND (
       upper(btrim(split_part(COALESCE(sa_employee_code, ''), '_', 1))) = ANY (( SELECT public.my_effective_dealer_codes())::text[])
    OR upper(btrim(split_part(COALESCE(sa_employee_code, ''), '_', 2))) = ANY (( SELECT public.my_effective_dealer_codes())::text[])
    OR ((reception_entry_id IS NOT NULL) AND EXISTS (
         SELECT 1 FROM public.service_reception_entries sre
         WHERE sre.id = bodyshop_repair_cards.reception_entry_id
           AND upper(btrim(COALESCE(sre.dealer_code, ''))) = ANY (( SELECT public.my_effective_dealer_codes())::text[])))))
);
