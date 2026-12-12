-- =============================================================================
-- Bodyshop Repair Tracker redesign — Phase 1: 9 steps, gates, working-hours clock,
-- holds, move-back, promised-delivery log, settings (DBL-0204).
--
-- NOT APPLIED. For owner review; apply by hand after reading.
-- Pre-apply dry run (plain SELECT, safe on production today):
--   supabase/reports/bodyshop_steps_v1_dryrun.sql
-- Local test (plain Postgres, stub schema):
--   supabase/tests/bodyshop_steps/README.md
--
-- What this does
--   * Adds to bodyshop_repair_cards: step (1–9), payment_type, customer_group,
--     step_started_at / step_due_at / step_status, hold_note,
--     customer_told_share_amount / _at / _by.
--   * Splits the old mixed customer_type (individual/firm/cash/foc) into
--     payment_type (insurance/cash/foc) + customer_group (individual/firm).
--     customer_type is KEPT and kept in sync both ways, so all old code and
--     reports keep working unchanged.
--   * Old stage (1–18) keeps being written and kept on history. `step` is derived
--     from it (bodyshop_step_for_stage). Old stage 7 (Estimation Approval) maps
--     to step 2; those cards are listed in bodyshop_step_data_problems().
--   * Settings: bodyshop_step_settings (per step) + bodyshop_step_config (one row:
--     working hours, due-soon %, switches). Every change logged in
--     bodyshop_step_settings_log.
--   * Gate: bodyshop_step_missing(card, step) lists what is still missing to leave
--     a step. bodyshop_move_step() moves forward only when nothing is missing, or
--     back one step (advisor, reason required).
--   * Rollout switch bodyshop_step_config.gates_enforced (default FALSE):
--       FALSE → step simply follows the old stage (old screen keeps working).
--       TRUE  → automation may only move a car forward through complete gates,
--               and never moves it back (switch on when the new screen goes live).
--   * Clock: working minutes only (default 09:00–19:00 IST, all 7 days), minus
--     hold time (bodyshop_hold_events, already filled by the existing trigger).
--   * Alerts are queued in bodyshop_alert_log (status 'pending'); the sender
--     (app push + WhatsApp, repeat every 4 h) comes in phase 7.
--
-- Not touched: Accounts module, bodyshop_settlements, existing stage triggers.
-- =============================================================================

BEGIN;

-- ── 1. Card columns ──────────────────────────────────────────────────────────
ALTER TABLE public.bodyshop_repair_cards
  ADD COLUMN IF NOT EXISTS step smallint,
  ADD COLUMN IF NOT EXISTS payment_type text,
  ADD COLUMN IF NOT EXISTS customer_group text,
  ADD COLUMN IF NOT EXISTS step_started_at timestamptz,
  ADD COLUMN IF NOT EXISTS step_due_at timestamptz,
  ADD COLUMN IF NOT EXISTS step_status text,
  ADD COLUMN IF NOT EXISTS hold_note text,
  ADD COLUMN IF NOT EXISTS customer_told_share_amount numeric(12,2),
  ADD COLUMN IF NOT EXISTS customer_told_share_at timestamptz,
  ADD COLUMN IF NOT EXISTS customer_told_share_by uuid;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bodyshop_repair_cards_step_chk') THEN
    ALTER TABLE public.bodyshop_repair_cards
      ADD CONSTRAINT bodyshop_repair_cards_step_chk CHECK (step IS NULL OR step BETWEEN 1 AND 9),
      ADD CONSTRAINT bodyshop_repair_cards_payment_type_chk CHECK (payment_type IS NULL OR payment_type IN ('insurance','cash','foc')),
      ADD CONSTRAINT bodyshop_repair_cards_customer_group_chk CHECK (customer_group IS NULL OR customer_group IN ('individual','firm')),
      ADD CONSTRAINT bodyshop_repair_cards_step_status_chk CHECK (step_status IS NULL OR step_status IN ('on_time','due_soon','overdue'));
  END IF;
END $$;

COMMENT ON COLUMN public.bodyshop_repair_cards.step IS 'Repair Tracker step 1–9 (derived from old stage; see bodyshop_step_for_stage).';
COMMENT ON COLUMN public.bodyshop_repair_cards.payment_type IS 'insurance / cash / foc. Kept in sync with legacy customer_type.';
COMMENT ON COLUMN public.bodyshop_repair_cards.customer_group IS 'individual / firm. Separate from payment_type.';
COMMENT ON COLUMN public.bodyshop_repair_cards.step_status IS 'on_time / due_soon / overdue, refreshed by bodyshop_refresh_step_status().';

CREATE INDEX IF NOT EXISTS bodyshop_repair_cards_active_step_idx
  ON public.bodyshop_repair_cards (step) WHERE overall_status = 'active';

-- ── 2. Settings ──────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.bodyshop_step_config (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  timezone text NOT NULL DEFAULT 'Asia/Kolkata',
  open_minute integer NOT NULL DEFAULT 540  CHECK (open_minute BETWEEN 0 AND 1439),   -- 09:00
  close_minute integer NOT NULL DEFAULT 1140 CHECK (close_minute BETWEEN 1 AND 1440), -- 19:00
  work_days smallint[] NOT NULL DEFAULT '{1,2,3,4,5,6,7}',                           -- ISO 1=Mon … 7=Sun
  working_hours_only boolean NOT NULL DEFAULT true,
  due_soon_pct integer NOT NULL DEFAULT 75 CHECK (due_soon_pct BETWEEN 1 AND 99),
  pause_on_hold boolean NOT NULL DEFAULT true,
  gates_enforced boolean NOT NULL DEFAULT false,
  owner_check boolean NOT NULL DEFAULT true,
  advisor_move_back boolean NOT NULL DEFAULT true,
  promised_change_needs_reason boolean NOT NULL DEFAULT true,
  alerts_app boolean NOT NULL DEFAULT true,
  alerts_whatsapp boolean NOT NULL DEFAULT true,
  alert_repeat_minutes integer NOT NULL DEFAULT 240 CHECK (alert_repeat_minutes >= 30),
  alert_recipients text NOT NULL DEFAULT 'bodyshop_team',
  min_receive_photos integer NOT NULL DEFAULT 8 CHECK (min_receive_photos >= 0),
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (close_minute > open_minute)
);
INSERT INTO public.bodyshop_step_config (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- Phase 5: Settings that phase 7's automation will read. Off-by-default is not needed:
-- nothing sends anything until the phase 7 sender exists.
ALTER TABLE public.bodyshop_step_config
  ADD COLUMN IF NOT EXISTS customer_messages jsonb NOT NULL DEFAULT
    '{"received":true,"estimate":true,"approved":true,"work_started":true,"promised_changed":true,"ready":true}'::jsonb,
  ADD COLUMN IF NOT EXISTS do_email jsonb NOT NULL DEFAULT
    '{"mailbox":null,"attach_by_claim":true,"read_amount":true,"unmatched_to_problems":true}'::jsonb,
  ADD COLUMN IF NOT EXISTS morning_summary jsonb NOT NULL DEFAULT
    '{"enabled":true,"send_at":"09:00","send_to":"bodyshop_team"}'::jsonb;

CREATE TABLE IF NOT EXISTS public.bodyshop_step_settings (
  step smallint PRIMARY KEY CHECK (step BETWEEN 1 AND 9),
  label text NOT NULL,
  owner_label text NOT NULL,
  owner_roles text[] NOT NULL DEFAULT '{}',
  limit_minutes integer NOT NULL CHECK (limit_minutes > 0),      -- working minutes
  applies_to text[] NOT NULL DEFAULT '{insurance,cash,foc}',
  waiting_on_insurer boolean NOT NULL DEFAULT false,
  required_items jsonb NOT NULL DEFAULT '[]'::jsonb,              -- [{key,label,hint,applies_to?,off?}]
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (jsonb_typeof(required_items) = 'array'),
  CHECK (applies_to <@ ARRAY['insurance','cash','foc']::text[])
);

COMMENT ON COLUMN public.bodyshop_step_settings.limit_minutes IS
  'Time limit in WORKING minutes. One working day = close_minute - open_minute (600 by default). "3 days" = 1800.';

-- Owner roles are employee_master roles, normalised to UPPER_SNAKE.
-- Insurance coordinator → SURVEY/SURVEYOR; Accounts (EDP) → EDP/SSA; Manager → BODYSHOP_MANAGER (+ admin, always allowed).
INSERT INTO public.bodyshop_step_settings (step, label, owner_label, owner_roles, limit_minutes, applies_to, waiting_on_insurer, required_items) VALUES
(1, 'Receive the car', 'Advisor', '{SA,SERVICE_ADVISOR,SSA,SENIOR_SERVICE_ADVISOR}', 120, '{insurance,cash,foc}', false, $j$[
  {"key":"receive_photos","label":"Car photos","hint":"At least 8: front, back, left, right, odometer, damage ×2, chassis no."},
  {"key":"before_photos","label":"Before-photo of each damaged panel","hint":"One photo per panel that will be repaired"},
  {"key":"claim_form","label":"Claim form (scan)","hint":"Signed by the customer","applies_to":["insurance"]},
  {"key":"job_card_no","label":"Job card no.","hint":"Like JC-MBTPLT-JP1-2627-001234"},
  {"key":"customer_group","label":"Customer group","hint":"Individual or Firm"},
  {"key":"payment_type","label":"Payment type","hint":"Insurance, Cash or FOC"},
  {"key":"promised_delivery","label":"Promised delivery date","hint":"Tell the customer when the car will be ready"}
]$j$::jsonb),
(2, 'Make the estimate', 'Advisor', '{SA,SERVICE_ADVISOR,SSA,SENIOR_SERVICE_ADVISOR}', 240, '{insurance,cash,foc}', false, $j$[
  {"key":"estimate","label":"Estimate uploaded to CRM","hint":"Estimate amount saved on the card"},
  {"key":"customer_estimate_approval","label":"Customer approved the estimate","hint":"WhatsApp, in writing, or in the customer app","applies_to":["cash"]}
]$j$::jsonb),
(3, 'Tell the insurance company', 'Insurance coordinator', '{SURVEY,SURVEYOR}', 240, '{insurance}', true, $j$[
  {"key":"claim_intimation_no","label":"Claim intimation no.","hint":"Typed from the TMI portal"}
]$j$::jsonb),
(4, 'Survey & approval', 'Insurance coordinator', '{SURVEY,SURVEYOR}', 1200, '{insurance}', true, $j$[
  {"key":"doc_rc","label":"RC","hint":"Can be collected from step 1; needed here"},
  {"key":"doc_dl","label":"Driving licence","hint":"Can be collected from step 1; needed here"},
  {"key":"doc_policy","label":"Policy copy","hint":"Can be collected from step 1; needed here"},
  {"key":"survey_date","label":"Survey date","hint":""},
  {"key":"surveyor","label":"Surveyor name & phone","hint":""},
  {"key":"approval_copy","label":"Approval copy uploaded","hint":"Scan, photo or email PDF"},
  {"key":"approved_amount","label":"Approved amount","hint":"Read from the approval copy"},
  {"key":"approved_parts","label":"Approved parts list confirmed","hint":"Check the lines read from the approval copy"},
  {"key":"customer_told_share","label":"Customer told their share","hint":"Tell the customer what they will pay before the repair"}
]$j$::jsonb),
(5, 'Repair on the floor', 'Floor supervisor', '{FLOOR_INCHARGE}', 1800, '{insurance,cash,foc}', false, $j$[
  {"key":"floor_team","label":"Floor and team assigned","hint":"Floor 2 or Floor 3, and the team"},
  {"key":"floor_roles_done","label":"Every floor role Done or Not needed","hint":""},
  {"key":"after_photos","label":"After-photo of each repaired panel","hint":""},
  {"key":"parts_received","label":"All parts received","hint":""},
  {"key":"extra_approvals_closed","label":"Extra approvals closed","hint":"Extra damage approved or rejected"},
  {"key":"qc_passed","label":"Quality check passed","hint":""}
]$j$::jsonb),
(6, 'Make the invoice', 'Accounts (EDP)', '{EDP,SSA,SENIOR_SERVICE_ADVISOR}', 240, '{insurance,cash,foc}', false, $j$[
  {"key":"invoice","label":"Invoice no., date and amount","hint":"For the actual work done"},
  {"key":"invoice_copy","label":"Invoice copy uploaded","hint":"PDF or photo of the DMS invoice; it goes to the surveyor","applies_to":["insurance"]},
  {"key":"paint_consumables","label":"Paint & material and consumables","hint":""},
  {"key":"matches_dms","label":"Matches DMS invoice","hint":"Read automatically from DMS"}
]$j$::jsonb),
(7, 'Re-inspection', 'Insurance coordinator', '{SURVEY,SURVEYOR}', 600, '{insurance}', true, $j$[
  {"key":"reinspection_email","label":"Re-inspection email sent to surveyor","hint":"Car ready; invoice and photos attached"},
  {"key":"reinspection","label":"Re-inspection date and surveyor","hint":"The surveyor never rejects; this only moves forward"}
]$j$::jsonb),
(8, 'Delivery order (DO)', 'Accounts', '{EDP,SSA,SENIOR_SERVICE_ADVISOR}', 1800, '{insurance}', true, $j$[
  {"key":"do_copy","label":"DO copy","hint":"Picked up from the accounts mailbox"},
  {"key":"do_amount","label":"DO amount","hint":"Read from the DO copy"},
  {"key":"short_payment_reasons","label":"Short-payment reasons","hint":"Needed when DO is less than the invoice; must add up to invoice − DO"}
]$j$::jsonb),
(9, 'Collect payment & deliver', 'Accounts + Advisor', '{EDP,SSA,SENIOR_SERVICE_ADVISOR,SA,SERVICE_ADVISOR}', 600, '{insurance,cash,foc}', false, $j$[
  {"key":"customer_payment","label":"Customer share collected or refund given","hint":"","applies_to":["insurance","cash"]},
  {"key":"gate_pass","label":"Gate pass","hint":""},
  {"key":"delivery_photo","label":"Delivery photo","hint":""},
  {"key":"car_ready_wa","label":"\"Car ready\" WhatsApp sent","hint":""}
]$j$::jsonb)
ON CONFLICT (step) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.bodyshop_step_settings_log (
  id bigserial PRIMARY KEY,
  table_name text NOT NULL,
  row_key text NOT NULL,
  old_value jsonb,
  new_value jsonb,
  changed_by uuid,
  changed_at timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION public.trg_bodyshop_step_settings_log()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  INSERT INTO public.bodyshop_step_settings_log (table_name, row_key, old_value, new_value, changed_by)
  VALUES (
    TG_TABLE_NAME,
    coalesce(to_jsonb(NEW)->>'step', '1'),
    to_jsonb(OLD) - 'updated_at' - 'updated_by',
    to_jsonb(NEW) - 'updated_at' - 'updated_by',
    auth.uid()
  );
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS bodyshop_step_settings_log_trg ON public.bodyshop_step_settings;
CREATE TRIGGER bodyshop_step_settings_log_trg AFTER UPDATE ON public.bodyshop_step_settings
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION public.trg_bodyshop_step_settings_log();
DROP TRIGGER IF EXISTS bodyshop_step_config_log_trg ON public.bodyshop_step_config;
CREATE TRIGGER bodyshop_step_config_log_trg AFTER UPDATE ON public.bodyshop_step_config
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION public.trg_bodyshop_step_settings_log();

-- ── 3. Per-card tables ───────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.bodyshop_step_checklist_items (
  id bigserial PRIMARY KEY,
  repair_card_id integer NOT NULL REFERENCES public.bodyshop_repair_cards(id) ON DELETE CASCADE,
  step smallint NOT NULL CHECK (step BETWEEN 1 AND 9),
  item_key text NOT NULL,
  done boolean NOT NULL DEFAULT false,
  value text,
  file_url text,
  done_by uuid,
  done_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (repair_card_id, step, item_key)
);

CREATE TABLE IF NOT EXISTS public.bodyshop_step_moves (
  id bigserial PRIMARY KEY,
  repair_card_id integer NOT NULL REFERENCES public.bodyshop_repair_cards(id) ON DELETE CASCADE,
  from_step smallint,
  to_step smallint NOT NULL,
  direction text NOT NULL CHECK (direction IN ('forward','back','initial')),
  reason text,
  source text NOT NULL DEFAULT 'system' CHECK (source IN ('app','web','automation','system','migration')),
  actor uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bodyshop_step_moves_card_idx ON public.bodyshop_step_moves (repair_card_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.bodyshop_promised_delivery_changes (
  id bigserial PRIMARY KEY,
  repair_card_id integer NOT NULL REFERENCES public.bodyshop_repair_cards(id) ON DELETE CASCADE,
  old_at timestamptz,
  new_at timestamptz NOT NULL,
  reason text,
  changed_by uuid,
  changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bodyshop_promised_delivery_changes_card_idx ON public.bodyshop_promised_delivery_changes (repair_card_id, changed_at DESC);

-- Queue + log of team alerts and customer messages. Phase 7 sender picks up 'pending'.
CREATE TABLE IF NOT EXISTS public.bodyshop_alert_log (
  id bigserial PRIMARY KEY,
  repair_card_id integer REFERENCES public.bodyshop_repair_cards(id) ON DELETE CASCADE,
  step smallint,
  alert_type text NOT NULL,          -- overdue | moved_back | on_hold | hold_cleared | extra_damage | data_problem | promised_changed | morning_summary
  recipients text NOT NULL DEFAULT 'bodyshop_team',
  channel text NOT NULL DEFAULT 'app+whatsapp',
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','failed','skipped')),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz
);
CREATE INDEX IF NOT EXISTS bodyshop_alert_log_pending_idx ON public.bodyshop_alert_log (created_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS bodyshop_alert_log_card_idx ON public.bodyshop_alert_log (repair_card_id, created_at DESC);

-- Why the insurer paid less (invoice − DO), one row per reason. Saving a new set marks the old
-- rows replaced (kept for audit), never deletes them.
CREATE TABLE IF NOT EXISTS public.bodyshop_short_payment_reasons (
  id bigserial PRIMARY KEY,
  repair_card_id integer NOT NULL REFERENCES public.bodyshop_repair_cards(id) ON DELETE CASCADE,
  reason_code text NOT NULL CHECK (reason_code IN ('depreciation','excess','part_rejected','labour_reduced',
                                                   'paint_reduced','not_covered','salvage','other')),
  amount numeric(12,2) NOT NULL CHECK (amount > 0),
  note text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  replaced_at timestamptz,
  replaced_by uuid
);
CREATE INDEX IF NOT EXISTS bodyshop_short_payment_reasons_card_idx
  ON public.bodyshop_short_payment_reasons (repair_card_id) WHERE replaced_at IS NULL;

-- ── 4. RLS: read like the card; write only through the RPCs below ────────────
ALTER TABLE public.bodyshop_step_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bodyshop_step_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bodyshop_step_settings_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bodyshop_step_checklist_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bodyshop_step_moves ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bodyshop_promised_delivery_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bodyshop_alert_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bodyshop_short_payment_reasons ENABLE ROW LEVEL SECURITY;

-- Who may act on a step: bodyshop_repair modify, or for the money steps (6 invoice, 8 DO,
-- 9 payment) anyone the existing billing rules let capture billing (Accounts / EDP with view).
CREATE OR REPLACE FUNCTION public.bodyshop_step_can_act(p_card_id integer, p_step integer)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT public.has_module_modify('bodyshop_repair')
      OR (p_step IN (6, 8, 9) AND public.bodyshop_settlement_can_capture_billing(p_card_id)) $$;

DROP POLICY IF EXISTS bodyshop_step_config_select ON public.bodyshop_step_config;
CREATE POLICY bodyshop_step_config_select ON public.bodyshop_step_config FOR SELECT TO authenticated
  USING (public.has_module_view('bodyshop_repair'));
DROP POLICY IF EXISTS bodyshop_step_settings_select ON public.bodyshop_step_settings;
CREATE POLICY bodyshop_step_settings_select ON public.bodyshop_step_settings FOR SELECT TO authenticated
  USING (public.has_module_view('bodyshop_repair'));
DROP POLICY IF EXISTS bodyshop_step_settings_log_select ON public.bodyshop_step_settings_log;
CREATE POLICY bodyshop_step_settings_log_select ON public.bodyshop_step_settings_log FOR SELECT TO authenticated
  USING (public.has_module_view('bodyshop_repair'));

DROP POLICY IF EXISTS bodyshop_step_checklist_items_select ON public.bodyshop_step_checklist_items;
CREATE POLICY bodyshop_step_checklist_items_select ON public.bodyshop_step_checklist_items FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.bodyshop_repair_cards c WHERE c.id = repair_card_id));
DROP POLICY IF EXISTS bodyshop_step_moves_select ON public.bodyshop_step_moves;
CREATE POLICY bodyshop_step_moves_select ON public.bodyshop_step_moves FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.bodyshop_repair_cards c WHERE c.id = repair_card_id));
DROP POLICY IF EXISTS bodyshop_promised_delivery_changes_select ON public.bodyshop_promised_delivery_changes;
CREATE POLICY bodyshop_promised_delivery_changes_select ON public.bodyshop_promised_delivery_changes FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.bodyshop_repair_cards c WHERE c.id = repair_card_id));
DROP POLICY IF EXISTS bodyshop_short_payment_reasons_select ON public.bodyshop_short_payment_reasons;
CREATE POLICY bodyshop_short_payment_reasons_select ON public.bodyshop_short_payment_reasons FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.bodyshop_repair_cards c WHERE c.id = repair_card_id));
DROP POLICY IF EXISTS bodyshop_alert_log_select ON public.bodyshop_alert_log;
CREATE POLICY bodyshop_alert_log_select ON public.bodyshop_alert_log FOR SELECT TO authenticated
  USING (repair_card_id IS NULL AND public.has_module_view('bodyshop_repair')
         OR EXISTS (SELECT 1 FROM public.bodyshop_repair_cards c WHERE c.id = repair_card_id));

-- Writes: the card RPCs below run as the signed-in user (SECURITY INVOKER) so the card's own
-- RLS (dealer scope, physical-floor scope) decides which cards they can touch. These policies
-- let them write the side tables for cards they can see, as themselves.
DROP POLICY IF EXISTS bodyshop_step_checklist_items_write ON public.bodyshop_step_checklist_items;
CREATE POLICY bodyshop_step_checklist_items_write ON public.bodyshop_step_checklist_items FOR ALL TO authenticated
  USING (public.bodyshop_step_can_act(repair_card_id, step) AND EXISTS (SELECT 1 FROM public.bodyshop_repair_cards c WHERE c.id = repair_card_id))
  WITH CHECK (public.bodyshop_step_can_act(repair_card_id, step) AND EXISTS (SELECT 1 FROM public.bodyshop_repair_cards c WHERE c.id = repair_card_id));
DROP POLICY IF EXISTS bodyshop_promised_delivery_changes_insert ON public.bodyshop_promised_delivery_changes;
CREATE POLICY bodyshop_promised_delivery_changes_insert ON public.bodyshop_promised_delivery_changes FOR INSERT TO authenticated
  WITH CHECK (public.has_module_modify('bodyshop_repair') AND changed_by = auth.uid()
              AND EXISTS (SELECT 1 FROM public.bodyshop_repair_cards c WHERE c.id = repair_card_id));
DROP POLICY IF EXISTS bodyshop_alert_log_insert ON public.bodyshop_alert_log;
CREATE POLICY bodyshop_alert_log_insert ON public.bodyshop_alert_log FOR INSERT TO authenticated
  WITH CHECK (public.has_module_modify('bodyshop_repair') AND created_by = auth.uid() AND status = 'pending'
              -- customer messages (except a promised-date change), overdue alerts and the morning summary
              -- are queued only by the database (phase 7), never typed in by a user
              AND alert_type NOT LIKE 'customer\_%' AND alert_type NOT IN ('overdue', 'morning_summary')
              AND EXISTS (SELECT 1 FROM public.bodyshop_repair_cards c WHERE c.id = repair_card_id));

GRANT SELECT ON public.bodyshop_step_config, public.bodyshop_step_settings, public.bodyshop_step_settings_log,
  public.bodyshop_step_checklist_items, public.bodyshop_step_moves, public.bodyshop_promised_delivery_changes,
  public.bodyshop_alert_log, public.bodyshop_short_payment_reasons TO authenticated;
GRANT INSERT, UPDATE ON public.bodyshop_step_checklist_items TO authenticated;
GRANT INSERT ON public.bodyshop_promised_delivery_changes, public.bodyshop_alert_log TO authenticated;
GRANT USAGE ON SEQUENCE public.bodyshop_step_checklist_items_id_seq, public.bodyshop_promised_delivery_changes_id_seq,
  public.bodyshop_alert_log_id_seq TO authenticated;

-- ── 5. Step helpers ──────────────────────────────────────────────────────────

-- Old stage (1–18) → new step (1–9). Non-insurance cars skip steps 3, 4, 7, 8.
-- The new order makes the invoice (step 6) before re-inspection (step 7), so a car at old
-- stage 14 (re-inspection) or 15 (invoice) has no invoice yet: both map to step 6.
CREATE OR REPLACE FUNCTION public.bodyshop_step_for_stage(p_stage integer, p_payment_type text DEFAULT NULL)
RETURNS smallint LANGUAGE sql IMMUTABLE AS $$
  SELECT (CASE
    WHEN coalesce(p_payment_type, 'insurance') IN ('cash','foc') THEN
      CASE
        WHEN p_stage IS NULL OR p_stage <= 5 THEN 1
        WHEN p_stage <= 7 THEN 2
        WHEN p_stage <= 13 THEN 5      -- 8 intimation / 9 survey never apply to cash/FOC
        WHEN p_stage <= 15 THEN 6      -- 14 re-inspection / 15 invoice → invoice
        ELSE 9                         -- 16 DO skipped
      END
    ELSE
      CASE
        WHEN p_stage IS NULL OR p_stage <= 5 THEN 1
        WHEN p_stage <= 7 THEN 2
        WHEN p_stage = 8 THEN 3
        WHEN p_stage = 9 THEN 4
        WHEN p_stage <= 13 THEN 5
        WHEN p_stage IN (14, 15) THEN 6
        WHEN p_stage = 16 THEN 8
        ELSE 9
      END
  END)::smallint
$$;

CREATE OR REPLACE FUNCTION public.bodyshop_step_applies(p_step integer, p_payment_type text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT coalesce(
    (SELECT coalesce(p_payment_type, 'insurance') = ANY (s.applies_to) FROM public.bodyshop_step_settings s WHERE s.step = p_step),
    false)
$$;

-- Next (or previous) step that applies to this payment type; NULL when none.
CREATE OR REPLACE FUNCTION public.bodyshop_step_neighbour(p_step integer, p_payment_type text, p_direction integer)
RETURNS smallint LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE s integer := p_step + sign(p_direction)::integer;
BEGIN
  WHILE s BETWEEN 1 AND 9 LOOP
    IF public.bodyshop_step_applies(s, p_payment_type) THEN RETURN s; END IF;
    s := s + sign(p_direction)::integer;
  END LOOP;
  RETURN NULL;
END $$;

-- Employee-master roles of the current user, normalised to UPPER_SNAKE (a role cell may hold "SA, EDP").
CREATE OR REPLACE FUNCTION public.bodyshop_my_step_roles()
RETURNS text[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT coalesce(array_agg(DISTINCT upper(regexp_replace(btrim(t), '[\s_]+', '_', 'g'))) FILTER (WHERE btrim(t) <> ''), '{}')
  FROM public.get_my_bodyshop_employee_scope() s,
       LATERAL regexp_split_to_table(coalesce(s.role, ''), ',') t
$$;

CREATE OR REPLACE FUNCTION public.bodyshop_is_step_manager()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT public.is_admin() OR 'BODYSHOP_MANAGER' = ANY (public.bodyshop_my_step_roles())
$$;

-- ── 6. Working-hours clock ───────────────────────────────────────────────────

-- Working minutes between two instants (IST calendar from bodyshop_step_config).
CREATE OR REPLACE FUNCTION public.bodyshop_working_minutes(p_from timestamptz, p_to timestamptz)
RETURNS integer LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  c public.bodyshop_step_config;
  d date;
  win_start timestamptz;
  win_end timestamptz;
  total numeric := 0;
BEGIN
  IF p_from IS NULL OR p_to IS NULL OR p_to <= p_from THEN RETURN 0; END IF;
  SELECT * INTO c FROM public.bodyshop_step_config WHERE id = 1;
  IF NOT FOUND OR NOT c.working_hours_only THEN
    RETURN floor(extract(epoch FROM (p_to - p_from)) / 60)::integer;
  END IF;
  FOR d IN SELECT generate_series((p_from AT TIME ZONE c.timezone)::date, (p_to AT TIME ZONE c.timezone)::date, interval '1 day')::date LOOP
    CONTINUE WHEN NOT (extract(isodow FROM d)::smallint = ANY (c.work_days));
    win_start := (d + make_interval(mins => c.open_minute)) AT TIME ZONE c.timezone;
    win_end   := (d + make_interval(mins => c.close_minute)) AT TIME ZONE c.timezone;
    win_start := greatest(win_start, p_from);
    win_end   := least(win_end, p_to);
    IF win_end > win_start THEN
      total := total + extract(epoch FROM (win_end - win_start)) / 60;
    END IF;
  END LOOP;
  RETURN floor(total)::integer;
END $$;

-- The instant when p_minutes working minutes have passed after p_from.
CREATE OR REPLACE FUNCTION public.bodyshop_add_working_minutes(p_from timestamptz, p_minutes integer)
RETURNS timestamptz LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  c public.bodyshop_step_config;
  d date;
  win_start timestamptz;
  win_end timestamptz;
  left_min numeric := greatest(coalesce(p_minutes, 0), 0);
  avail numeric;
  guard integer := 0;
BEGIN
  IF p_from IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO c FROM public.bodyshop_step_config WHERE id = 1;
  IF NOT FOUND OR NOT c.working_hours_only THEN
    RETURN p_from + make_interval(mins => left_min::integer);
  END IF;
  IF coalesce(array_length(c.work_days, 1), 0) = 0 THEN RETURN NULL; END IF;
  d := (p_from AT TIME ZONE c.timezone)::date;
  LOOP
    guard := guard + 1;
    EXIT WHEN guard > 3660;
    IF extract(isodow FROM d)::smallint = ANY (c.work_days) THEN
      win_start := greatest((d + make_interval(mins => c.open_minute)) AT TIME ZONE c.timezone, p_from);
      win_end   := (d + make_interval(mins => c.close_minute)) AT TIME ZONE c.timezone;
      IF win_end > win_start THEN
        avail := extract(epoch FROM (win_end - win_start)) / 60;
        IF left_min <= avail THEN
          RETURN win_start + make_interval(secs => left_min * 60);
        END IF;
        left_min := left_min - avail;
      END IF;
    END IF;
    d := d + 1;
  END LOOP;
  RETURN NULL;
END $$;

-- Working minutes a card spent on hold inside [p_from, p_to].
CREATE OR REPLACE FUNCTION public.bodyshop_card_held_working_minutes(p_card_id integer, p_from timestamptz, p_to timestamptz)
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT coalesce(sum(public.bodyshop_working_minutes(greatest(h.started_at, p_from), least(coalesce(h.ended_at, p_to), p_to))), 0)::integer
  FROM public.bodyshop_hold_events h
  WHERE h.repair_card_id = p_card_id
    AND h.started_at < p_to
    AND coalesce(h.ended_at, p_to) > p_from
$$;

-- Time in the current step: limit, used (minus holds), status, due time.
CREATE OR REPLACE FUNCTION public.bodyshop_step_timing(p_card_id integer, p_now timestamptz DEFAULT now())
RETURNS TABLE (
  step smallint,
  limit_minutes integer,
  used_minutes integer,
  held_minutes integer,
  on_hold boolean,
  status text,
  due_at timestamptz,
  day_minutes integer
) LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path TO 'public' AS $$   -- card RLS applies
DECLARE
  c public.bodyshop_step_config;
  k public.bodyshop_repair_cards;
  v_limit integer;
  v_worked integer;
  v_held integer := 0;
  v_used integer;
BEGIN
  SELECT * INTO c FROM public.bodyshop_step_config WHERE id = 1;
  SELECT * INTO k FROM public.bodyshop_repair_cards WHERE id = p_card_id;
  IF NOT FOUND OR k.step IS NULL THEN RETURN; END IF;
  SELECT s.limit_minutes INTO v_limit FROM public.bodyshop_step_settings s WHERE s.step = k.step;
  v_worked := public.bodyshop_working_minutes(k.step_started_at, p_now);
  IF c.pause_on_hold THEN
    v_held := public.bodyshop_card_held_working_minutes(k.id, k.step_started_at, p_now);
  END IF;
  v_used := greatest(v_worked - v_held, 0);
  step := k.step;
  limit_minutes := v_limit;
  used_minutes := v_used;
  held_minutes := v_held;
  on_hold := k.hold_reason_code IS NOT NULL;
  day_minutes := c.close_minute - c.open_minute;
  IF k.overall_status <> 'active' OR v_limit IS NULL THEN
    status := NULL;
    due_at := NULL;
  ELSE
    status := CASE
      WHEN v_used >= v_limit THEN 'overdue'
      WHEN v_used * 100 >= v_limit * c.due_soon_pct THEN 'due_soon'
      ELSE 'on_time' END;
    due_at := public.bodyshop_add_working_minutes(k.step_started_at, v_limit + v_held);
  END IF;
  RETURN NEXT;
END $$;

-- Refresh stored step_status / step_due_at (one card, or all active cards). Scheduled in phase 7.
CREATE OR REPLACE FUNCTION public.bodyshop_refresh_step_status(p_card_id integer DEFAULT NULL)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE n integer := 0; r record;
BEGIN
  PERFORM set_config('bodyshop.step_timing_refresh', '1', true);
  FOR r IN
    SELECT b.id, t.status, t.due_at
    FROM public.bodyshop_repair_cards b
    CROSS JOIN LATERAL public.bodyshop_step_timing(b.id) t
    WHERE b.overall_status = 'active' AND (p_card_id IS NULL OR b.id = p_card_id)
  LOOP
    UPDATE public.bodyshop_repair_cards
       SET step_status = r.status, step_due_at = r.due_at
     WHERE id = r.id AND (step_status IS DISTINCT FROM r.status OR step_due_at IS DISTINCT FROM r.due_at);
    IF FOUND THEN n := n + 1; END IF;
  END LOOP;
  PERFORM set_config('bodyshop.step_timing_refresh', '0', true);
  RETURN n;
END $$;

-- ── 7. Data checks ───────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.bodyshop_job_card_no_ok(p_jc text)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT upper(btrim(coalesce(p_jc, ''))) ~ '^JC-MBTPLT-JP[12]-[0-9]{4}-[0-9]{6}$'
$$;

-- Indian registration (incl. BH series like 26BH7301T). Spaces/dashes ignored.
CREATE OR REPLACE FUNCTION public.bodyshop_reg_number_ok(p_reg text)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT regexp_replace(upper(coalesce(p_reg, '')), '[^A-Z0-9]', '', 'g') ~ '^([A-Z]{2}[0-9]{1,2}[A-Z]{0,3}[0-9]{1,4}|[0-9]{2}BH[0-9]{4}[A-Z]{1,2})$'
$$;

-- 'ok' | 'junk' (blocked on save) | 'suspect' (listed in data problems only).
CREATE OR REPLACE FUNCTION public.bodyshop_customer_name_check(p_name text, p_customer_group text DEFAULT NULL)
RETURNS text LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  nm text := upper(btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g')));
  letters text := regexp_replace(nm, '[^A-Z]', '', 'g');
  w text;
BEGIN
  IF length(letters) < 3 THEN RETURN 'junk'; END IF;
  IF coalesce(p_customer_group, 'individual') = 'firm' THEN
    IF nm ~ '[^A-Z0-9 .''&/,()-]' THEN RETURN 'junk'; END IF;
  ELSE
    IF nm ~ '[^A-Z .'']' THEN RETURN 'junk'; END IF;
  END IF;
  IF nm ~ '([A-Z])\1\1' THEN RETURN 'junk'; END IF;
  IF nm ~ '(^| )(TEST|ASDF|QWERTY|XYZ|NA|N/A|NONE|UNKNOWN)( |$)' THEN RETURN 'junk'; END IF;
  FOR w IN SELECT x FROM regexp_split_to_table(regexp_replace(nm, '[^A-Z]+', ' ', 'g'), ' ') x WHERE x <> '' LOOP
    IF length(w) >= 5 AND w !~ '[AEIOUY]' THEN RETURN 'junk'; END IF;
  END LOOP;
  FOR w IN SELECT x FROM regexp_split_to_table(regexp_replace(nm, '[^A-Z]+', ' ', 'g'), ' ') x WHERE x <> '' LOOP
    IF length(w) >= 8 AND (SELECT count(DISTINCT ch) FROM regexp_split_to_table(w, '') ch)::numeric / length(w) < 0.45 THEN
      RETURN 'suspect';
    END IF;
  END LOOP;
  RETURN 'ok';
END $$;

-- ── 8a. Money: short payment = invoice − DO; the reasons must add up ─────────
CREATE OR REPLACE FUNCTION public.bodyshop_short_payment_label(p_code text)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_code
    WHEN 'depreciation' THEN 'Depreciation on parts'
    WHEN 'excess' THEN 'Compulsory excess / deductible'
    WHEN 'part_rejected' THEN 'Part rejected by surveyor'
    WHEN 'labour_reduced' THEN 'Labour reduced'
    WHEN 'paint_reduced' THEN 'Paint % reduced'
    WHEN 'not_covered' THEN 'Not covered by policy'
    WHEN 'salvage' THEN 'Salvage value'
    ELSE 'Other' END $$;

-- Invoice and DO come from the settlement (card columns as fallback, like the classic billing view).
CREATE OR REPLACE FUNCTION public.bodyshop_short_payment_state(p_card_id integer)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  k public.bodyshop_repair_cards;
  st public.bodyshop_settlements;
  v_inv numeric;
  v_do numeric;
  v_short numeric;
  v_total numeric;
BEGIN
  SELECT * INTO k FROM public.bodyshop_repair_cards WHERE id = p_card_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO st FROM public.bodyshop_settlements s WHERE s.repair_card_id = p_card_id ORDER BY s.updated_at DESC NULLS LAST LIMIT 1;
  v_inv := coalesce(st.invoice_amount, k.billed_amount);
  v_do := coalesce(st.do_amount, k.do_amount);
  v_short := CASE WHEN v_inv IS NOT NULL AND v_do IS NOT NULL THEN round(v_inv - v_do, 2) END;
  SELECT coalesce(sum(r.amount), 0) INTO v_total FROM public.bodyshop_short_payment_reasons r
   WHERE r.repair_card_id = p_card_id AND r.replaced_at IS NULL;
  RETURN jsonb_build_object(
    'invoice', v_inv, 'do', v_do, 'short', v_short, 'reasons_total', v_total,
    'ok', v_short IS NOT NULL AND (v_short <= 0.5 OR abs(v_total - v_short) <= 1));
END $$;

-- ── 8. Gate: what is still missing to leave a step ───────────────────────────

-- Evidence-based items. Returns NULL for keys that are ticked by hand
-- (those are read from bodyshop_step_checklist_items).
CREATE OR REPLACE FUNCTION public.bodyshop_step_item_auto(p_card public.bodyshop_repair_cards, p_key text)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_n integer;
  v_min integer;
  v_aa_requested boolean;
  v_aa_done boolean;
  st public.bodyshop_settlements;
  v_dms numeric;
  v_jc text := upper(btrim(coalesce(p_card.job_card_no, '')));
  v_sent boolean;
BEGIN
  CASE p_key
  -- step 1
  WHEN 'receive_photos' THEN
    SELECT min_receive_photos INTO v_min FROM public.bodyshop_step_config WHERE id = 1;
    SELECT count(*) INTO v_n FROM public.bodyshop_intake_vehicle_photos ph
     WHERE ph.repair_card_id = p_card.id
        OR (p_card.reception_entry_id IS NOT NULL AND ph.reception_entry_id = p_card.reception_entry_id);
    RETURN v_n >= coalesce(v_min, 8);
  WHEN 'claim_form' THEN RETURN coalesce(p_card.doc_claim_form, false);
  WHEN 'job_card_no' THEN RETURN public.bodyshop_job_card_no_ok(p_card.job_card_no);
  WHEN 'customer_group' THEN RETURN p_card.customer_group IS NOT NULL;
  WHEN 'payment_type' THEN RETURN p_card.payment_type IS NOT NULL;
  WHEN 'promised_delivery' THEN RETURN public.bodyshop_promised_delivery_ok(p_card);
  -- step 2
  WHEN 'estimate' THEN RETURN coalesce(p_card.estimated_amount, 0) > 0;
  WHEN 'customer_estimate_approval' THEN RETURN coalesce(p_card.customer_approved, false);
  -- step 3
  WHEN 'claim_intimation_no' THEN RETURN btrim(coalesce(p_card.claim_intimation_no, '')) <> '';
  -- step 4
  WHEN 'doc_rc' THEN RETURN coalesce(p_card.doc_rc, false);
  WHEN 'doc_dl' THEN RETURN coalesce(p_card.doc_dl, false);
  WHEN 'doc_policy' THEN RETURN coalesce(p_card.doc_insurance, false);
  WHEN 'survey_date' THEN RETURN p_card.survey_date IS NOT NULL;
  WHEN 'surveyor' THEN RETURN btrim(coalesce(p_card.surveyor_name, '')) <> '' AND btrim(coalesce(p_card.surveyor_contact, '')) <> '';
  WHEN 'approval_copy' THEN RETURN coalesce(p_card.doc_survey_approval, false);
  WHEN 'approved_amount' THEN RETURN coalesce(p_card.insurance_approved_amount, 0) > 0;
  WHEN 'approved_parts' THEN RETURN btrim(coalesce(p_card.approved_parts, '')) <> '';   -- phase 3/7: confirmed approval lines
  WHEN 'customer_told_share' THEN RETURN p_card.customer_told_share_at IS NOT NULL;
  -- step 5
  WHEN 'floor_team' THEN
    RETURN lower(btrim(coalesce(p_card.bodyshop_floor, ''))) IN ('floor 2', 'floor 3')
      AND EXISTS (SELECT 1 FROM public.bodyshop_assignments ba
                   WHERE ba.is_active = true
                     AND (ba.repair_card_id = p_card.id
                          OR (ba.repair_card_id IS NULL AND v_jc <> '' AND upper(btrim(coalesce(ba.job_card_number, ''))) = v_jc)));
  WHEN 'floor_roles_done' THEN
    RETURN lower(btrim(coalesce(p_card.floor_status, ''))) = 'completed'
      OR EXISTS (SELECT 1 FROM public.bodyshop_assignments ba
                  WHERE ba.is_active = true AND ba.bs_floor_completed_at IS NOT NULL
                    AND (ba.repair_card_id = p_card.id
                         OR (ba.repair_card_id IS NULL AND v_jc <> '' AND upper(btrim(coalesce(ba.job_card_number, ''))) = v_jc)));
  WHEN 'parts_received' THEN
    RETURN NOT EXISTS (SELECT 1 FROM public.bodyshop_parts_requests pr
                        WHERE pr.repair_card_id = p_card.id AND lower(coalesce(pr.status, '')) = 'ordered');
  WHEN 'extra_approvals_closed' THEN
    SELECT a.requested, a.done INTO v_aa_requested, v_aa_done FROM public.bodyshop_v2_aa_state(p_card) a;
    RETURN NOT coalesce(v_aa_requested, false) OR coalesce(v_aa_done, false);
  WHEN 'qc_passed' THEN RETURN lower(btrim(coalesce(p_card.qc_status, ''))) = 'pass';
  -- step 7
  WHEN 'reinspection_email' THEN
    -- ticks itself once the re-inspection email went out from the car screen
    -- (bodyshop_surveyor_emails, DBL-0209); hand tick when it was sent some other way.
    IF to_regclass('public.bodyshop_surveyor_emails') IS NOT NULL THEN
      EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.bodyshop_surveyor_emails e
                               WHERE e.repair_card_id = $1 AND e.kind = ''reinspection'' AND e.status = ''sent'')'
        INTO v_sent USING p_card.id;
      IF v_sent THEN RETURN true; END IF;
    END IF;
    RETURN NULL;
  WHEN 'reinspection' THEN
    RETURN lower(btrim(coalesce(p_card.reinspection_status, ''))) = 'completed'
      AND p_card.reinspection_at IS NOT NULL AND btrim(coalesce(p_card.reinspection_by, '')) <> '';
  -- step 6 (invoice lives in bodyshop_settlements; card billed_amount as fallback)
  WHEN 'invoice' THEN
    SELECT * INTO st FROM public.bodyshop_settlements s WHERE s.repair_card_id = p_card.id ORDER BY s.updated_at DESC NULLS LAST LIMIT 1;
    RETURN (btrim(coalesce(st.invoice_number, '')) <> '' AND st.invoice_date IS NOT NULL AND coalesce(st.invoice_amount, 0) > 0);
  WHEN 'invoice_copy' THEN
    RETURN EXISTS (SELECT 1 FROM public.bodyshop_repair_card_documents d
                    WHERE d.repair_card_id = p_card.id AND d.doc_key = 'doc_invoice');
  WHEN 'paint_consumables' THEN RETURN p_card.paint_material_amount IS NOT NULL AND p_card.consumables_amount IS NOT NULL;
  WHEN 'matches_dms' THEN
    -- the live DMS invoice wins (a revised DMS invoice must be matched again); the amount seen at save is the fallback
    SELECT * INTO st FROM public.bodyshop_settlements s WHERE s.repair_card_id = p_card.id ORDER BY s.updated_at DESC NULLS LAST LIMIT 1;
    SELECT d.total_invoice_amount INTO v_dms FROM public.bodyshop_latest_live_dms_invoice(p_card.job_card_no) d;
    v_dms := coalesce(v_dms, st.invoice_dms_amount_at_save);
    RETURN v_dms IS NOT NULL AND st.invoice_amount IS NOT NULL AND abs(st.invoice_amount - v_dms) < 1;
  -- step 8
  WHEN 'do_copy' THEN
    -- phase 7: a DO email for this claim arrived through the insurance mailbox feed
    -- (insurance_recon_events, matched by the recon matcher or by claim no.). Hand tick otherwise.
    IF coalesce((SELECT (cfg.do_email->>'attach_by_claim')::boolean FROM public.bodyshop_step_config cfg WHERE cfg.id = 1), true)
       AND EXISTS (
         SELECT 1 FROM public.insurance_recon_events e
          WHERE e.event_type = 'insurance_do'
            AND (e.claim_norm = public.normalize_insurance_claim_no(p_card.claim_intimation_no)
                 OR EXISTS (SELECT 1 FROM public.insurance_recon_claim_status s
                             WHERE s.match_key = e.match_key AND s.repair_card_id = p_card.id))) THEN
      RETURN true;
    END IF;
    RETURN NULL;
  WHEN 'do_amount' THEN RETURN p_card.do_amount IS NOT NULL;
  WHEN 'short_payment_reasons' THEN RETURN coalesce((public.bodyshop_short_payment_state(p_card.id)->>'ok')::boolean, false);
  -- step 9
  WHEN 'customer_payment' THEN
    RETURN lower(btrim(coalesce(p_card.customer_payment_status, ''))) = 'received'
      OR coalesce(p_card.customer_settlement_kind, '') = 'none';
  WHEN 'gate_pass' THEN
    RETURN p_card.reception_entry_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.accounts_gatepasses g
       WHERE g.reception_entry_id = p_card.reception_entry_id AND g.cancelled_at IS NULL);
  WHEN 'car_ready_wa' THEN
    -- phase 7: the "car ready" customer WhatsApp went out. Hand tick otherwise (e.g. sending switched off).
    IF EXISTS (SELECT 1 FROM public.bodyshop_alert_log a
                WHERE a.repair_card_id = p_card.id AND a.alert_type = 'customer_ready' AND a.status = 'sent') THEN
      RETURN true;
    END IF;
    RETURN NULL;
  ELSE
    RETURN NULL;   -- before_photos, after_photos, delivery_photo
  END CASE;
END $$;

-- Missing items for a card row (used inside triggers, where the row is not saved yet).
CREATE OR REPLACE FUNCTION public.bodyshop_step_missing_for_card(p_card public.bodyshop_repair_cards, p_step integer)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_items jsonb;
  it jsonb;
  v_pt text := coalesce(p_card.payment_type, 'insurance');
  v_done boolean;
  out jsonb := '[]'::jsonb;
BEGIN
  SELECT required_items INTO v_items FROM public.bodyshop_step_settings WHERE step = p_step;
  FOR it IN SELECT * FROM jsonb_array_elements(coalesce(v_items, '[]'::jsonb)) LOOP
    IF it ? 'applies_to' AND NOT (it->'applies_to') ? v_pt THEN CONTINUE; END IF;
    IF it->>'off' = 'true' THEN CONTINUE; END IF;   -- switched off in Settings (kept so it can be switched back on)
    v_done := public.bodyshop_step_item_auto(p_card, it->>'key');
    IF v_done IS NULL THEN
      SELECT ci.done INTO v_done FROM public.bodyshop_step_checklist_items ci
       WHERE ci.repair_card_id = p_card.id AND ci.step = p_step AND ci.item_key = it->>'key';
      v_done := coalesce(v_done, false);
    END IF;
    IF NOT v_done THEN
      out := out || jsonb_build_array(jsonb_build_object('key', it->>'key', 'label', it->>'label', 'hint', coalesce(it->>'hint', '')));
    END IF;
  END LOOP;
  RETURN out;
END $$;

-- Public: full checklist of a step with done flags (for the "Now" panel).
CREATE OR REPLACE FUNCTION public.bodyshop_step_checklist(p_card_id integer, p_step integer DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path TO 'public' AS $$
DECLARE
  k public.bodyshop_repair_cards;
  v_step integer;
  v_items jsonb;
  it jsonb;
  v_pt text;
  v_auto boolean;
  ci public.bodyshop_step_checklist_items;
  out jsonb := '[]'::jsonb;
BEGIN
  SELECT * INTO k FROM public.bodyshop_repair_cards WHERE id = p_card_id;   -- RLS applies
  IF NOT FOUND THEN RAISE EXCEPTION 'Repair card % not found', p_card_id; END IF;
  v_step := coalesce(p_step, k.step, 1);
  v_pt := coalesce(k.payment_type, 'insurance');
  SELECT required_items INTO v_items FROM public.bodyshop_step_settings WHERE step = v_step;
  FOR it IN SELECT * FROM jsonb_array_elements(coalesce(v_items, '[]'::jsonb)) LOOP
    IF it ? 'applies_to' AND NOT (it->'applies_to') ? v_pt THEN CONTINUE; END IF;
    IF it->>'off' = 'true' THEN CONTINUE; END IF;   -- switched off in Settings (kept so it can be switched back on)
    v_auto := public.bodyshop_step_item_auto(k, it->>'key');
    ci := NULL;
    SELECT * INTO ci FROM public.bodyshop_step_checklist_items x
     WHERE x.repair_card_id = k.id AND x.step = v_step AND x.item_key = it->>'key';
    out := out || jsonb_build_array(jsonb_build_object(
      'key', it->>'key',
      'label', it->>'label',
      'hint', coalesce(it->>'hint', ''),
      'auto', v_auto IS NOT NULL,
      'done', coalesce(v_auto, ci.done, false),
      'value', ci.value,
      'file_url', ci.file_url,
      'done_by', ci.done_by,
      'done_at', ci.done_at));
  END LOOP;
  RETURN jsonb_build_object('repair_card_id', k.id, 'step', v_step, 'items', out);
END $$;

CREATE OR REPLACE FUNCTION public.bodyshop_step_missing(p_card_id integer, p_step integer DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path TO 'public' AS $$
DECLARE k public.bodyshop_repair_cards;
BEGIN
  SELECT * INTO k FROM public.bodyshop_repair_cards WHERE id = p_card_id;   -- RLS applies
  IF NOT FOUND THEN RAISE EXCEPTION 'Repair card % not found', p_card_id; END IF;
  RETURN public.bodyshop_step_missing_for_card(k, coalesce(p_step, k.step, 1));
END $$;

-- Board: step, what is missing and timing for many cards in one call (max 1000 ids).
CREATE OR REPLACE FUNCTION public.bodyshop_step_board(p_card_ids integer[])
RETURNS TABLE (
  repair_card_id integer,
  step smallint,
  missing jsonb,
  limit_minutes integer,
  used_minutes integer,
  held_minutes integer,
  status text,
  due_at timestamptz
) LANGUAGE sql STABLE SECURITY INVOKER SET search_path TO 'public' AS $$   -- card RLS applies
  SELECT b.id, b.step, public.bodyshop_step_missing_for_card(b, b.step),
         t.limit_minutes, t.used_minutes, t.held_minutes, t.status, t.due_at
  FROM public.bodyshop_repair_cards b
  LEFT JOIN LATERAL public.bodyshop_step_timing(b.id) t ON true
  WHERE b.id = ANY ((p_card_ids)[1:1000]) AND b.step IS NOT NULL
$$;

-- ── 9. Triggers on the card ──────────────────────────────────────────────────

-- (a) payment_type/customer_group ⇄ legacy customer_type. Named aa_* so it runs first.
CREATE OR REPLACE FUNCTION public.trg_bodyshop_payment_type_sync()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_new_split boolean;
  v_new_legacy boolean;
  ct text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_new_split := NEW.payment_type IS NOT NULL OR NEW.customer_group IS NOT NULL;
    v_new_legacy := NEW.customer_type IS NOT NULL AND NOT v_new_split;
  ELSE
    v_new_split := NEW.payment_type IS DISTINCT FROM OLD.payment_type OR NEW.customer_group IS DISTINCT FROM OLD.customer_group;
    v_new_legacy := NEW.customer_type IS DISTINCT FROM OLD.customer_type AND NOT v_new_split;
  END IF;

  IF v_new_legacy THEN
    ct := lower(btrim(coalesce(NEW.customer_type, '')));
    IF ct IN ('individual', 'firm') THEN
      NEW.payment_type := 'insurance';
      NEW.customer_group := ct;
    ELSIF ct IN ('cash', 'foc') THEN
      NEW.payment_type := ct;
    END IF;
  ELSIF v_new_split THEN
    NEW.customer_type := CASE
      WHEN NEW.payment_type IN ('cash', 'foc') THEN NEW.payment_type
      WHEN NEW.payment_type = 'insurance' THEN NEW.customer_group
      ELSE NEW.customer_type END;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS aa_bodyshop_payment_type_sync ON public.bodyshop_repair_cards;
CREATE TRIGGER aa_bodyshop_payment_type_sync
  BEFORE INSERT OR UPDATE OF customer_type, payment_type, customer_group ON public.bodyshop_repair_cards
  FOR EACH ROW EXECUTE FUNCTION public.trg_bodyshop_payment_type_sync();

-- (b) step follows the old stage. Named zz_* so it runs after the stage-v2 write trigger.
CREATE OR REPLACE FUNCTION public.trg_bodyshop_step_sync()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  c public.bodyshop_step_config;
  v_manual boolean := coalesce(current_setting('bodyshop.step_manual', true), '0') = '1';
  v_candidate integer;
  v_step integer;
  v_next integer;
BEGIN
  SELECT * INTO c FROM public.bodyshop_step_config WHERE id = 1;

  IF TG_OP = 'INSERT' THEN
    NEW.step := coalesce(NEW.step, public.bodyshop_step_for_stage(coalesce(NEW.operational_stage, NEW.current_stage), NEW.payment_type));
    NEW.step_started_at := coalesce(NEW.step_started_at, NEW.received_at, now());
    RETURN NEW;
  END IF;

  -- Moves through bodyshop_move_step() (or migration) are trusted.
  IF v_manual THEN
    IF NEW.step IS DISTINCT FROM OLD.step THEN
      NEW.step_started_at := now();
      NEW.step_status := NULL;
      NEW.step_due_at := NULL;
    END IF;
    RETURN NEW;
  END IF;

  -- Nobody writes step directly.
  NEW.step := OLD.step;
  IF coalesce(NEW.overall_status, 'active') <> 'active' THEN RETURN NEW; END IF;

  v_candidate := public.bodyshop_step_for_stage(coalesce(NEW.operational_stage, NEW.current_stage), NEW.payment_type);
  v_step := coalesce(OLD.step, 1);

  IF NOT c.gates_enforced THEN
    v_step := v_candidate;                    -- rollout mode: mirror the old stage
  ELSE
    -- automation may only move forward, one complete gate at a time, never back
    WHILE v_step < v_candidate LOOP
      EXIT WHEN jsonb_array_length(public.bodyshop_step_missing_for_card(NEW, v_step)) > 0;
      v_next := public.bodyshop_step_neighbour(v_step, NEW.payment_type, 1);
      EXIT WHEN v_next IS NULL OR v_next > v_candidate;
      v_step := v_next;
    END LOOP;
  END IF;

  -- Payment type changed so this step no longer applies → next step that does.
  IF NOT public.bodyshop_step_applies(v_step, NEW.payment_type) THEN
    v_step := coalesce(public.bodyshop_step_neighbour(v_step, NEW.payment_type, 1), v_step);
  END IF;

  IF v_step IS DISTINCT FROM OLD.step THEN
    NEW.step := v_step;
    NEW.step_started_at := now();
    NEW.step_status := NULL;
    NEW.step_due_at := NULL;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS zz_bodyshop_step_sync ON public.bodyshop_repair_cards;
CREATE TRIGGER zz_bodyshop_step_sync
  BEFORE INSERT OR UPDATE OF current_stage, operational_stage, overall_status, payment_type, customer_type, step
  ON public.bodyshop_repair_cards
  FOR EACH ROW EXECUTE FUNCTION public.trg_bodyshop_step_sync();

-- (c) log every step change (AFTER, all columns, because a BEFORE trigger may change step)
CREATE OR REPLACE FUNCTION public.trg_bodyshop_step_move_log()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_manual boolean := coalesce(current_setting('bodyshop.step_manual', true), '0') = '1';
BEGIN
  INSERT INTO public.bodyshop_step_moves (repair_card_id, from_step, to_step, direction, reason, source, actor)
  VALUES (
    NEW.id,
    CASE WHEN TG_OP = 'UPDATE' THEN OLD.step END,
    NEW.step,
    CASE WHEN TG_OP = 'INSERT' OR OLD.step IS NULL THEN 'initial' WHEN NEW.step > OLD.step THEN 'forward' ELSE 'back' END,
    CASE WHEN v_manual THEN nullif(current_setting('bodyshop.step_move_reason', true), '') END,
    CASE WHEN v_manual THEN coalesce(nullif(current_setting('bodyshop.step_move_source', true), ''), 'web')
         ELSE 'automation' END,
    auth.uid()
  );
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS zz_bodyshop_step_move_log_upd ON public.bodyshop_repair_cards;
CREATE TRIGGER zz_bodyshop_step_move_log_upd AFTER UPDATE ON public.bodyshop_repair_cards
  FOR EACH ROW WHEN (OLD.step IS DISTINCT FROM NEW.step AND NEW.step IS NOT NULL)
  EXECUTE FUNCTION public.trg_bodyshop_step_move_log();
DROP TRIGGER IF EXISTS zz_bodyshop_step_move_log_ins ON public.bodyshop_repair_cards;
CREATE TRIGGER zz_bodyshop_step_move_log_ins AFTER INSERT ON public.bodyshop_repair_cards
  FOR EACH ROW WHEN (NEW.step IS NOT NULL)
  EXECUTE FUNCTION public.trg_bodyshop_step_move_log();

-- ── 10. RPCs ─────────────────────────────────────────────────────────────────

-- Move one step forward (gate must be complete) or back (advisor, reason required).
CREATE OR REPLACE FUNCTION public.bodyshop_move_step(
  p_card_id integer,
  p_direction text,
  p_reason text DEFAULT NULL,
  p_source text DEFAULT 'web'
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path TO 'public' AS $$
DECLARE
  c public.bodyshop_step_config;
  k public.bodyshop_repair_cards;
  v_roles text[] := public.bodyshop_my_step_roles();
  v_mgr boolean := public.bodyshop_is_step_manager();
  v_owner text[];
  v_missing jsonb;
  v_to integer;
  v_src text := CASE WHEN p_source IN ('app', 'web') THEN p_source ELSE 'web' END;
  v_modify boolean;
BEGIN
  SELECT * INTO c FROM public.bodyshop_step_config WHERE id = 1;
  -- Runs as the caller: card RLS decides visibility.
  SELECT * INTO k FROM public.bodyshop_repair_cards WHERE id = p_card_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'Repair card not found.'); END IF;
  v_modify := public.has_module_modify('bodyshop_repair');
  IF NOT v_modify AND NOT (p_direction = 'forward' AND public.bodyshop_step_can_act(k.id, k.step)) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'You do not have permission to change repair cards.');
  END IF;
  IF v_modify THEN
    -- lock the row (needs the card update policy, which modify users pass)
    SELECT * INTO k FROM public.bodyshop_repair_cards WHERE id = p_card_id FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'Repair card not found.'); END IF;
  END IF;
  IF k.overall_status <> 'active' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'This repair is not active.');
  END IF;

  IF p_direction = 'forward' THEN
    SELECT owner_roles INTO v_owner FROM public.bodyshop_step_settings WHERE step = k.step;
    IF c.owner_check AND NOT v_mgr AND NOT (v_roles && coalesce(v_owner, '{}')) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'Only the step owner or a manager can move this car on.');
    END IF;
    v_missing := public.bodyshop_step_missing_for_card(k, k.step);
    IF jsonb_array_length(v_missing) > 0 THEN
      RETURN jsonb_build_object('ok', false, 'error', jsonb_array_length(v_missing) || ' items left to tick', 'missing', v_missing, 'step', k.step);
    END IF;
    v_to := public.bodyshop_step_neighbour(k.step, k.payment_type, 1);
    IF v_to IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'error', 'This is the last step. Mark the car delivered.');
    END IF;
  ELSIF p_direction = 'back' THEN
    IF NOT c.advisor_move_back AND NOT v_mgr THEN
      RETURN jsonb_build_object('ok', false, 'error', 'Moving back is switched off in Settings.');
    END IF;
    IF NOT v_mgr AND NOT (v_roles && ARRAY['SA','SERVICE_ADVISOR','SSA','SENIOR_SERVICE_ADVISOR']) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'Only an advisor or a manager can move a car back.');
    END IF;
    IF length(btrim(coalesce(p_reason, ''))) < 3 THEN
      RETURN jsonb_build_object('ok', false, 'error', 'Write a reason for moving back.');
    END IF;
    v_to := public.bodyshop_step_neighbour(k.step, k.payment_type, -1);
    IF v_to IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'error', 'This is the first step.');
    END IF;
  ELSE
    RETURN jsonb_build_object('ok', false, 'error', 'Direction must be forward or back.');
  END IF;

  IF v_modify THEN
    PERFORM set_config('bodyshop.step_manual', '1', true);
    PERFORM set_config('bodyshop.step_move_source', v_src, true);
    PERFORM set_config('bodyshop.step_move_reason', coalesce(btrim(p_reason), ''), true);
    UPDATE public.bodyshop_repair_cards SET step = v_to WHERE id = k.id;
    PERFORM set_config('bodyshop.step_manual', '0', true);
    PERFORM set_config('bodyshop.step_move_reason', '', true);
  ELSE
    -- Accounts without card-modify rights: a narrow helper moves a money step on, re-checking everything.
    PERFORM public.bodyshop_step_accounts_move_on(k.id, k.step, v_to, v_src);
  END IF;

  IF p_direction = 'back' THEN
    INSERT INTO public.bodyshop_alert_log (repair_card_id, step, alert_type, payload, created_by)
    VALUES (k.id, v_to, 'moved_back',
            jsonb_build_object('from_step', k.step, 'to_step', v_to, 'reason', btrim(p_reason),
                               'reg_number', k.reg_number, 'job_card_no', k.job_card_no),
            auth.uid());
  END IF;

  RETURN jsonb_build_object('ok', true, 'from_step', k.step, 'step', v_to);
END $$;

-- Moves a card on from a money step (6, 8, 9) for Accounts users who may capture billing but not edit
-- the card. Re-checks the billing permission (dealer scope included), the gate and the target step.
CREATE OR REPLACE FUNCTION public.bodyshop_step_accounts_move_on(p_card_id integer, p_from integer, p_to integer, p_source text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE k public.bodyshop_repair_cards;
BEGIN
  IF p_from NOT IN (6, 8, 9) OR NOT public.bodyshop_settlement_can_capture_billing(p_card_id) THEN
    RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO k FROM public.bodyshop_repair_cards WHERE id = p_card_id FOR UPDATE;
  IF NOT FOUND OR k.overall_status <> 'active' OR k.step IS DISTINCT FROM p_from::smallint
     OR p_to IS DISTINCT FROM public.bodyshop_step_neighbour(p_from, k.payment_type, 1)
     OR jsonb_array_length(public.bodyshop_step_missing_for_card(k, p_from)) > 0 THEN
    RAISE EXCEPTION 'step move not allowed' USING ERRCODE = '23514';
  END IF;
  PERFORM set_config('bodyshop.step_manual', '1', true);
  PERFORM set_config('bodyshop.step_move_source', CASE WHEN p_source IN ('app', 'web') THEN p_source ELSE 'web' END, true);
  PERFORM set_config('bodyshop.step_move_reason', '', true);
  UPDATE public.bodyshop_repair_cards SET step = p_to WHERE id = p_card_id;
  PERFORM set_config('bodyshop.step_manual', '0', true);
END $$;

-- Tick / untick a hand-ticked checklist item.
CREATE OR REPLACE FUNCTION public.bodyshop_step_tick_item(
  p_card_id integer, p_step integer, p_item_key text, p_done boolean,
  p_value text DEFAULT NULL, p_file_url text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path TO 'public' AS $$
DECLARE
  k public.bodyshop_repair_cards;
  v_known boolean;
BEGIN
  SELECT * INTO k FROM public.bodyshop_repair_cards WHERE id = p_card_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'Repair card not found.'); END IF;
  IF NOT public.bodyshop_step_can_act(p_card_id, p_step) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'You do not have permission to change repair cards.');
  END IF;
  SELECT EXISTS (SELECT 1 FROM public.bodyshop_step_settings s, jsonb_array_elements(s.required_items) it
                  WHERE s.step = p_step AND it->>'key' = p_item_key) INTO v_known;
  IF NOT v_known THEN RETURN jsonb_build_object('ok', false, 'error', 'Unknown checklist item.'); END IF;
  IF public.bodyshop_step_item_auto(k, p_item_key) IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'This item is filled in automatically from the card.');
  END IF;
  INSERT INTO public.bodyshop_step_checklist_items (repair_card_id, step, item_key, done, value, file_url, done_by, done_at, updated_at)
  VALUES (p_card_id, p_step, p_item_key, p_done, p_value, p_file_url,
          CASE WHEN p_done THEN auth.uid() END, CASE WHEN p_done THEN now() END, now())
  ON CONFLICT (repair_card_id, step, item_key) DO UPDATE
    SET done = EXCLUDED.done,
        value = coalesce(EXCLUDED.value, bodyshop_step_checklist_items.value),
        file_url = coalesce(EXCLUDED.file_url, bodyshop_step_checklist_items.file_url),
        done_by = EXCLUDED.done_by, done_at = EXCLUDED.done_at, updated_at = now();
  RETURN jsonb_build_object('ok', true);
END $$;

-- Save the short-payment reasons (step 8). They must add up to invoice − DO (±₹1).
-- Same permission as the existing billing save. The card's free-text short_settlement_reason is
-- filled with a summary so the old dashboard fields keep showing it.
CREATE OR REPLACE FUNCTION public.bodyshop_save_short_payment(p_card_id integer, p_reasons jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_state jsonb;
  v_short numeric;
  v_total numeric := 0;
  r jsonb;
  v_code text;
  v_amt numeric;
  v_note text;
  v_summary text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.bodyshop_repair_cards WHERE id = p_card_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Repair card not found.');
  END IF;
  IF NOT public.bodyshop_settlement_can_capture_billing(p_card_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Only Accounts or the bodyshop team can save short-payment reasons.');
  END IF;
  IF jsonb_typeof(coalesce(p_reasons, '[]'::jsonb)) <> 'array' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Reasons must be a list.');
  END IF;
  v_state := public.bodyshop_short_payment_state(p_card_id);
  v_short := (v_state->>'short')::numeric;
  IF v_short IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Save the invoice amount and the DO amount first.');
  END IF;
  FOR r IN SELECT * FROM jsonb_array_elements(coalesce(p_reasons, '[]'::jsonb)) LOOP
    v_code := r->>'code';
    v_amt := nullif(r->>'amount', '')::numeric;
    v_note := nullif(btrim(coalesce(r->>'note', '')), '');
    IF v_code IS NULL OR v_code NOT IN ('depreciation','excess','part_rejected','labour_reduced','paint_reduced','not_covered','salvage','other') THEN
      RETURN jsonb_build_object('ok', false, 'error', 'Choose a reason for every line.');
    END IF;
    IF v_amt IS NULL OR v_amt <= 0 THEN
      RETURN jsonb_build_object('ok', false, 'error', 'Enter an amount for every reason.');
    END IF;
    IF v_code = 'other' AND v_note IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'error', 'Write a note for "Other".');
    END IF;
    v_total := v_total + v_amt;
  END LOOP;
  IF v_short > 0.5 AND abs(v_total - v_short) > 1 THEN
    RETURN jsonb_build_object('ok', false, 'error',
      format('Reasons add up to ₹%s but the short amount is ₹%s.', to_char(v_total, 'FM99G99G99G990'), to_char(v_short, 'FM99G99G99G990')),
      'short', v_short, 'reasons_total', v_total);
  END IF;

  UPDATE public.bodyshop_short_payment_reasons SET replaced_at = now(), replaced_by = auth.uid()
   WHERE repair_card_id = p_card_id AND replaced_at IS NULL;
  INSERT INTO public.bodyshop_short_payment_reasons (repair_card_id, reason_code, amount, note, created_by)
  SELECT p_card_id, x->>'code', (x->>'amount')::numeric, nullif(btrim(coalesce(x->>'note', '')), ''), auth.uid()
    FROM jsonb_array_elements(coalesce(p_reasons, '[]'::jsonb)) x;

  SELECT string_agg(public.bodyshop_short_payment_label(reason_code) || ' ₹' || to_char(amount, 'FM99G99G99G990')
                    || coalesce(' (' || note || ')', ''), '; ' ORDER BY id)
    INTO v_summary FROM public.bodyshop_short_payment_reasons WHERE repair_card_id = p_card_id AND replaced_at IS NULL;
  UPDATE public.bodyshop_repair_cards SET short_settlement_reason = v_summary WHERE id = p_card_id;

  RETURN jsonb_build_object('ok', true, 'short', v_short, 'reasons_total', v_total);
END $$;

-- Paint & material and consumables amounts (step 6). Same permission as the billing save.
CREATE OR REPLACE FUNCTION public.bodyshop_save_invoice_extras(p_card_id integer, p_paint_material numeric, p_consumables numeric)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.bodyshop_repair_cards WHERE id = p_card_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Repair card not found.');
  END IF;
  IF NOT public.bodyshop_settlement_can_capture_billing(p_card_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Only Accounts or the bodyshop team can save invoice amounts.');
  END IF;
  IF p_paint_material IS NULL OR p_consumables IS NULL OR p_paint_material < 0 OR p_consumables < 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Enter paint & material and consumables (0 if none).');
  END IF;
  UPDATE public.bodyshop_repair_cards
     SET paint_material_amount = round(p_paint_material, 2), consumables_amount = round(p_consumables, 2)
   WHERE id = p_card_id;
  RETURN jsonb_build_object('ok', true);
END $$;

-- Put on hold (reason from the existing enum) — the step clock pauses.
CREATE OR REPLACE FUNCTION public.bodyshop_set_hold(p_card_id integer, p_reason_code text, p_note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path TO 'public' AS $$
DECLARE k public.bodyshop_repair_cards;
BEGIN
  IF NOT public.has_module_modify('bodyshop_repair') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'You do not have permission to change repair cards.');
  END IF;
  IF p_reason_code NOT IN ('parts','insurance_approval','customer_approval','surveyor','payment','other') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Choose a hold reason.');
  END IF;
  IF p_reason_code = 'other' AND length(btrim(coalesce(p_note, ''))) < 3 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Write what the car is waiting for.');
  END IF;
  SELECT * INTO k FROM public.bodyshop_repair_cards WHERE id = p_card_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'Repair card not found.'); END IF;
  IF k.overall_status <> 'active' THEN RETURN jsonb_build_object('ok', false, 'error', 'This repair is not active.'); END IF;

  UPDATE public.bodyshop_repair_cards
     SET hold_reason_code = p_reason_code,
         -- now() also when only the reason changes: the existing hold-event trigger closes the old
         -- event and opens a new one from hold_started_at, so events never overlap
         hold_started_at = CASE WHEN k.hold_reason_code IS DISTINCT FROM p_reason_code THEN now() ELSE hold_started_at END,
         hold_note = nullif(btrim(coalesce(p_note, '')), '')
   WHERE id = k.id;

  INSERT INTO public.bodyshop_alert_log (repair_card_id, step, alert_type, payload, created_by)
  VALUES (k.id, k.step, 'on_hold',
          jsonb_build_object('reason', p_reason_code, 'note', p_note, 'reg_number', k.reg_number, 'job_card_no', k.job_card_no),
          auth.uid());
  RETURN jsonb_build_object('ok', true);
END $$;

CREATE OR REPLACE FUNCTION public.bodyshop_clear_hold(p_card_id integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path TO 'public' AS $$
DECLARE k public.bodyshop_repair_cards;
BEGIN
  IF NOT public.has_module_modify('bodyshop_repair') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'You do not have permission to change repair cards.');
  END IF;
  SELECT * INTO k FROM public.bodyshop_repair_cards WHERE id = p_card_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'Repair card not found.'); END IF;
  IF k.hold_reason_code IS NULL THEN RETURN jsonb_build_object('ok', true, 'already_clear', true); END IF;
  UPDATE public.bodyshop_repair_cards
     SET hold_reason_code = NULL, hold_started_at = NULL, hold_note = NULL
   WHERE id = k.id;
  RETURN jsonb_build_object('ok', true);
END $$;

-- Change promised delivery: reason required (when a date was already set); logged; customer WhatsApp queued.
CREATE OR REPLACE FUNCTION public.bodyshop_change_promised_delivery(p_card_id integer, p_new_at timestamptz, p_reason text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path TO 'public' AS $$
DECLARE
  c public.bodyshop_step_config;
  k public.bodyshop_repair_cards;
BEGIN
  IF NOT public.has_module_modify('bodyshop_repair') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'You do not have permission to change repair cards.');
  END IF;
  IF p_new_at IS NULL THEN RETURN jsonb_build_object('ok', false, 'error', 'Choose the new date.'); END IF;
  SELECT * INTO c FROM public.bodyshop_step_config WHERE id = 1;
  SELECT * INTO k FROM public.bodyshop_repair_cards WHERE id = p_card_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'Repair card not found.'); END IF;
  IF k.promised_delivery_at IS NOT DISTINCT FROM p_new_at THEN RETURN jsonb_build_object('ok', true, 'unchanged', true); END IF;
  IF k.promised_delivery_at IS NOT NULL AND c.promised_change_needs_reason AND length(btrim(coalesce(p_reason, ''))) < 3 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Write why the promised date is changing.');
  END IF;

  UPDATE public.bodyshop_repair_cards SET promised_delivery_at = p_new_at WHERE id = k.id;
  INSERT INTO public.bodyshop_promised_delivery_changes (repair_card_id, old_at, new_at, reason, changed_by)
  VALUES (k.id, k.promised_delivery_at, p_new_at, nullif(btrim(coalesce(p_reason, '')), ''), auth.uid());
  IF k.promised_delivery_at IS NOT NULL THEN
    INSERT INTO public.bodyshop_alert_log (repair_card_id, step, alert_type, recipients, channel, payload, created_by)
    VALUES (k.id, k.step, 'promised_changed', 'customer', 'whatsapp',
            jsonb_build_object('old_at', k.promised_delivery_at, 'new_at', p_new_at, 'reason', btrim(p_reason),
                               'customer_phone', k.customer_phone, 'reg_number', k.reg_number),
            auth.uid());
  END IF;
  RETURN jsonb_build_object('ok', true);
END $$;

-- "Customer told their share" (step 4).
CREATE OR REPLACE FUNCTION public.bodyshop_set_customer_told_share(p_card_id integer, p_amount numeric)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path TO 'public' AS $$
BEGIN
  IF NOT public.has_module_modify('bodyshop_repair') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'You do not have permission to change repair cards.');
  END IF;
  IF p_amount IS NULL OR p_amount < 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Enter the amount the customer was told (0 or more).');
  END IF;
  UPDATE public.bodyshop_repair_cards
     SET customer_told_share_amount = round(p_amount, 2), customer_told_share_at = now(), customer_told_share_by = auth.uid()
   WHERE id = p_card_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'Repair card not found.'); END IF;
  RETURN jsonb_build_object('ok', true);
END $$;

-- Settings (manager only; every change logged by trigger).
CREATE OR REPLACE FUNCTION public.bodyshop_update_step_settings(
  p_step integer,
  p_limit_minutes integer DEFAULT NULL,
  p_applies_to text[] DEFAULT NULL,
  p_required_items jsonb DEFAULT NULL,
  p_owner_roles text[] DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NOT public.bodyshop_is_step_manager() THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Only a manager can change Settings.');
  END IF;
  IF p_step NOT BETWEEN 1 AND 9 THEN RETURN jsonb_build_object('ok', false, 'error', 'Unknown step.'); END IF;
  IF p_limit_minutes IS NOT NULL AND p_limit_minutes <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Time limit must be more than 0.');
  END IF;
  IF p_required_items IS NOT NULL AND (jsonb_typeof(p_required_items) <> 'array' OR EXISTS (
       SELECT 1 FROM jsonb_array_elements(p_required_items) it
        WHERE coalesce(it->>'key', '') = '' OR coalesce(it->>'label', '') = '')) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Each checklist item needs a key and a label.');
  END IF;
  IF p_step IN (1, 2, 5, 6, 9) AND p_applies_to IS NOT NULL AND NOT (p_applies_to @> ARRAY['insurance','cash','foc']) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Steps 1, 2, 5, 6 and 9 apply to every payment type.');
  END IF;
  UPDATE public.bodyshop_step_settings
     SET limit_minutes = coalesce(p_limit_minutes, limit_minutes),
         applies_to = coalesce(p_applies_to, applies_to),
         required_items = coalesce(p_required_items, required_items),
         owner_roles = coalesce(p_owner_roles, owner_roles),
         updated_by = auth.uid(), updated_at = now()
   WHERE step = p_step;
  RETURN jsonb_build_object('ok', true);
END $$;

CREATE OR REPLACE FUNCTION public.bodyshop_update_step_config(p_patch jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_allowed text[] := ARRAY['open_minute','close_minute','work_days','working_hours_only','due_soon_pct','pause_on_hold',
    'gates_enforced','owner_check','advisor_move_back','promised_change_needs_reason','alerts_app','alerts_whatsapp',
    'alert_repeat_minutes','alert_recipients','min_receive_photos','customer_messages','do_email','morning_summary'];
  -- keys allowed inside the jsonb settings, with their type
  v_sub jsonb := '{
    "customer_messages": {"received":"boolean","estimate":"boolean","approved":"boolean","work_started":"boolean","promised_changed":"boolean","ready":"boolean"},
    "do_email": {"mailbox":"string","attach_by_claim":"boolean","read_amount":"boolean","unmatched_to_problems":"boolean"},
    "morning_summary": {"enabled":"boolean","send_at":"string","send_to":"string"}
  }'::jsonb;
  k text;
  sk text;
  v_t text;
BEGIN
  IF NOT public.bodyshop_is_step_manager() THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Only a manager can change Settings.');
  END IF;
  FOR k IN SELECT jsonb_object_keys(coalesce(p_patch, '{}'::jsonb)) LOOP
    IF NOT k = ANY (v_allowed) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'Unknown setting: ' || k);
    END IF;
    IF v_sub ? k THEN
      IF jsonb_typeof(p_patch->k) <> 'object' THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Setting ' || k || ' must be an object.');
      END IF;
      FOR sk IN SELECT jsonb_object_keys(p_patch->k) LOOP
        v_t := v_sub->k->>sk;
        IF v_t IS NULL THEN
          RETURN jsonb_build_object('ok', false, 'error', 'Unknown setting: ' || k || '.' || sk);
        END IF;
        IF jsonb_typeof(p_patch->k->sk) NOT IN (v_t, 'null') OR (v_t = 'boolean' AND jsonb_typeof(p_patch->k->sk) = 'null') THEN
          RETURN jsonb_build_object('ok', false, 'error', 'Setting ' || k || '.' || sk || ' must be a ' || v_t || '.');
        END IF;
      END LOOP;
    END IF;
  END LOOP;
  IF p_patch->'morning_summary'->>'send_at' IS NOT NULL AND p_patch->'morning_summary'->>'send_at' !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Morning summary time must look like 09:00.');
  END IF;
  IF p_patch->'do_email'->>'mailbox' IS NOT NULL AND p_patch->'do_email'->>'mailbox' !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Mailbox must be an email address.');
  END IF;
  UPDATE public.bodyshop_step_config SET
    open_minute = coalesce((p_patch->>'open_minute')::integer, open_minute),
    close_minute = coalesce((p_patch->>'close_minute')::integer, close_minute),
    work_days = coalesce((SELECT array_agg(x::smallint) FROM jsonb_array_elements_text(p_patch->'work_days') x), work_days),
    working_hours_only = coalesce((p_patch->>'working_hours_only')::boolean, working_hours_only),
    due_soon_pct = coalesce((p_patch->>'due_soon_pct')::integer, due_soon_pct),
    pause_on_hold = coalesce((p_patch->>'pause_on_hold')::boolean, pause_on_hold),
    gates_enforced = coalesce((p_patch->>'gates_enforced')::boolean, gates_enforced),
    owner_check = coalesce((p_patch->>'owner_check')::boolean, owner_check),
    advisor_move_back = coalesce((p_patch->>'advisor_move_back')::boolean, advisor_move_back),
    promised_change_needs_reason = coalesce((p_patch->>'promised_change_needs_reason')::boolean, promised_change_needs_reason),
    alerts_app = coalesce((p_patch->>'alerts_app')::boolean, alerts_app),
    alerts_whatsapp = coalesce((p_patch->>'alerts_whatsapp')::boolean, alerts_whatsapp),
    alert_repeat_minutes = coalesce((p_patch->>'alert_repeat_minutes')::integer, alert_repeat_minutes),
    alert_recipients = coalesce(p_patch->>'alert_recipients', alert_recipients),
    min_receive_photos = coalesce((p_patch->>'min_receive_photos')::integer, min_receive_photos),
    customer_messages = customer_messages || coalesce(p_patch->'customer_messages', '{}'::jsonb),
    do_email = do_email || coalesce(p_patch->'do_email', '{}'::jsonb),
    morning_summary = morning_summary || coalesce(p_patch->'morning_summary', '{}'::jsonb),
    updated_by = auth.uid(), updated_at = now()
  WHERE id = 1;
  RETURN jsonb_build_object('ok', true);
END $$;

-- Data problems (phase 1 categories + invoice ≠ DMS from phase 5; unmatched DO e-mails come with phase 7).
CREATE OR REPLACE FUNCTION public.bodyshop_step_data_problems(p_branch text DEFAULT NULL)
RETURNS TABLE (
  category text,
  category_label text,
  fixed_by text,
  repair_card_id integer,
  job_card_no text,
  reg_number text,
  customer_name text,
  sa_name text,
  detail text
) LANGUAGE sql STABLE SECURITY INVOKER SET search_path TO 'public' AS $$
  WITH a AS (
    SELECT b.* FROM public.bodyshop_repair_cards b
    WHERE b.overall_status = 'active' AND (p_branch IS NULL OR b.branch = p_branch)
  )
  SELECT 'payment_type_missing', 'Payment type missing', 'Advisor', a.id, a.job_card_no, a.reg_number, a.customer_name, a.sa_name, NULL::text
    FROM a WHERE a.payment_type IS NULL
  UNION ALL
  SELECT 'customer_group_missing', 'Customer group missing', 'Advisor', a.id, a.job_card_no, a.reg_number, a.customer_name, a.sa_name, NULL
    FROM a WHERE a.customer_group IS NULL
  UNION ALL
  SELECT 'job_card_format', 'Wrong-looking job card no.', 'Advisor', a.id, a.job_card_no, a.reg_number, a.customer_name, a.sa_name, a.job_card_no
    FROM a WHERE NOT public.bodyshop_job_card_no_ok(a.job_card_no)
  UNION ALL
  SELECT 'customer_name', 'Wrong-looking customer name', 'Advisor', a.id, a.job_card_no, a.reg_number, a.customer_name, a.sa_name,
         public.bodyshop_customer_name_check(a.customer_name, a.customer_group)
    FROM a WHERE public.bodyshop_customer_name_check(a.customer_name, a.customer_group) <> 'ok'
  UNION ALL
  SELECT 'reg_format', 'Wrong-looking registration no.', 'Advisor', a.id, a.job_card_no, a.reg_number, a.customer_name, a.sa_name, a.reg_number
    FROM a WHERE NOT public.bodyshop_reg_number_ok(a.reg_number)
  UNION ALL
  SELECT 'reg_duplicate', 'Same car on two active cards', 'Advisor', a.id, a.job_card_no, a.reg_number, a.customer_name, a.sa_name,
         d.n || ' active cards'
    FROM a JOIN (
      SELECT regexp_replace(upper(reg_number), '[^A-Z0-9]', '', 'g') r, count(*) n FROM a
       WHERE coalesce(reg_number, '') <> '' GROUP BY 1 HAVING count(*) > 1
    ) d ON d.r = regexp_replace(upper(a.reg_number), '[^A-Z0-9]', '', 'g')
  UNION ALL
  SELECT 'old_stage_7', 'Step skipped (old card at Estimation Approval)', 'Advisor', a.id, a.job_card_no, a.reg_number, a.customer_name, a.sa_name,
         'Was at old stage 7; finish step 2'
    FROM a WHERE coalesce(a.operational_stage, a.current_stage) = 7
  UNION ALL
  SELECT 'claim_vs_visof', 'Claim no. differs from VISOF import', 'Insurance coordinator', m.repair_card_id, m.job_card_no, m.reg_number,
         m.customer_name, m.sa_name, coalesce(m.card_claim, '—') || ' vs ' || coalesce(m.import_claim, '—')
    FROM public.list_bodyshop_claim_intimation_mismatch(p_branch) m
    JOIN a ON a.id = m.repair_card_id
  UNION ALL
  -- invoice saved on the card differs from the latest live DMS invoice by more than ₹1
  SELECT 'invoice_vs_dms', 'Invoice ≠ DMS invoice', 'Accounts', a.id, a.job_card_no, a.reg_number, a.customer_name, a.sa_name,
         '₹' || to_char(st.invoice_amount, 'FM99,99,99,990') || ' vs DMS ₹' || to_char(d.total_invoice_amount, 'FM99,99,99,990')
    FROM a
    JOIN LATERAL (SELECT x.invoice_amount FROM public.bodyshop_settlements x WHERE x.repair_card_id = a.id
                   ORDER BY x.updated_at DESC NULLS LAST LIMIT 1) st ON st.invoice_amount IS NOT NULL
    JOIN LATERAL public.bodyshop_latest_live_dms_invoice(a.job_card_no) d ON d.total_invoice_amount IS NOT NULL
   WHERE abs(st.invoice_amount - d.total_invoice_amount) > 1
  UNION ALL
  -- phase 7: a DO email from the insurance mailbox feed (last 30 days) whose claim no. matches no repair card.
  -- No card to open, so repair_card_id is NULL. Reads insurance_recon_events as the signed-in user
  -- (its RLS: Accounts, Recovery, admin).
  SELECT 'do_email_unmatched', 'DO email not matched to a car', 'Accounts', NULL::integer, NULL::text, e.vehicle, e.insured_name, NULL::text,
         'Claim ' || coalesce(e.claim_raw, e.claim_norm) || coalesce(' · ' || e.insurer, '')
           || coalesce(' · DO ₹' || to_char(e.do_amount_inr, 'FM99,99,99,990'), '')
           || coalesce(' · email ' || to_char(e.email_date_ist, 'DD Mon'), '')
    FROM (SELECT DISTINCT ON (x.claim_norm) x.*
            FROM public.insurance_recon_events x
           WHERE x.event_type = 'insurance_do' AND x.claim_norm IS NOT NULL AND NOT x.excluded_from_post
             AND coalesce(x.email_date_ist, x.ingested_at::date) >= current_date - 30
           ORDER BY x.claim_norm, x.ingested_at DESC) e
   WHERE p_branch IS NULL
     AND coalesce((SELECT (cfg.do_email->>'unmatched_to_problems')::boolean FROM public.bodyshop_step_config cfg WHERE cfg.id = 1), true)
     AND NOT EXISTS (SELECT 1 FROM public.insurance_recon_claim_status s WHERE s.match_key = e.match_key AND s.repair_card_id IS NOT NULL)
     AND NOT EXISTS (SELECT 1 FROM public.bodyshop_repair_cards c
                      WHERE public.normalize_insurance_claim_no(c.claim_intimation_no) = e.claim_norm)
$$;

-- Grants: RPCs for signed-in users only.
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'bodyshop_step_for_stage(integer, text)',
    'bodyshop_step_applies(integer, text)',
    'bodyshop_step_neighbour(integer, text, integer)',
    'bodyshop_my_step_roles()',
    'bodyshop_is_step_manager()',
    'bodyshop_working_minutes(timestamptz, timestamptz)',
    'bodyshop_add_working_minutes(timestamptz, integer)',
    'bodyshop_card_held_working_minutes(integer, timestamptz, timestamptz)',
    'bodyshop_step_timing(integer, timestamptz)',
    'bodyshop_job_card_no_ok(text)',
    'bodyshop_reg_number_ok(text)',
    'bodyshop_customer_name_check(text, text)',
    'bodyshop_step_checklist(integer, integer)',
    'bodyshop_step_missing(integer, integer)',
    'bodyshop_step_board(integer[])',
    'bodyshop_move_step(integer, text, text, text)',
    'bodyshop_step_tick_item(integer, integer, text, boolean, text, text)',
    'bodyshop_set_hold(integer, text, text)',
    'bodyshop_clear_hold(integer)',
    'bodyshop_change_promised_delivery(integer, timestamptz, text)',
    'bodyshop_set_customer_told_share(integer, numeric)',
    'bodyshop_update_step_settings(integer, integer, text[], jsonb, text[])',
    'bodyshop_update_step_config(jsonb)',
    'bodyshop_step_data_problems(text)',
    'bodyshop_save_short_payment(integer, jsonb)',
    'bodyshop_save_invoice_extras(integer, numeric, numeric)',
    'bodyshop_step_can_act(integer, integer)',
    'bodyshop_step_accounts_move_on(integer, integer, integer, text)',
    -- called by the invoker RPCs above; they only return true/false per checklist item
    'bodyshop_step_item_auto(public.bodyshop_repair_cards, text)',
    'bodyshop_step_missing_for_card(public.bodyshop_repair_cards, integer)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated, service_role', f);
  END LOOP;
  -- internal helpers: no direct client access
  FOREACH f IN ARRAY ARRAY[
    'bodyshop_refresh_step_status(integer)',
    'bodyshop_short_payment_state(integer)'   -- amounts of any card; only the gate and the save call it
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO service_role', f);
  END LOOP;
END $$;

-- ── 11. Backfill ─────────────────────────────────────────────────────────────
-- Runs with the card's app triggers paused: no updated_at bump, no stage/projection/push
-- triggers, no WhatsApp. History rows are written explicitly below.
ALTER TABLE public.bodyshop_repair_cards DISABLE TRIGGER USER;

-- payment_type / customer_group from legacy customer_type (NULL stays NULL → "Data problems")
UPDATE public.bodyshop_repair_cards SET
  payment_type = CASE lower(btrim(coalesce(customer_type, '')))
                   WHEN 'individual' THEN 'insurance' WHEN 'firm' THEN 'insurance'
                   WHEN 'cash' THEN 'cash' WHEN 'foc' THEN 'foc' END,
  customer_group = CASE lower(btrim(coalesce(customer_type, '')))
                   WHEN 'individual' THEN 'individual' WHEN 'firm' THEN 'firm' END
WHERE payment_type IS NULL AND customer_group IS NULL;

-- step from the old stage; step_started_at = when the card entered its current step
-- (first stage-history row after the last row that belonged to another step).
UPDATE public.bodyshop_repair_cards
   SET step = public.bodyshop_step_for_stage(coalesce(operational_stage, current_stage), payment_type)
 WHERE step IS NULL;

UPDATE public.bodyshop_repair_cards b
   SET step_started_at = coalesce(e.at, lo.at, b.received_at, b.created_at)
  FROM public.bodyshop_repair_cards x
  LEFT JOIN LATERAL (
    SELECT max(h.created_at) AS at FROM public.bodyshop_repair_card_stage_history h
     WHERE h.repair_card_id = x.id
       AND public.bodyshop_step_for_stage(h.to_stage, x.payment_type) IS DISTINCT FROM x.step
  ) lo ON true
  LEFT JOIN LATERAL (
    SELECT min(h.created_at) AS at FROM public.bodyshop_repair_card_stage_history h
     WHERE h.repair_card_id = x.id
       AND public.bodyshop_step_for_stage(h.to_stage, x.payment_type) = x.step
       AND (lo.at IS NULL OR h.created_at > lo.at)
  ) e ON true
 WHERE b.id = x.id AND b.step_started_at IS NULL;

ALTER TABLE public.bodyshop_repair_cards ENABLE TRIGGER USER;

INSERT INTO public.bodyshop_step_moves (repair_card_id, from_step, to_step, direction, reason, source, created_at)
SELECT b.id, NULL, b.step, 'initial',
       'Repair Tracker 9 steps: mapped from old stage ' || coalesce(b.operational_stage, b.current_stage),
       'migration', now()
FROM public.bodyshop_repair_cards b
WHERE b.step IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM public.bodyshop_step_moves m WHERE m.repair_card_id = b.id);

COMMIT;
