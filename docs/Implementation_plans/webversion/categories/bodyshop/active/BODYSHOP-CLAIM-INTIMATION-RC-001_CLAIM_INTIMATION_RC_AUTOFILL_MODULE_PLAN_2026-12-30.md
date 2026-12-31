# BODYSHOP-CLAIM-INTIMATION-RC-001: Claim Intimation RC Auto-Fill Module (Staff Web App)

**Plan ID:** BODYSHOP-CLAIM-INTIMATION-RC-001  
**Created:** 2026-12-30  
**Priority:** HIGH  
**Owner:** Bodyshop Team + Platform Team  
**Status:** `IP` (In Progress — implemented locally across DB migration `DBL-0377`, Edge Function `claim-intimation-form` + PDF auto-filler, Web `/claim-intimation`, Mobile Customer App `/(customer)/claim-intimation`, and Mobile Staff App `/claim-intimation`; awaiting production DB apply, Edge deploy, and push)  
**Platform / Surface:** Web (`/claim-intimation`) + Mobile Customer App (`/(customer)/claim-intimation`) + Mobile Staff App (`/claim-intimation`)  
**Related Plans:** `SUPABASE-004` (`invoke-rc-provider` + `public.rto_idspay`), `DBL-0376` (`settings_insurance_companies.claim_form_pdf_*` + `insurance-claim-forms` bucket with 18 uploaded insurer Claim Form PDFs)

---

## Executive Summary

Build a dedicated **Claim Intimation** RBAC module (`/claim-intimation`) inside the authenticated Techwheels Staff Web App (`/home`) where staff enter a vehicle's Registration (RC) number, automatically fetch all **59 vehicle, owner, insurance, financer, address, permit, PUCC, and compliance fields** from the already-deployed **IDSPay RC Advance Verification API** (`POST /srv2/validation/rc` via `supabase/functions/invoke-rc-provider` and `public.rto_idspay` cache), review/edit the auto-filled application form, save the claim intimation record, and generate a clean **Printable / PDF Summary** (with both Staff Full Copy and Masked PII Summary modes).

**Key Architectural Reuse (Verified 2026-12-30):**
- No new IDSPay integration or credentials plumbing is required — `invoke-rc-provider` (ACTIVE v20, `verify_jwt: true`) and `public.rto_idspay` (14,053 verified rows, active today `2026-12-30`) already implement the exact `POST /srv2/validation/rc` contract documented in `ServiceDocumentation.pdf` with **59/59 field parity**.
- All IDSPay credentials (`IDSPAY_API_ID`, `IDSPAY_API_KEY`, `IDSPAY_TOKEN_ID`, `IDSPAY_ENV`) remain strictly in Supabase Edge Secrets — **never** exposed to the browser or committed to the repo.

**Risk Level:** 🟡 MEDIUM (third-party per-call wallet billing, owner PII visibility governance, new RBAC module + persistence table)  
**Estimated Duration:** 1.5–2 days (after approval)  
**Rollback Strategy:** Revert frontend route/nav commits; run paired rollback SQL script dropping `claim_intimation_applications`, `rc_lookup_rate_limit`, helper functions, and the `claim_intimation` row in `public.modules` (existing `rto_idspay` and `invoke-rc-provider` remain untouched).

---

## Locked Scope & Decisions (Owner Confirmed 2026-12-30)

| # | Decision Area | Locked Choice |
|---|---|---|
| D1 | Surface & Access | **Staff Web App (`/home`) only** — new RBAC-protected module at `/claim-intimation` (`public.modules.name = 'claim_intimation'`). Not exposed on the anonymous public site (`service.techwheels.in`). |
| D2 | PII & Credit Protection | **Authenticated RBAC + Server-side Rate Limiting + Cache-First (`rto_idspay`)**. Full 59-field RC data visible only to authorized staff; printable output also includes a **Masked PII Summary** mode (vehicle + insurer summary with masked owner/address/chassis) safe for external/customer sharing or any future public extension. |
| D3 | Form Scope & Output | **RC auto-filled application form (all 59 IDSPay fields)** organized into logical editable sections + **Save / Draft / Submit** history list + **Printable / PDF Summary** only. Does not modify existing `/bodyshop-repair` Non-TMI (`bodyshop-claim-intimation`) or TMI (`bodyshop-tmi-intimation`) workflows. |
| D4 | Credentials Handling | Reuse existing Supabase Edge Secrets in `invoke-rc-provider` (`IDSPAY_API_ID`, `IDSPAY_API_KEY`, `IDSPAY_TOKEN_ID`, `IDSPAY_ENV=prod`). Zero client-side secrets. |

---

## Readiness & Pre-Plan Test Evidence (Verified 2026-12-30)

### 1. Isolated Contract & Parser Parity Test
Executed locally against `supabase/functions/_shared/idspayRcFields.ts` using the exact `POST /srv2/validation/rc` success (`status.code = 200`) and error (`status_code = 422`, `verification_failed`) sample payloads from `ServiceDocumentation.pdf`:

| Check | Result | Detail |
|---|---|---|
| Sample `data.*` keys vs `IDSPAY_DATA_FIELD_KEYS` | ✅ PASS | **59 / 59 fields matched** (0 missing, 0 extra) |
| `isIdspayVerificationSuccess(sampleSuccess)` | ✅ PASS | `true` (`isIdspayVerificationFailure` = `false`) |
| `isIdspayVerificationFailure(sampleError)` | ✅ PASS | `true` (`isIdspayVerificationSuccess` = `false`) |
| `mapIdspayDataToColumns` + `extractIdspayDataForResponse` | ✅ PASS | All 59 fields round-tripped; booleans (`is_commercial`, `financed`) and JSONB (`split_present_address`, `split_permanent_address`, `blacklist_details`, `challan_details`) preserved |

### 2. Live Production Readiness (`jmdndcphkmaljhwgzqxq`, Read-Only Check)
| Component | Live Status | Evidence |
|---|---|---|
| Edge Function `invoke-rc-provider` | ✅ ACTIVE | Version 20, `verify_jwt: true`, calls `https://javabackend.idspay.in/api/v1/{prod\|uat}/srv2/validation/rc` |
| Table `public.rto_idspay` | ✅ LIVE | **14,053 verified rows**, latest fetch `2026-12-30 05:30:26 IST`, avg live call latency `6,874 ms` (~6.9s) |
| Live Field Completeness (`rto_idspay`) | ✅ HIGH | `chassis`: 99.9% (14,040), `owner_name`: 99.4% (13,969), `vehicle_insurance_policy_number`: 94.7% (13,303) |
| Existing Downstream Sync | ✅ ACTIVE | Trigger `trg_refresh_all_service_data_from_rto_idspay` automatically syncs verified RC insurance/owner updates to `public.all_service_data` |

### 3. Gaps Identified for Implementation
1. **No Frontend Client for `invoke-rc-provider`**: Currently only called server-to-server by `supabase/functions/insurance-renewal-telecalling/rc_fetch_worker.ts`; no typed web client exists in `src/lib/api/`.
2. **No Per-User RBAC Gate or Live-Call Rate Limit in `invoke-rc-provider`**: Currently any authenticated JWT can invoke `invoke-rc-provider` without a module permission check or hourly live-call throttle, creating a wallet-drain risk if a staff user or script spams lookups.
3. **No Dedicated Claim Intimation Application Persistence**: No table exists for standalone RC-autofilled Claim Intimation application records (`CI-xxxxx`) or audit tracking of who fetched/edited/printed them.
4. **No `/claim-intimation` Route or RBAC Module**: `claim_intimation` is not yet registered in `public.modules`, `src/App.tsx`, `src/lib/nav/navCatalog.ts`, or `docs/shared/reference/MODULE_ROUTE_CONTRACT.md`.

---

## Architecture & Data Design

### 1. Database Objects (New Objects Only — Next Available DBL ID > `DBL-0376`)
- **`public.modules` row**:
  - `name = 'claim_intimation'`, `label = 'Claim Intimation'`, `description = 'RC auto-filled claim intimation application form, saved records, and printable/PDF summary'`, `icon = 'shield'`, `route = '/claim-intimation'`, `is_active = true`.
- **RBAC Helper Functions** (`SECURITY DEFINER`, `set search_path = public`, `REVOKE ALL FROM PUBLIC`):
  - `public.user_can_view_claim_intimation() RETURNS boolean` — `is_admin()` OR active `user_module_permissions` row for `claim_intimation` with `can_view = true`.
  - `public.user_can_modify_claim_intimation() RETURNS boolean` — `is_admin()` OR active `user_module_permissions` row for `claim_intimation` with `can_modify = true`.
- **New Table `public.claim_intimation_applications`** (RLS enabled):
  - `id bigserial PRIMARY KEY`
  - `application_no text GENERATED ALWAYS AS ('CI-' || lpad(id::text, 5, '0')) STORED`
  - `reg_no text NOT NULL` (normalized uppercase alphanumeric, `CHECK (reg_no ~ '^[A-Z0-9]{4,15}$')`)
  - `status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'archived'))`
  - `rto_idspay_id uuid REFERENCES public.rto_idspay(id) ON DELETE SET NULL`
  - `rc_source text NOT NULL DEFAULT 'manual' CHECK (rc_source IN ('rto_idspay', 'live', 'manual'))`
  - `rc_fetched_at timestamptz`
  - `rc_snapshot jsonb` (immutable copy of IDSPay `data` at fetch time for auditability)
  - `form_data jsonb NOT NULL DEFAULT '{}'::jsonb` (all 59 editable IDSPay fields + optional staff remarks)
  - Key indexed summary columns synced on write for fast search/filtering: `owner_name text`, `vehicle_manufacturer_name text`, `model text`, `chassis text`, `engine text`, `vehicle_insurance_company_name text`, `vehicle_insurance_policy_number text`, `vehicle_insurance_upto text`, `rc_financer text`
  - `created_by uuid NOT NULL DEFAULT auth.uid()`, `created_by_email text`, `updated_by uuid`, `updated_by_email text`, `created_at timestamptz NOT NULL DEFAULT now()`, `updated_at timestamptz NOT NULL DEFAULT now()`.
  - Indexes: `(created_at DESC)`, `(reg_no)`, `(status, created_at DESC)`, `(application_no)`.
  - RLS Policies: `SELECT` via `user_can_view_claim_intimation()`; `INSERT`/`UPDATE` via `user_can_modify_claim_intimation()`; no `anon` access; hard `DELETE` restricted to `is_admin()`.
- **New Table `public.rc_lookup_audit`** (server-only rate limiting & wallet audit):
  - `id bigserial PRIMARY KEY`, `user_id uuid`, `reg_no text NOT NULL`, `source text NOT NULL` (`'cache'` | `'live'` | `'error'`), `http_status integer`, `duration_ms integer`, `created_at timestamptz NOT NULL DEFAULT now()`.
  - RLS enabled, `REVOKE ALL` from `anon, authenticated` (service-role written by `invoke-rc-provider`, admin-readable via RPC if needed).

### 2. Edge Function Hardening (`supabase/functions/invoke-rc-provider/index.ts`)
- Keep backward compatibility for existing service-role callers (`insurance-renewal-telecalling/rc_fetch_worker.ts`).
- When called with a user JWT (non-service-role):
  1. Verify caller session via `supabase.auth.getUser(token)`.
  2. Verify caller has RBAC access (`is_admin()` OR `claim_intimation` / `insurance_renewal_telecalling` / `bodyshop_repair` view permission).
  3. Always check `public.rto_idspay` cache first (`expires_at > now()`) — cache hits do **not** consume live rate-limit quota or IDSPay wallet balance.
  4. Before making a live IDSPay HTTP call, enforce rate limits via `rc_lookup_audit` (default: **20 live lookups / user / hour**, **100 live lookups / org / hour**; configurable via env vars `RC_LIVE_LIMIT_PER_USER_HOUR`, `RC_LIVE_LIMIT_ORG_HOUR`). Return HTTP `429` with clear retry message if exceeded.
  5. Optional `forceRefresh?: boolean` (admin or `can_modify` only, still subject to rate limit) to bypass a valid cache row if staff suspect stale insurance data.
  6. Log every lookup (`cache` / `live` / `error`) to `public.rc_lookup_audit`.

### 3. Frontend Module (`/claim-intimation`)
- **Files to Create / Update**:
  - Create `src/lib/api/claimIntimationRc.ts` — typed 59-field `IdspayRcData` interface, RC number normalizer/formatter, `fetchRcDetails(regNo, { forceRefresh })` calling `invoke-rc-provider`, CRUD helpers for `claim_intimation_applications`, and PII masking helper for Masked Summary printouts.
  - Create `src/pages/ClaimIntimationPage.tsx` — main workspace with:
    - **Top RC Lookup Bar**: Prominent registration number input box (`RJ14 AB 1234`), `Fetch RC Details` button (Enter key supported; explicit trigger or valid-format confirm — never on partial keystroke to protect IDSPay credits), loading state with ~7s hint, cache/live badge + timestamp, `Refresh Live` button, and graceful 422/network error banner with manual-entry fallback.
    - **Complete 59-Field Auto-Filled Application Form** in 7 clear card sections:
      1. **Vehicle Identity & Specs** (14 fields): `reg_no`, `vehicle_manufacturer_name`, `model`, `class`, `vehicle_category`, `body_type`, `type` (Fuel), `norms_type`, `vehicle_colour`, `chassis`, `engine`, `vehicle_manufacturing_month_year`, `vehicle_cubic_capacity`, `vehicle_cylinders_no`
      2. **Owner & RC Status** (6 fields): `owner_name`, `owner_father_name`, `owner_count`, `mobile_number`, `status`, `status_as_on`
      3. **Insurance & Financer** (5 fields): `vehicle_insurance_company_name`, `vehicle_insurance_policy_number`, `vehicle_insurance_upto` (with expired/active visual badge), `financed`, `rc_financer`
      4. **Registration, RTO, Tax & PUCC** (7 fields): `reg_date`, `rc_expiry_date`, `reg_authority`, `rto_code`, `vehicle_tax_upto`, `pucc_number`, `pucc_upto`
      5. **Addresses (Present & Permanent + Split Fields)** (4 groups): `present_address` + `split_present_address` (`address_line`, `city`, `district`, `state`, `pincode`, `country`), `permanent_address` + `split_permanent_address`
      6. **Weights, Capacities & Dimensions** (7 fields): `gross_vehicle_weight`, `unladen_weight`, `wheelbase`, `vehicle_seat_capacity`, `vehicle_sleeper_capacity`, `vehicle_standing_capacity`, `rc_standard_cap`
      7. **Permits, Non-Use, NOC, Blacklist & Challans** (16 fields): `is_commercial`, `permit_number`, `permit_type`, `permit_issue_date`, `permit_valid_from`, `permit_valid_upto`, `national_permit_number`, `national_permit_upto`, `national_permit_issued_by`, `non_use_status`, `non_use_from`, `non_use_to`, `noc_details`, `blacklist_status`, `blacklist_details`, `challan_details`
    - **Actions Bar**: `Save Draft`, `Submit Application`, `Print / Save PDF (Staff Full)`, `Print / Save PDF (Masked Summary)`, `Reset / New Form`.
    - **Saved Applications Drawer / Tab**: Search by `CI-xxxxx`, registration number, owner name, or policy number; filter by `draft` / `submitted` / `archived`; click any row to reopen, edit, or print.
  - Create `src/lib/print/claimIntimationSummaryHtml.ts` — clean, branded Techwheels printable HTML/CSS sheet (`@media print` A4 layout) supporting both `full` (staff) and `masked` (customer/external) PII modes.
  - Update `src/App.tsx` — lazy-import `ClaimIntimationPage`, add `'claim_intimation'` to `ModuleName`, `'/claim-intimation'` to `AppRoute` & `ROUTE_MODULE_MAP`, and register `<Route path="/claim-intimation" ... />`.
  - Update `src/lib/nav/navCatalog.ts` — add `{ to: '/claim-intimation', label: 'Claim Intimation', icon: 'shield' }` to `NAV_ITEMS`.
  - Update `docs/shared/reference/MODULE_ROUTE_CONTRACT.md` — add `claim_intimation` row in Module-Route Matrix.

---

## Implementation Phases

### Phase 1 — Database Schema & RBAC Migration (`NS`)
- Assign next unique `DBL-XXXX` ID in `docs/shared/reference/DB_CHANGE_LEDGER.md`.
- Write forward migration, read-only verification SQL checks (`supabase/sql_checks/`), and rollback SQL (`supabase/sql_checks/rollback/`):
  - Register `claim_intimation` in `public.modules`.
  - Create `user_can_view_claim_intimation()` and `user_can_modify_claim_intimation()`.
  - Create `public.claim_intimation_applications` + indexes + RLS + `updated_at` trigger.
  - Create `public.rc_lookup_audit` (server-only rate limit + wallet audit log).
- Apply migration (only with explicit DB apply authorization) and refresh `supabase/backups/full_metadata.sql` via `npm run db:backup:metadata`.

### Phase 2 — Edge Function Guard & Rate-Limiting (`NS`)
- Update `supabase/functions/invoke-rc-provider/index.ts`:
  - Enforce JWT user RBAC check for non-service-role calls while keeping `insurance-renewal-telecalling` service-role worker working unchanged.
  - Enforce per-user and org-wide live-call hourly rate limits via `rc_lookup_audit`.
  - Support optional `forceRefresh` flag for `can_modify` / `admin` callers.
  - Return structured error codes (`400`, `401`, `403`, `422`, `429`, `502`) cleanly.
- Deploy `invoke-rc-provider` (only with explicit Edge deploy authorization) and verify both cache-hit and rate-limit paths.

### Phase 3 — Frontend `/claim-intimation` Module & Printable Summary (`NS`)
- Implement `src/lib/api/claimIntimationRc.ts`, `src/lib/print/claimIntimationSummaryHtml.ts`, and `src/pages/ClaimIntimationPage.tsx`.
- Wire RBAC route and navigation in `src/App.tsx` and `src/lib/nav/navCatalog.ts`.
- Support View-only users (can search/view/print saved applications, cannot save/edit/force-refresh) vs Modify/Admin users (full fetch, edit, save, submit, print).

### Phase 4 — Automated Harness, Build Validation & Practical Verification (`NS`)
- Add unit harness `scripts/claim-intimation-rc.harness.ts` covering:
  - All 59 IDSPay fields mapping & normalization (including `split_*_address`, `blacklist_details`, `challan_details`, booleans, `"Na"`/`""` values).
  - Registration number sanitization (`rj-14 ab 1234` → `RJ14AB1234`).
  - PII masking helper (`full` vs `masked` print output verification).
  - Error payload handling (`422 Verification Failed`, `429 Rate Limit`, timeout).
- Run `npm run build`, `npm run lint`, harness script, and practical end-to-end verification in browser (live fetch / cache hit, form auto-fill, save draft, reopen, print PDF both modes, RBAC deny check for unauthorized user).
- Update `docs/shared/reference/MODULE_ROUTE_CONTRACT.md` and promote plan evidence.

---

## Real-Time Activity Tracker

| Phase | Task | Status | Notes |
|---|---|---|---|
| Pre-Plan | Audit `ServiceDocumentation.pdf`, existing `invoke-rc-provider`, `rto_idspay`, & UI modules | ✅ COMPLETED | Verified 2026-12-30 |
| Pre-Plan | Isolated 59-field parser test + live Supabase readiness check | ✅ COMPLETED | 59/59 fields PASS; 14,053 live rows in `rto_idspay` |
| Pre-Plan | Lock expanded scope with owner (Customer Mobile App + Advisor Web & Mobile + Official Insurer Claim Form PDF auto-fill via DBL-0376 templates) | ✅ COMPLETED | Owner approved implementation 2026-12-30 |
| Phase 1 | DB migration `DBL-0377` (`modules`, `claim_intimation_applications`, `rc_lookup_audit`, `claim_form_field_map`, `claim-intimation-pdfs` bucket, checks, rollback) | ✅ COMPLETED | Applied to production `jmdndcphkmaljhwgzqxq` 2026-12-30; all 10/10 SQL checks `true` |
| Phase 2 | Dual-auth Edge Function `claim-intimation-form` (Customer session + Staff JWT, rate limits, IDSPay + `rto_idspay` cache, `pdf-lib` AcroForm/Overlay/Schedule+Template PDF filler) | ✅ COMPLETED | Deployed & ACTIVE v1 (`verify_jwt: false`); CORS 200, unauth 401, bad customer session 401 verified live |
| Phase 3 | Web `/claim-intimation` + Mobile Customer App `/(customer)/claim-intimation` + Mobile Staff `/claim-intimation` | ✅ COMPLETED | Implemented & wired into Web and Mobile routes/navigation |
| Phase 4 | Unit harness (`scripts/claim-intimation-rc.harness.ts`), web build, lint, mobile typecheck, docs sync, push | ✅ COMPLETED | All checks PASS; pushing `main` -> `origin/main` (Vercel auto-deploy); Mobile OTA optional next |

---

## Risk Assessment Matrix

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| IDSPay Business Wallet drain from repeated or accidental lookups | Medium | High | Cache-first via `rto_idspay` (24h TTL); explicit `Fetch` action (never on keystroke); server-side hourly rate limits (Customer 5/hr, Staff 25/hr, Org 120/hr) logged in `rc_lookup_audit` |
| Unauthorized viewing of owner PII (address, policy, chassis) | Low | High | Strictly inside authenticated Customer App (`customer_require_session` — own records only) and Staff Web/Mobile App (`claim_intimation` / `service_advisor` / `bodyshop_repair` / `reception` / `admin` RBAC); zero anonymous access |
| Flat (non-AcroForm) insurer Claim Form PDFs lacking field coordinates | High | Medium | 4-tier PDF engine: Tier 1 AcroForm auto-fill → Tier 2 `claim_form_field_map` coordinate overlay → Tier 3 Auto-Filled Official A4 Claim Schedule & Customer Declaration merged seamlessly with the insurer's official PDF (+ top-margin Ref/Reg/Policy stamp) → Tier 4 Standalone Filled Motor Claim Form for the 6 insurers without uploaded PDFs |
| IDSPay live call latency (~7s avg) or upstream timeout / 422 failure | Medium | Medium | Clear loading indicator, 25s timeout handling, friendly error message, and full manual entry fallback |
| Breaking existing `insurance-renewal-telecalling` or `/bodyshop-repair` flows | Low | High | `claim-intimation-form` is a dedicated Edge Function and `claim_intimation_applications` is a new table; existing `invoke-rc-provider`, `rto_idspay`, and `/bodyshop-repair` remain untouched |

---

## Success Criteria & Sign-Off

1. Customer in Mobile App or Advisor in Web/Mobile enters RC number, taps **Fetch RC**, sees vehicle/owner/insurance auto-filled, enters 5 quick accident fields, and taps **Save & Generate Claim Form PDF**.
2. Insurer is auto-matched against `settings_insurance_companies` + `settings_insurance_company_aliases` (18/24 insurers already have blank PDFs in `insurance-claim-forms` via `DBL-0376`).
3. Generated PDF is ready to print and hand to the customer for signature, and customer-submitted intimations immediately appear in the Advisor's **Recent Intimations** queue for 1-click printing.
4. Zero IDSPay credentials appear in frontend/mobile bundles or git history.
5. `scripts/claim-intimation-rc.harness.ts`, `npm run build`, `eslint`, `npm run mobile:typecheck`, and `npm run docs:validate:plans` all pass cleanly.

**Owner Sign-Off:** ✅ Implementation, production DB apply (`DBL-0377`), Edge deploy (`claim-intimation-form`), and push authorized 2026-12-30.

---

## Notes & Lessons Learned

- **2026-12-30 Discovery 1:** `invoke-rc-provider` and `public.rto_idspay` (`SUPABASE-004`) already implement the exact IDSPay `POST /srv2/validation/rc` contract from `ServiceDocumentation.pdf` with 59/59 field parity and 14,053 live verified vehicles.
- **2026-12-30 Discovery 2:** `DBL-0376` already added `claim_form_pdf_*` columns on `settings_insurance_companies` and uploaded 18/24 blank motor claim form PDFs in the `insurance-claim-forms` bucket, enabling immediate insurer-specific PDF generation.
- **2026-12-30 Test Catch:** Unit harness caught `DrivingLicenceNo` matching `/vin/i` inside `chassis_no` — fixed by enforcing word boundaries (`\bvin\b`, `\bcc\b`, `\bkm\b`, `\btel\b`, `\bdl\b`, `\bfir\b`) in `ACRO_RULES`.
