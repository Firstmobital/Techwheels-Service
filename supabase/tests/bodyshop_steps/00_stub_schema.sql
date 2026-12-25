-- =============================================================================
-- Bodyshop steps v1 — STUB schema for LOCAL plain-Postgres testing only.
-- NEVER run against production. Tables are copied from supabase/backups/full_metadata.sql
-- (12 Dec 2026); app functions the migration depends on are minimal stand-ins.
-- =============================================================================
\set ON_ERROR_STOP 1
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
END $$;
CREATE SCHEMA IF NOT EXISTS auth;
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT nullif(nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub', '')::uuid $$;
GRANT USAGE ON SCHEMA auth TO authenticated, anon, service_role;
GRANT USAGE ON SCHEMA public TO authenticated, anon, service_role;
CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb) $$;
CREATE OR REPLACE FUNCTION public.my_dealer_code() RETURNS text LANGUAGE sql STABLE AS $$ SELECT 'MBTPLT'::text $$;

CREATE TABLE public.bodyshop_repair_cards (
    id integer NOT NULL,
    job_card_no text NOT NULL,
    reg_number text,
    customer_name text,
    customer_phone text,
    customer_type text,
    branch text,
    sa_employee_code text,
    sa_name text,
    current_stage integer DEFAULT 1 NOT NULL,
    current_stage_name text DEFAULT 'vehicle_receiving'::text NOT NULL,
    overall_status text DEFAULT 'active'::text NOT NULL,
    doc_claim_form boolean DEFAULT false,
    doc_rc boolean DEFAULT false,
    doc_insurance boolean DEFAULT false,
    doc_dl boolean DEFAULT false,
    doc_aadhaar boolean DEFAULT false,
    doc_pan boolean DEFAULT false,
    doc_kyc boolean DEFAULT false,
    doc_gst boolean DEFAULT false,
    doc_company_pan boolean DEFAULT false,
    doc_bank_detail boolean DEFAULT false,
    survey_status text DEFAULT 'pending'::text,
    survey_hold_reason text,
    claim_intimation_no text,
    surveyor_name text,
    surveyor_contact text,
    approved_parts text,
    customer_approved boolean DEFAULT false,
    estimation_by text,
    estimation_at timestamp with time zone,
    estimation_approved_by text,
    denter_name text,
    denter_code text,
    painter_name text,
    painter_code text,
    technician_name text,
    technician_code text,
    floor_status text DEFAULT 'work_inprocess'::text,
    floor_hold_reason text,
    additional_approval text,
    qc_status text DEFAULT 'pending'::text,
    qc_checked_by text,
    qc_checked_at timestamp with time zone,
    qc_fail_reason text,
    reinspection_type text,
    reinspection_by text,
    reinspection_at timestamp with time zone,
    parts_entry_status text DEFAULT 'pending'::text,
    billed_amount numeric(12,2),
    do_status text DEFAULT 'pending'::text,
    do_amount numeric(12,2),
    customer_diff_amount numeric(12,2),
    payment_slip_url text,
    payment_status text DEFAULT 'pending'::text,
    delivery_status text DEFAULT 'pending'::text,
    delivery_marked_by text,
    delivery_marked_at timestamp with time zone,
    received_at timestamp with time zone DEFAULT now(),
    delivered_at timestamp with time zone,
    created_by text,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    insurance_policy_no text,
    insurance_company text,
    insurance_valid_date date,
    location text,
    portal text,
    branch_label text,
    reception_entry_id bigint,
    customer_group_wa_sent_at timestamp with time zone,
    customer_group_wa_sent_by text,
    estimated_amount numeric(12,2),
    survey_date date,
    survay_info_by text,
    survay_info_at timestamp with time zone,
    survay_info_updated_by text,
    survay_info_updated_at timestamp with time zone,
    bodyshop_floor text,
    insurance_type text,
    qc_passed_by text,
    qc_passed_at timestamp with time zone,
    reinspection_status text DEFAULT 'pending'::text,
    do_payment_status text DEFAULT 'pending'::text,
    customer_payment_status text DEFAULT 'pending'::text,
    customer_settlement_kind text,
    doc_rejected_keys jsonb DEFAULT '[]'::jsonb NOT NULL,
    doc_rc_back boolean DEFAULT false NOT NULL,
    doc_dl_back boolean DEFAULT false NOT NULL,
    doc_aadhaar_back boolean DEFAULT false NOT NULL,
    doc_tp_affidavit boolean DEFAULT false NOT NULL,
    bodyshop_floor_since_at timestamp with time zone,
    customer_survey_approval_status text,
    customer_survey_rejection_reason text,
    customer_survey_decided_at timestamp with time zone,
    doc_survey_approval boolean,
    doc_towing_bill boolean DEFAULT false NOT NULL,
    bodyshop_survey_manager_verify_status text,
    bodyshop_survey_manager_verified_by text,
    bodyshop_survey_manager_verified_at timestamp with time zone,
    bodyshop_survey_manager_verify_remark text,
    pre_billing_stages_waived_at timestamp with time zone,
    pre_billing_stages_waived_by text,
    operational_stage smallint,
    promised_delivery_at timestamp with time zone,
    claim_intimated_at timestamp with time zone,
    insurance_approved_amount numeric(14,2),
    insurance_approved_at timestamp with time zone,
    damage_severity text,
    panel_count integer,
    standard_hours numeric(8,2),
    hold_reason_code text,
    hold_started_at timestamp with time zone,
    qc_defect_type text,
    short_settlement_reason text,
    paint_material_amount numeric(14,2),
    consumables_amount numeric(14,2),
    CONSTRAINT bodyshop_repair_cards_customer_payment_status_check CHECK (((customer_payment_status IS NULL) OR (customer_payment_status = ANY (ARRAY['pending'::text, 'partial'::text, 'received'::text, 'not_received'::text])))),
    CONSTRAINT bodyshop_repair_cards_customer_settlement_kind_check CHECK (((customer_settlement_kind IS NULL) OR (customer_settlement_kind = ANY (ARRAY['due'::text, 'refund'::text, 'none'::text])))),
    CONSTRAINT bodyshop_repair_cards_customer_survey_approval_status_check CHECK (((customer_survey_approval_status IS NULL) OR (customer_survey_approval_status = ANY (ARRAY['pending'::text, 'approved'::text, 'rejected'::text])))),
    CONSTRAINT bodyshop_repair_cards_customer_type_check CHECK ((customer_type = ANY (ARRAY['individual'::text, 'firm'::text, 'foc'::text, 'cash'::text]))),
    CONSTRAINT bodyshop_repair_cards_damage_severity_chk CHECK (((damage_severity IS NULL) OR (damage_severity = ANY (ARRAY['minor'::text, 'medium'::text, 'major'::text, 'total_loss'::text])))),
    CONSTRAINT bodyshop_repair_cards_delivery_status_check CHECK ((delivery_status = ANY (ARRAY['pending'::text, 'done'::text]))),
    CONSTRAINT bodyshop_repair_cards_do_payment_status_check CHECK (((do_payment_status IS NULL) OR (do_payment_status = ANY (ARRAY['pending'::text, 'partial'::text, 'received'::text, 'not_received'::text])))),
    CONSTRAINT bodyshop_repair_cards_do_status_check CHECK ((do_status = ANY (ARRAY['pending'::text, 'received'::text, 'not_received'::text]))),
    CONSTRAINT bodyshop_repair_cards_estimated_amount_non_negative CHECK (((estimated_amount IS NULL) OR (estimated_amount >= (0)::numeric))),
    CONSTRAINT bodyshop_repair_cards_floor_status_check CHECK ((floor_status = ANY (ARRAY['work_inprocess'::text, 'hold'::text, 'completed'::text]))),
    CONSTRAINT bodyshop_repair_cards_hold_reason_code_chk CHECK (((hold_reason_code IS NULL) OR (hold_reason_code = ANY (ARRAY['parts'::text, 'insurance_approval'::text, 'customer_approval'::text, 'surveyor'::text, 'payment'::text, 'other'::text])))),
    CONSTRAINT bodyshop_repair_cards_insurance_type_check CHECK (((insurance_type IS NULL) OR (insurance_type = ANY (ARRAY['TMI'::text, 'Non-TMI'::text])))),
    CONSTRAINT bodyshop_repair_cards_overall_status_check CHECK ((overall_status = ANY (ARRAY['active'::text, 'delivered'::text, 'cancelled'::text]))),
    CONSTRAINT bodyshop_repair_cards_panel_count_chk CHECK (((panel_count IS NULL) OR ((panel_count >= 0) AND (panel_count <= 60)))),
    CONSTRAINT bodyshop_repair_cards_parts_entry_status_check CHECK ((parts_entry_status = ANY (ARRAY['pending'::text, 'entered'::text, 'billed'::text]))),
    CONSTRAINT bodyshop_repair_cards_payment_status_check CHECK ((payment_status = ANY (ARRAY['pending'::text, 'partial'::text, 'received'::text, 'not_received'::text]))),
    CONSTRAINT bodyshop_repair_cards_portal_check CHECK (((portal IS NULL) OR (portal = ANY (ARRAY['EV'::text, 'PV'::text])))),
    CONSTRAINT bodyshop_repair_cards_qc_defect_type_chk CHECK (((qc_defect_type IS NULL) OR (qc_defect_type = ANY (ARRAY['colour_mismatch'::text, 'dust'::text, 'orange_peel'::text, 'runs_sags'::text, 'denting_finish'::text, 'fitting_gap'::text, 'other'::text])))),
    CONSTRAINT bodyshop_repair_cards_qc_pass_fields_check CHECK ((((qc_status = 'pass'::text) AND (qc_passed_by IS NOT NULL) AND (qc_passed_at IS NOT NULL)) OR (qc_status <> 'pass'::text))),
    CONSTRAINT bodyshop_repair_cards_qc_status_check CHECK ((qc_status = ANY (ARRAY['pending'::text, 'pass'::text, 'fail'::text]))),
    CONSTRAINT bodyshop_repair_cards_reinspection_status_check CHECK ((reinspection_status = ANY (ARRAY['pending'::text, 'completed'::text]))),
    CONSTRAINT bodyshop_repair_cards_reinspection_type_check CHECK (((reinspection_type IS NULL) OR (reinspection_type = ANY (ARRAY['floor_incharge'::text, 'surveyor'::text, 'other'::text])))),
    CONSTRAINT bodyshop_repair_cards_survey_manager_verify_status_check CHECK (((bodyshop_survey_manager_verify_status IS NULL) OR (bodyshop_survey_manager_verify_status = ANY (ARRAY['pending'::text, 'verified'::text, 'rejected'::text])))),
    CONSTRAINT bodyshop_repair_cards_survey_status_check CHECK ((survey_status = ANY (ARRAY['pending'::text, 'hold'::text, 'approved'::text])))
);

CREATE SEQUENCE public.bodyshop_repair_cards_id_seq; ALTER TABLE public.bodyshop_repair_cards ALTER COLUMN id SET DEFAULT nextval('public.bodyshop_repair_cards_id_seq'); ALTER TABLE public.bodyshop_repair_cards ADD PRIMARY KEY (id);

CREATE TABLE public.bodyshop_repair_card_stage_history (
    id bigint NOT NULL,
    repair_card_id integer NOT NULL,
    from_stage integer,
    to_stage integer NOT NULL,
    source text NOT NULL,
    reason text,
    actor uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE SEQUENCE public.bodyshop_repair_card_stage_history_id_seq; ALTER TABLE public.bodyshop_repair_card_stage_history ALTER COLUMN id SET DEFAULT nextval('public.bodyshop_repair_card_stage_history_id_seq'); ALTER TABLE public.bodyshop_repair_card_stage_history ADD PRIMARY KEY (id);

CREATE TABLE public.bodyshop_hold_events (
    id bigint NOT NULL,
    repair_card_id integer NOT NULL,
    reason_code text NOT NULL,
    started_at timestamp with time zone DEFAULT now() NOT NULL,
    ended_at timestamp with time zone,
    actor uuid DEFAULT auth.uid(),
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE SEQUENCE public.bodyshop_hold_events_id_seq; ALTER TABLE public.bodyshop_hold_events ALTER COLUMN id SET DEFAULT nextval('public.bodyshop_hold_events_id_seq'); ALTER TABLE public.bodyshop_hold_events ADD PRIMARY KEY (id);

CREATE TABLE public.bodyshop_intake_vehicle_photos (
    id bigint NOT NULL,
    dealer_code text DEFAULT public.my_dealer_code() NOT NULL,
    reception_entry_id bigint NOT NULL,
    job_card_no text NOT NULL,
    reg_number text NOT NULL,
    customer_type text NOT NULL,
    storage_bucket text DEFAULT 'autodoc'::text NOT NULL,
    storage_path text NOT NULL,
    drive_url text,
    drive_file_id text,
    file_name text,
    content_type text,
    file_size_bytes bigint,
    uploaded_by text DEFAULT COALESCE((auth.jwt() ->> 'email'::text), (auth.uid())::text, 'system'::text) NOT NULL,
    uploaded_at timestamp with time zone DEFAULT now() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    repair_card_id integer NOT NULL,
    CONSTRAINT bodyshop_intake_vehicle_photos_content_type_image_check CHECK (((content_type IS NULL) OR (content_type ~~ 'image/%'::text))),
    CONSTRAINT bodyshop_intake_vehicle_photos_customer_type_check CHECK ((customer_type = ANY (ARRAY['individual'::text, 'firm'::text, 'foc'::text, 'cash'::text]))),
    CONSTRAINT bodyshop_intake_vehicle_photos_file_size_non_negative_check CHECK (((file_size_bytes IS NULL) OR (file_size_bytes >= 0))),
    CONSTRAINT bodyshop_intake_vehicle_photos_job_card_no_not_blank CHECK ((length(btrim(job_card_no)) > 0)),
    CONSTRAINT bodyshop_intake_vehicle_photos_reg_number_not_blank CHECK ((length(btrim(reg_number)) > 0)),
    CONSTRAINT bodyshop_intake_vehicle_photos_storage_path_not_blank CHECK ((length(btrim(storage_path)) > 0))
);

CREATE SEQUENCE public.bodyshop_intake_vehicle_photos_id_seq; ALTER TABLE public.bodyshop_intake_vehicle_photos ALTER COLUMN id SET DEFAULT nextval('public.bodyshop_intake_vehicle_photos_id_seq'); ALTER TABLE public.bodyshop_intake_vehicle_photos ADD PRIMARY KEY (id);

CREATE TABLE public.bodyshop_parts_requests (
    id bigint NOT NULL,
    repair_card_id integer NOT NULL,
    part_number text,
    part_description text NOT NULL,
    quantity numeric(10,2) DEFAULT 1 NOT NULL,
    source text DEFAULT 'order'::text NOT NULL,
    ordered_at timestamp with time zone DEFAULT now() NOT NULL,
    eta_date date,
    received_at timestamp with time zone,
    status text DEFAULT 'ordered'::text NOT NULL,
    remarks text,
    created_by uuid DEFAULT auth.uid(),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT bodyshop_parts_requests_quantity_check CHECK ((quantity > (0)::numeric)),
    CONSTRAINT bodyshop_parts_requests_source_check CHECK ((source = ANY (ARRAY['stock'::text, 'order'::text]))),
    CONSTRAINT bodyshop_parts_requests_status_check CHECK ((status = ANY (ARRAY['ordered'::text, 'received'::text, 'cancelled'::text])))
);

CREATE SEQUENCE public.bodyshop_parts_requests_id_seq; ALTER TABLE public.bodyshop_parts_requests ALTER COLUMN id SET DEFAULT nextval('public.bodyshop_parts_requests_id_seq'); ALTER TABLE public.bodyshop_parts_requests ADD PRIMARY KEY (id);

CREATE TABLE public.bodyshop_settlements (
    id bigint NOT NULL,
    repair_card_id integer NOT NULL,
    job_card_no text NOT NULL,
    invoice_number text,
    invoice_date date,
    invoice_amount numeric(14,2),
    invoice_labour_amount numeric(14,2),
    invoice_spares_amount numeric(14,2),
    invoice_account text,
    do_amount numeric(14,2),
    do_status text DEFAULT 'pending'::text,
    do_reference text,
    customer_diff_amount numeric(14,2),
    customer_settlement_kind text,
    do_released_amount numeric(14,2) DEFAULT 0 NOT NULL,
    insurance_due_amount numeric(14,2),
    customer_posted_amount numeric(14,2) DEFAULT 0 NOT NULL,
    customer_remaining_amount numeric(14,2),
    outstanding_amount numeric(14,2),
    do_payment_status text DEFAULT 'pending'::text NOT NULL,
    customer_payment_status text DEFAULT 'pending'::text NOT NULL,
    derived_payment_status text DEFAULT 'pending'::text NOT NULL,
    do_not_received boolean DEFAULT false NOT NULL,
    customer_not_received boolean DEFAULT false NOT NULL,
    invoice_source text,
    needs_accounts_review boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    created_by text,
    updated_by text,
    do_recovery_remark text,
    invoice_amount_variance_reason text,
    invoice_dms_amount_at_save numeric(14,2),
    accounts_review_flagged_by text,
    CONSTRAINT bodyshop_settlements_cust_pay_check CHECK ((customer_payment_status = ANY (ARRAY['pending'::text, 'partial'::text, 'received'::text, 'not_received'::text]))),
    CONSTRAINT bodyshop_settlements_do_pay_check CHECK ((do_payment_status = ANY (ARRAY['pending'::text, 'partial'::text, 'received'::text, 'not_received'::text]))),
    CONSTRAINT bodyshop_settlements_do_status_check CHECK (((do_status IS NULL) OR (do_status = ANY (ARRAY['pending'::text, 'received'::text, 'not_received'::text])))),
    CONSTRAINT bodyshop_settlements_invoice_source_check CHECK (((invoice_source IS NULL) OR (invoice_source = ANY (ARRAY['psf_revenue_dms'::text, 'manual'::text])))),
    CONSTRAINT bodyshop_settlements_kind_check CHECK (((customer_settlement_kind IS NULL) OR (customer_settlement_kind = ANY (ARRAY['due'::text, 'refund'::text, 'none'::text])))),
    CONSTRAINT bodyshop_settlements_overall_pay_check CHECK ((derived_payment_status = ANY (ARRAY['pending'::text, 'partial'::text, 'received'::text, 'not_received'::text])))
);

CREATE SEQUENCE public.bodyshop_settlements_id_seq; ALTER TABLE public.bodyshop_settlements ALTER COLUMN id SET DEFAULT nextval('public.bodyshop_settlements_id_seq'); ALTER TABLE public.bodyshop_settlements ADD PRIMARY KEY (id);

-- ── minimal stand-ins ────────────────────────────────────────────────────────
CREATE TABLE public.bodyshop_assignments (
  id bigserial PRIMARY KEY, repair_card_id integer, job_card_number text,
  is_active boolean NOT NULL DEFAULT true, bs_floor_completed_at timestamptz,
  supervisor_employee_code text, supervisor_employee_name text, supervisor_work_status text, supervisor_out_ts timestamptz,
  dentor_employee_code text, dentor_employee_name text, dentor_work_status text, dentor_out_ts timestamptz,
  dentor_helper_employee_code text, dentor_helper_employee_name text, dentor_helper_work_status text, dentor_helper_out_ts timestamptz,
  painter_employee_code text, painter_employee_name text, painter_work_status text, painter_out_ts timestamptz,
  painter_helper_employee_code text, painter_helper_employee_name text, painter_helper_work_status text, painter_helper_out_ts timestamptz,
  technician_employee_code text, technician_employee_name text, technician_work_status text, technician_out_ts timestamptz,
  electrician_employee_code text, electrician_employee_name text, electrician_work_status text, electrician_out_ts timestamptz,
  rubbing_employee_code text, rubbing_employee_name text, rubbing_work_status text, rubbing_out_ts timestamptz,
  det_employee_code text, det_employee_name text, det_work_status text, det_out_ts timestamptz);
ALTER TABLE public.bodyshop_assignments
  ADD COLUMN supervisor_in_ts timestamptz,
  ADD COLUMN dentor_in_ts timestamptz,
  ADD COLUMN dentor_helper_in_ts timestamptz,
  ADD COLUMN painter_in_ts timestamptz,
  ADD COLUMN painter_helper_in_ts timestamptz,
  ADD COLUMN technician_in_ts timestamptz,
  ADD COLUMN electrician_in_ts timestamptz,
  ADD COLUMN rubbing_in_ts timestamptz,
  ADD COLUMN det_in_ts timestamptz;
-- floor helpers as in production
CREATE OR REPLACE FUNCTION public._bodyshop_floor_role_slot_active(p_code text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT coalesce(upper(trim(p_code)), '') <> '' AND upper(trim(p_code)) <> 'NOT_REQUIRED' $$;
CREATE TABLE public.test_employee_links (user_id uuid, employee_code text);
CREATE OR REPLACE FUNCTION public.my_employee_code() RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT employee_code FROM public.test_employee_links WHERE user_id = auth.uid() LIMIT 1 $$;
CREATE TABLE public.bodyshop_floor_worker_role_qc (
  id bigserial PRIMARY KEY, job_card_number text, repair_card_id bigint, floor_role text, employee_code text,
  qc_status text, fail_reason text, checked_at timestamptz);
CREATE TABLE public.bodyshop_settlement_lines (
  id bigserial PRIMARY KEY, settlement_id bigint, repair_card_id integer, party text, line_type text,
  amount numeric, txn_date date, is_reversed boolean NOT NULL DEFAULT false);
CREATE TABLE public.accounts_gatepasses (
  id bigserial PRIMARY KEY, gp_number text, reception_entry_id bigint, cancelled_at timestamptz);
CREATE TABLE public.users (id uuid PRIMARY KEY, role text, is_active boolean DEFAULT true, full_name text);
CREATE TABLE public.test_permissions (user_id uuid, module text, can_view boolean, can_modify boolean);
CREATE TABLE public.test_employee_roles (user_id uuid, role text);

CREATE OR REPLACE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT EXISTS (SELECT 1 FROM public.users WHERE id = auth.uid() AND is_active AND role IN ('admin','super_admin')) $$;
CREATE OR REPLACE FUNCTION public.has_module_view(p_module text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT public.is_admin() OR EXISTS (SELECT 1 FROM public.test_permissions WHERE user_id = auth.uid() AND module = p_module AND can_view) $$;
CREATE OR REPLACE FUNCTION public.has_module_modify(p_module text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT public.is_admin() OR EXISTS (SELECT 1 FROM public.test_permissions WHERE user_id = auth.uid() AND module = p_module AND can_modify) $$;
-- billing capture (prod: modify, or EDP in the bodyshop with view, dealer-scoped) and live DMS invoice
CREATE TABLE public.test_dms_invoices (job_card_no text, total_invoice_amount numeric);
CREATE OR REPLACE FUNCTION public.bodyshop_latest_live_dms_invoice(p_job_card_no text)
RETURNS TABLE(invoice_number text, invoice_date date, total_invoice_amount numeric, account text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT 'INV-1', current_date, d.total_invoice_amount, 'CUSTOMER' FROM public.test_dms_invoices d
   WHERE upper(btrim(d.job_card_no)) = upper(btrim(p_job_card_no)) LIMIT 1 $$;
CREATE OR REPLACE FUNCTION public.bodyshop_settlement_can_capture_billing(p_repair_card_id integer)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT public.has_module_modify('bodyshop_repair')
      OR (public.has_module_view('bodyshop_repair')
          AND EXISTS (SELECT 1 FROM public.test_employee_roles r WHERE r.user_id = auth.uid() AND upper(r.role) = 'EDP')
          AND EXISTS (SELECT 1 FROM public.bodyshop_repair_cards c WHERE c.id = p_repair_card_id AND c.branch = 'JP1')) $$;

CREATE OR REPLACE FUNCTION public.get_my_bodyshop_employee_scope()
RETURNS TABLE(employee_code text, department text, role text, location text, fuel_type text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT 'E1', 'BODYSHOP', r.role, 'JP1', 'PV' FROM public.test_employee_roles r WHERE r.user_id = auth.uid() $$;
CREATE OR REPLACE FUNCTION public.bodyshop_promised_delivery_ok(p_card public.bodyshop_repair_cards) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT p_card.promised_delivery_at IS NOT NULL $$;
CREATE OR REPLACE FUNCTION public.bodyshop_v2_aa_state(p_card public.bodyshop_repair_cards, OUT requested boolean, OUT done boolean) LANGUAGE sql STABLE AS $$
  SELECT coalesce(p_card.additional_approval, '') <> '', coalesce(p_card.additional_approval, '') IN ('', 'done') $$;
CREATE OR REPLACE FUNCTION public.list_bodyshop_claim_intimation_mismatch(p_branch text DEFAULT NULL)
RETURNS TABLE(repair_card_id integer, job_card_no text, reg_number text, customer_name text, branch text, sa_name text, card_claim text,
  import_claim text, batch_label text, import_result_status text, import_row_id bigint, issue_type text, recon_on_import boolean,
  recon_on_card boolean, recon_flag text)
LANGUAGE sql STABLE AS $$ SELECT NULL::integer, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL::bigint, NULL, NULL::boolean, NULL::boolean, NULL WHERE false $$;

-- existing production triggers the migration interacts with (copied)
CREATE OR REPLACE FUNCTION public.trg_bodyshop_hold_events() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.hold_reason_code IS NOT DISTINCT FROM OLD.hold_reason_code THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND OLD.hold_reason_code IS NOT NULL THEN
    UPDATE public.bodyshop_hold_events SET ended_at = now() WHERE repair_card_id = NEW.id AND ended_at IS NULL;
  END IF;
  IF NEW.hold_reason_code IS NOT NULL THEN
    INSERT INTO public.bodyshop_hold_events (repair_card_id, reason_code, started_at) VALUES (NEW.id, NEW.hold_reason_code, COALESCE(NEW.hold_started_at, now()));
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER bodyshop_hold_events_trg AFTER INSERT OR UPDATE OF hold_reason_code ON public.bodyshop_repair_cards
  FOR EACH ROW EXECUTE FUNCTION public.trg_bodyshop_hold_events();

-- simple card RLS: visible/updatable when the user may view/modify bodyshop_repair and branch = 'JP1'
ALTER TABLE public.bodyshop_repair_cards ENABLE ROW LEVEL SECURITY;
CREATE POLICY t_sel ON public.bodyshop_repair_cards FOR SELECT TO authenticated USING (public.has_module_view('bodyshop_repair') AND branch = 'JP1');
CREATE POLICY t_upd ON public.bodyshop_repair_cards FOR UPDATE TO authenticated
  USING (public.has_module_modify('bodyshop_repair') AND branch = 'JP1') WITH CHECK (branch = 'JP1');
GRANT SELECT, UPDATE ON public.bodyshop_repair_cards TO authenticated;
GRANT SELECT ON public.bodyshop_hold_events, public.bodyshop_settlements, public.bodyshop_intake_vehicle_photos,
  public.bodyshop_parts_requests, public.bodyshop_assignments, public.accounts_gatepasses,
  public.bodyshop_floor_worker_role_qc, public.bodyshop_settlement_lines TO authenticated;

-- stand-in for the production updated_at trigger (the backfill must not bump it)
CREATE OR REPLACE FUNCTION public.t_touch_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN NEW.updated_at := clock_timestamp(); RETURN NEW; END $$;
CREATE TRIGGER t_touch_updated_at BEFORE UPDATE ON public.bodyshop_repair_cards FOR EACH ROW EXECUTE FUNCTION public.t_touch_updated_at();

-- ── phase 7 stand-ins (shapes copied from production, 12 Dec 2026) ───────────
CREATE TABLE auth.users (id uuid PRIMARY KEY, phone text);
CREATE TABLE public.employee_master (id bigserial PRIMARY KEY, employee_code text, employee_name text, department text,
  role text, is_active boolean DEFAULT true, mobile_no text);
CREATE TABLE public.user_employee_links (user_id uuid, employee_code text, dealer_code text, is_active boolean DEFAULT true);
CREATE TABLE public.wa_agent_config (id integer PRIMARY KEY, meta_phone_number_id text, meta_access_token text,
  openai_api_key text, sa_whatsapp_number text, escalation_phone text);
INSERT INTO public.wa_agent_config (id) VALUES (1);
CREATE TABLE public.wa_templates (id bigserial PRIMARY KEY, name text NOT NULL UNIQUE, display_name text NOT NULL,
  category text NOT NULL, language text NOT NULL, status text NOT NULL, meta_template_id text, rejection_reason text,
  header_type text, header_text text, body_text text NOT NULL, footer_text text, buttons jsonb, variable_examples jsonb,
  campaign_type text, submitted_at timestamptz, approved_at timestamptz, created_at timestamptz DEFAULT now(), updated_at timestamptz);
CREATE TABLE public.device_push_tokens (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), audience text NOT NULL, user_id uuid,
  phone_10 text, device_token text NOT NULL, token_provider text NOT NULL DEFAULT 'expo', is_active boolean NOT NULL DEFAULT true);
CREATE TABLE public.customer_push_outbox (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event_key text NOT NULL,
  token_id uuid NOT NULL REFERENCES public.device_push_tokens(id) ON DELETE CASCADE, title text NOT NULL, body text NOT NULL,
  data jsonb NOT NULL DEFAULT '{}'::jsonb, status text NOT NULL DEFAULT 'pending', error_text text,
  created_at timestamptz NOT NULL DEFAULT now(), sent_at timestamptz, UNIQUE (event_key, token_id));
CREATE TABLE public.test_push_pokes (n serial, at timestamptz DEFAULT now());
-- live: last 10 digits of the card phone, else the reception entry's owner phone (stub: card phone only)
CREATE OR REPLACE FUNCTION public.customer_push_resolve_phone_10(p_reg_number text, p_customer_phone text DEFAULT NULL)
RETURNS text LANGUAGE sql STABLE AS $$
  SELECT nullif(right(regexp_replace(coalesce(p_customer_phone, ''), '\D', '', 'g'), 10), '') $$;
CREATE OR REPLACE FUNCTION public.invoke_send_chat_push() RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS $$
  INSERT INTO public.test_push_pokes DEFAULT VALUES $$;
CREATE OR REPLACE FUNCTION public.normalize_insurance_claim_no(p_claim text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN nullif(btrim(p_claim), '') IS NULL THEN NULL ELSE upper(regexp_replace(btrim(p_claim), '[^0-9A-Za-z]', '', 'g')) END $$;
CREATE TABLE public.insurance_recon_events (id bigserial PRIMARY KEY, source_event_id text NOT NULL UNIQUE, event_type text NOT NULL,
  ingested_at timestamptz NOT NULL DEFAULT now(), insurer text, claim_raw text, claim_norm text, match_key text, vehicle text,
  insured_name text, payment_date date, email_date_ist date, do_amount_inr numeric(14,2), email_subject text,
  excluded_from_post boolean NOT NULL DEFAULT false, payload jsonb NOT NULL DEFAULT '{}'::jsonb);
CREATE TABLE public.insurance_recon_claim_status (match_key text PRIMARY KEY, repair_card_id integer, mail_do_inr numeric);
GRANT SELECT ON public.insurance_recon_events, public.insurance_recon_claim_status TO authenticated;
CREATE TABLE public.bodyshop_repair_card_documents (id bigserial PRIMARY KEY, dealer_code text, repair_card_id bigint,
  reception_entry_id bigint, reg_number text, doc_key text, storage_bucket text, storage_path text, file_name text,
  content_type text, file_size_bytes bigint, drive_url text, drive_file_id text, uploaded_by text, uploaded_at timestamptz DEFAULT now(),
  created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(),
  -- same list as production (full_metadata.sql); DBL-0209 widens it with doc_invoice
  CONSTRAINT bodyshop_repair_card_documents_doc_key_check CHECK ((doc_key = ANY (ARRAY['doc_claim_form'::text, 'doc_rc'::text, 'doc_rc_back'::text, 'doc_insurance'::text, 'doc_dl'::text, 'doc_dl_back'::text, 'doc_aadhaar'::text, 'doc_aadhaar_back'::text, 'doc_pan'::text, 'doc_kyc'::text, 'doc_gst'::text, 'doc_company_pan'::text, 'doc_bank_detail'::text, 'doc_tp_affidavit'::text, 'doc_towing_bill'::text, 'doc_estimate'::text, 'doc_survey_approval'::text, 'doc_job_card'::text, 'job_card'::text]))));
CREATE UNIQUE INDEX ux_bodyshop_repair_card_documents_card_doc_key ON public.bodyshop_repair_card_documents (repair_card_id, doc_key);
GRANT SELECT ON public.bodyshop_repair_card_documents TO authenticated;

-- DBL-0209 stand-in: surveyor list (production RLS lets bodyshop users read it)
CREATE TABLE public.settings_bodyshop_surveyors (id bigserial PRIMARY KEY, dealer_code text DEFAULT 'JP1',
  surveyor_name text NOT NULL, surveyor_contact_number text NOT NULL, surveyor_email text,
  created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
GRANT SELECT ON public.settings_bodyshop_surveyors TO authenticated;

-- ── floor v2 stand-ins (shapes copied from production, 13 Dec 2026) ──────────
ALTER TABLE public.bodyshop_assignments
  ADD COLUMN assigned_at timestamptz, ADD COLUMN assigned_by text, ADD COLUMN created_at timestamptz DEFAULT now(),
  ADD COLUMN updated_at timestamptz DEFAULT now(), ADD COLUMN reception_entry_id bigint, ADD COLUMN dealer_code text,
  ADD COLUMN bs_floor_completed_by text, ADD COLUMN bs_floor_reopen_count integer, ADD COLUMN bs_floor_last_reopened_at timestamptz,
  ADD COLUMN bs_floor_last_reopen_reason text, ADD COLUMN supervisor_remark text, ADD COLUMN supervisor_completed_by text,
  ADD COLUMN dentor_remark text, ADD COLUMN dentor_completed_by text, ADD COLUMN dentor_helper_remark text, ADD COLUMN dentor_helper_completed_by text,
  ADD COLUMN painter_remark text, ADD COLUMN painter_completed_by text, ADD COLUMN painter_helper_remark text, ADD COLUMN painter_helper_completed_by text,
  ADD COLUMN technician_remark text, ADD COLUMN technician_completed_by text, ADD COLUMN rubbing_remark text, ADD COLUMN rubbing_completed_by text,
  ADD COLUMN edp_employee_code text, ADD COLUMN edp_employee_name text, ADD COLUMN edp_work_status text, ADD COLUMN edp_remark text,
  ADD COLUMN edp_in_ts timestamptz, ADD COLUMN edp_out_ts timestamptz, ADD COLUMN edp_completed_by text;
-- DBL-0306: fitting helper slot (20261231360000 adds these with IF NOT EXISTS; shape as it will be on production)
ALTER TABLE public.bodyshop_assignments
  ADD COLUMN fitting_helper_employee_code text, ADD COLUMN fitting_helper_employee_name text,
  ADD COLUMN fitting_helper_work_status text, ADD COLUMN fitting_helper_remark text,
  ADD COLUMN fitting_helper_in_ts timestamptz, ADD COLUMN fitting_helper_out_ts timestamptz,
  ADD COLUMN fitting_helper_completed_by text;
CREATE UNIQUE INDEX uq_bodyshop_assignments_active_job_card ON public.bodyshop_assignments (upper(btrim(job_card_number))) WHERE is_active;
CREATE TABLE public.bodyshop_floor_support_assignments (
  id bigserial PRIMARY KEY, job_card_number text, support_role text, employee_code text, employee_name text,
  assigned_at timestamptz, assigned_by text, is_active boolean DEFAULT true, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
-- as on production: one active row per job card, role and person
CREATE UNIQUE INDEX uq_bodyshop_floor_support_active_triplet ON public.bodyshop_floor_support_assignments
  (upper(btrim(job_card_number)), upper(btrim(support_role)), upper(btrim(employee_code))) WHERE is_active;
ALTER TABLE public.bodyshop_floor_worker_role_qc ADD COLUMN dealer_code text, ADD COLUMN checked_by_name text,
  ADD COLUMN created_at timestamptz DEFAULT now(), ADD COLUMN updated_at timestamptz DEFAULT now();
-- as on production: dealer code required, one row per job card and role
ALTER TABLE public.bodyshop_floor_worker_role_qc ALTER COLUMN dealer_code SET NOT NULL,
  ADD CONSTRAINT bodyshop_floor_worker_role_qc_jc_role_key UNIQUE (job_card_number, floor_role);
CREATE OR REPLACE FUNCTION public._bodyshop_floor_role_is_finished(p_status text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT lower(coalesce(trim(p_status), '')) IN ('completed', 'not_required') $$;
-- dealer scope stand-ins: everyone in scope unless listed as out of scope
CREATE TABLE public.test_out_of_scope (dealer_code text);
CREATE OR REPLACE FUNCTION public.dealer_code_in_scope(p text) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT NOT EXISTS (SELECT 1 FROM public.test_out_of_scope o WHERE o.dealer_code = p) $$;
CREATE OR REPLACE FUNCTION public.bodyshop_job_card_in_dealer_scope(p text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
CREATE OR REPLACE FUNCTION public.bodyshop_floor_full_editor() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT public.is_admin() $$;
GRANT ALL ON public.bodyshop_assignments, public.bodyshop_floor_support_assignments, public.bodyshop_floor_worker_role_qc TO authenticated;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO authenticated;
