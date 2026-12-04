-- Bodyshop 360° dashboard: capture the data the dashboard needs that was not stored before.
-- 1) New repair-card fields (promised date, approval, damage size, hold code, defect type, invoice split)
-- 2) Hold event log (auto-filled by trigger) so hold duration can be measured
-- 3) Parts requests per vehicle (ordered / ETA / received)
-- 4) Daily attendance for bodyshop floor staff
-- 5) Settings: monthly billing target, bay capacity per floor, stage TAT targets
-- All additive; no existing column or row is changed.

-- ---------------------------------------------------------------------------
-- 1) Repair card fields
-- ---------------------------------------------------------------------------
ALTER TABLE public.bodyshop_repair_cards
  ADD COLUMN IF NOT EXISTS promised_delivery_at       timestamptz,
  ADD COLUMN IF NOT EXISTS claim_intimated_at         timestamptz,
  ADD COLUMN IF NOT EXISTS insurance_approved_amount  numeric(14,2),
  ADD COLUMN IF NOT EXISTS insurance_approved_at      timestamptz,
  ADD COLUMN IF NOT EXISTS damage_severity            text,
  ADD COLUMN IF NOT EXISTS panel_count                integer,
  ADD COLUMN IF NOT EXISTS standard_hours             numeric(8,2),
  ADD COLUMN IF NOT EXISTS hold_reason_code           text,
  ADD COLUMN IF NOT EXISTS hold_started_at            timestamptz,
  ADD COLUMN IF NOT EXISTS qc_defect_type             text,
  ADD COLUMN IF NOT EXISTS short_settlement_reason    text,
  ADD COLUMN IF NOT EXISTS paint_material_amount      numeric(14,2),
  ADD COLUMN IF NOT EXISTS consumables_amount         numeric(14,2);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bodyshop_repair_cards_damage_severity_chk') THEN
    ALTER TABLE public.bodyshop_repair_cards
      ADD CONSTRAINT bodyshop_repair_cards_damage_severity_chk
      CHECK (damage_severity IS NULL OR damage_severity IN ('minor','medium','major','total_loss'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bodyshop_repair_cards_hold_reason_code_chk') THEN
    ALTER TABLE public.bodyshop_repair_cards
      ADD CONSTRAINT bodyshop_repair_cards_hold_reason_code_chk
      CHECK (hold_reason_code IS NULL OR hold_reason_code IN ('parts','insurance_approval','customer_approval','surveyor','payment','other'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bodyshop_repair_cards_qc_defect_type_chk') THEN
    ALTER TABLE public.bodyshop_repair_cards
      ADD CONSTRAINT bodyshop_repair_cards_qc_defect_type_chk
      CHECK (qc_defect_type IS NULL OR qc_defect_type IN ('colour_mismatch','dust','orange_peel','runs_sags','denting_finish','fitting_gap','other'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bodyshop_repair_cards_panel_count_chk') THEN
    ALTER TABLE public.bodyshop_repair_cards
      ADD CONSTRAINT bodyshop_repair_cards_panel_count_chk CHECK (panel_count IS NULL OR panel_count BETWEEN 0 AND 60);
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 2) Hold events (one row per hold; ended_at set when hold is cleared/changed)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.bodyshop_hold_events (
  id             bigserial PRIMARY KEY,
  repair_card_id integer NOT NULL REFERENCES public.bodyshop_repair_cards(id) ON DELETE CASCADE,
  reason_code    text NOT NULL,
  started_at     timestamptz NOT NULL DEFAULT now(),
  ended_at       timestamptz,
  actor          uuid DEFAULT auth.uid(),
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_bodyshop_hold_events_card ON public.bodyshop_hold_events (repair_card_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_bodyshop_hold_events_open ON public.bodyshop_hold_events (repair_card_id) WHERE ended_at IS NULL;

CREATE OR REPLACE FUNCTION public.trg_bodyshop_hold_events()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.hold_reason_code IS NOT DISTINCT FROM OLD.hold_reason_code THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.hold_reason_code IS NOT NULL THEN
    UPDATE public.bodyshop_hold_events SET ended_at = now()
     WHERE repair_card_id = NEW.id AND ended_at IS NULL;
  END IF;
  IF NEW.hold_reason_code IS NOT NULL THEN
    INSERT INTO public.bodyshop_hold_events (repair_card_id, reason_code, started_at)
    VALUES (NEW.id, NEW.hold_reason_code, COALESCE(NEW.hold_started_at, now()));
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS bodyshop_hold_events_trg ON public.bodyshop_repair_cards;
CREATE TRIGGER bodyshop_hold_events_trg
  AFTER INSERT OR UPDATE OF hold_reason_code ON public.bodyshop_repair_cards
  FOR EACH ROW EXECUTE FUNCTION public.trg_bodyshop_hold_events();

-- ---------------------------------------------------------------------------
-- 3) Parts requests per vehicle
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.bodyshop_parts_requests (
  id               bigserial PRIMARY KEY,
  repair_card_id   integer NOT NULL REFERENCES public.bodyshop_repair_cards(id) ON DELETE CASCADE,
  part_number      text,
  part_description text NOT NULL,
  quantity         numeric(10,2) NOT NULL DEFAULT 1 CHECK (quantity > 0),
  source           text NOT NULL DEFAULT 'order' CHECK (source IN ('stock','order')),
  ordered_at       timestamptz NOT NULL DEFAULT now(),
  eta_date         date,
  received_at      timestamptz,
  status           text NOT NULL DEFAULT 'ordered' CHECK (status IN ('ordered','received','cancelled')),
  remarks          text,
  created_by       uuid DEFAULT auth.uid(),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_bodyshop_parts_requests_card ON public.bodyshop_parts_requests (repair_card_id);
CREATE INDEX IF NOT EXISTS idx_bodyshop_parts_requests_open ON public.bodyshop_parts_requests (status) WHERE status = 'ordered';

-- ---------------------------------------------------------------------------
-- 4) Daily attendance
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.bodyshop_daily_attendance (
  id              bigserial PRIMARY KEY,
  attendance_date date NOT NULL,
  branch          text NOT NULL DEFAULT 'Sitapura',
  employee_code   text NOT NULL,
  employee_name   text,
  floor_role      text,
  status          text NOT NULL CHECK (status IN ('present','absent','half_day','leave')),
  marked_by       uuid DEFAULT auth.uid(),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (attendance_date, employee_code)
);
CREATE INDEX IF NOT EXISTS idx_bodyshop_daily_attendance_date ON public.bodyshop_daily_attendance (attendance_date);

-- ---------------------------------------------------------------------------
-- 5) Settings
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.bodyshop_billing_targets (
  id            bigserial PRIMARY KEY,
  branch        text NOT NULL,
  target_month  date NOT NULL CHECK (target_month = date_trunc('month', target_month)::date),
  target_amount numeric(14,2) NOT NULL CHECK (target_amount >= 0),
  updated_by    uuid DEFAULT auth.uid(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (branch, target_month)
);

CREATE TABLE IF NOT EXISTS public.bodyshop_floor_capacity (
  id         bigserial PRIMARY KEY,
  branch     text NOT NULL,
  floor      text NOT NULL,
  bays       integer NOT NULL CHECK (bays >= 0),
  updated_by uuid DEFAULT auth.uid(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (branch, floor)
);

CREATE TABLE IF NOT EXISTS public.bodyshop_stage_tat_targets (
  stage_key    text PRIMARY KEY,
  label        text NOT NULL,
  target_hours numeric(8,2) NOT NULL CHECK (target_hours > 0),
  sort_order   integer NOT NULL DEFAULT 0,
  updated_by   uuid DEFAULT auth.uid(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.bodyshop_stage_tat_targets (stage_key, label, target_hours, sort_order) VALUES
  ('estimate',     'Estimate',            2,  1),
  ('intimation',   'Intimation',          2,  2),
  ('survey',       'Survey',              24, 3),
  ('approval',     'Insurance approval',  48, 4),
  ('floor',        'Floor work',          96, 5),
  ('qc_ri',        'QC + RI',             4,  6),
  ('billing',      'Billing',             4,  7),
  ('do_delivery',  'Billing → Delivery',  48, 8),
  ('gate_to_gate', 'Gate-in to gate-out', 168, 9)
ON CONFLICT (stage_key) DO NOTHING;

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.bodyshop_dashboard_can_view()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.is_admin()
      OR public.has_module_view('bodyshop_repair') OR public.has_module_modify('bodyshop_repair')
      OR public.has_module_view('bodyshop_floor')  OR public.has_module_modify('bodyshop_floor')
      OR public.has_module_view('bodyshop_tracker')
      OR public.has_module_view('service_advisor') OR public.has_module_modify('service_advisor')
$$;

CREATE OR REPLACE FUNCTION public.bodyshop_dashboard_can_edit_ops()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.is_admin()
      OR public.bodyshop_floor_full_editor()
      OR public.has_module_modify('bodyshop_repair')
      OR public.has_module_modify('bodyshop_floor')
      OR public.has_module_modify('service_advisor')
$$;

REVOKE ALL ON FUNCTION public.bodyshop_dashboard_can_view() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.bodyshop_dashboard_can_edit_ops() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bodyshop_dashboard_can_view() TO authenticated;
GRANT EXECUTE ON FUNCTION public.bodyshop_dashboard_can_edit_ops() TO authenticated;
REVOKE ALL ON FUNCTION public.trg_bodyshop_hold_events() FROM PUBLIC, anon, authenticated;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['bodyshop_hold_events','bodyshop_parts_requests','bodyshop_daily_attendance',
                           'bodyshop_billing_targets','bodyshop_floor_capacity','bodyshop_stage_tat_targets']
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_select', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (public.bodyshop_dashboard_can_view())', t || '_select', t);
  END LOOP;
END $$;

GRANT SELECT ON public.bodyshop_hold_events TO authenticated;

-- Ops tables: floor / SA / repair editors can write
GRANT SELECT, INSERT, UPDATE, DELETE ON public.bodyshop_parts_requests, public.bodyshop_daily_attendance TO authenticated;
GRANT USAGE ON SEQUENCE public.bodyshop_parts_requests_id_seq, public.bodyshop_daily_attendance_id_seq TO authenticated;

DROP POLICY IF EXISTS bodyshop_parts_requests_write ON public.bodyshop_parts_requests;
CREATE POLICY bodyshop_parts_requests_write ON public.bodyshop_parts_requests
  FOR ALL TO authenticated
  USING (public.bodyshop_dashboard_can_edit_ops()) WITH CHECK (public.bodyshop_dashboard_can_edit_ops());

DROP POLICY IF EXISTS bodyshop_daily_attendance_write ON public.bodyshop_daily_attendance;
CREATE POLICY bodyshop_daily_attendance_write ON public.bodyshop_daily_attendance
  FOR ALL TO authenticated
  USING (public.bodyshop_dashboard_can_edit_ops()) WITH CHECK (public.bodyshop_dashboard_can_edit_ops());

-- Settings tables: admin only
GRANT SELECT, INSERT, UPDATE, DELETE ON public.bodyshop_billing_targets, public.bodyshop_floor_capacity, public.bodyshop_stage_tat_targets TO authenticated;
GRANT USAGE ON SEQUENCE public.bodyshop_billing_targets_id_seq, public.bodyshop_floor_capacity_id_seq TO authenticated;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['bodyshop_billing_targets','bodyshop_floor_capacity','bodyshop_stage_tat_targets']
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_admin_write', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR ALL TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin())', t || '_admin_write', t);
  END LOOP;
END $$;
