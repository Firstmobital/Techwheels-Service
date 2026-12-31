# AI employees: EV Invoice and PV Invoice (DBL-0373)

Makes the invoice of a bodyshop car when it reaches Repair Tracker step 7. **A script does the work; the AI is only a teacher for the script.**

**Status (30 Dec 2026): built and tested, not installed. EV: every step was run by hand on the live DMS for the invoices of 25 to 29 Dec, and the look-only and
read steps by this code. PV: the same code, but no PV invoice was tried yet, so it stays `off`.**

## How it works

1. The car reaches step 7 (or its labour is filled in there): a database trigger queues ONE task. Nothing polls.
2. The script (`agent-server/src/tools/bodyshopInvoice.js`) reads the car and runs fixed DMS steps (`browser-host/src/invoice.js`):
   insurer on the service request, "INSURER C/O CUSTOMER" account, credit + GSTIN, one labour line, other job lines "Cancelled-NotRequired",
   parts prices checked, close, Consolidated Invoice, IRN, PDF.
3. Invoice number, date, amount and PDF are saved on the car; it moves to step 8.

It can be run again at any time: each step first looks at what is there.

## A message of the DMS

Looked up in `bodyshop_ai_invoice_rules` (part of the message -> actions). Known: the script does it and goes on.

Not known: only now the AI starts. It gets the message, may look at field and button names, and can do two things: write a rule (`try_rule`; the script
runs again with it at once) or hand the car to staff. The rule stays, so the same message never needs the AI again. A new rule that does not help is
switched off. A DMS that is down or slow is not a message: it is tried again later, without the AI.

An AI rule can never touch: bill-to, GSTIN, PAN, payment type, amounts, insurer, job lines, approvals, status, invoice, IRN, new records. This is checked in
the agent server, in the browser host and (action names) in the database.

## What staff is asked

Facts only people know are asked on the car page ("AI invoice"), for every car, never made up:

- why a Tata campaign was not done (Tata keeps the reason);
- who approved a labour line that was added later;
- login refused, OTP, insurer not in the list, labour amount missing, total or bill-to not as expected.

Fixed answers of the owner (28 Dec 2026): Service Exempt "Accident Repair", Delay Reason "Awaiting Insurance Approval".

Waits and looks again by itself (`ai_os_wait_next`): Repair QC not done, parts entry not complete, login in use, DMS down.

## Final labour amount: customer and insurance

`final_labour_customer_amount` + `final_labour_insurance_amount` (before GST, 0 if none) = `reinspection_final_labour_amount`. Insurance cars: step 6 (web and
app). Cash cars: step 7 (web). Older phone apps keep working: one amount goes to the payer.
**Both above 0 on one car:** the car page asks "One bill or two?" (owner, 2026-12-31). One bill = one invoice to the insurer with two labour lines: the insurance's share INSURANCE, the customer's share PAID. Two bills are not
automated: a DMS job card has one bill-to. The script then changes nothing and asks staff to make both.

## Never twice, never wrong

- "Consolidated Invoice" is pressed only when the card is closed, the total is the one the script worked out, bill-to, GSTIN and payment type match, and the
  card has no live invoice. The press is written in `ai_os_txn_ledger` first; if its result is unknown, a person must look.
- IRN only for the invoice just checked by number and total.
- `mode_ev` / `mode_pv`: `off`, `check` (looks, says what it would do, changes nothing), `live`.

## Logins (AI OS -> Browser & Credentials, allowed for this employee)

| Name (EV / PV) | Position | Needed |
|---|---|---|
| `tata-ev-dms-workshop` / `tata-pv-dms-billing` | adviser who bills | yes |
| `tata-ev-dms-manager` / `tata-pv-dms-manager` | service manager: campaign status | when a car has a campaign |
| `tata-ev-dms-parts` / `tata-pv-dms-parts` | parts: checks prices; ticks "Parts Entry Complete?" when the Repair Tracker says it is done and every part line is issued or cancelled (DBL-0381) | when parts entry is not ticked |

EV uses the login the other EV employees use already (changed after the migration, 2026-12-30): one name per DMS user, so that the lease keeps two
employees from using one user at the same time. Never save the same DMS user under a second name.

One login may do the work of another position (`invoice_logins`): PV uses `tata-pv-dms-billing` also as service manager. The parts login stays, because only
it can tick the parts entry.

PV job card (seen 31 Dec 2026): the job card number is not in the service request list but in the box below it; there is no quality check page and the DMS bills
without it; invoice, IRN, report and account form are as in EV. Other labour with a typed amount (e.g. wheel alignment) is asked about on the car: keep or remove.

Campaign "Done" (seen 31 Dec 2026): the DMS takes it only when the campaign job is done and its parts are shipped on the job card. Else only "Not Completed" with a reason.

Best its own users: a login that a person uses at the same time gives a Session Warning, and the script waits.

## Go live (each step needs the owner's go-ahead)

1. Merge; apply DBL-0373. Web and app show the two labour amounts; the AI is still off.
2. Deploy the agent host (`deploy/oracle-host/deploy.sh`). Save the logins.
3. `UPDATE bodyshop_ai_invoice_settings SET enabled = true;` and un-pause "EV Invoice". EV starts in `check`: read the results on a few cars.
4. `UPDATE bodyshop_ai_invoice_settings SET mode_ev = 'live';` Watch the first invoices.
5. PV: fill `pv_labour_code` and the PV rows of `bodyshop_ai_invoice_insurers`, un-pause "PV Invoice", `mode_pv = 'check'`, then `live`.

Off switch: pause the employee, or `enabled = false`.

The AI account must be signed in even though it is seldom used: the task queue only gives work to an employee whose AI account works.

## Not done yet

- Two separate bills for one car; insurers not in the list.
- Cash cars (`cash_enabled`): billed to the customer on the job card, payment CASH, no GSTIN, so no IRN. The bill-to is never changed: if it is not so, staff corrects it.
- The claim form is not read again: the insurer is taken from the Repair Tracker, where a person checked it.
- The app shows the two labour amounts, but not yet the "AI invoice" box or the labour of cash cars.

## Tests

`cd agent-server && node --test test/bodyshopInvoice.test.js`; `cd browser-host && node --test test/invoice.test.js`; `bash supabase/tests/ai_invoice/run_local.sh`.
