-- Preview waived active cards that still look like floor-phase (before/after backfill).
SELECT
  c.id,
  c.job_card_no,
  c.bodyshop_floor,
  c.current_stage,
  c.operational_stage,
  c.pre_billing_stages_waived_at IS NOT NULL AS waived,
  c.parts_entry_status,
  c.billed_amount,
  c.do_status,
  c.do_payment_status,
  c.customer_payment_status
FROM public.bodyshop_repair_cards c
WHERE c.pre_billing_stages_waived_at IS NOT NULL
  AND lower(btrim(coalesce(c.overall_status, 'active'))) = 'active'
ORDER BY c.updated_at DESC
LIMIT 200;