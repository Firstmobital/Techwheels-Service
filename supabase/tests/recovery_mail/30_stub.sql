-- Only what DBL-0399 touches, with the columns of production.
ALTER TABLE bodyshop_settlements ADD COLUMN IF NOT EXISTS id bigserial, ADD COLUMN IF NOT EXISTS do_not_received boolean DEFAULT false;
ALTER TABLE bodyshop_settlement_lines ADD COLUMN IF NOT EXISTS id bigserial, ADD COLUMN IF NOT EXISTS settlement_id bigint, ADD COLUMN IF NOT EXISTS component text,
  ADD COLUMN IF NOT EXISTS txn_date date, ADD COLUMN IF NOT EXISTS reference text, ADD COLUMN IF NOT EXISTS remarks text, ADD COLUMN IF NOT EXISTS actor_email text;
CREATE TABLE IF NOT EXISTS payment_inbox_disbursement_actions (pay_key text, event_id bigint, action text, repair_card_id integer, line_ids bigint[], main_amount numeric, gst_amount numeric, tds_amount numeric, note text, created_by text, undone_at timestamptz);
CREATE OR REPLACE FUNCTION _bodyshop_ensure_settlement(p integer) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM public.bodyshop_settlements WHERE repair_card_id = p $$;
CREATE OR REPLACE FUNCTION recalc_bodyshop_settlement(p bigint) RETURNS void LANGUAGE sql AS $$
  UPDATE public.bodyshop_settlements s SET insurance_due_amount = greatest(s.do_amount - (SELECT coalesce(sum(l.amount), 0) FROM public.bodyshop_settlement_lines l WHERE l.settlement_id = s.id AND NOT l.is_reversed), 0) WHERE s.id = p $$;
-- the inbox as a view of the events of the reply reader and of test_inbox
DROP FUNCTION _payment_inbox_disbursement_rows();
CREATE FUNCTION _payment_inbox_disbursement_rows() RETURNS TABLE (event_id bigint, pay_key text, state text, card_id integer, utr text, paid_on date, mail_at timestamptz, net_amount numeric, gst_amount numeric, tds_amount numeric,
  main_part numeric, gst_part numeric, tds_part numeric, posted_amount numeric) LANGUAGE sql STABLE AS $$
  SELECT e.id, 'k' || e.id, CASE WHEN EXISTS (SELECT 1 FROM public.payment_inbox_disbursement_actions a WHERE a.event_id = e.id AND a.undone_at IS NULL) THEN 'posted' ELSE 'not_posted' END, 1,
         f->>'utr', (f->>'payment_date')::date, now(), (f->>'net_paid_inr')::numeric, (f->>'gst_inr')::numeric, (f->>'tds_inr')::numeric,
         coalesce((f->>'net_paid_inr')::numeric, 0), CASE WHEN f ? 'net_paid_inr' THEN 0 ELSE (f->>'gst_inr')::numeric END, coalesce((f->>'tds_inr')::numeric, 0), 0::numeric
    FROM public.test_events e CROSS JOIN LATERAL (SELECT e.payload#>'{extracted_payment,source_facts}' AS f) q
  UNION ALL SELECT -1, 'known', 'posted', i.card_id, i.utr, NULL, now(), i.net_amount, i.gst_amount, i.tds_amount, 0, 0, 0, i.net_amount FROM public.test_inbox i $$;
