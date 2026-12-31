-- Rollback for DBL-0392. Run by hand, only if asked. The typed details stay: column repair_card_id and its rows are kept.
-- Web and phone must be back on their earlier version first: the new Receive screen needs these functions.
SET LOCAL lock_timeout = '10s';
CREATE OR REPLACE FUNCTION pg_temp.back(p_fn text, p_new text, p_old text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE d text;
BEGIN
  IF to_regprocedure(p_fn) IS NULL THEN RETURN; END IF;
  d := pg_get_functiondef(to_regprocedure(p_fn));
  IF position(p_new IN d) > 0 THEN EXECUTE replace(d, p_new, p_old); END IF;
END $$;
SELECT pg_temp.back('public.bodyshop_step_item_auto(public.bodyshop_repair_cards, text)',
$n$  WHEN 'receive_car', 'receive_accident', 'receive_driver', 'receive_odometer' THEN   -- DBL-0392
    RETURN NOT EXISTS (SELECT 1 FROM jsonb_array_elements(public.bodyshop_receive_left(p_card)) x WHERE x->>'item' = p_key);
$n$, '');
SELECT pg_temp.back('public.bodyshop_step_item_auto(public.bodyshop_repair_cards, text)',
$n$    v_n := v_n + (SELECT count(*) FROM public.bodyshop_estimate_media m WHERE m.repair_card_id = p_card.id AND m.kind = 'photo' AND m.is_active);   -- DBL-0392
    RETURN v_n >= coalesce(v_min, 8)
      OR EXISTS (SELECT 1 FROM public.bodyshop_ai_estimates e WHERE e.repair_card_id = p_card.id AND e.status IN ('approved', 'done'));$n$,
$o$    RETURN v_n >= coalesce(v_min, 8);$o$);
SELECT pg_temp.back('public.bodyshop_resolve_operational_stage(public.bodyshop_repair_cards)',
$n$  IF v_photo_count = 0 THEN   -- DBL-0392
    SELECT count(*)::int INTO v_photo_count FROM public.bodyshop_estimate_media m
     WHERE m.repair_card_id = p_card.id AND m.kind = 'photo' AND m.is_active;
  END IF;
$n$, '');
SELECT pg_temp.back('public.trg_bodyshop_step_sync()',
$n$      IF v_step = 1 AND coalesce(OLD.step, 1) > 1 THEN v_step := OLD.step;   -- DBL-0392
      ELSIF v_step = 2 AND OLD.step = 1 AND jsonb_array_length(public.bodyshop_step_missing_for_card(NEW, 1)) > 0 THEN v_step := 1;
      END IF;
$n$, '');
UPDATE public.bodyshop_step_settings SET updated_at = now(), required_items = '[
  {"key":"receive_photos","hint":"At least 8: front, back, left, right, odometer, damage ×2, chassis no.","label":"Car photos"},
  {"key":"before_photos","hint":"One photo per panel that will be repaired","label":"Before-photo of each damaged panel"},
  {"key":"claim_form","hint":"Signed by the customer","label":"Claim form (scan)","applies_to":["insurance"]},
  {"key":"job_card_no","hint":"Like JC-MBTPLT-JP1-2627-001234","label":"Job card no."},
  {"key":"customer_group","hint":"Individual or Firm","label":"Customer group"},
  {"key":"payment_type","hint":"Insurance, Cash or FOC","label":"Payment type"},
  {"key":"promised_delivery","hint":"Tell the customer when the car will be ready","label":"Promised delivery date"}]'::jsonb
 WHERE step = 1 AND required_items @> '[{"key":"receive_car"}]';
UPDATE public.bodyshop_step_settings SET updated_at = now(), required_items =
  coalesce((SELECT jsonb_agg(it) FROM jsonb_array_elements(required_items) it WHERE it->>'key' <> 'receive_photos'), '[]'::jsonb) WHERE step = 2;
DROP FUNCTION IF EXISTS public.bodyshop_receive_save(integer, jsonb, jsonb, jsonb);
DROP FUNCTION IF EXISTS public.bodyshop_receive_get(integer);
DROP FUNCTION IF EXISTS public.bodyshop_receive_set_km(integer);
DROP FUNCTION IF EXISTS public.bodyshop_receive_left(public.bodyshop_repair_cards);
DROP FUNCTION IF EXISTS public.bodyshop_receive_date(text);
