-- =============================================================================
-- Bodyshop Repair Tracker redesign — Phase 1b: close stale "active" cards (DBL-0205).
--
-- NOT APPLIED. For owner review. Apply AFTER 20261217100000_bodyshop_steps_v1_schema.sql.
-- Agreed with the owner on 12 Dec 2026.
--
-- On 12 Dec 2026 production had 1,123 active cards at old stage 17 (Payment) or 18
-- (Delivery). 970 of them were received before 1 Nov 2026 and none has a delivery date:
-- finished cars that were never closed. They fill step 9 of the new board and cause
-- most of the 103 "same car on two active cards" duplicates.
--
-- This marks those cards Delivered and stamps closed_by_migration_at so the change can
-- be found and undone. delivered_at stays NULL (we don't know the real date), so
-- "delivered this month" counts are not inflated. Cards received on/after 1 Nov stay
-- active and are listed in bodyshop_step_data_problems() for the advisor.
--
-- Accounts / Recovery are not affected: they only skip CANCELLED cards.
--
-- Undo:
--   ALTER TABLE public.bodyshop_repair_cards DISABLE TRIGGER USER;
--   UPDATE public.bodyshop_repair_cards SET overall_status = 'active', closed_by_migration_at = NULL
--    WHERE closed_by_migration_at IS NOT NULL;
--   ALTER TABLE public.bodyshop_repair_cards ENABLE TRIGGER USER;
-- =============================================================================

BEGIN;

ALTER TABLE public.bodyshop_repair_cards
  ADD COLUMN IF NOT EXISTS closed_by_migration_at timestamptz;

COMMENT ON COLUMN public.bodyshop_repair_cards.closed_by_migration_at IS
  'Set when a stale active card (old stage 17/18, received before 1 Nov 2026) was closed as Delivered by migration 20261217110000.';

CREATE TEMP TABLE _stale ON COMMIT DROP AS
SELECT b.id, b.step
FROM public.bodyshop_repair_cards b
WHERE b.overall_status = 'active'
  AND coalesce(b.operational_stage, b.current_stage) >= 17
  AND coalesce(b.received_at, b.created_at) < timestamptz '2026-11-01 00:00:00+05:30'
  AND b.delivered_at IS NULL;

-- App triggers paused: no updated_at bump, no customer push / WhatsApp, no stage recompute.
ALTER TABLE public.bodyshop_repair_cards DISABLE TRIGGER USER;
UPDATE public.bodyshop_repair_cards b
   SET overall_status = 'delivered',
       closed_by_migration_at = now()
  FROM _stale s
 WHERE b.id = s.id;
ALTER TABLE public.bodyshop_repair_cards ENABLE TRIGGER USER;

INSERT INTO public.bodyshop_step_moves (repair_card_id, from_step, to_step, direction, reason, source)
SELECT s.id, s.step, coalesce(s.step, 9), 'forward',
       'Closed as Delivered during migration: stale card (received before 1 Nov 2026, no delivery recorded)',
       'migration'
FROM _stale s;

-- Same note on the old stage history, so old reports show why the card left the list.
INSERT INTO public.bodyshop_repair_card_stage_history (repair_card_id, from_stage, to_stage, source, reason, actor)
SELECT b.id, coalesce(b.operational_stage, b.current_stage), coalesce(b.operational_stage, b.current_stage),
       'migration_close_stale',
       'Closed as Delivered during migration (received before 1 Nov 2026, no delivery recorded)',
       NULL
FROM public.bodyshop_repair_cards b JOIN _stale s ON s.id = b.id;

COMMIT;
