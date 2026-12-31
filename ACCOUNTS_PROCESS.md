# Accounts desk process (mechanical job cards)

How a mechanical job card moves from "work done" to "vehicle out", who does each step, and what the system checks. This applies once the accounts desk v2 migrations and screens are live; see "Going live" at the end.

All dates and times are shown in IST. Amounts are in rupees, with paise.

## 1. The flow

```
SA marks the job done (enters the bill)
  │
  ├─ bill = ₹0 → SA picks a No-charge reason ─────────────────────────┐
  │                                                                    │
  └─ bill > ₹0 → Accounts enters the invoice number (from DMS)         │
                 Accounts captures the payment(s)                       │
                   ├─ paid in full ────────────────────────┐            │
                   ├─ short by ≤ round-off limit → round-off booked ─┤  │
                   └─ short by more → Request credit                  │  │
                          ├─ approved → On credit ───────────────────┤  │
                          └─ rejected → SA gets a task; collect      │  │
                                                                     ▼  ▼
                                                     Accounts issues the gatepass
                                                     (numbered; copy 1 = ORIGINAL)
                                                                     │
                                       On credit → appears in Credit ageing until collected
```

## 2. Who does what

| Role | Permission (Admin → Permissions) | Can |
|---|---|---|
| Service Advisor | Service Advisor: modify | Mark the job done, enter the bill, pick a No-charge reason for a ₹0 bill. |
| Accounts (view) | Accounts: view | See every Accounts tab, print nothing, change nothing. Download the clean-up report. |
| Accounts | Accounts: modify | Enter the invoice number, capture and void payments, request credit, log follow-ups, issue and print gatepasses. |
| Credit approver | Accounts Credit Approve | Approve, reject or revoke credit requests that are within the limit, and cancel a wrong gatepass. Can't approve their own request (one exception, see step 4 rules: the login `admin@firstmobital.com`). |
| Senior manager | Accounts Credit Senior | Everything a credit approver can do, plus requests that need a senior. Sets credit limits and customer types. |
| Override | Accounts Override | Save a payment that takes "received" above the bill, with a written reason. |
| Admin | (admin) | All of the above, plus the desk settings (round-off %, cap, follow-up and escalation days). |

Today only admins hold Accounts Credit Senior and Accounts Override. Grant them to the right people before going live.

## 3. The rules

### Round-off
- **Round-off limit = 2% of the bill, capped at ₹500.** Admin can change both numbers in Credit approvals → Desk settings.
- If, after a capture, the customer is short by **more than ₹0 and no more than the limit**, the system books the difference as a round-off line by itself. The job card becomes **Settled with round-off**.
- Short by more than the limit: the balance stays owed. Collect it or request credit.
- There is no separate "discount" any more. A discount larger than the limit must be on the DMS bill itself; re-fetch the bill after DMS is corrected.

### Payments
- Modes: Cash, UPI, Card, NEFT / bank, Cheque.
- A reference is required for every mode except cash: UPI transaction ID, card approval code, UTR number, cheque number.
- The received date can't be in the future.
- Several lines can be saved together (for example ₹5,000 cash + ₹3,000 UPI).
- **Received can't go above the bill.** Only someone with Accounts Override can save it, and only with a reason.
- **Payments are never edited or deleted.** A wrong line is **voided** with a reason and captured again. Voided lines stay visible, struck through. Voiding a payment also voids the round-off it caused. Cash book reverses voided cash lines.

### No charge (₹0 bill)
- Only the SA (or admin) sets it, in Service Advisor, when saving a ₹0 bill. Reasons: Free service, Warranty, Goodwill, Internal vehicle.
- A ₹0 bill can't be saved without a reason.
- If the bill later changes from ₹0, the reason is cleared.

### Credit
- **Request credit** (Accounts) needs the amount (no more than what is owed), the date the customer will pay by (today or later), a reason (corporate billing cycle, customer pays later, insurance claim, other) and a note.
- The form shows the **limit check** before saving: the customer's type, limit and maximum days, credit already open on their other job cards, and the total after this request.
- A **senior manager** is needed when:
  - the customer is an individual or insurance customer (no limit is set for them);
  - the total goes over the customer type's limit;
  - the expected date is beyond the maximum days.
- Default limit: corporate ₹2,00,000 / 30 days. Customers are matched by the owner's mobile number. A senior manager marks a customer corporate or insurance.
- The approver can't be the person who raised the request. **One exception (2026-12-31):** the login `admin@firstmobital.com` may decide its own requests. The audit log marks these `self_decided`.
- Approve and Reject are in **Credit approvals** and on the job card's own row in **Mechanical · Mark Done**, under the "Credit requested" status.
- **Reject** needs a note. The job card's SA gets a high-priority task (due next day) to follow up with the customer.
- **Revoke** (approved credit only) needs a reason.
- Credit closes by itself when the balance is fully collected.
- One open request per job card.

### Gatepass
A gatepass can be issued when the job card is **Settled**, **Settled with round-off**, **No charge** or **On credit**, and (unless the bill is ₹0) it has an **invoice number**.

- Numbering: `GP-<financial year>-<6 digits>`, for example `GP-2627-000003`. Numbers never repeat.
- One active gatepass per job card. Copy 1 prints as **ORIGINAL**. Every reprint is counted and stamped **DUPLICATE · copy N**. Every print is in the audit log.
- A credit approver can **cancel** a wrong gatepass with a reason. The customer app stops showing it, and a new one can be issued.

### Follow-ups and ageing
- Approved credit appears in **Credit ageing**, grouped by age:
  - 0–7 days, 8–30 days, 30+ days, and past the expected date;
  - age is counted from the gatepass date, or from the approval while no gatepass exists;
  - credit older than 30 days is escalated.
- Accounts logs a **follow-up** (note + next date, default today + 3 days).
- "Follow-up due" lists what needs a call today.

### Excess refunds
Accounts → **Excess refunds** lists every invoice (Mechanical and Bodyshop) where the money received is more than the invoice amount by ₹500 or more. Smaller differences are ignored.

- **Received** = DO released by the insurer (Bodyshop only) + customer payments (cash, UPI, card, bank, cheque). Voided lines, round-off and discount lines don't count.
- **Excess received** = received − invoice amount. This is what has to go back to the customer.
- Columns: invoice number, customer, car number, invoice amount, received from DO, received from customer, total received, excess.
- **Approve** (note optional) marks the excess for refund. **Deny** needs a reason. Only Accounts and admin: the list needs Accounts view (or admin); Approve and Deny need Accounts modify (or admin).
- **Reopen** (Accounts modify or admin, reason required) removes a decision and sends the invoice back to Pending.
- A decision keeps the excess as it was when decided; if payments change later, the row also shows the excess now.
- Every approve, deny and reopen is in the Audit log.

## 4. Status of a job card

| Status | Colour | Means | Next step |
|---|---|---|---|
| Awaiting payment | amber | Bill entered, nothing received (or ₹0 bill without a reason) | Capture payment / SA picks reason |
| Part paid | orange | Something received, balance above the round-off limit | Collect the rest or Request credit |
| Settled | green | Paid in full | Receipt, Gatepass |
| Settled with round-off | green | Short by no more than the limit; round-off booked | Receipt, Gatepass |
| No charge | grey | ₹0 bill with a reason | Gatepass |
| Credit requested | purple | Waiting for an approver | Approver decides |
| On credit | blue (with due date) | Approved | Gatepass; follow up until collected |
| Credit rejected | red | Approver said no | Collect, or a new request with more detail |

The buttons on each row follow the status: Receipt only when settled, Gatepass only when allowed (hover to see why not), Request credit only when the balance is above the limit.

## 5. Daily routine for Accounts

1. **Mechanical** tab, Period "This week", Status "Awaiting payment" and "Part paid": capture what came in.
2. **Credit approvals** (badge = waiting): approvers decide.
3. **Credit ageing** → "Follow-up due": call and log each follow-up; collect with **Capture** when the money comes.
4. **Audit log**: anything unexpected (voids, overrides, reprints) can be checked here, globally or per job card (History).

## 6. Clean-up of old data

Old entries made before these rules need checking once. **Audit log → Clean-up report (CSV)** lists them with a suggested action for each:

| Category | What it is | What to do |
|---|---|---|
| Received more than billed | Received is ₹1 or more above the bill (often a typing slip, e.g. ₹2,31,996 against ₹9,768) | Void the wrong line and capture the right amount, or correct the bill from DMS. |
| Money received, no invoice number | Payment captured but the DMS invoice number is missing | Enter the invoice number. The gatepass is blocked until then. |
| Gap above new round-off limit | The old 2% rule (or a discount line) let it through; the new rule doesn't | Put the discount on the DMS bill and re-fetch, or collect, or request credit. |
| Billed ₹0, no No-charge reason | ₹0 bills from before the rule | SA picks the reason, or enters the real bill. |
| Non-cash line without reference | UPI / card / NEFT / cheque line with no reference | Void and capture again with the reference. |
| Legacy payment line | Old "other" mode that could not be mapped | Void and capture again with the right mode. |
| Round-off not booked | Short by no more than the limit but no round-off yet | Open Capture and Save with no new line. |
| Received more than billed (under ₹1) | Paisa rounding | Correct the bill, or leave it. |

Before the migrations are applied, the same report can be run on production with `supabase/reports/accounts_desk_v2_cleanup_preapply.sql` in the SQL editor (Download CSV).

## 7. Going live

Migrations, in this order (all in `supabase/migrations/`):

1. `20261213100000_accounts_desk_v2_perf.sql`
2. `20261213110000_accounts_desk_v2_rls_cleanup.sql`
3. `20261214100000_accounts_desk_v2_model.sql`: tables, backfills, status. Nothing is deleted; old columns stay and are kept in step.
4. `20261214110000_accounts_desk_v2_rpcs.sql`
5. `20261215100000_accounts_desk_v2_sa_no_charge.sql`
6. `20261216100000_accounts_desk_v2_cleanup_report.sql`

Deploy the web app from `feature/accounts-desk-v2` right after 3–6. The old screens keep working on the new tables, but some old actions (Keep on Credit, editing payments) are refused on purpose.

Before going live:
- Grant Accounts Credit Approve, Accounts Credit Senior and Accounts Override (Admin → Permissions).
- Mark corporate and insurance customers, and set their limits (Credit approvals → Credit limits).
- Run the clean-up report and work through it, starting with "Received more than billed" and "Money received, no invoice number".

Technical notes: `docs/accounts-desk-v2-phase2-model.md` (model, RPCs, rules), `docs/accounts-desk-v2-phase3-screens.md` (screens), `docs/accounts-desk-v2-phase4-cleanup.md` (clean-up report).

## 8. Ajmer Road Accounts Desk (DBL-0278)

A separate desk at `/ajmer-accounts` with its own permission, **Ajmer Road Accounts Desk** (`accounts_ajmer_road`). It gives no access to the Sitapura desk, and Accounts permission gives no access to it. There is no gatepass here.

- **Bills** come from the DMS invoice upload, not from Reception. The desk picks up new, changed and cancelled bills by itself. Bills before the start date (desk Settings, admin only) are not shown.
- **Capture** records cash, UPI, card, NEFT and cheque. The round-off limit is the same as in Sitapura. More than the bill needs a reason.
- **Receive before the bill** is for a customer who pays before the bill is in DMS. It needs the vehicle or job card number. The receipt joins the bill by itself when exactly one bill fits; otherwise it is joined by hand under "Bill awaited".
- **UPI and card are saved only when the payment is in the Payment Inbox** (DBL-0292). Pick it from the list, or type its full ID; Save opens only when it is found, and the date comes from the inbox. Until the payment arrives the bill stays due.
- **Verification**: UPI and card match the Payment Inbox by the PhonePe `T…` ID or the card approval code, with the same amount. The payment can also be picked from the inbox. A 12-digit UTR is not found, because the PhonePe feed does not carry it. NEFT and cheque are marked by hand after seeing the bank statement. One inbox payment can cover several bills, but never more than its amount.
- **Payment Inbox** shows a payment used here as matched ("Ajmer Road desk"). It can only be changed on the Ajmer Road desk.
- **Cash Book**: cash posts to the branch "Ajmer Road" with source "Accounts desk". Cash captured before that branch is opened posts later, if it is dated on or after the branch's auto-post date. The older DMS capture cannot be switched on for Ajmer Road, so cash never posts twice.
- **Corrections**: receipts are never edited or deleted. Void with a reason (cash is reversed in the cash book) and capture again.
- **Needs attention**: a paid bill that was cancelled, removed or changed in DMS, or a payment that does not agree with the inbox.

Known limit: the Sitapura desk does not refuse a payment ID already used at Ajmer Road. The Ajmer Road receipt then shows "Payment also used elsewhere".

### Credit, outstanding and refunds (DBL-0290)

- **Credit** is asked for on an unpaid bill by whoever may capture. It is approved, rejected or revoked with a separate permission, **Ajmer Road Credit Approve** (`accounts_ajmer_road_credit`), which also opens the desk to look. Nobody decides their own request, admins included. Limits, customer types and senior rules are the same as in Sitapura; over the limit, or with no limit set, the approver also needs **Accounts Credit Senior**. The limit check here counts the customer's open credit at both workshops. Sitapura's own check does not count Ajmer Road credit.
- **Credit closes by itself** when the bill is settled or cancelled. If that payment is voided later, the bill is owed again and needs a new request.
- **Outstanding** lists every unpaid bill, with or without credit, because there is no gatepass here and the bill reaches the desk after the car has left. Days count from the bill date. Follow-ups are kept per bill; the first call is due 3 days after the bill, or on the promised date for approved credit.
- **Excess refunds** list ₹500 or more above the bill, and any ₹500 or more kept on a bill cancelled in DMS. Approving does not pay the money: a cash refund is entered in the Cash Book by hand. If the excess grows after a decision, the bill comes back to be decided again.

Not built yet: summary and BUSY export.
