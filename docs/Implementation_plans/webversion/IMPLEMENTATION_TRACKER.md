# Web Version Implementation Tracker

Last Updated: 2026-12-02 (INS-RECON tracker sync)
Scope: All webversion plans under active execution or review

Legend:
- NS = Not Started
- IP = In Progress
- BL = Blocked
- RV = Review
- DN = Done (ready to archive)

---

## Master Table

| Plan ID | Category | Title | Status | Owner | Source File | Last Updated |
|---|---|---|---|---|---|---|
| ACCOUNTS-001 | accounts | Mechanical + Bodyshop Accounts desk | IP | Accounts + Platform Team | docs/Implementation_plans/webversion/categories/accounts/active/ACCOUNTS-001_MECHANICAL_BODYSHOP_ACCOUNTS_DESK_PLAN_2026-09-11.md | 2026-09-19 |
| ACCOUNTS-002 | accounts | Finance reporting: expenses, revenue, reports (`main` @ `ed9b7ec0`; 49 reports; business impact doc EV-067; DBL-0101/0102 PROPOSED; production UI verification outstanding) | IP | Accounts + Platform Team | docs/Implementation_plans/webversion/categories/accounts/active/ACCOUNTS-002_FINANCE_REPORTING_EXPENSES_REVENUE_REPORTS_PLAN_2026-11-25.md | 2026-11-26 |
| ACCOUNTS-003 | accounts | Profit & Loss report (DBL-0103 VERIFIED and published; DBL-0104 VERIFIED; Phase 1 and salary rebuild authorized for publication; signed-in verification pending) | IP | Accounts + Platform Team | docs/Implementation_plans/webversion/categories/accounts/active/ACCOUNTS-003_PROFIT_AND_LOSS_REPORT_PLAN_2026-11-26.md | 2026-11-26 |
| ACCOUNTS-004 | accounts | Cash Book module (DBL-0198 VERIFIED in production 2026-12-11; next: Tally import + auto-receipt backfill; DBL-0200 add/remove branch VERIFIED 2026-12-11) | IP | Accounts + Platform Team | docs/Implementation_plans/webversion/categories/accounts/active/ACCOUNTS-004_CASH_BOOK_MODULE_PLAN_2026-12-11.md |
| ACCOUNTS-005 | accounts | BUSY payment export tracking, reconciliation, batches (DBL-0246 APPROVED; not applied prod) | IP | Accounts + Platform Team | docs/Implementation_plans/webversion/categories/accounts/active/ACCOUNTS-005_BUSY_PAYMENT_EXPORT_TRACKING_PLAN_2026-12-21.md | 2026-12-21 |
| CHAT-001 | chat | Advisor–customer vehicle chat (web inbox + customer screen) | IP | Web + Mobile + Platform | docs/Implementation_plans/webversion/categories/chat/active/CHAT-001_ADVISOR_CUSTOMER_CHAT_PLAN.md | 2026-09-25 |
| BODYSHOP-FLOW | bodyshop | Bodyshop module flow | IP | Bodyshop Team | docs/Implementation_plans/webversion/categories/bodyshop/active/Bodyshop-Flow.md | 2026-06-18 |
| BODYSHOP-QUEUE-001 | bodyshop | Canonical stage worklist backend | IP | Bodyshop Team + Platform Team | docs/Implementation_plans/webversion/categories/bodyshop/active/BODYSHOP-QUEUE-001_CANONICAL_STAGE_WORKLIST_BACKEND_PLAN_2026-06-20.md | 2026-06-20 |
| BODYSHOP-EARNINGS-001 | bodyshop | Bodyshop tracker solo bonus + support split earnings | IP | Bodyshop Team + Platform Team | docs/Implementation_plans/webversion/categories/bodyshop/active/BODYSHOP-EARNINGS-001_BODYSHOP_TRACKER_SOLO_BONUS_SUPPORT_SPLIT_PLAN_2026-07-17.md | 2026-07-17 |
| BODYSHOP-SETTLEMENT-001 | bodyshop | Stage 18 dual payment status (DO Main/GST/TDS + customer due/refund) | IP | Bodyshop Team + Platform Team + Accounts | docs/Implementation_plans/webversion/categories/bodyshop/active/BODYSHOP-SETTLEMENT-001_PAYMENT_RECONCILIATION_LEDGER_PLAN_2026-09-04.md | 2026-09-04 |
| BODYSHOP-RECOVERY-001 | bodyshop | Bodyshop Recovery book (DO / insurance due only) | IP | Bodyshop Team + Platform Team + Accounts | docs/Implementation_plans/webversion/categories/bodyshop/active/BODYSHOP-RECOVERY-001_DO_INSURANCE_RECOVERY_BOOK_PLAN_2026-09-04.md | 2026-09-04 |
| BODYSHOP-LOOKUP-001 | bodyshop | Repair Tracker global search lookup | IP | Bodyshop Team + Platform Team | docs/Implementation_plans/webversion/categories/bodyshop/active/BODYSHOP-LOOKUP-001_REPAIR_TRACKER_GLOBAL_SEARCH_PLAN_2026-09-04.md | 2026-09-04 |
| BODYSHOP-INSURER-001 | bodyshop | Insurance company Settings master + SA dropdown | NS | Bodyshop Team + Platform Team + Accounts | docs/Implementation_plans/webversion/categories/bodyshop/active/BODYSHOP-INSURER-001_INSURANCE_COMPANY_MASTER_PLAN_2026-09-04.md | 2026-09-04 |
| BODYSHOP-INS-RECON-001 | bodyshop | **DBL-0179c/d VERIFIED** — ledger reversal ₹1,984.40 applied 2026-12-09; Dot monitoring + historical recovery **GO** | IP | Bodyshop Team + Platform Team + Accounts | `BODYSHOP-INS-RECON-001_DBL_0179C_FINANCIAL_SAFETY_CLOSURE.md` | 2026-12-09 |
| BODYSHOP-CLAIM-INTIMATION-RC-001 | bodyshop | Claim Intimation RC auto-fill + Insurer PDF auto-fill (Web `/claim-intimation` + Mobile Customer & Staff; DBL-0377 drafted; pending prod apply/deploy) | IP | Bodyshop Team + Platform Team | docs/Implementation_plans/webversion/categories/bodyshop/active/BODYSHOP-CLAIM-INTIMATION-RC-001_CLAIM_INTIMATION_RC_AUTOFILL_MODULE_PLAN_2026-12-30.md | 2026-12-30 |
| CMP-01 | complaints | Complaints comprehensive plan | IP | Complaints Team | docs/Implementation_plans/webversion/categories/complaints/active/01_COMPREHENSIVE_PLAN.md | 2026-06-18 |
| DRIVE-001 | drive | Universal drive upload and storage offload | IP | Platform Team | docs/Implementation_plans/webversion/categories/drive/active/DRIVE-001_UNIVERSAL_DRIVE_UPLOAD_AND_STORAGE_OFFLOAD.md | 2026-06-18 |
| HELP-001 | help-tickets | Employee Help Tickets (Get Help) — web + shared backend | DN | Platform Team + Web + Mobile | docs/Implementation_plans/webversion/categories/help-tickets/active/HELP-001_COMPREHENSIVE_PLAN.md | 2026-08-11 |
| IMPORT-001 | import | Import upload governing plan | IP | Import Team | docs/Implementation_plans/webversion/categories/import/active/IMPORT_UPLOAD_GOVERNING_PLAN_2026-06-06.md | 2026-06-18 |
| IMPORT-002 | import | PSF incremental upsert governance plan (web /import only) | NS | Import Team + Platform Team + Ops | docs/Implementation_plans/webversion/categories/import/active/IMPORT-002_PSF_INCREMENTAL_UPSERT_GOVERNANCE_PLAN_2026-06-26.md | 2026-06-26 |
| IMPORT-003 | import | Vehicle Updation import (portal EV/PV replace-all) | IP | Import Team + Platform Team | docs/Implementation_plans/webversion/categories/import/active/IMPORT-003_VEHICLE_UPDATION_IMPORT_PLAN_2026-08-06.md | 2026-08-06 |
| TECH-EARNINGS-001 | operations | Technician daily earnings email automation | IP | Operations Team | docs/Implementation_plans/webversion/categories/operations/active/TECH-EARNINGS-001_TECHNICIAN_DAILY_EARNINGS_EMAIL_AUTOMATION_PLAN_2026-06-09.md | 2026-06-18 |
| OPS-UPDATION-001 | operations | Updation reminder WhatsApp automation | IP | Operations Team | docs/Implementation_plans/webversion/categories/operations/active/OPS-UPDATION-001_UPDATION_REMINDER_WHATSAPP_AUTOMATION_PLAN.md | 2026-09-04 |
| BUSY-001 | operations | BUSY accounting Party + Invoice export | IP | Accounts + Platform Team | docs/Implementation_plans/webversion/categories/operations/active/BUSY-001_BUSY_ACCOUNTING_EXPORT_PLAN_2026-09-10.md | 2026-09-12 |
| OPS-PSF-BOT-001 | operations | Post-service feedback bot routing | IP | Operations Team + Platform Team | docs/Implementation_plans/webversion/categories/operations/active/OPS-PSF-BOT-001_POST_FEEDBACK_BOT_ROUTING_PLAN_2026-09-11.md | 2026-09-11 |
| EARNINGS-EMAIL-002 | operations | SA + Bodyshop manpower earnings email report | IP | Operations Team + Bodyshop Team | docs/Implementation_plans/webversion/categories/operations/active/EARNINGS-EMAIL-002_SA_BODYSHOP_MANPOWER_EARNINGS_EMAIL_PLAN_2026-07-17.md | 2026-07-17 |
| PARTS-001 | parts | Service Advisor Parts order-date guard + GGN Stock | IP | Parts Team + Platform Team | docs/Implementation_plans/webversion/categories/parts/active/PARTS-001_SERVICE_ADVISOR_PARTS_ORDER_DATE_AND_GGN_STOCK_PLAN_2026-08-24.md | 2026-08-24 |
| PARTS-002 | parts | Estimate & Parts Master unique ids + Settings DB catalogue; Required/Optional; SA Create Estimate | IP | Parts Team + Platform Team | docs/Implementation_plans/webversion/categories/parts/active/PARTS-002_ESTIMATE_PARTS_MASTER_UNIQUE_ID_AND_DB_TRUTH_PLAN_2026-09-15.md | 2026-09-15 |
| RBAC-001 | rbac | RBAC implementation master | IP | RBAC Team | docs/Implementation_plans/webversion/categories/rbac/active/RBAC_IMPLEMENTATION_MASTER_2026-06-01.md | 2026-06-18 |
| RBAC-002 | rbac | Bodyshop standalone reception RBAC decoupling | NS | RBAC Team + Bodyshop Team + Platform Team | docs/Implementation_plans/webversion/categories/rbac/active/RBAC-002_BODYSHOP_STANDALONE_RECEPTION_RBAC_PLAN_2026-06-20.md | 2026-06-20 |
| RBAC-003 | rbac | Employee Master multi Business Role CSV (Option B) | NS | RBAC Team + Platform Team | docs/Implementation_plans/webversion/categories/rbac/active/RBAC-003_EMPLOYEE_MASTER_MULTI_BUSINESS_ROLE_CSV_PLAN_2026-07-18.md | 2026-07-18 |
| RECEPTION-001 | reception | Reception module plan | IP | Reception Team | docs/Implementation_plans/webversion/categories/reception/active/RECEPTION-001_RECEPTION_MODULE_PLAN.md | 2026-06-18 |
| RECEPTION-003 | reception | Reception identity + location-scoped SA dropdown | RV | Reception Team + RBAC Team + Platform Team | docs/Implementation_plans/webversion/categories/reception/active/RECEPTION-003_RECEPTION_IDENTITY_LOCATION_SCOPED_SA_PLAN_2026-09-30.md | 2026-09-30 |
| RECEPTION-002 | reception | Revisit detection (30-day floor SR types) | IP | Reception Team + Platform Team | docs/Implementation_plans/webversion/categories/reception/active/RECEPTION-002_REVISIT_DETECTION_PLAN_2026-08-06.md | 2026-08-06 |
| VEHICLE-PICKUP-001 | reception | Vehicle Pickup module (Driver Pickup workflow) | NS | Reception Team + Operations Team + Platform Team | docs/Implementation_plans/webversion/categories/reception/active/VEHICLE-PICKUP-001_VEHICLE_PICKUP_MODULE_PLAN.md | 2026-08-06 |
| WEBREDESIGN-MASTER | redesign | Web redesign master tracker | IP | Web UX Team | docs/Implementation_plans/webversion/categories/redesign/active/Webredesign_IMPLEMENTATION_PLAN_MASTER_TRACKER.md | 2026-06-18 |
| SUPABASE-001 | supabase | Supabase production hardening master plan | IP | Platform Team | docs/Implementation_plans/webversion/categories/supabase/active/SUPABASE-001_PRODUCTION_HARDENING_MASTER_PLAN.md | 2026-06-18 |
| SUPABASE-002 | supabase | all_service_data dynamic physical table realtime sync | IP | Platform Team | docs/Implementation_plans/webversion/categories/supabase/active/SUPABASE-002_ALL_SERVICE_DATA_DYNAMIC_TABLE_REALTIME_SYNC_PLAN_2026-06-20.md | 2026-08-17 |
| SUPABASE-003 | supabase | Service history sync queue performance (P1-12 completion) | DN | Platform Team | docs/Implementation_plans/webversion/categories/supabase/active/SUPABASE-003_SERVICE_HISTORY_SYNC_QUEUE_PERFORMANCE_PLAN_2026-07-21.md | 2026-07-21 |
| IDSPay RC + Phase 5 insurance sync (`rto_idspay` → `all_service_data`) | IP | Platform Team | docs/Implementation_plans/webversion/categories/supabase/active/SUPABASE-004_IDSPAY_RC_ADVANCE_VERIFICATION_EDGE_FUNCTION_PLAN_2026-07-22.md | 2026-07-22 |
| WARRANTY-001 | warranty | Warranty report import and reporting plan | IP | Warranty Team | docs/Implementation_plans/webversion/categories/warranty/active/WARRANTY-001_WARRANTY_REPORT_IMPORT_AND_REPORTING_PLAN.md | 2026-06-18 |

---

## Tracker Rules

1. Every new web plan must get a row here the same day it is created.
2. `DN` rows must be moved to completed mirror path within 24 hours of sign-off.
3. If blocked, add blocker reason directly in plan file and set status `BL`.
4. Keep one row per plan authority file (not per evidence file).