# Insurance Renewal Accounts (IRA): standalone edition

This is the complete code for the Insurance Renewal & Accounts module, **without bank reconciliation and Payment Inbox sync**.
Accounts staff verify each customer receipt by hand: they check it in the bank and write down how they checked it.

## What is in this edition

| Menu | What it does |
|---|---|
| Dashboard | Counts and amounts by status, how long items have been pending, and work waiting for you |
| New Insurance Entry | Upload the policy PDF (AI reads the fields; you check them). Add payment screenshots as evidence. Direct-to-insurer fills the amount and date from the policy |
| All Renewals | Search, filter and export the list, including Discount and Refund columns. Click a row to open the case |
| Payment Verification (accounts) | Receipts waiting to be checked: **Verify** (with a note on how it was checked), **Reject** (with a reason), **Un-verify** (accounts manager only) |
| Refund Management | Approve discounts and refunds. Accounts record the refund payment (UTR required). A **second** accounts person verifies it |
| Reports | Pending balances, items not yet verified, discounts, refunds, and the audit log, all exportable to Excel |

What was removed, compared with the full module:
- Bank statement import, bank accounts, bank transactions, and matching scores or suggestions.
- Allocations, splitting one bank credit across cases, and Payment Inbox sync.

The status of a receipt is now kept on the receipt itself: `reported` → `verified` or `rejected`.

## Rules the database enforces (not just the screen)

- All writes go through `SECURITY DEFINER` functions named `ira_*`. Tables can only be read, under row-level security.
- Sales and branch staff see only their own branch, unless they hold `finance_all_branches`.
- A receipt can be verified only by accounts, and only with a note. The person who entered a receipt cannot verify it (admins excepted).
- A verified receipt cannot be edited. Only the accounts manager can un-verify it, and only with a reason. Un-verifying reopens a closed case.
- Discount: up to `discount_auto_approve_pct`% of the premium (10 by default, all discount types) is approved at once. A larger discount needs manager approval.
- Refunds follow these steps: committed → approved by the insurance manager → paid by accounts (UTR required) → verified by a different accounts person.
- There is no automatic payment of any kind.
- Nothing financial can be hard-deleted: triggers block `DELETE`. Every change is written to `ira_audit_log`, which cannot be edited.
- Documents are kept in the private bucket `ira-documents` and opened through short-lived signed URLs.
- AI only reads documents into a draft. A person checks and saves every value. Instructions found inside a document are ignored. AI never approves anything.

## Folder layout

```
supabase/migrations/00_host_prerequisites.sql      users, modules, permissions, employees, vehicles, insurers + is_admin()/has_module_*()
                                                   (each created ONLY if missing; skip if your CRM already has them)
supabase/migrations/01_insurance_renewal_accounts.sql   the module: tables, ledger view, RPCs, RLS, audit, storage bucket
supabase/migrations/99_rollback_insurance_renewal_accounts.sql   removes the module (deletes its data, so export first)
supabase/functions/ira-doc-extract/index.ts        Edge Function: reads a policy PDF / payment screenshot with OpenAI
supabase/tests/                                    SQL scenario test + a local stub of Supabase's auth/storage schemas
web/src/lib/supabase.ts                            Supabase client (reads .env, anon key only)
web/src/lib/api/insuranceRenewalAccounts.ts        all data access (typed)
web/src/lib/ira/parsers.ts                         Excel/CSV policy-report parser
web/src/pages/InsuranceRenewalAccountsPage.tsx     the page with the tabs
web/src/pages/insuranceRenewalAccounts/*.tsx, ira.css   the tabs, the case panel, shared helpers and styles
```

## Setup

1. **Use a test or staging Supabase project first.** Do not run this against live financial data until you have tested it.
2. In the SQL editor, run the files in order:
   1. `00_host_prerequisites.sql`. Skip it if your CRM already has `users`, `modules`, `user_module_permissions`, `employee_master`, `user_employee_links` and the functions `is_admin()`, `has_module_view(text)`, `has_module_modify(text)` and `my_employee_code()` with the same meaning.
   2. `01_insurance_renewal_accounts.sql`.
3. Deploy the Edge Function and set the AI key as a secret. The key never goes into the frontend.
   ```bash
   supabase functions deploy ira-doc-extract
   ```
   ```bash
   supabase secrets set OPENAI_API_KEY=sk-...
   ```
   Without the key, entry still works: staff type the fields in by hand.
4. Give users access in `user_module_permissions`:
   - `insurance_renewal_accounts`: view lets a user see the module; modify lets them enter renewals and receipts.
   - `ira_accounts`: verify and reject receipts, record cash or direct-to-insurer receipts, and record refund payments.
   - `ira_accounts_manager`: un-verify receipts, reverse refund payments, and verify refunds.
   - `ira_insurance_manager`: approve discounts and refunds, change the owner, and cancel.
   - `finance_all_branches`: see every branch.
5. Frontend. You need React 18+, Vite and TypeScript.
   ```bash
   npm i @supabase/supabase-js react-router-dom xlsx
   ```
   - Copy `web/src` into your app's `src`. Add `.env` with `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`.
   - Add a route: `<Route path="/insurance-renewal-accounts" element={<InsuranceRenewalAccountsPage />} />`.
   - The pages use a few generic class names from the host app: `page`, `card`, `btn` (`btn--primary/--ghost/--soft/--sm`), `inp`, `tbl`, `pill` (`g/w/r/b`), `tabs` and `modal__x`. Style them in your app, or add simple versions to `ira.css`.
6. Settings: the discount auto-approve percentage is in `ira_settings`. Admins can change it with `ira_update_settings('{"discount_auto_approve_pct": 10}')`.

## How a case flows

1. Sales enter the policy and the receipts the customer sent. The status is **Payment pending** or **Received, not verified**.
2. Accounts open **Payment Verification**, check each receipt in the bank, then press **Verify** and write how they checked it. Wrong or missing receipts get **Reject**.
3. Balance = policy amount − received − approved discount. A short payment can be marked as a discount. Up to 10% of the premium is approved at once; more goes to a manager. An excess payment can become a refund.
4. When the whole policy amount is verified (or covered by an approved discount), the case is **Fully verified** and can be closed.

## Tested

- `supabase/tests/scenario_test.sql` was run on PostgreSQL 16 with the stub in `supabase/tests/local_supabase_stub.sql`, and every scenario passed:
  - roles;
  - auto-discount;
  - verify needs a note, double verify is blocked, reject works;
  - a verified receipt is locked;
  - refund needs a UTR and a second person to verify;
  - un-verify reopens a closed case;
  - a direct receipt is verified at once, and cancel is blocked while anything is verified;
  - audit rows are written;
  - `anon` cannot execute and `authenticated` cannot INSERT.
- Apply → rollback → re-apply was also tested.
- The web code typechecks under `strict` TypeScript and passes the project's ESLint rules.
- **Not tested:** the screens running against a real Supabase project, and the Edge Function in this edition. Test both on staging.
