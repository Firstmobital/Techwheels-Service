-- Checks for DBL-0287 (read-only)
-- Execution: This file can be run in one go.
-- Execution option: You may also run section-by-section for investigation; expected validation is against full-run output.
SELECT 'delivery order counts' AS check_name, public.bodyshop_is_do_mail('mailbox_evidence', 'delivery_order', 'active') AS ok
UNION ALL SELECT 'old format counts', public.bodyshop_is_do_mail('insurance_do', NULL, 'active')
UNION ALL SELECT 'request does not count', NOT public.bodyshop_is_do_mail('mailbox_evidence', 'delivery_order_request', 'active')
UNION ALL SELECT 'liability does not count', NOT public.bodyshop_is_do_mail('mailbox_evidence', 'liability_authorization', 'active')
UNION ALL SELECT 'DO copy tick uses the rule', (length(prosrc) - length(replace(prosrc, 'bodyshop_is_do_mail', ''))) / length('bodyshop_is_do_mail') = 2
            FROM pg_proc WHERE oid = 'public.bodyshop_step_item_auto(public.bodyshop_repair_cards,text)'::regprocedure
UNION ALL SELECT 'car page lookup uses the rule, card RLS kept', prosrc LIKE '%bodyshop_is_do_mail%' AND NOT prosecdef
            FROM pg_proc WHERE oid = 'public.bodyshop_mailbox_do(integer)'::regprocedure
UNION ALL SELECT 'anon cannot run the lookup', NOT has_function_privilege('anon', 'public.bodyshop_mailbox_do(integer)', 'execute')
UNION ALL SELECT 'new-format DO emails ticked on cards', count(*) > 0
            FROM public.bodyshop_repair_cards c
           WHERE EXISTS (SELECT 1 FROM public.insurance_recon_events e
                          WHERE e.event_type = 'mailbox_evidence' AND e.claim_norm = public.normalize_insurance_claim_no(c.claim_intimation_no)
                            AND public.bodyshop_is_do_mail(e.event_type, e.evidence_type, e.effective_status))
             AND public.bodyshop_step_item_auto(c, 'do_copy');
