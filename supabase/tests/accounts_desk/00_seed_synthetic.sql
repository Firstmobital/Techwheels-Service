-- =============================================================================
-- Accounts desk v2 — synthetic seed for LOCAL testing only.
-- NEVER run against production. All names, phones and numbers are fake.
--
-- Shape mirrors production (Dec 2026): ~12k reception entries, ~4.5k mechanical
-- invoices (≈18% billed ₹0), ~5k payment lines incl. DISCOUNT lines, ~1.1k
-- bodyshop cards, notifications, staff tasks, and one test user per role.
-- Deterministic (setseed) so test snapshots are reproducible.
-- =============================================================================
\set ON_ERROR_STOP 1
SET session_replication_role = replica;   -- skip app triggers during bulk load
SELECT setseed(0.42);

INSERT INTO public.accounts_settings (id)
VALUES (true)
ON CONFLICT (id) DO NOTHING;

-- ── Modules (production ids/names) ──────────────────────────────────────────
INSERT INTO public.modules (id, name, label, route, sort_order, is_active) VALUES
(1,'job_cards','Job Cards','/job-cards',1,true),(2,'invoices','Invoices','/invoices',2,true),
(3,'parts_inventory','Parts Inventory','/parts/inventory',3,true),(4,'parts_orders','Parts Orders','/parts/orders',4,true),
(5,'parts_consumption','Parts Consumption','/parts/consumption',5,true),(6,'employees','Employees','/employees',6,true),
(7,'reports','Reports & Analytics','/reports',7,true),(8,'admin','Admin Panel','/admin',8,true),
(9,'autodoc','AutoDoc','/autodoc',9,true),(10,'reception','Reception','/reception',10,true),
(11,'service_advisor','Service Advisor','/service-advisor',11,true),(13,'floor_incharge','Floor Incharge','/floor-incharge',12,true),
(14,'technician','Technician','/technician',13,true),(15,'complaints','Complaints','/complaints',14,true),
(16,'sa_tracker','SA Tracker','/sa-tracker',15,true),(17,'bodyshop_tracker','Bodyshop','/bodyshop-tracker',17,true),
(18,'bodyshop_floor','Bodyshop Floor','/bodyshop-floor',18,true),(19,'bodyshop_repair','Bodyshop Repair','/bodyshop-repair',20,true),
(28,'help_tickets','Help Tickets','/help-tickets',28,true),(30,'bodyshop_recovery','Bodyshop Recovery','/bodyshop-recovery',33,true),
(31,'busy','BUSY','/busy',29,true),(32,'accounts','Accounts','/accounts',30,true),
(33,'accounts_keep_on_credit','Accounts Keep on Credit','',31,true),(36,'chat','Chat','/chat',35,true),
(37,'bodyshop_floor_work','Bodyshop Floor Work','/bodyshop-floor-work',26,true),(40,'task_management','Task Management','/tasks',33,true),
(42,'cash_book','Cash Book','/cash-book',33,true)
ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, label = EXCLUDED.label, route = EXCLUDED.route, is_active = true;

-- ── Employees: 32 SAs across 2 dealers, GM, CRM, floor incharge, bodyshop incharge
INSERT INTO public.employee_master (employee_code, employee_name, role, location, department, fuel_type, is_active)
SELECT 'SA' || g || '_' || CASE WHEN g % 3 = 0 THEN '500A840' ELSE '3000840' END,
       'Advisor ' || g, 'SA', 'Sitapura', 'SERVICE', CASE WHEN g % 3 = 0 THEN 'EV' ELSE 'PV' END, true
  FROM generate_series(1, 32) g;
INSERT INTO public.employee_master (employee_code, employee_name, role, location, department, fuel_type, is_active) VALUES
('GM1_3000840','General Manager','GM','Sitapura','SERVICE','PV',true),
('CRM1_3000840','CRM One','CRM','Sitapura','SERVICE','PV',true),
('FI1_3000840','Floor Incharge PV','FLOOR_INCHARGE','Sitapura','SERVICE','PV',true),
('BFI1_3000840','Bodyshop Floor Incharge','FLOOR_INCHARGE','Sitapura','BODY SHOP','PV',true),
('ACC1_3000840','Accounts Exec','ACCOUNTS','Sitapura','ACCOUNTS',NULL,true),
('TSK1_3000840','Task Staff','TECHNICIAN','Sitapura','SERVICE','PV',true);

-- ── Test users (one per role). Fixed UUIDs so tests can reference them. ─────
CREATE TEMP TABLE _persona(key text, id uuid, role text, emp text, mods text[], mods_modify text[]) ON COMMIT DROP;
INSERT INTO _persona VALUES
('admin',          '00000000-0000-4000-a000-000000000001','admin', NULL,           '{}', '{}'),
('accounts',       '00000000-0000-4000-a000-000000000002','staff', 'ACC1_3000840', '{accounts}', '{accounts}'),
('accounts_view',  '00000000-0000-4000-a000-000000000003','staff', NULL,           '{accounts}', '{}'),
('credit_approver','00000000-0000-4000-a000-000000000004','staff', 'GM1_3000840',  '{accounts,accounts_keep_on_credit}', '{accounts,accounts_keep_on_credit}'),
('sa',             '00000000-0000-4000-a000-000000000005','staff', 'SA1_3000840',  '{service_advisor}', '{service_advisor}'),
('reception',      '00000000-0000-4000-a000-000000000006','staff', 'SA2_3000840',  '{reception}', '{reception}'),
('floor_incharge', '00000000-0000-4000-a000-000000000007','staff', 'FI1_3000840',  '{floor_incharge}', '{floor_incharge}'),
('crm',            '00000000-0000-4000-a000-000000000008','staff', 'CRM1_3000840', '{service_advisor}', '{service_advisor}'),
('bodyshop',       '00000000-0000-4000-a000-000000000009','staff', 'BFI1_3000840', '{bodyshop_floor,bodyshop_repair,bodyshop_tracker}', '{bodyshop_repair}'),
('tasks',          '00000000-0000-4000-a000-00000000000a','staff', 'TSK1_3000840', '{task_management}', '{}'),
('no_access',      '00000000-0000-4000-a000-00000000000b','staff', NULL,           '{}', '{}'),
('inactive_admin', '00000000-0000-4000-a000-00000000000c','admin', NULL,           '{}', '{}');

-- Password for every persona: test-password (local stack only). Token columns must be '' not NULL
-- or GoTrue's password login fails with "Database error querying schema".
INSERT INTO auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
                        confirmation_token, recovery_token, email_change_token_new, email_change, email_change_token_current,
                        phone_change, phone_change_token, reauthentication_token)
SELECT '00000000-0000-0000-0000-000000000000', p.id, 'authenticated', 'authenticated', p.key || '@test.local',
       crypt('test-password', gen_salt('bf')), now(), '{"provider":"email","providers":["email"]}', jsonb_build_object('full_name', initcap(replace(p.key,'_',' '))), now(), now(),
       '', '', '', '', '', '', '', ''
  FROM _persona p;
INSERT INTO auth.identities (provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
SELECT p.id::text, p.id, jsonb_build_object('sub', p.id::text, 'email', p.key || '@test.local', 'email_verified', true), 'email', now(), now(), now()
  FROM _persona p;
INSERT INTO public.users (id, email, full_name, role, is_active)
SELECT p.id, p.key || '@test.local', initcap(replace(p.key,'_',' ')), p.role, p.key <> 'inactive_admin' FROM _persona p
ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role, is_active = EXCLUDED.is_active;

INSERT INTO public.user_module_permissions (user_id, module_id, can_view, can_modify, can_delete)
SELECT p.id, m.id, true, m.name = ANY (p.mods_modify), false
  FROM _persona p CROSS JOIN LATERAL unnest(p.mods) mn JOIN public.modules m ON m.name = mn;

INSERT INTO public.user_employee_links (user_id, employee_code, dealer_code, is_primary, is_active)
SELECT p.id, p.emp, '3000840', true, true FROM _persona p WHERE p.emp IS NOT NULL;

-- ── Reception entries: 12,000 rows Jun–Dec 2026 ──────────────────────────────
CREATE TEMP TABLE _svc(name text, w int) ON COMMIT DROP;
INSERT INTO _svc VALUES ('Running Repairs',31),('Paid Service',30),('Accident',12),('Second Free Service',10),
  ('First Free Service',10),('Third Free Service',9),('E Breakdown',2),('Mini Paid Service',1),('Campaign',1),('Updation',1),('PDI',1);

INSERT INTO public.service_reception_entries (
  id, dealer_code, reg_number, model, service_type, sa_name, sa_display_name, sa_employee_code, jc_number,
  owner_name, owner_phone, source, created_by, created_at, updated_at, branch, invoice_done_at, invoice_done_by,
  expected_invoice_amount, gate_pass_issued)
OVERRIDING SYSTEM VALUE
SELECT g,
       CASE WHEN sa % 3 = 0 THEN '500A840' ELSE '3000840' END,
       'RJ' || lpad(((g * 7) % 60 + 1)::text, 2, '0') || chr(65 + g % 26) || chr(65 + (g / 26) % 26) || lpad((1000 + g % 9000)::text, 4, '0'),
       (ARRAY['Nexon','Punch','Tiago','Altroz','Harrier','Safari','Tigor'])[1 + g % 7],
       svc.name, 'Advisor ' || sa, 'Advisor ' || sa,
       'SA' || sa || '_' || CASE WHEN sa % 3 = 0 THEN '500A840' ELSE '3000840' END,
       CASE WHEN g % 97 = 0 THEN NULL ELSE 'JC-MBTPLT-JP' || (1 + g % 2) || '-2627-' || lpad(g::text, 6, '0') END,
       'Customer ' || g, (9000000000 + (g % 9500))::text, 'walk_in', 'seed', created, created, 'Sitapura',
       CASE WHEN random() < 0.86 THEN created + (interval '1 hour' * (2 + floor(random() * 70))) END,
       'seed', round((800 + random() * 30000)::numeric, 0), false
  FROM (SELECT g, 1 + (g * 13) % 32 AS sa, r,
               timestamptz '2026-06-01 09:00+05:30' + (interval '1 minute' * floor(r * 60 * 24 * 194)) AS created
          FROM (SELECT g, random() r FROM generate_series(1, 12000) g) s) x
  CROSS JOIN LATERAL (
    SELECT name FROM (SELECT name, sum(w) OVER (ORDER BY name) AS cum, sum(w) OVER () AS tot FROM _svc) c
     WHERE c.cum >= ((x.g * 31) % 108) + 1 ORDER BY c.cum LIMIT 1) svc;
SELECT setval(pg_get_serial_sequence('public.service_reception_entries','id'), 12000);
UPDATE public.service_reception_entries SET invoice_done_at = NULL WHERE invoice_done_at > now();

-- ── Mechanical invoices for Mark Done rows since 2026-08-01 ──────────────────
INSERT INTO public.accounts_mechanical_invoices (reception_entry_id, jc_number, invoice_number, invoice_date, billed_amount, payment_status, captured_by, captured_at, updated_at)
SELECT e.id, e.jc_number,
       CASE WHEN random() < 0.017 THEN NULL ELSE 'EMBTAI2627' || lpad(e.id::text, 6, '0') END,
       (e.invoice_done_at AT TIME ZONE 'Asia/Kolkata')::date,
       CASE WHEN e.service_type IN ('First Free Service','Second Free Service','Third Free Service') AND random() < 0.6 THEN 0
            WHEN random() < 0.05 THEN 0
            ELSE round((300 + random() * 35000)::numeric, 2) END,
       'pending', 'accounts@test.local', e.invoice_done_at + interval '30 minutes', e.invoice_done_at + interval '30 minutes'
  FROM public.service_reception_entries e
 WHERE e.invoice_done_at >= timestamptz '2026-08-01 00:00+05:30'
   AND NULLIF(btrim(e.jc_number), '') IS NOT NULL
   AND public.is_floor_incharge_service_type(e.service_type);

-- Payment lines: scenario per invoice
CREATE TEMP TABLE _scn ON COMMIT DROP AS
SELECT i.id AS inv_id, i.reception_entry_id, i.billed_amount AS billed, i.invoice_date, random() AS r, random()::numeric AS r2
  FROM public.accounts_mechanical_invoices i WHERE i.billed_amount > 0;

-- full payment, single line (≈60%) / split two lines (≈15%)
INSERT INTO public.accounts_mechanical_payment_lines (reception_entry_id, mechanical_invoice_id, amount, payment_mode, reference, posted_by, posted_at, payment_received_date)
SELECT reception_entry_id, inv_id, billed, mode,
       CASE WHEN mode = 'cash' THEN NULL ELSE 'REF' || (100000 + inv_id) END,
       'accounts@test.local', invoice_date + time '15:00', invoice_date
  FROM _scn, LATERAL (SELECT (ARRAY['upi','upi','upi','cash','cash','card','neft','cheque'])[1 + floor(r2 * 8)::int] AS mode) m
 WHERE r < 0.60;
INSERT INTO public.accounts_mechanical_payment_lines (reception_entry_id, mechanical_invoice_id, amount, payment_mode, reference, posted_by, posted_at, payment_received_date)
SELECT reception_entry_id, inv_id, part, mode, CASE WHEN mode = 'cash' THEN NULL ELSE 'UPI' || inv_id || n END, 'accounts@test.local', invoice_date + time '16:00', invoice_date
  FROM _scn, LATERAL (VALUES (1, round(billed * 0.6, 2), 'cash'), (2, billed - round(billed * 0.6, 2), 'upi')) v(n, part, mode)
 WHERE r >= 0.60 AND r < 0.75;
-- short by a small amount + DISCOUNT line (≈10%) — how round-off is booked today
INSERT INTO public.accounts_mechanical_payment_lines (reception_entry_id, mechanical_invoice_id, amount, payment_mode, reference, posted_by, posted_at, payment_received_date)
SELECT reception_entry_id, inv_id, amt, mode, ref, 'accounts@test.local', invoice_date + time '17:00', invoice_date
  FROM _scn, LATERAL (VALUES (billed - least(round(billed * r2 * 0.03, 2), 900), 'upi', 'UPI' || inv_id),
                             (least(round(billed * r2 * 0.03, 2), 900), 'round_off', 'DISCOUNT')) v(amt, mode, ref)
 WHERE r >= 0.75 AND r < 0.85 AND v.amt > 0;
-- part paid (≈6%)
INSERT INTO public.accounts_mechanical_payment_lines (reception_entry_id, mechanical_invoice_id, amount, payment_mode, reference, posted_by, posted_at, payment_received_date)
SELECT reception_entry_id, inv_id, round(billed * (0.2 + r2 * 0.6), 2), 'cash', NULL, 'accounts@test.local', invoice_date + time '12:00', invoice_date
  FROM _scn WHERE r >= 0.85 AND r < 0.91;
-- over-received (≈7%; production has 465 such rows)
INSERT INTO public.accounts_mechanical_payment_lines (reception_entry_id, mechanical_invoice_id, amount, payment_mode, reference, posted_by, posted_at, payment_received_date)
SELECT reception_entry_id, inv_id, round(billed * (1.05 + r2 * 20), 2), 'card', 'CARD' || inv_id, 'accounts@test.local', invoice_date + time '13:00', invoice_date
  FROM _scn WHERE r >= 0.91 AND r < 0.98;
-- remaining ≈2%: unpaid

-- Recalculate header totals with the production rule (accounts_mechanical_recalc, set-based)
UPDATE public.accounts_mechanical_invoices i
   SET amount_received = NULLIF(round(t.s, 2), 0),
       payment_status = CASE WHEN i.billed_amount IS NULL THEN 'pending' WHEN i.billed_amount = 0 THEN 'received'
                             WHEN coalesce(t.s, 0) <= 0 THEN 'pending' WHEN t.s < i.billed_amount THEN 'partial' ELSE 'received' END
  FROM (SELECT i2.id, (SELECT sum(l.amount) FROM public.accounts_mechanical_payment_lines l WHERE l.mechanical_invoice_id = i2.id) s
          FROM public.accounts_mechanical_invoices i2) t
 WHERE t.id = i.id;

-- Keep on credit: 13 approved, 1 revoked (mirrors production)
UPDATE public.accounts_mechanical_invoices SET keep_on_credit = true, keep_on_credit_reason = 'Corporate monthly billing',
       keep_on_credit_approved_by = 'credit_approver@test.local', keep_on_credit_approved_at = captured_at + interval '1 hour'
 WHERE id IN (SELECT id FROM public.accounts_mechanical_invoices WHERE payment_status IN ('pending','partial') AND billed_amount > 0 ORDER BY id LIMIT 13);
UPDATE public.accounts_mechanical_invoices SET keep_on_credit = false, keep_on_credit_reason = 'Fleet', keep_on_credit_approved_by = 'credit_approver@test.local',
       keep_on_credit_approved_at = captured_at, keep_on_credit_revoked_by = 'credit_approver@test.local', keep_on_credit_revoked_at = captured_at + interval '2 hour'
 WHERE id = (SELECT id FROM public.accounts_mechanical_invoices WHERE payment_status = 'partial' AND NOT keep_on_credit ORDER BY id DESC LIMIT 1);

-- ── Bodyshop: repair cards for Accident entries, settlements + lines ──────────
INSERT INTO public.bodyshop_repair_cards (reception_entry_id, job_card_no, reg_number, customer_name, branch, sa_name, sa_employee_code,
       insurance_company, overall_status, customer_type, billed_amount, created_at)
SELECT e.id, e.jc_number, e.reg_number, e.owner_name, e.branch, e.sa_name, e.sa_employee_code,
       (ARRAY['ICICI Lombard','HDFC Ergo','Bajaj Allianz','New India'])[1 + e.id % 4],
       CASE WHEN e.id % 50 = 0 THEN 'cancelled' WHEN e.invoice_done_at IS NOT NULL THEN 'delivered' ELSE 'active' END,
       (ARRAY['individual','individual','individual','firm','cash'])[1 + e.id % 5],
       round((5000 + random() * 150000)::numeric, 2), e.created_at
  FROM public.service_reception_entries e WHERE e.service_type = 'Accident' AND e.jc_number IS NOT NULL;

INSERT INTO public.bodyshop_settlements (repair_card_id, job_card_no, invoice_number, invoice_date, invoice_amount, invoice_account,
       do_amount, do_status, do_released_amount, insurance_due_amount, customer_diff_amount, customer_settlement_kind,
       customer_posted_amount, customer_remaining_amount, customer_payment_status, do_payment_status, outstanding_amount, derived_payment_status)
SELECT c.id, c.job_card_no, 'EBSAI2627' || lpad(c.id::text, 6, '0'), (c.created_at AT TIME ZONE 'Asia/Kolkata')::date + 10, c.billed_amount, c.insurance_company,
       round(c.billed_amount * 0.8, 2), 'received', round(c.billed_amount * 0.8, 2), 0, round(c.billed_amount * 0.2, 2), 'due',
       CASE WHEN c.id % 4 = 0 THEN 0 ELSE round(c.billed_amount * 0.2, 2) END,
       CASE WHEN c.id % 4 = 0 THEN round(c.billed_amount * 0.2, 2) ELSE 0 END,
       CASE WHEN c.id % 4 = 0 THEN 'pending' ELSE 'received' END, 'received',
       CASE WHEN c.id % 4 = 0 THEN round(c.billed_amount * 0.2, 2) ELSE 0 END,
       CASE WHEN c.id % 4 = 0 THEN 'partial' ELSE 'received' END
  FROM public.bodyshop_repair_cards c WHERE c.id % 7 <> 0;

INSERT INTO public.bodyshop_settlement_lines (settlement_id, repair_card_id, party, line_type, component, amount, payment_mode, txn_date)
SELECT s.id, s.repair_card_id, 'customer', 'receipt', 'CUSTOMER', s.customer_posted_amount, (ARRAY['cash','upi','card'])[1 + s.id % 3], s.invoice_date + 2
  FROM public.bodyshop_settlements s WHERE s.customer_posted_amount > 0;
INSERT INTO public.bodyshop_settlement_lines (settlement_id, repair_card_id, party, line_type, component, amount, payment_mode, txn_date)
SELECT s.id, s.repair_card_id, 'insurance', 'do_component', 'MAIN', s.do_released_amount, 'bank', s.invoice_date + 20
  FROM public.bodyshop_settlements s WHERE s.do_released_amount > 0;

-- ── Notifications, tasks, chats (badge sources) ──────────────────────────────
INSERT INTO public.complaint_tickets (id, dealer_code, ticket_number, reception_entry_id, reg_number, category, title)
OVERRIDING SYSTEM VALUE
SELECT g, '3000840', 'CMP-' || g, g * 10, 'RJ14AB' || (1000 + g), 'billing', 'Complaint ' || g FROM generate_series(1, 40) g;
INSERT INTO public.complaint_notifications (dealer_code, complaint_id, event_type, recipient_type, channel, recipient_user_id, read_at)
SELECT '3000840', 1 + g % 40, 'raised', 'staff', 'in_app',
       (ARRAY['00000000-0000-4000-a000-000000000001','00000000-0000-4000-a000-000000000002','00000000-0000-4000-a000-000000000005']::uuid[])[1 + g % 3],
       CASE WHEN g % 4 = 0 THEN now() END
  FROM generate_series(1, 300) g;

INSERT INTO public.staff_tasks (task_no, dealer_code, title, status, assigned_to_employee_code, assigned_to_name, assigned_by_user_id, assigned_by_name, due_at)
SELECT 'T-' || g, '3000840', 'Task ' || g, (ARRAY['pending','in_progress','on_hold','done_pending_verify','completed'])[1 + g % 5],
       (ARRAY['TSK1_3000840','SA1_3000840','ACC1_3000840'])[1 + g % 3], 'Staff', '00000000-0000-4000-a000-000000000001', 'Admin',
       now() + (g % 7 - 3) * interval '1 day'
  FROM generate_series(1, 200) g;

SET session_replication_role = origin;
ANALYZE;
SELECT 'seeded' AS status,
       (SELECT count(*) FROM public.service_reception_entries) AS sre,
       (SELECT count(*) FROM public.accounts_mechanical_invoices) AS invoices,
       (SELECT count(*) FROM public.accounts_mechanical_payment_lines) AS lines,
       (SELECT count(*) FROM public.bodyshop_settlements) AS bs_settlements;
