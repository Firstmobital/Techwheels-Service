-- DBL-0241 paired checks (read-only): IRA Payment Inbox link (CRM project).
-- Execution: This file can be run in one go.
-- Expect every flag true. The token value is never selected.
SELECT jsonb_build_object(
  'vault_secrets', (SELECT count(*) FROM vault.secrets WHERE name IN ('ira_payment_inbox_url','ira_payment_inbox_apikey','ira_payment_inbox_token')) = 3,
  'token_is_64_hex', (SELECT public.ira_payment_inbox_token_sha256()) ~ '^[0-9a-f]{64}$',
  'link_service_role_only', has_function_privilege('service_role', 'public.ira_payment_inbox_link()', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.ira_payment_inbox_link()', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.ira_payment_inbox_link()', 'EXECUTE'),
  'sha_not_callable_by_api', NOT has_function_privilege('authenticated', 'public.ira_payment_inbox_token_sha256()', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.ira_payment_inbox_token_sha256()', 'EXECUTE')
    AND NOT has_function_privilege('service_role', 'public.ira_payment_inbox_token_sha256()', 'EXECUTE')
) AS checks;
-- Payment Inbox project (tnakgaoqyumgfxklkujl), run there:
-- SELECT token_sha256 = '<sha256 from above>' AND revoked_at IS NULL FROM public.crm_feed_tokens WHERE name = 'ira_payment_inbox';
