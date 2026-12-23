-- DBL-0274 checks (read only).
-- Execution: This file can be run in one go.
-- Execution option: You may also run section-by-section for investigation; expected validation is against full-run output.
-- Every row must return ok = true.
select 'rls on' as check, bool_and(relrowsecurity) as ok from pg_class
 where oid in ('public.website_enquiries'::regclass, 'public.website_submissions'::regclass)
union all select 'anon cannot read enquiries', not has_table_privilege('anon', 'public.website_enquiries', 'select')
union all select 'staff cannot read submission log', not has_table_privilege('authenticated', 'public.website_submissions', 'select')
union all select 'guard is internal', not has_function_privilege('anon', 'public.website_guard(text)', 'execute')
union all select 'anon can book', has_function_privilege('anon', 'public.website_submit_booking(jsonb)', 'execute')
union all select 'anon can enquire', has_function_privilege('anon', 'public.website_submit_enquiry(jsonb)', 'execute')
union all select 'bucket is private', (select not public from storage.buckets where id = 'website-enquiries')
union all select 'photo policies', (select count(*) = 2 from pg_policies where schemaname = 'storage' and policyname like 'website_enquiry_photos_%');
