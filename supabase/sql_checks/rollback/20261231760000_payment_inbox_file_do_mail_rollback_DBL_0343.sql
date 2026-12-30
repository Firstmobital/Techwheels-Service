-- Rollback of DBL-0343. Take the screen part back first. Mails that people tied to a file by hand are lost; no money is touched.
BEGIN;
DROP FUNCTION public.payment_inbox_unlink_do_mail(integer);
DROP FUNCTION public.payment_inbox_link_do_mail(integer, bigint);
DROP FUNCTION public.payment_inbox_do_mail_search(integer, text);
DROP FUNCTION public.payment_inbox_file_do_mail(integer);
DROP TABLE public.payment_inbox_do_mail_links;
NOTIFY pgrst, 'reload schema';
COMMIT;
