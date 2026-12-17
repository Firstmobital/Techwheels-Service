# Insurance Renewal Accounts (IRA-001) — flow and business logic

Route `/insurance-renewal-accounts/*` · page `src/pages/InsuranceRenewalAccountsPage.tsx` · API `src/lib/api/insuranceRenewalAccounts.ts`
Database: DBL-0239 (`supabase/migrations/20261226100000_insurance_renewal_accounts_DBL_0239.sql`) · mockup `mockup-reference/insurance-renewal-accounts/`

Separate from the existing insurance renewal telecalling, new-vehicle insurance and insurer payout reconciliation (`insurance_recon_*`) modules; it does not read or write their tables.

## Roles (Admin → Permissions)

| Module | Who | Can |
|---|---|---|
| `insurance_renewal_accounts` view | everyone using it | open the module; salesperson sees cases they own or created |
| `insurance_renewal_accounts` modify | salesperson | new entry, bulk import, report payments, request discount / refund, refund bank details |
| `ira_accounts` | accounts executive | branch cases, bank statements, Payment Inbox sync, confirm / split matches, direct & cash receipts, classify credits, record and verify refund payments, close cases |
| `ira_accounts_manager` | accounts manager | all of the above + reverse matches and refund payments, reopen, bank accounts, approve discounts |
| `ira_insurance_manager` | insurance manager | approve / reject refunds and discounts, change owner, cancel cases |
| `finance_all_branches` (existing) | staff | see and act on every branch (otherwise only `employee_master.location` of their own employee code; every staff RPC checks the case's branch). Bulk-import owner mapping is for managers/accounts; a salesperson's imports are owned by them. |
| admin | — | everything + settings (`ira_update_settings`) |

All writes are `ira_*` SECURITY DEFINER RPCs that check these roles; tables are SELECT-only for clients (RLS).

## Money rules (per case, view `ira_renewal_ledger`)

- expected = `expected_collection` (defaults to gross premium)
- verified = sum of active `ira_allocations` (bank match, direct-to-insurer receipt, cash receipt) — only accounts create them
- balance receivable (`outstanding`) = max(0, expected − verified − approved discount)
- excess = max(0, verified − expected)
- refund outstanding = approved − paid
- Payment screenshots / claims (`ira_payment_claims`) are evidence only; they never reduce the balance. Promised refunds never change the balance.

### Several payments for one policy (customer paid in parts / sent several screenshots)
A case holds any number of payment receipts. New entry and the case panel both accept several screenshots at once; each payment read becomes its own receipt, and a screenshot that lists several transactions gives one receipt per transaction (all pointing to the same stored document). Failed / pending payments are flagged for a check. The same UTR cannot be reported twice on one case (unique index `ira_claims_case_utr_uq`; the same UTR may sit on two different cases, because one transfer can pay two policies). Accounts match each bank credit separately; `ira_allocations.claim_id` records which receipt a credit verified (the named receipt, else the one with the same UTR, else the only open receipt with exactly that amount). Reversing a match reopens only that receipt. The case shows "N receipts · ₹X reported · M matched to the bank" and, per receipt, the bank line that verified it. The balance still comes only from verified allocations.

### Short payment (policy ₹11,000, customer paid ₹10,500)
Balance ₹500 shows on the case. Anyone who can enter may "Mark as discount" (type dealer-borne / insurer-authorised / write-off, reason, up to the balance). **Auto-approve (DBL-0243):** if the case's total discount (already approved + this one) is at most `ira_settings.discount_auto_approve_pct` % of the policy premium (default 10%, all three types), the database approves it at once (decided_by empty, note "Auto-approved: total discount … within 10% of premium"), even before the payment is verified. Above that it waits for a manager, and manual approval still needs a verified payment. Approved discount brings the balance to 0 when it covers the whole balance. A manager can cancel an approved discount. Set the percentage to 0 to switch auto-approve off.

### Paid in full with a committed discount (policy ₹10,000, paid ₹10,000, ₹500 promised)
"Refund committed discount" (or "Refund excess" when verified > expected) takes amount, permitted type, reason and the customer's bank account (entered once; 6–20 digits and IFSC format checked) or UPI. Flow: committed → insurance manager approves (can reduce) → accounts pays from the bank outside the system and records amount + UTR (customer payment must be verified; excess refunds cannot exceed verified excess; total paid ≤ approved) → a different person verifies it against the bank debit line of the same amount (statement must be uploaded) → completed. Bank details lock once approved (only the insurance manager can change them). Total refunds on a case never exceed the verified payment; excess refunds never exceed the verified excess (cumulative). A manager cannot approve a refund or discount they requested. Commission / premium rebates are not a permitted type.

## Duplicates

- Renewal: one live case per insurer + normalised policy no. (partial unique index). Single entry returns the existing case; bulk import marks it "Already in CRM".
- Policy file: SHA-256 checked before upload (`ira_check_policy_hash`).
- Same chassis with another active policy: allowed but flagged (`needs_look`, warning on entry).
- Bank lines: `dedupe_key` unique, and a credit/debit with the same UTR and amount as an existing line (e.g. the same UPI credit via Payment Inbox and via the statement) is treated as already imported; allocation also refuses a second line with an already-matched UTR + amount. Statement key = account + date + amounts + UTR/reference + narration + balance + occurrence index (never amount + date alone). Payment Inbox key = `pi:<incoming_payments.id>`.
- Refund payments: UTR and bank debit line unique while not reversed.

## Amount to collect
The salesperson cannot set an amount to collect different from the gross premium, and cannot change the premium after a payment is reported; only a manager can. A shortfall goes through the discount approval.

## Matching (`ira_suggest_for_txn`)
Deterministic points with reasons (weights in `ira_settings.weights`): exact UTR 60, amount = reported 25, amount = balance 25, amount = premium 15, same account 5, payer name similar 15, surname 8, previously verified payer 20, date close 5; shown when ≥ `suggest_min_score` (20). Auto-confirm (unique exact UTR + amount + account) is off by default and admin-controlled. `ira_allocate` locks the bank row (FOR UPDATE) and refuses over-allocation; split across several cases in one call.

## Bulk import (dealer-portal Policy Summary Report)
Parser `src/lib/ira/parsers.ts` keeps only needed columns (insurer, policy no., dates, customer, mobile, address, vehicle, premiums, payment slip/mode, POSP). Dropped: PAN, DOB, KYC numbers, POSP PAN/Aadhaar, cheque, dealer codes, financier. POSP names map to employee codes (auto by exact name, editable). Preview first (no writes), then commit; re-importing the same file skips every row.

## Received and Balance (what staff see)
**Received** = total of all payment receipts entered on the case (screenshots or typed; the ledger column `reported`). **Balance** = policy amount − Received − approved discount, never below zero (`balanceDue()` in `src/lib/api/insuranceRenewalAccounts.ts`). This is what All Renewals, the case panel, the dashboard, the reports and the Excel export show. **Verified** stays a separate column (money matched to the bank, insurer or cash by accounts), and Excel also has "Balance (bank-verified)" = ledger `outstanding` (policy − verified − approved discount), which is what the database uses for status, discount limits and closing. The status "Received, not verified" means receipts are entered but not yet matched to the bank.

All Renewals also shows **Discount** (approved + waiting for approval; note says "To approve" or "Approved") and **Refund** (committed refunds not rejected or cancelled; note says "To approve", "Approved, to pay", "Paid ₹x" or "Paid, verified"), with totals in the footer.

Refund Management has a **Payment details** column: each refund payment with date, amount, UTR, our bank account it was paid from, and its state (Paid, to verify / Verified with bank, with the verified date / Reversed, struck through, with the reason). "Not paid yet" when nothing is recorded. Excel adds Paid on, Refund UTR, Paid from, Payment status and Verified on.

## Paid directly to the insurer
On New entry, a receipt with mode **Direct to insurer** has no screenshot (the attach button is hidden and any attached file is dropped; the reference field becomes "Insurer receipt / reference"). Amount is filled with the policy gross premium less any other payment rows, and Paid on with the policy issue date (else start date); both follow the policy fields until the salesperson edits them. If every receipt is direct to insurer, the multi-screenshot button is hidden too. Choosing the mode switches on section 4 (discount / refund promised to customer) with a note: the dealer did not collect the money, so a promised discount is paid back as a refund with the customer's bank details. The salesperson can untick it if nothing was promised. Accounts verify the amount as a direct-to-insurer match, as before.

## Bank Statement tab (Payments, laid out like Ops Billing → Payment Inbox)
No statement upload. The tab opens on **Payments**: on open it syncs the last 45 days from the Payment Inbox, then lists every credit (newest first) with Received, Amount, From (payer, transaction number or "No transaction number", method) and **Probably for** (the best open renewal: customer, IR no., reg. no.). Matching is batch-scored by `ira_best_match_for_txns` (DBL-0242, same scoring as `ira_suggest_for_txn`). Lanes and chips:
- **Ready to confirm** (Sure): exact UTR from the salesperson's receipt with no tie, or score ≥ 60 at least 20 ahead of the next renewal. Row button **Confirm** matches min(credit left, verified balance) in one click.
- **Needs checking** (Likely): some renewal fits; **Check** opens the side panel.
- **Not known**: nothing fits; **Find** opens the panel to search the customer ("Someone else").
- **Not from a customer**: classified non-insurance with a kind (vehicle sale, service bill, accessories…); can be put back to matching.
- **Matched**: nothing left to match.
Side panel: amount, payer and transaction; customer card (Policy, Received, Verified, Balance; IR no. opens the case); match reasons; other renewals that could fit; "This money is" Insurance renewal (amount, editable, then Confirm; or mark unidentified) or Not from a customer (pick the kind). Filters: search (payer, mobile, amount, txn no., IR no., policy, reg. no.), source (Bank, Card machine, Razorpay), dates. Sub-tabs **Bank ledger** and **Our bank accounts** remain.

## Payment Inbox (Ops Billing, other Supabase project)
Edge `ira-payment-inbox-sync` (accounts-only, user token) reads `incoming_payments` where category = INSURANCE_RENEWAL or status = UNLINKED, amount > 0, since a date, and imports them as bank lines (source `payment_inbox`). Read-only on the Payment Inbox side; `ira_settings.payment_inbox_writeback` stays false (no write-back built in this phase). Link (DBL-0241): the edge function calls the Payment Inbox function `crm_ira_incoming_payments(p_token, p_since, p_offset, p_limit)` with that project's publishable key and a token. The token was generated inside this database and is kept encrypted in Vault (`ira_payment_inbox_token`); the edge function reads URL, key and token with `ira_payment_inbox_link()` (service_role only). The Payment Inbox stores only the token's sha256 (`crm_feed_tokens`) and returns only the 13 columns the sync needs (no phone, email, card or raw data), 1,000 rows per page. No Payment Inbox service key is used. To cut the link: on the Payment Inbox run `UPDATE crm_feed_tokens SET revoked_at = now() WHERE name = 'ira_payment_inbox'`. Fallback: if the secrets `PAYMENT_INBOX_URL` and `PAYMENT_INBOX_SERVICE_KEY` are set on this project, the function reads the table with them instead. Payment Inbox side SQL: `supabase/sql_governed/payment_inbox_project/20261228100000_crm_ira_incoming_payments_feed.sql`.

## AI reading
Edge `ira-doc-extract` (user-invoked) sends only the uploaded policy / payment proof to OpenAI (key from `wa_agent_config`). The document is treated as untrusted: the prompt forbids following embedded instructions, only whitelisted fields are kept and type-checked, null when unreadable. Results are suggestions the salesperson checks; extraction never verifies a payment or approves anything. For payment proofs it also returns `transactions` (up to 10, each cleaned against the same whitelist; never summed).

## Audit
`ira_audit_log` is insert-only (trigger blocks update/delete) and records every insert/update on renewals, claims, allocations, discounts, refunds, refund payments and documents with the changed columns and reason. Financial rows cannot be deleted (trigger); corrections are reversals.

## Not in this phase
Payment gateways, automatic bank payouts, write-back to the Payment Inbox, a separate AI agent.
