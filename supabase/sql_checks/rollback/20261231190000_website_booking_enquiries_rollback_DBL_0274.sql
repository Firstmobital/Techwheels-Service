-- Rollback for DBL-0274. Deletes website enquiries; export them first if they are needed.
-- Bookings already made stay in service_bookings (booking_source = 'Website').
-- Empty and delete the storage bucket 'website-enquiries' from the Supabase dashboard.
drop policy if exists website_enquiry_photos_insert on storage.objects;
drop policy if exists website_enquiry_photos_select on storage.objects;
drop function if exists public.website_upload_allowed(text);
drop function if exists public.website_submit_booking(jsonb);
drop function if exists public.website_submit_enquiry(jsonb);
drop function if exists public.website_guard(text);
drop table if exists public.website_enquiries;
drop table if exists public.website_submissions;
drop function if exists public.website_enquiries_stamp();
