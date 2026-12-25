# DB Changes Ledger

## 2026-12-24

### Invoice / DO mail to insurer and surveyor (DBL-0295) — APPLIED (production, 2026-12-24)
- Migration `20261231270000_bodyshop_invoice_mail_DBL_0295.sql`: insurer claim address, mail settings, automatic sender state table and functions, 5-minute cron tick (off until switched on). Rollback in `supabase/sql_checks/rollback/`.
- Review fixes DBL-0296 (applied the same day), `20261231280000_bodyshop_invoice_mail_review_fixes_DBL_0296.sql`: automatic mail needs phone and name; the button reserves the car first.

## 2026-12-17

### Insurance Renewal Accounts removed (IRA-001, DBL-0244) — APPLIED + VERIFIED (production, 2026-12-17)
- Migration `20261230100000_ira_remove_module_DBL_0244.sql`: drops every `ira_*` object and its data, the four IRA module rows and the Payment Inbox link secrets. Payment Inbox project: `sql_governed/payment_inbox_project/20261230100000_drop_crm_ira_incoming_payments_feed.sql`. Data exported first. Checks in `supabase/sql_checks/`. Earlier IRA migrations stay in the repo as history.

### IRA discount auto-approve (IRA-001, DBL-0243) — APPLIED (production, 2026-12-17)
- Migration `20261229100000_ira_discount_auto_approve_DBL_0243.sql`: setting `ira_settings.discount_auto_approve_pct` (default 10) and `ira_request_discount` approves a discount at once while the case's total discount is within that % of the premium. Checks and rollback in `supabase/sql_checks/`.

### IRA batch matching (IRA-001, DBL-0242) — APPLIED (production, 2026-12-17)
- Migration `20261228110000_ira_best_match_for_txns_DBL_0242.sql`: read-only `ira_best_match_for_txns(bigint[])` for the Bank Statement → Payments list. No table change.

### IRA Payment Inbox link (IRA-001, DBL-0241) — APPLIED + VERIFIED (production, 2026-12-17)
- Migration `20261228100000_ira_payment_inbox_link_DBL_0241.sql`: Vault secrets for the Payment Inbox link and `ira_payment_inbox_link()` (service_role only). Payment Inbox project side: `supabase/sql_governed/payment_inbox_project/20261228100000_crm_ira_incoming_payments_feed.sql` (read-only token-checked feed). No existing table changed on either project.

### Insurance Renewal Accounts (IRA-001, DBL-0239) — APPLIED + VERIFIED (production, 2026-12-17)
- Migration `20261226100000_insurance_renewal_accounts_DBL_0239.sql` (new `ira_*` tables, views, RPCs, RLS, bucket `ira-documents`). Checks: `supabase/sql_checks/20261226100000_insurance_renewal_accounts_DBL_0239_checks.sql`. Rollback: `supabase/sql_checks/rollback/insurance_renewal_accounts_rollback_DBL_0239.sql`.
- Touches no existing table except inserting four rows into `modules` (and the existing admin-grant trigger adds admin permissions).

## 2026-12-20

### Bodyshop Floor v2 — Phase 1: job order, one status function, floor actions (branch `claude/inspiring-allen-edams8`)

| Order | Migration | Change |
|------|-----------|--------|
| 1 | `20261220100000_bodyshop_floor_v2.sql` | DBL-0210. Floor jobs in order 0 Assign a team → 1 Denting (denter + helper together) → 2 Painting → 3 Rubbing → 4 Fitting & electrical, 5 EDP (tag) → 6 Quality check. Settings `bodyshop_step_config.floor_limits` / `floor_load` (placeholder limits). Hold reasons `paint_booth`, `colour_mismatch` (constraint widened, rows untouched). New tables `bodyshop_floor_job_notes` (not-needed reasons), `bodyshop_floor_qc_checks`, `bodyshop_floor_history` (read only to users). Order trigger on `bodyshop_assignments` (a later job can't be marked done before an earlier one; replaces helper-before-main). `complete_bodyshop_floor_work_role`, `bodyshop_floor_start_role`, `bodyshop_my_floor_jobs` keep their outputs. One status function `bodyshop_floor_status_of` / `bodyshop_floor_status(card)` / `bodyshop_floor_board(now)` / `bodyshop_floor_history_for(card)`. Actions: `bodyshop_floor_assign`, `bodyshop_floor_set_damage_size`, `bodyshop_floor_set_hold` / `clear_hold`, `bodyshop_floor_qc` (pass / fail with defect, reopens the job), `bodyshop_floor_exception_done` (manager, reason), `bodyshop_floor_report_extra_damage` (hold + team alert), `bodyshop_update_floor_settings` (manager). No data changed. **Applied to production 2026-12-13** (`bodyshop_floor_v2_DBL_0210`). |
| 2 | `20261220110000_bodyshop_floor_v2_alerts.sql` | DBL-0211 (phase 6, after DBL-0210). Floor alerts for the whole bodyshop team, app + WhatsApp, through the existing `bodyshop_alert_log` → `bodyshop-notify` pipeline. `bodyshop_alert_recipients` adds `employee:<CODE>` (one worker, works without a login). New `bodyshop_queue_floor_alerts(now)` (car waiting for a team past its limit, once per arrival; floor job overdue, repeats every `alert_repeat_minutes`, skipped on hold) called from a re-created `bodyshop_automation_tick()`. Trigger `zz_bodyshop_floor_your_turn` (AFTER, `bodyshop_assignments`) queues "Your turn" to the next job's people when the job before is done (also first job and QC redo). `bodyshop_floor_report_problem` maps the app's Problem choices to the new hold reasons (booth → `paint_booth`, colour → `colour_mismatch`). New `bodyshop_floor_exceptions(from, to)` (managers only). No table or data changed. **Applied to production 2026-12-13** (`bodyshop_floor_v2_alerts_DBL_0211`). |
| 3 | `20261220120000_bodyshop_floor_v2_grants.sql` | DBL-0212. Lets signed-in users run `bodyshop_floor_slots` / `bodyshop_floor_active_step` again (revoked in DBL-0207), which the Floor board, car status and the job-order trigger need. **Applied to production 2026-12-13.** |
| 4 | `20261220130000_insurance_recon_events_claim_norm_idx.sql` | DBL-0213. Index on `insurance_recon_events (claim_norm)`. `list_bodyshop_claim_intimation_mismatch` (and so `bodyshop_step_data_problems`) ran past the 8s limit for signed-in users, so Repair Tracker and Manager control did not load. 8.8s → 0.12s. No data changed. **Applied to production 2026-12-13.** |
| 5 | `20261220140000_bodyshop_floor_board_speed.sql` | DBL-0214. `bodyshop_floor_board` re-created as in DBL-0210 plus `OFFSET 0` in its subquery, so each car's status is worked out once instead of up to three times. Same output. Floor board 6.3s → 1.6s (95 cars). **Applied to production 2026-12-13.** |
| 6 | `20261220150000_bodyshop_write_guard_any_order.sql` | DBL-0215. Old-stage write guard: documents, estimate, estimate approval, claim no., surveyor and survey can be saved in any order (from old stage 1), as the 9 steps expect. Floor and later stages unchanged. One function changed; no table or data changed. **Applied to production 2026-12-13.** |
| 7 | `20261221100000_bodyshop_step2_estimate_file.sql` | DBL-0216. Step 2 "Estimate" item needs the estimate amount and the estimate file (PDF or photo). Step 2 hint text updated. One function changed; no table or data changed. **Applied to production 2026-12-13.** |
| 8 | `20261222100000_bodyshop_step_board_speed.sql` | DBL-0217. Board speed: `bodyshop_step_board` computes each card's timing from the card row it already read (new `bodyshop_step_timing_for_card`) instead of re-reading every card under row security. 3.3 s → 1.6 s for 284 cards as staff; same rows. **Applied to production 2026-12-14.** |
| 9 | `20261222110000_bodyshop_rls_initplan_speed.sql` | DBL-0218. Speed: recon-event, recon-claim-status and surveyor-list policies evaluate their (row-independent) permission check once per query. Car screen DO-mailbox check 1.85 s → 0.02 s, surveyor list 0.69 s → 0.005 s; board data-problems count 3.3 s → 1.3 s. Same visibility. **Applied to production 2026-12-14.** |
| 10 | `20261222120000_bodyshop_cards_policy_speed.sql` | DBL-0219. Speed: repair-card select/update policies check the branch with a once-per-query dealer-code list and test the cheap service-advisor code first. Card list 0.5–0.85 s → 0.02 s, board step data 1.5 s → 0.22 s. Same visibility (verified for every role group and every dealer-code set). **Applied to production 2026-12-14.** |
| 11 | `20261222130000_bodyshop_floor_qc_save_fix.sql` | DBL-0220. Fix: floor quality check Pass/Fail errored for every car (missing dealer code and duplicate row in the classic per-role QC table). Now saves, and a Pass moves the car to step 6. **Applied to production 2026-12-14.** |
| 12 | `20261224110000_bodyshop_floor_board_speed2_DBL_0222.sql` | DBL-0222. Floor board speed: config and step-5 limit read once, assignment picked in the same query, step-5 clock worked out from the card in hand. Same output; board 0.9-1.5 s -> 0.35 s. |
| 13 | `20261224120000_bodyshop_assignments_rls_speed_DBL_0223.sql` | DBL-0223. Assignments read speed: policy checks run once per query against precomputed dealer-code and job-card arrays. Same rows; 6.9 s -> 33 ms for a dentor. |
| 14 | `20261224130000_bodyshop_settlements_block_anon_writes_DBL_0224.sql` | DBL-0224. Security: signed-out callers can no longer insert, update, delete or truncate settlements; the two open write policies now apply to service_role only. Reads and app saves unchanged. |
| 15 | `20261224140000_bodyshop_settlements_revoke_truncate_DBL_0225.sql` | DBL-0225. Security: signed-in users can no longer TRUNCATE (empty) the settlements table. Reads and saves unchanged. |
| 16 | `20261224150000_bodyshop_floor_set_floor_DBL_0226.sql` | DBL-0226. Floor car page can set Floor 2 / Floor 3 (floor rights, logged). Customer-approval rule still applies, shown as a message. |
| 16b | `20261224160000_bodyshop_step_board_speed2_DBL_0227.sql` | DBL-0227. Repair Tracker board: faster step 8 'DO copy' check (same result), one small index. |
| 17 | `20261224170000_bodyshop_floor_work_limits_DBL_0228.sql` | DBL-0228. Floor car limits per job and per person (Team load tab, manager only); assigning a worker past their limit is refused. New table, no data change. |
| 18 | `20261224180000_list_reception_entries_page_speed_DBL_0229.sql` | DBL-0229. Reception list RPC 5–10× faster (worst cases 17 s → 0.2 s), same rows for every user. |
| 19 | `20261224190000_bodyshop_floor_extra_workers_DBL_0230.sql` | DBL-0230. Add more than one dentor / painter / helper / rubbing / technician to a job from the floor car page; extras count toward car limits. |
| 20 | `20261224200000_bodyshop_floor_worker_helper_separate_DBL_0234.sql` | DBL-0234. Marking the dentor/painter not needed no longer skips the helper; the job runs with the helper alone. |
| 21 | `20261224210000_bodyshop_admin_bypass_customer_survey_approval_DBL_0235.sql` | DBL-0235. Admin-only bypass of the customer's app approval of the approval copy (RPC + who/when/why columns + guard trigger; customer history shows "Approved by the workshop"). |
| 22 | `20261224220000_bodyshop_survey_bypass_hardening_DBL_0236.sql` | DBL-0236. Staff can no longer approve the approval copy directly (only the customer or the admin bypass); the bypass record cannot be erased by hand; the customer app no longer receives the bypass reason / admin name. |
| 23 | `20261225150000_bodyshop_floor_fitting_before_rubbing_DBL_0238.sql` | DBL-0238. Floor job order: fitting & electrical is job 3 and rubbing & polish job 4 (rubbing is the last job before QC). Functions only. |
| 24 | `20261231130000_bodyshop_auto_deliver_fully_paid_DBL_0257.sql` | DBL-0257. Fully paid cars at Repair Tracker step 9 are closed as Delivered automatically (now and from now on); marker column `auto_delivered_paid_at`. |
| 25 | `20261231140000_bodyshop_auto_deliver_do_received_DBL_0259.sql` | DBL-0259. Step 9 cars with the customer paid and the DO confirmed also close as Delivered (insurer money still chased by Accounts / Recovery); `auto_delivered_reason`. |
| 26 | `20261231150000_bodyshop_customer_step_updates_DBL_0263.sql` | DBL-0263. Customer message at every step (app notification + WhatsApp template); old stage push trigger disabled. |
| 27 | `20261231160000_bodyshop_floor_admin_edit_any_time_DBL_0267.sql` | DBL-0267. An admin can correct the floor team after the floor is finished, and record the QC pass on a car closed by a manager exception. Functions only. |
| 28 | `20261231170000_bodyshop_admin_send_back_cash_floor_DBL_0268.sql` | DBL-0268. Cash / FOC cars need no survey approval to get a floor; an admin can send a car back to any earlier step. Functions only. |
| 29 | `20261231180000_bodyshop_reinspection_before_invoice_DBL_0269.sql` | DBL-0269. Re-inspection is step 6, the invoice step 7. Two new card columns (parts entry done, final labour amount) needed to leave re-inspection; new save RPC; step-number functions, customer messages and existing cards renumbered. |
| 30 | `20261231200000_bodyshop_docs_back_insurance_mandatory_DBL_0275.sql` | DBL-0275. Insurance cars need RC / DL / Aadhaar back sides approved and insurance company, policy no., policy valid till before the floor. Cards already past the document stage are listed once in a new exempt table (no car moves back). |
| 31 | `20261231310000_bodyshop_card_surveyor_email_DBL_0300.sql` | DBL-0300. Surveyor's email saved on the car (new column), filled from the surveyor list on the Survey & approval form; re-inspection and invoice / DO mails use it first. |
| 32 | `20261231320000_bodyshop_step6_floor_incharge_owner_DBL_0301.sql` | DBL-0301. Floor incharge added to the step 6 (Re-inspection) owners, so the floor incharge can record the re-inspection and move the car on from the floor car page. |
| 33 | `20261231330000_bodyshop_claim_intimation_mail_DBL_0302.sql` | DBL-0302. Claim intimation mail for Non-TMI cars: insurer's intimation address, workshop details per branch, details and state of the mail per car, functions. |
| 34 | `20261231340000_bodyshop_policy_type_mandatory_DBL_0303.sql` | DBL-0303. Policy type (TMI / Non-TMI) needed at the document stage; cars already past it are exempt. Applied to production 2026-12-25, after the web app with the field was live. |
| 35 | `20261231350000_bodyshop_qc_pass_needs_edp_name_DBL_0304.sql` | DBL-0304. QC pass needs a person's name in "5. EDP (estimate update)" (trigger on bodyshop_repair_cards); web and app keep Pass off until then. |

- Dry run (read-only): `supabase/reports/bodyshop_floor_v2_dryrun.sql` — needs the migration, so run it on a local copy or a branch database. Phase 1 ran it on a local copy of the 96 production floor cars (13 Dec 2026).
- Local test: `npm run test:bodyshop-steps:sql` (233 + 64 + 40 checks).

## 2026-12-17

### Bodyshop Repair Tracker redesign — Phase 1: 9 steps, gates, clock (branch `claude/inspiring-allen-edams8`)

| Order | Migration | Change |
|------|-----------|--------|
| 1 | `20261219100000_bodyshop_steps_v1_schema.sql` | DBL-0204. `step` (1–9) + `payment_type` / `customer_group` on repair cards (legacy `customer_type` kept in sync), step settings + config (working hours, due-soon %, switches, change log), checklist items, step moves, promised-date changes, alert queue; gate, clock and move/hold/promised-date RPCs; data-problems RPC; board read `bodyshop_step_board(card_ids)`; short-payment reasons table + save RPC (must add up), paint/consumables save, Accounts path for steps 7–9. Backfill of existing cards. **Not applied — for owner review.** |
| 2 | `20261219110000_bodyshop_steps_v1_close_stale_cards.sql` | DBL-0205. Closes 970 stale active cards (old stage 17/18, received before 1 Nov 2026) as Delivered, marked with `closed_by_migration_at`; undo SQL in header. **Not applied — for owner review.** |
| 3 | `20261219120000_bodyshop_steps_v1_manager_control.sql` | DBL-0206. Read-only RPC `bodyshop_manager_control(from, to, branch)` for the Manager control tab (manager only, card RLS applies). No tables. (Phase 5 also added to DBL-0204: config columns `customer_messages`, `do_email`, `morning_summary`; checklist items can be switched off; data problem "invoice ≠ DMS".) **Not applied — for owner review.** |
| 4 | `20261219130000_bodyshop_steps_v1_floor_app.sql` | DBL-0207. Floor staff app: table `bodyshop_floor_role_events` (start / problem log), RPCs `bodyshop_my_floor_jobs()`, `bodyshop_floor_start_role(jc, role)`, `bodyshop_floor_report_problem(jc, role, reason, note)` (car on hold + whole-team alert). Definer functions that only act on the caller's own assignment slots. **Not applied — for owner review.** |
| 5 | `20261219140000_bodyshop_steps_v1_automation.sql` | DBL-0208. Automation: switch `wa_agent_config.bodyshop_notify_enabled` (off), send-tracking columns on `bodyshop_alert_log`, 8 draft WhatsApp templates, customer-message triggers on cards and floor assignments, overdue / morning-summary queue functions, cron `bodyshop-automation-tick` (every 10 min), table `bodyshop_doc_reads` (approval-copy reading) with request / apply RPCs, `bodyshop_mailbox_do(card)`. Also edits DBL-0204: `do_copy` / `car_ready_wa` items tick themselves, data problem "DO email not matched", users can't insert automatic alert types. Edge functions `bodyshop-notify`, `bodyshop-doc-read` to deploy. **Not applied — for owner review.** |
| 6 | `20261219150000_bodyshop_steps_v1_reinspection_email.sql` | DBL-0209. Invoice copy + re-inspection email: `bodyshop_repair_card_documents` doc_key check widened with `doc_invoice` (rows untouched), table `bodyshop_surveyor_emails` (log, RLS by card), RPCs `bodyshop_surveyor_email_suggestion(card)`, `bodyshop_log_surveyor_email(...)`. Also edits DBL-0204: steps 6 (invoice) and 7 (re-inspection) swapped, items `invoice_copy` / `reinspection_email` replace `sent_to_surveyor`, money steps 6, 8, 9. `send-transactional-email` gains optional `cc` and `require_all_attachments`. **Not applied — for owner review.** |

- Dry run (read-only, works on production today): `supabase/reports/bodyshop_steps_v1_dryrun.sql`.
- Local test: `npm run test:bodyshop-steps:sql` (needs a local Postgres; see `supabase/tests/bodyshop_steps/README.md`) and `npm run test:bodyshop-steps`.
- Design notes and phase log: `docs/bodyshop-repair-tracker-redesign.md`.

## 2026-12-16

### Accounts desk v2 — Phase 4 clean-up report (branch `feature/accounts-desk-v2`)

| Order | Migration | Change |
|------|-----------|--------|
| 1 | `20261216100000_accounts_desk_v2_cleanup_report.sql` | New read-only RPC `accounts_cleanup_report()` (Accounts view): job cards and payment lines that don't fit the v2 rules (over-billed, money without invoice number, ₹0 without reason, gap above the new limit where the old rule allowed a gatepass, round-off not booked, legacy lines, non-cash lines without reference), with a suggested action each. No table or data changes. |

- Pre-apply version for production as it is today: `supabase/reports/accounts_desk_v2_cleanup_preapply.sql` (plain SELECT).
- Web: Accounts → Audit log → "Clean-up report (CSV)". Process guide: `ACCOUNTS_PROCESS.md`. Notes: `docs/accounts-desk-v2-phase4-cleanup.md`.
- Tests: `supabase/tests/accounts_desk/40_cleanup_report.test.sql` (20 checks).
- Mobile: no impact.
- Status: **Not applied** — for owner review. Apply after the Phase 3 migration.

## 2026-12-15

### Accounts desk v2 — Phase 3 screens (branch `feature/accounts-desk-v2`)

| Order | Migration | Change |
|------|-----------|--------|
| 1 | `20261215100000_accounts_desk_v2_sa_no_charge.sql` | New read-only RPC `service_advisor_no_charge_reasons(bigint[])`: billed amount + No-charge reason for the SA's ₹0 job cards (SA view/modify, Accounts or admin). No table or data changes. |

- Web: Accounts desk tabs (Mechanical · Mark Done, Bodyshop, Credit approvals, Credit ageing, Audit log), capture modal, credit request form, approvals queue + credit limits card, ageing tab + follow-ups, numbered gatepass print with DUPLICATE copies, per-job-card history; SA screen asks for a No-charge reason when the invoice amount is ₹0. Notes: `docs/accounts-desk-v2-phase3-screens.md`.
- Mobile: no impact.
- Status: **Not applied** — for owner review. Apply after the Phase 2 migrations.

## 2026-12-14

### Accounts desk v2 — Phase 2 data model and RPCs (branch `feature/accounts-desk-v2`)

| Order | Migration | Change |
|------|-----------|--------|
| 1 | `20261214100000_accounts_desk_v2_model.sql` | New: `accounts_settings` (2% / ₹500, follow-up 3 d, escalate 30 d), `accounts_audit_log` (insert-only), `accounts_customers` (by owner phone), `accounts_credit_limits` (corporate ₹2,00,000 / 30 d), `accounts_credit_requests`, `accounts_credit_followups`, `accounts_gatepasses`, `accounts_gatepass_prints`, `accounts_gatepass_counters`, plus enums. `accounts_mechanical_payment_lines` gains void / captured_by / override_reason / legacy_mode; modes backfilled (bank → neft, DISCOUNT → round_off, other → legacy; original kept in `legacy_mode`); reference CHECK added NOT VALID; lines can't be edited or deleted, only voided. `accounts_mechanical_invoices` gains no-charge columns, `round_off_amount` and a cached `desk_status`; `amount_received` now excludes round-off. Status function `accounts_row_status`. Module keys `accounts_credit_approve` (granted to Keep-on-Credit holders + GMs), `accounts_credit_senior`, `accounts_override`. Keep-on-credit → credit requests and issued gatepasses → gatepass rows (legacy). Cash book reverses voided cash lines. Readers (customer portal, Cash book backfill, SA billed seed, voucher assignment) ignore voided lines. Direct writes to both money tables are revoked from anon / authenticated. |
| 2 | `20261214110000_accounts_desk_v2_rpcs.sql` | RPCs: capture, void, no charge, credit check / request / decide / revoke / follow-up, gatepass issue / print / cancel, approvals queue, credit ageing, audit list, limits / customers / settings, my permissions. Old RPCs (add / update / delete payment, issue gatepass, keep on credit) re-pointed to the new rules. Phase 1 list / summary / export redefined (void-aware, round-off counts as settled, `p_desk_status` filter). |

- Tests: `supabase/tests/accounts_desk/30_process_rpcs.test.sql` (139 checks); Phase 1 tests re-run.
- Notes: `docs/accounts-desk-v2-phase2-model.md`
- Web: none yet (Phase 3). The current Accounts page keeps working; Keep on Credit (approve) and over-billing are now refused.
- Mobile: customer app unchanged. It still reads `keep_on_credit*` (mirrored), `gate_pass_*` and the gatepass payload (still written). Its payments list hides voided and round-off lines, and the balance counts round-off as settled.
- Status: **Not applied** — for owner review. Apply after the two Phase 1 migrations.

## 2026-12-13

### Accounts desk v2 — Phase 1 performance (branch `feature/accounts-desk-v2`)

| Order | Migration | Change |
|------|-----------|--------|
| 1 | `20261213100000_accounts_desk_v2_perf.sql` | `pg_trgm`; Mark Done partial index on `service_reception_entries(invoice_done_at desc)`; trigram indexes for Accounts search (JC, VRN, owner, invoice; bodyshop JC/invoice/VRN/customer); receipt-date expression index on mechanical payment lines; bodyshop invoice-date and customer-receipt indexes. New RPCs: `list_accounts_mechanical_cases_v2`, `accounts_mechanical_summary`, `export_accounts_mechanical_cases`, `list_accounts_bodyshop_cases_v2`, `accounts_bodyshop_summary`, `export_accounts_bodyshop_cases`, `accounts_sa_options`, `get_nav_badges`. Old `list_accounts_*_cases()` kept. No data changes. |
| 2 | `20261213110000_accounts_desk_v2_rls_cleanup.sql` | Generated by `scripts/db/gen_accounts_rls_merge.py`. On 18 startup/nav/Accounts tables: overlapping permissive policies merged to one per command, `auth.*()` and permission helpers wrapped in `(select …)`, `admin_unrestricted_all_ops_v1` re-created with `(select is_admin())` and `ensure_admin_bypass_policy()` updated to match. Drops the 5 duplicate indexes from the advisor. Aborts if production policies differ from the generation fingerprint. |

- Tests: `supabase/tests/accounts_desk/10_perf_rpcs.test.sql` (22 checks, old vs new RPC parity), `supabase/tests/accounts_desk/20_rls_visibility.test.sql` (13 personas × 18 tables, access identical before/after). Seed: `supabase/tests/accounts_desk/00_seed_synthetic.sql`.
- Notes and before/after timings: `docs/accounts-desk-v2-phase1-performance.md`
- Web: `src/lib/session.ts`, `src/hooks/useNavBadges.ts`, `src/lib/api/accountsDesk.ts`, `src/pages/AccountsPage.tsx`, `src/App.tsx`
- Mobile: no impact (no Accounts screen; mobile still uses `staff_task_nav_counts`, unchanged)
- Status: **Not applied** — for owner review

## 2026-12-11

### DBL_0196 — Top-nav module groups (Admin → Module Groups)

| Order | Migration | Change |
|------|-----------|--------|
| 1 | `20261211155427_nav_module_groups_DBL_0196.sql` | New table `public.nav_module_groups` (name, icon, sort_order, routes text[], is_active). RLS: authenticated read active rows (admins read all); writes only `public.is_admin()`. Web top nav shows each active group as one dropdown. |

- Web: `src/components/admin/ModuleGroupsPanel.tsx`, `src/lib/api/navModuleGroups.ts`, `src/lib/nav/navCatalog.ts`, `src/App.tsx` (TopNav grouping)
- Mobile: no impact (tab layout, no top nav)
- Status: **Applied** (2026-12-11, project techwheels-services; RLS on, 3 policies incl. auto `admin_unrestricted_all_ops_v1`)

## 2026-08-18

### P1-13 — Service floor incharge list gate (pvfloortechwheels@gmail.com)

| Order | Migration | Change |
|------|-----------|--------|
| 1 | `20260818110000_fix_list_reception_service_floor_fi_gate.sql` | Advisor own-code JOIN skips users linked as **SERVICE FLOOR_INCHARGE-only** (no SA role). They use floor fuel-type JOIN instead. Keeps `18100000` bodyshop_floor exclusion. |

- Checks: `supabase/sql_checks/20260818110000_fix_list_reception_service_floor_fi_gate_checks.sql`
- Regression: `18100000` routed pure floor incharge users to advisor JOIN → 0 rows on `/floor-incharge` for `pvfloortechwheels@gmail.com`
- Status: **Applied** (2026-08-18; confirmed working by user)

### P1-13 — SA list/summary gate parity (service@techwheels.in regression)

| Order | Migration | Change |
|------|-----------|--------|
| 1 | `20260818100000_fix_list_reception_gate_summary_parity.sql` | SA list advisor JOIN matches summary (`NOT broad_scope` + link) but **excludes `bodyshop_floor`** (Accident rows use `summary_scope`). Floor path requires `NOT broad_scope`. Fixes service@ list=0 regression from `17180000` and bodyshop floor regression from first `18100000` draft. |

- Checks: `supabase/sql_checks/20260818100000_fix_list_reception_gate_summary_parity_checks.sql`
- Regressions: `17180000` → service@ summary 656 / list 0; first `18100000` draft → bodyshop floor 0 for `prateek.mamodiya.30@gmail.com`
- Status: **Applied** (2026-08-18; dump `full_metadata.sql` 10:57 IST)
- Dump verified: no `v_is_floor_or_bodyshop_only`; advisor gate excludes `bodyshop_floor`; floor path has `NOT v_broad_scope`

## 2026-08-17

### P1-13 — SA list gate aligned with summary RPC (vk1 empty assigned rows)

| Order | Migration | Change |
|------|-----------|--------|
| 1 | `20260817180000_fix_list_reception_sa_gate_match_summary.sql` | `list_reception_entries_page` / `list_reception_reg_created_since`: own-code JOIN gate matches `get_service_advisor_summary_counts` (`NOT broad_scope` + active employee link). Floor-only users (no SA module) still use floor path. |

- Checks: `supabase/sql_checks/20260817180000_fix_list_reception_sa_gate_match_summary_checks.sql`
- Regression: `17150000` blocked SA JOIN when user also had `floor_incharge` module or `FLOOR_INCHARGE` role — summary showed 81, list returned 0 for `vk1.techwheels@gmail.com` / `VK1_3000840`
- Status: **Applied** (2026-08-17)

### Bodyshop — linked repair-card SA intake read

| Order | Migration | Change |
|------|-----------|--------|
| 1 | `20260718200000_bodyshop_reception_sa_intake_read_safe.sql` | `bodyshop_can_read_reception_via_linked_card()` + SELECT policies for linked-card SA and SA-modify-only read paths |

- Status: **Applied + Vercel deployed** (2026-08-17)
- Fixes: bodyshop SA on `bodyshop_repair_cards` can read JC/KM on linked reception when not `sa_employee_code` on the intake row (e.g. RJ60CG7594 / reception 3052)

### P1-13 — reception list role fast paths (CRM/floor/admin 57014)

| Order | Migration | Change |
|------|-----------|--------|
| 1 | `20260817170000_fix_reception_list_role_fast_paths.sql` | CRM/SM/GM with reception module use dealer-only path (matches RLS). Dedicated early paths for admin, reception-dealer, floor incharge (precomputed SA JOIN). Residual broad path: dealer pre-filter + `summary_scope` only for bodyshop / SA-only CRM. |

- Checks: `supabase/sql_checks/20260817170000_fix_reception_list_role_fast_paths_checks.sql`
- Root cause: `reception_dealer_only` excluded CRM roles (copied from SA-summary logic), forcing per-row `user_is_crm_for_dealer_sa` / `user_has_service_floor_incharge_scope_for_sa_code` on prod logs 2026-08-17 06:30–06:56 UTC
- Status: **Applied** (2026-08-17; confirmed in dump 12:34 IST)

### SUPABASE-002 Phase 8.6 — 10-day `contact_details` retention

| Order | Migration | Change |
|------|-----------|--------|
| 1 | `20260817161000_contact_details_10day_retention_purge.sql` | Keep only last 10 days of `contact_details` (`created_at`). Batched purge RPC + daily pg_cron `02:15 IST`. Fills remaining Customer phones before delete. |

- Checks: `supabase/sql_checks/20260817161000_contact_details_10day_retention_purge_checks.sql`
- Plan: SUPABASE-002 Phase 8.6
- Status: **Applied** (2026-08-17; RPC + index in dump; verify `contact-details-10d-purge` cron job live)
- Authority: `supabase/backups/full_metadata.sql` (`public.contact_details.created_at`)

### SUPABASE-002 Phase 8 — fill-null `contact_phones` from `contact_details`

| Order | Migration | Change |
|------|-----------|--------|
| 1 | `20260817160000_all_service_data_fill_contact_phones_from_contact_details.sql` | Fill `all_service_data.contact_phones` from Customer `contact_details.cell_phone_no` on matching chassis when target is NULL/blank. No overwrite. Triggers + chunked reconcile. |

- Checks: `supabase/sql_checks/20260817160000_all_service_data_fill_contact_phones_from_contact_details_checks.sql`
- Plan: `docs/Implementation_plans/webversion/categories/supabase/active/SUPABASE-002_ALL_SERVICE_DATA_DYNAMIC_TABLE_REALTIME_SYNC_PLAN_2026-06-20.md` Phase 8
- Status: **Applied + verified** (2026-08-17). `remaining_fillable_rows=0`, reconcile=`0`, both triggers present. New Customer inserts fill blank phones automatically.
- Authority: `supabase/backups/full_metadata.sql` (`public.contact_details`, `public.all_service_data.contact_phones`)

### P1-13 — shared-role gate for reception list (Veika + floor)

| Order | Migration | Change |
|------|-----------|--------|
| 1 | `20260817150000_fix_list_reception_shared_role_gate.sql` | Own-code JOIN only when user has `service_advisor` + an employee link and is not floor/bodyshop. Reception-only (no SA module, no `user_employee_links`) uses dealer codes from JWT. Keeps optimize dealer pre-filter + 10k cap. |

- Checks: `supabase/sql_checks/20260817150000_fix_list_reception_shared_role_gate_checks.sql`
- Status: **Applied** (2026-08-17, Management API)
- Regression: `20260817140000_optimize_reception_list_broad_path` restored the 10:24 own-SA gate. `avanimeena4560@gmail.com` is reception-only with **zero** employee links, so the JOIN returned 0 intake rows.

### P1-13 — restore bodyshop-floor list after SA own-code over-apply

| Order | Migration | Change |
|------|-----------|--------|
| 1 | `20260817140000_fix_list_reception_floor_scope.sql` | Advisor own-code JOIN in `list_reception_entries_page` + `list_reception_reg_created_since` only when user is assigned SA and not `bodyshop_floor` / `floor_incharge`. Floor callers use `service_reception_entry_in_summary_scope` again. |

- Checks: `supabase/sql_checks/20260817140000_fix_list_reception_floor_scope_checks.sql`
- Status: **Applied** (2026-08-17, Management API)
- Regression: `20260817120000` treated every non-CRM/SM/GM user as assigned SA. Bodyshop Floor (`listAccidentReceptionEntriesByDateRange`) returned 0 accident cars.

### P1-13 — SA list scope priority fix (57014 on Service Advisor page)

| Order | Migration | Change |
|------|-----------|--------|
| 1 | `20260817120000_fix_list_reception_sa_scope_priority.sql` | Advisor fast path in `list_reception_entries_page` + `list_reception_reg_created_since`: `NOT user_needs_sa_summary_broad_scope()` → `user_employee_links` JOIN on `sa_employee_code` (same gate as `get_service_advisor_summary_counts`) |

- Checks: `supabase/sql_checks/20260817120000_fix_list_reception_sa_scope_priority_checks.sql`
- Frontend: empty-date guard in `normalizeCreatedAtRange` + RPC boundary sanitize in `fetchReceptionEntriesPage` (fixes `T00:00:00+05:30` / 22007)
- Status: **Applied + Vercel deployed** (2026-08-17)

### P1-13 — broad-path reception list optimization (CRM/GM 57014)

| Order | Migration | Change |
|------|-----------|--------|
| 1 | `20260817140000_optimize_reception_list_broad_path.sql` | Broad path: `dealer_code = ANY(my_dealers)` before `summary_scope`; `list_reception_reg_created_since` capped at 10k rows |

- Checks: `supabase/sql_checks/20260817140000_optimize_reception_list_broad_path_checks.sql`
- Preserves: SA advisor JOIN fast path from `20260817120000` (unchanged gate)
- Status: **Applied** (2026-08-17; superseded by `17150000` / `17170000` chain)

### Complaints — fix 42703 / 42883 from prod logs

| Order | Migration | Change |
|------|-----------|--------|
| 1 | `20260817130000_fix_generate_complaint_link_pgcrypto.sql` | `generate_complaint_link`: qualify `extensions.gen_random_bytes()` (42883) |

- Frontend: remove invalid `user_employee_links.deleted_at` filter in `ComplaintsPage.tsx` (42703)
- Checks: `supabase/sql_checks/20260817130000_fix_generate_complaint_link_pgcrypto_checks.sql`
- Status: **Applied + Vercel deployed** (2026-08-17)

## 2026-08-13

### P1-13 — optimize `list_reception_entries_page` + remaining caller RPCs

| Order | Migration | RPCs / changes |
|------|-----------|----------------|
| 1 | `20260813120000_optimize_list_reception_entries_page.sql` | Rewrite `list_reception_entries_page` with dealer/SA fast paths (scope_mode); cap page_size at 100; add `list_reception_jc_numbers_by_sa`, `list_reception_reg_created_since`, `get_reception_entries_by_ids` |

- Checks: `supabase/sql_checks/20260813120000_optimize_list_reception_entries_page_checks.sql`
- Frontend: migrate remaining direct `service_reception_entries` callers (Dashboard, Technician, Bodyshop, ServiceBooking, mobile prefill/floor)
- Status: **Applied + Vercel deployed** (2026-08-17)

## 2026-08-07

### P1-13 — service_reception_entries RLS bypass (complete family)

Apply **all three migrations in order** (one coordinated fix, shipped in slices because 07120000 was already applied first):

| Order | Migration | RPCs / changes |
|------|-----------|----------------|
| 1 | `20260807120000_fix_sa_save_reception_entry_timeout.sql` | `service_advisor_save_reception_entry`, sync trigger SECURITY DEFINER |
| 2 | `20260807130000_fix_reception_page_timeout.sql` | `list_reception_entries_page`, `create_reception_entry`, `update_reception_entry` |
| 3 | `20260807140000_service_reception_rls_bypass_complete.sql` | `get_reception_entry_by_id`, `get_reception_entry_latest_by_reg`, `list_reception_entries_by_jc_numbers`, `service_advisor_mark_invoice_done`, `bulk_create_reception_entries`, `search_reception_reg_numbers`; create/update +portal |
| 4 | `20260807141000_drop_reception_entry_rpc_duplicate_overloads.sql` | Drop pre-portal `create_reception_entry` / `update_reception_entry` overloads (07140000 leaves duplicates without this) |
| 36 | `20261231360000_bodyshop_floor_fitting_helper_DBL_0306.sql` + `20261231370000_bodyshop_floor_fitting_helper_legacy_DBL_0306.sql` | DBL-0306. Denter helper slot on 3. Fitting & electrical (FITTING_HELPER, `fitting_helper_*` columns, two role checks widened). |
| 37 | `20261231380000_bodyshop_reinspection_photos_DBL_0307.sql` | DBL-0307. Re-inspection photos table (floor incharge name + Gallery/Camera photos in the app). |

- Checks: `supabase/sql_checks/20260807140000_service_reception_rls_bypass_complete_checks.sql`
- Frontend (web): `src/lib/api/reception.ts`, `src/pages/ReceptionPage.tsx`, `src/components/PartsRequirementSection.tsx`
- Frontend (mobile): `mobile/src/app/(tabs)/reception.tsx`
- Status: **Code complete — deploy all 3 migrations + frontend**
- Notes: Root cause is systemic — every direct PostgREST path on `service_reception_entries` hits expensive RLS. Not a user/account issue. Remaining direct callers (BodyshopRepairPage, DashboardPage, edge function) are lower-traffic or already use dedicated RPCs where hot.

## 2026-07-21

### Prefix 20260721133000 (table name fix)

- Migration: `20260721133000_fix_service_history_refresh_table_names.sql`
- Check: `20260721133000_fix_service_history_refresh_table_names_checks.sql`
- Status: **Executed and verified** (applied via Management API; confirmed in metadata dump `2026-07-21T09:04:19Z`, sha256 `d09f040d…`)

### SUPABASE-003 / P1-12 — service history sync queue performance

- Plan: `docs/Implementation_plans/webversion/categories/supabase/active/SUPABASE-003_SERVICE_HISTORY_SYNC_QUEUE_PERFORMANCE_PLAN_2026-07-21.md`
- Status: **Executed and verified** (schema objects in `supabase/backups/full_metadata.sql` dump above)
- Migrations (apply order):
  1. `20260721150000_p1_12_service_history_chassis_indexes.sql` + checks — indexes `idx_ev_service_history_test_chassis_norm`, `idx_pv_service_history_test_chassis_norm`
  2. `20260721151000_p1_12_refresh_service_history_sql_opt.sql` + checks — `h.contact_full_name`, no `to_jsonb(h)`
  3. `20260721152000_p1_12_sync_queue_worker_and_cron.sql` + checks — default batch **50**, **60s** wall budget, pg_cron reschedule (job rows not in schema-only dump)
- Post-apply smoke: `process_all_service_history_sync_queue(5)` returned `processed_count=5` with large `remaining_due_count` (~21k) — queue draining under new limits; monitor over 24–48h for `57014` in logs
- Metadata authority: `supabase/evidence/authoritative_metadata_manifest.json` updated **2026-07-21T09:04:19Z**

## 2026-07-07

### Prefix 20260707070000
- Migration: 20260707070000_all_service_data_last_service_date_to_date.sql
- Check: 20260707070000_all_service_data_last_service_date_to_date_checks.sql
- Status: Executed and verified (applied directly via Supabase MCP)
- Notes:
  - `all_service_data.last_service_date` changed from `timestamp with time zone`
    to `date` (existing values truncated to their IST calendar date). Mirror
    table `all_service_data_dynamic.last_service_date` converted the same way
    to stay aligned with its source, per its existing column comment.
  - Added a new `date`-typed overload of
    `calc_all_service_assumed_next_service_date` so the
    `trg_set_all_service_assumed_columns` trigger call resolves to an exact
    type match; the pre-existing `text` and `timestamptz` overloads are left
    in place (unused by this table now, but not called from app code so kept
    for safety).
  - Updated `refresh_all_service_data_from_job_card_closed_data`,
    `refresh_all_service_data_from_service_history`, and
    `upsert_all_service_data_from_booking_source` to write/compare
    `last_service_date` as a plain date instead of timestamptz.
  - Accepted tradeoff: the closed-job sync freshness gate in
    `refresh_all_service_data_from_job_card_closed_data` now compares dates
    instead of timestamps, so two same-day closures for the same vehicle are
    indistinguishable for that gate (first-seen-wins, no update on a same-day
    replay).
  - Verification passed: both columns report `data_type = date`; three
    `calc_all_service_assumed_next_service_date` overloads present
    (date/text/timestamptz); forced-trigger spot checks matched a fresh
    recompute exactly; `all_service_data_dynamic` has zero rows out of sync
    with `all_service_data`; `refresh_all_service_data_from_job_card_closed_data`
    and `upsert_all_service_data_from_booking_source` run cleanly.
  - Pre-existing, unrelated finding surfaced during verification: 
    `refresh_all_service_data_from_service_history` errors because table
    `public."EV_service_history_test"` does not currently exist (only
    `PV_service_history_test` does). This is not caused by this migration —
    no table references were changed — and is left out of scope.

## 2026-06-25

### Prefix 20260625174500
- Migration: 20260625174500_all_service_data_booking_source_add_last_service_seed_from_rto_date.sql
- Check: 20260625174500_all_service_data_booking_source_add_last_service_seed_from_rto_date_checks.sql
- Status: Executed and verified
- Notes:
  - Booking-source insert mapping now seeds:
    - last_service_type = 'New'
    - last_service_date = rto_date (stored as timestamptz in IST)

### Prefix 20260625181500
- Migration: 20260625181500_all_service_data_booking_source_backfill_last_service_seed.sql
- Check: 20260625181500_all_service_data_booking_source_backfill_last_service_seed_checks.sql
- Status: Executed and verified
- Notes:
  - One-time backfill fixed historical booking-sync rows with updated_by_sale = true.
  - Validation passed:
    - sale_rows = 85
    - missing_last_service_type = 0
    - missing_last_service_date = 0
    - date_not_equal_vehicle_sale_date = 0

### Prefix 20260625200500
- Migration: 20260625200500_schedule_daily_ist_plus1h_booking_source_sync_incremental.sql
- Check: 20260625200500_schedule_daily_ist_plus1h_booking_source_sync_incremental_checks.sql
- Status: Executed and verified
- Notes:
  - Scheduler job created: booking-source-sync-daily-ist-plus1h
  - Schedule: 30 19 * * * (UTC) = 01:00 IST daily
  - Verification passed:
    - wrapper_exists = true
    - matching_job_rows = 1
    - active_matching_job_rows = 1

### Prefix 20260625221000
- Migration: 20260625221000_p1_07_disk_io_hotlist_indexes.sql
- Check: 20260625221000_p1_07_disk_io_hotlist_indexes_checks.sql
- Status: Executed and verified
- Notes:
  - Added indexes:
    - idx_sre_created_at_id_desc
    - idx_sre_service_type_created_at_id_desc
    - idx_ta_updated_assigned_desc
    - idx_vas_jc_closed_branch
  - Verification EXPLAIN now shows Index Scan for:
    - service_reception_entries ordered list
    - technician_assignments ordered list
    - service_vas_jc_data date-window ordered list

## 2026-07-06

### Prefix 20260706200000
- Migration: 20260706200000_ew_renewal_reminders.sql
- Check: 20260706200000_ew_renewal_reminders_checks.sql
- Status: Executed and verified
- Notes:
  - New table ew_renewal_reminders tracks WhatsApp "Renew Now" reminders sent
    10 days and 3 days before all_service_data.extended_warranty_end_date.
  - New wa_agent_config columns: ew_renewal_enabled, ew_renewal_template_id,
    ew_renewal_template_lang, ew_renewal_variable_map, ew_renewal_send_time.
  - pg_cron job ew-renewal-reminder-daily-ist registered at 30 6 * * * (12:00 IST).
  - Verification passed: table/columns/constraints/indexes present, cron job
    active with expected schedule/command.

### Prefix 20260706201000
- Migration: 20260706201000_ew_service_reminders.sql
- Check: 20260706201000_ew_service_reminders_checks.sql
- Status: Executed and verified
- Notes:
  - New table ew_service_reminders tracks WhatsApp "Book Now / Call Us"
    reminders sent 30 days and 15 days before
    all_service_data.extended_warranty_end_date, nudging customers to get
    serviced while EW coverage is still active.
  - New wa_agent_config columns: ew_service_reminder_enabled,
    ew_service_reminder_template_id, ew_service_reminder_template_lang,
    ew_service_reminder_variable_map, ew_service_reminder_send_time.
  - pg_cron job ew-service-reminder-daily-ist registered at 30 7 * * * (13:00 IST).
  - Verification passed: table/columns/constraints/indexes present, cron job
    active with expected schedule/command.

### Prefix 20260706202000
- Migration: 20260706202000_ew_reminder_wa_template_drafts.sql
- Check: 20260706202000_ew_reminder_wa_template_drafts_checks.sql
- Status: Executed and verified
- Notes:
  - Seeded two draft wa_templates rows: ew_renewal_reminder_v1
    (campaign_type=ew_reminder, single "Renew Now" quick-reply button) and
    ew_service_reminder_v1 (campaign_type=ew_service_reminder, "Book Now" +
    "Call Us" quick-reply buttons). Both remain in draft status until an
    admin reviews the copy and submits them to Meta for approval.
  - Both new jobs stay disabled (*_enabled=false) until a template is
    approved and wired up in the UI.

### Prefix 20260706220000
- Migration: 20260706220000_ew_renewal_responses_and_service_flow_button.sql
- Check: 20260706220000_ew_renewal_responses_and_service_flow_button_checks.sql
- Status: Executed and verified
- Notes:
  - ew_renewal_reminders gains responded_at/customer_response so a "Renew Now"
    tap can be recorded and surfaced as an interested lead on the EW Reminder page.
  - ew_service_reminders gains flow_response_id (mirrors auto_service_reminders)
    since wa-webhook's booking-Flow link-back now writes to whichever of the
    two tables the customer's reminder came from.
  - ew_service_reminder_v1's draft buttons updated to reuse the approved
    service_due_reminder_flow template's exact Flow ("Book Now", flow_id
    1329781145787136) and PHONE_NUMBER button ("Call Us", +917045181062)
    instead of static quick-replies.

## 2026-07-09

### Prefix 20260709180000
- Migration: 20260709180000_updation_reminders.sql
- Check: 20260709180000_updation_reminders_checks.sql
- Status: Executed and verified
- Notes:
  - New tables updation_import_batches (one row per chassis-list import,
    tracks matched-with-phone / matched-no-phone / unmatched counts) and
    updation_reminders (2 rows per matched chassis — reminder_number 1 sent
    immediately on import, reminder_number 2 scheduled gap_days later),
    supporting the import-driven "Updation Reminder" WhatsApp automation
    (Tata Motors recall/software-update campaigns).
  - New wa_agent_config columns: updation_reminder_enabled (gates only the
    day-N follow-up sweep — reminder 1 always sends on import),
    updation_reminder_template_id, updation_reminder_template_lang,
    updation_reminder_variable_map, updation_reminder_send_time,
    updation_reminder_gap_days (default 3).
  - pg_cron job updation-reminder-daily-ist registered at 30 4 * * *
    (10:00 IST), driving the reminder-2 follow-up sweep only.
  - No RLS / GRANT ALL to anon,authenticated,service_role, matching every
    sibling reminder table (auto_service_reminders, ew_service_reminders,
    ew_renewal_reminders) — verified via get_advisors that this introduces
    no new findings beyond that already-accepted posture.
  - Verification passed: tables/columns/constraints/indexes present, cron
    job active with expected schedule/command, config row defaults correct.
