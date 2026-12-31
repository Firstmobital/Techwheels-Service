# Accounts desk v2 — Phase 3: screens

Branch `feature/accounts-desk-v2`. Builds on the Phase 2 RPCs (`docs/accounts-desk-v2-phase2-model.md`).
The screens never decide money rules themselves: buttons follow the flags from `accounts_row_status`
(`can_capture`, `can_receipt`, `can_gatepass`, `can_reprint`, `can_request_credit`) and every write is an RPC.

## What changed on screen

### Accounts desk (`/accounts`)

Tabs: **Mechanical · Mark Done | Bodyshop | Credit approvals (badge) | Credit ageing | Audit log**.
The badge is the number of credit requests waiting for a decision.

**Mechanical · Mark Done**
- Filters: Period (This week by default), SA, **Status** (desk status, with counts), Search. The KPI tiles are the same as before.
- Columns: Mark Done · JC / VRN (owner and service type underneath) · SA · Invoice · Billed · Received · Remaining (with "₹X round-off" underneath) · Status · Actions.
- Status chips: Awaiting payment (amber), Part paid (orange), Settled (green; "with round-off" underneath), No charge (grey), Credit requested (purple), On credit (blue, with due date), Credit rejected (red). A ₹0 job card without a reason shows "₹0 bill: SA must pick a No-charge reason".
- Actions: Capture / View · Receipt (only when `can_receipt`) · Gatepass (only when `can_gatepass`; the tooltip says why not) or Reprint once issued · Request credit (only when `can_request_credit`) · History.

**Capture modal**
- Invoice details section is unchanged (number, date, billed, file, Fetch from DMS).
- Payments: header tiles Billed / Already received / Round-off limit (with the rule, e.g. "2% of bill, max ₹500").
- Lines: mode · amount · reference · received on. Reference is disabled for cash and required for UPI / card / NEFT / cheque, with the inline error "Enter the UPI transaction ID" (card approval code, UTR, cheque number). Dates can't be in the future. "+ Add payment line", and "Fill remaining ₹X".
- Live totals: this entry, total received after save, remaining after save. Banners:
  - fully paid → green;
  - within the round-off limit → green, "₹X will be written off as round-off";
  - above the limit → amber, "₹X will still be owed …" with **Save & request credit**;
  - above the bill → red; the **Override reason** field appears only for users with `accounts_override` (or admin), otherwise "Reduce the amount".
- Receipts: every line, including round-off and voided lines (struck through, with who voided it and why). **Void** asks for a reason. Edit and Delete are gone.
- When the gatepass is allowed: **Issue gatepass**; once issued: **Reprint gatepass**. Link to the job card's history.

**Gatepass**
- Issue = `accounts_issue_gatepass` (number `GP-<FY>-<6 digits>`, e.g. `GP-2627-000003`), then copy 1 is printed and recorded.
- Copy 1 is marked ORIGINAL. Every later print is recorded as copy 2, 3, … and is stamped **DUPLICATE** diagonally with "DUPLICATE · copy N" by the number.
- The old unnumbered "Print copy" button is removed for mechanical (still there for Bodyshop).

**Request credit form**
- Amount (prefilled with what is owed, can't exceed it), "Customer will pay by" (today or later), reason, note (required).
- Live limit check from the server: customer and type, limit and days, already on credit on other job cards, total after this request, and the verdict "Within limit — any credit approver can approve" or "Needs senior manager: …" with the reason.

**Credit approvals**
- Chips: Waiting / Approved / Rejected / Revoked / Closed / All, with counts.
- Each request: who asked and when, JC / VRN / customer type, SA, billed and owed, amount and date, reason and note, limit check now, and Approve / Reject.
- People who can't decide see why: "you raised this request", "needs senior manager" or "needs Accounts Credit Approve".
- The same Approve / Reject (or the reason why not) also shows on the waiting job card's row in Mechanical · Mark Done. After approval the row's Gatepass button works.
- Reject and Revoke need a reason. Rejecting creates the SA task on the server.
- **Credit limits** card for managers (`accounts_credit_senior` or admin): limit and max days per customer type. Admins also get the desk settings (round-off %, cap, follow-up and escalation days).

**Credit ageing**
- Tiles 0–7 days / 8–30 days / 30+ days / Past expected date (amount and count). Click a tile to filter.
- Chips: All on credit (count and amount) and Follow-up due.
- Table: JC / VRN / gatepass number, customer and phone, SA, outstanding, expected date (red when overdue), age (from the gatepass date, or from approval until a gatepass exists), last follow-up and next date, and **Capture** / **Log follow-up**.

**Audit log**
- Global list with filters (area, who, dates).
- The same list per job card from History.
- Plain-language actions ("Payment captured (over bill, override)", "Gatepass reprinted (duplicate)", "Migrated: Keep on Credit", …) and a one-line summary of what changed.

### Service Advisor (`/service-advisor`)
- When the invoice amount typed is **₹0** (floor-completed, not Accident / Rusting), a **No-charge reason** picker appears under the amount (Free service, Warranty, Goodwill, Internal vehicle).
- Saving ₹0 without a reason is refused.
- After a save, `accounts_set_no_charge` records the reason (only SA / admin; billed must be ₹0).
- The saved reason is read back with `service_advisor_no_charge_reasons` (new migration `20261215100000`).

## Why the modals render into `<body>`

Every page is inside `.main`, which has `z-index: 1` and so creates its own stacking context. Any modal opened from inside a page therefore sits below the top bars (`z-index` 60–72), and a tall modal's header and close button end up hidden behind the navigation. This affects the whole app and was already the case before this work.

The Accounts modals now render through `src/components/accounts/Portal.tsx`, which puts them in `<body>`. Other pages are unchanged; the global fix is listed below.

## Files

- `src/lib/api/accountsProcess.ts`: typed wrappers for every Phase 2 RPC, labels, the IST date helpers, and the gatepass print page.
- `src/lib/api/accountsDesk.ts`: desk-status filter (`p_desk_status`) and per-status counts.
- `src/components/accounts/`: `StatusChip`, `CapturePanel`, `CreditRequestModal`, `CreditApprovalsTab` (includes the limits card), `CreditAgeingTab` (includes the follow-up modal), `AuditLogTab`, `Portal`, `format.ts`, `accountsDesk.css`.
- `src/pages/AccountsPage.tsx`: tabs, mechanical table, capture modal, gatepass issue / reprint, history. The old Keep on Credit checkbox, the receipt edit / delete code and the client-side gatepass rules are removed (about 1,240 lines changed, net about 430 fewer).
- `src/pages/ServiceAdvisorPage.tsx`: the No-charge reason picker.
- `src/lib/api/accounts.ts`: `AccountsMechanicalCase` gains `status`, `desk_status`, `received_actual`, `round_off_amount`, `no_charge_reason`. The gatepass HTML helpers are exported.

## How it was checked

All checks ran against local Supabase with every migration applied and the 12k-row seed, using a production build in headless Chromium.

**Accounts desk: 28 checks, all pass, no console errors.**

- Accounts user:
  - columns and tabs are right;
  - the Status filter works;
  - Gatepass is disabled while part paid;
  - UPI without a reference shows the inline error and Save is disabled;
  - the shortfall banner offers "Save & request credit";
  - cash disables the reference;
  - two lines leaving ₹424.57 against a ₹482.56 limit show "written off as round-off" and save as Settled with round-off, and the receipts list shows the round-off line;
  - Issue gatepass prints `GP-2627-…` ORIGINAL; Reprint prints "DUPLICATE · copy 2" with the stamp;
  - History lists captured / round-off / issued / printed / reprinted;
  - the credit request shows the limit check (corporate within ₹2,00,000);
  - the row shows "Credit requested" and the approvals badge goes up;
  - the requester can't decide their own request.
- Credit approver:
  - an over-limit request shows "Can't decide: needs senior manager";
  - Reject is disabled until a reason is typed;
  - Approve removes the request from Waiting.
- Admin:
  - the limits and settings card is shown;
  - the ageing tiles show;
  - a follow-up is logged and shown;
  - the audit log lists "Follow-up logged" and "Credit approved".

**Service Advisor: 1 flow.**
- With the amount at ₹0, the picker appears and saving without a reason is blocked.
- With "Free service" picked, the save marks the job done with billed ₹0 and reason `free_service`, and the status becomes `no_charge`.

**Static checks:** `tsc -p tsconfig.app.json` is clean. ESLint is clean on the changed files; the two `matchesSearch` hook warnings in `ServiceAdvisorPage.tsx` were already there.

## Known limits / follow-ups

- `src/lib/supabase.ts` reads `process.env[...]` by dynamic key. Vite's `define` can't substitute that, so every build uses the hard-coded production URL and key whatever `VITE_SUPABASE_URL` says. (Local test builds patch the fallback temporarily; nothing in the repo is changed.) Fix: read `import.meta.env.VITE_SUPABASE_URL` directly.
- `accounts_mechanical_case_json(bigint)` (existing, not part of this work) is `SECURITY DEFINER`, callable by any signed-in user, and has no permission check. It returns the owner's name and phone for any job card. Suggest revoking EXECUTE from `authenticated`, or adding `accounts_can_access()`. The new screens don't use it.
- The Follow-up due chip filters the current page (50 rows) only.
- Bodyshop is unchanged. It keeps its own settlement flow; the v2 process covers mechanical job cards.
