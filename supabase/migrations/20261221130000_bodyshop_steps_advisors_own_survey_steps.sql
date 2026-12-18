-- Advisors get the Survey role's steps: 3 (tell the insurance company), 4 (survey & approval)
-- and 7 (re-inspection), so they can finish them from the app. The Survey role keeps them too.
-- Same effect as a manager adding the roles in Repair Tracker → Settings; nothing is removed.
UPDATE public.bodyshop_step_settings s
   SET owner_roles = (
         SELECT array_agg(DISTINCT r ORDER BY r)
           FROM unnest(s.owner_roles || ARRAY['SA', 'SERVICE_ADVISOR', 'SSA', 'SENIOR_SERVICE_ADVISOR']) r
       ),
       updated_at = now()
 WHERE s.step IN (3, 4, 7);
