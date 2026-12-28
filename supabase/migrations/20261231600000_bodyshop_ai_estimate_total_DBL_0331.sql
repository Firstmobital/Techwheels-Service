-- DBL-0331 — AI estimate (DBL-0328): possible hidden damage is INSIDE the estimate total (owner's decision, 28 Dec 2026).
-- 'possible' lines keep their mark "confirm on dismantling"; possible_total says how much of the total they are.
-- They now need a rate before approval, like every other line. Safe to run twice.
-- Rollback: run the bodyshop_ai_estimate_totals function of 20261231570000_bodyshop_ai_estimate_DBL_0328.sql again.
CREATE OR REPLACE FUNCTION public.bodyshop_ai_estimate_totals(p_lines jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $$
  SELECT jsonb_build_object(
    'parts', coalesce(sum((l->>'taxable')::numeric) FILTER (WHERE l->>'kind' = 'part'), 0),
    'labour', coalesce(sum((l->>'taxable')::numeric) FILTER (WHERE l->>'kind' <> 'part'), 0),
    'taxable', coalesce(sum((l->>'taxable')::numeric), 0),
    'gst', coalesce(sum((l->>'cgst')::numeric + (l->>'sgst')::numeric), 0),
    'total', coalesce(sum((l->>'total')::numeric), 0),
    'possible_total', coalesce(sum((l->>'total')::numeric) FILTER (WHERE l->>'section' = 'possible'), 0),
    'lines', count(*),
    'missing_rates', count(*) FILTER (WHERE l->>'rate' IS NULL))
  FROM jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) l $$;

-- Drafts not approved yet get the new total; approved estimates stay exactly as they were approved.
UPDATE public.bodyshop_ai_estimates SET totals = public.bodyshop_ai_estimate_totals(lines), rev = rev + 1, updated_at = now()
 WHERE status = 'draft' AND totals IS DISTINCT FROM public.bodyshop_ai_estimate_totals(lines);
