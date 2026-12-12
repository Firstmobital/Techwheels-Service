# Accounts desk v2 — Phase 2: data model and RPCs

Branch: `feature/accounts-desk-v2`. Status: **not applied to production.**

Apply order on production (all four are in `supabase/migrations/`):

1. `20261213100000_accounts_desk_v2_perf.sql` (Phase 1)
2. `20261213110000_accounts_desk_v2_rls_cleanup.sql` (Phase 1)
3. `20261214100000_accounts_desk_v2_model.sql` (Phase 2a: tables, backfills, status)
4. `20261214110000_accounts_desk_v2_rpcs.sql` (Phase 2b: RPCs)

Migrations 3 and 4 must go out with (or just before) the Phase 3 screens. The current screens keep working on top of them (see "Old screens" below), but some of their actions are now refused on purpose.

## What exists now, and what was reused

| Spec item | Done as | Why |
|---|---|---|
| `accounts_payment_lines` | **Extended `accounts_mechanical_payment_lines`**: new `captured_by`, `voided_at/by/by_name`, `void_reason`, `override_reason`, `legacy_mode`. | Cash book, BUSY vouchers and the customer portal already read this table. Spec names map as: `mode` → `payment_mode`, `reference_no` → `reference`, `captured_at` → `posted_at`. |
| mode enum | `payment_mode` stays `text` with a CHECK for `cash, upi, card, neft, cheque, round_off, legacy`. | Existing functions call `lower()` / `btrim()` on the column, which breaks on a Postgres enum. |
| reference rule | CHECK `..._reference_check`, added **NOT VALID**. | 21 existing UPI / bank lines have no reference. New lines must have one. The old lines are in the Phase 4 report. |
| `amount_received` | **Trigger-maintained column** (not a view). It is the sum of non-voided, non-round-off lines. Round-off is in the new `round_off_amount` column. | Cash book, the customer portal, BUSY and the old page read the column. A view would mean changing all of them at once. |
| Backfill of modes | `bank` → `neft` (79), `DISCOUNT` reference → `round_off` (910), other `other` → `legacy` (225). The original value is kept in `legacy_mode`, and every change is logged in the audit log (`backfill_mode`). | Nothing is deleted. |
| No charge | `no_charge_reason` (enum), `no_charge_by`, `no_charge_by_name`, `no_charge_at` on `accounts_mechanical_invoices`. | If billed later changes from 0, the reason is cleared. |
| Credit requests | `accounts_credit_requests`. A partial unique index allows only one `requested`/`approved` request per job card. | The 13 active Keep-on-Credit rows became `approved`, and inactive ones became `revoked`, all with `is_legacy = true`. The old `keep_on_credit*` columns are kept and **mirrored** from new approvals and revokes, because the customer app reads them. |
| Credit limits | `accounts_credit_limits`, seeded with corporate ₹2,00,000 / 30 days; individual and insurance are NULL. | NULL means a senior manager is always needed. |
| Customer identity | New `accounts_customers`, keyed by the owner's normalised 10-digit phone (`cash_book_normalize_mobile`). It has optional GSTIN and BUSY party code, and its type defaults to `individual`. Pre-filled with the 3.7k phones on mechanical invoices. | There is no customer master. GSTIN exists only in the BUSY party master. A senior manager sets corporate / insurance (`accounts_set_customer`). |
| Follow-ups | `accounts_credit_followups`. | |
| Gatepass | New `accounts_gatepasses`, `accounts_gatepass_prints` and `accounts_gatepass_counters` (per financial year: `GP-2627-000001`). The old `sre.gate_pass_*` columns and the `post_feedback_bot_data` payload are still written, so the customer app keeps working. | The 6 already-issued gatepasses were backfilled with `is_legacy = true` and their old, colliding numbers. |
| One gatepass per JC | Unique on `reception_entry_id` **among non-cancelled rows**. | This lets a manager cancel a wrong gatepass and issue a new one. A plain UNIQUE would make cancelling pointless. |
| Audit | New `accounts_audit_log`. UPDATE / DELETE / TRUNCATE are revoked from every API role and service_role, and a trigger refuses them even for the table owner. | The generic `audit_logs` table is shared with other modules and can't be made insert-only. |
| Status | `accounts_row_status(id)` returns JSON with the status, the amounts and the five button flags. Internal callers use `accounts_row_status_internal`. A cached copy, `accounts_mechanical_invoices.desk_status`, is used for filters and counts. | Every change (lines, invoice, credit, settings) re-computes the cache through `accounts_mechanical_recalc`. A test checks the cache against the function for every row. |
| Permissions | New module keys `accounts_credit_approve`, `accounts_credit_senior` and `accounts_override`. `accounts_credit_approve` is granted to current Keep-on-Credit holders and active GMs. | Admins have all three through `has_module_*`. **No one else has `accounts_credit_senior` or `accounts_override` yet; grant them in Admin → Permissions.** |
| Rejection notice | A `staff_tasks` Task for the job card's SA (priority high, due in 1 day, linked JC/VRN). If the job card has no SA, the requester gets it. | There is no general notification system. Task management already has a nav badge. |

## Status rules (`accounts_row_status`)

- `gap = billed − received` (received excludes voided and round-off lines)
- `round_off_limit = least(billed × round_off_pct / 100, round_off_cap)` (2% / ₹500)

The first rule that matches wins:

| # | Condition | Status |
|---|---|---|
| 1 | billed not captured yet | `awaiting_payment` |
| 2 | billed = 0 and a No charge reason is set | `no_charge` |
| 3 | billed = 0 and no reason | `awaiting_payment` |
| 4 | gap ≤ 0 | `settled` |
| 5 | 0 < gap ≤ limit and a round-off line covers the gap | `settled_round_off` |
| 6 | open request `requested` | `credit_requested` |
| 7 | open request `approved` | `on_credit` |
| 8 | last request `rejected` and gap > limit | `credit_rejected` |
| 9 | received > 0 and gap > limit | `part_paid` |
| 10 | otherwise | `awaiting_payment` |

Flags:

| Flag | Rule |
|---|---|
| `can_capture` | billed > 0 and status ≠ `no_charge` |
| `can_receipt` | status ∈ {settled, settled_round_off} and received > 0 |
| `can_gatepass` | status ∈ {settled, settled_round_off, no_charge, on_credit}, no active gatepass, and an invoice number (unless billed = 0) |
| `can_reprint` | an active gatepass exists |
| `can_request_credit` | status ∈ {awaiting_payment, part_paid, credit_rejected}, billed > 0 and gap > limit |

Differences from the spec, all deliberate:

- `can_capture` is false when billed is ₹0 or not captured yet, because there is nothing to collect.
- `can_gatepass` also needs the invoice number, which stops the "money but no invoice number" cases from Phase 4.
- `can_request_credit` is false when the gap is within the round-off limit, because a capture would just book the round-off.

## RPCs

| RPC | Who | Notes |
|---|---|---|
| `accounts_capture_payment(id, lines jsonb, override_reason)` | Accounts modify | Validates every line first: mode, amount, reference, and a date no later than today (IST). Blocks received > billed unless the caller has `accounts_override` and gives a reason. Then books a round-off line when 0 < gap ≤ limit. An empty `lines` books just the round-off. |
| `accounts_void_payment_line(line_id, reason)` | Accounts modify | Voiding a real payment also voids that job card's round-off lines. Cash book reverses voided cash lines (reason "receipt voided in Accounts"). |
| `list_accounts_payment_lines(id)` | Accounts view | History, voided lines included. |
| `accounts_set_no_charge(id, reason \| null)` | SA (Service Advisor modify) or admin | Only when billed = 0 and nothing has been received. Creates the invoice row from the SA's ₹0 expected amount if it is missing. |
| `accounts_credit_check(id, amount, expected_date)` | Accounts view | Preview of the customer's limit, open credit, the total after this request, and the reasons a senior is needed. |
| `accounts_request_credit(id, amount, reason, note, expected_date)` | Accounts modify | Amount must be > 0 and ≤ gap, the date must be today or later, and a note is required. Sets `needs_senior` from the limit check. |
| `accounts_decide_credit(request_id, approve, note)` | `accounts_credit_approve` (+ `accounts_credit_senior` when needs_senior) | The approver can't be the requester. Reject needs a note and creates the SA Task. |
| `accounts_revoke_credit(request_id, reason)` | `accounts_credit_approve` | Approved credit only. |
| `accounts_log_followup(request_id, note, next_date)` | Accounts modify | Approved credit only. The next date defaults to today + `followup_every_days`. |
| `accounts_issue_gatepass(id)` | Accounts modify | Only when `can_gatepass`. Returns the GP details. |
| `accounts_print_gatepass(gatepass_id)` | Accounts modify | Records the print and returns `copy_no` and `is_duplicate` (copy 2 onwards). |
| `accounts_cancel_gatepass(gatepass_id, reason)` | `accounts_credit_approve` (manager) | Clears `sre.gate_pass_issued`, so the customer app stops showing it. |
| `list_accounts_credit_requests(status, limit, offset)` | Accounts view | Approvals queue: live limit check, `can_decide`, and `cannot_decide_reason` ("needs senior manager", "you raised this request"). |
| `list_accounts_credit_ageing(bucket, overdue_only, limit, offset)` | Accounts view | Approved, open credit. Age is counted from the gatepass date (the approval date until a gatepass exists). Buckets: 0–7, 8–30, 30+ (escalated after `escalate_after_days`), plus past expected date. Also returns totals per bucket and the last follow-up. |
| `list_accounts_audit_log(id, entity, action, actor, from, to, limit, offset)` | Accounts view | Per job card or global. |
| `accounts_set_credit_limit`, `accounts_set_customer` | `accounts_credit_senior` | |
| `accounts_update_settings` | admin | Changing round-off % or cap re-computes every cached status. |
| `accounts_my_permissions()` | signed in | What the screens should show. Every RPC checks again. |

Every write RPC writes `accounts_audit_log` rows: `capture`, `capture_override`, `auto_round_off`, `void`, `void_round_off`, `set_no_charge`, `clear_no_charge`, `request`, `approve`, `reject`, `revoke`, `auto_close`, `followup`, `issue`, `print`, `reprint`, `cancel`, plus `update` for limits, customers and settings.

## Old screens (until Phase 3 replaces them)

| Old RPC | Now |
|---|---|
| `add_accounts_mechanical_payment` | `bank` is stored as `neft`. Over-billing is refused, and a reference is required for non-cash. |
| `update_accounts_mechanical_payment` (admin) | Voids the line and captures the corrected one. |
| `delete_accounts_mechanical_payment` (admin) | Voids the line; the row is kept. |
| `issue_accounts_mechanical_gatepass` | The first call issues a numbered gatepass; later calls return the same one. |
| `set_accounts_mechanical_keep_on_credit(true)` | Refused ("replaced by Request credit"). `false` revokes. |

Also:

- The Phase 1 list, summary and export RPCs were redefined. Received and remaining now count round-off as settled, voided lines are ignored, and there is a new optional `p_desk_status` filter. The summary adds a `desk` count per status.
- Direct INSERT / UPDATE / DELETE on `accounts_mechanical_payment_lines` and `accounts_mechanical_invoices` is revoked from `anon` and `authenticated`. Nothing in the web or mobile code writes them directly.

## Tests

```bash
psql "postgresql://supabase_admin:postgres@127.0.0.1:54322/postgres" -X -f supabase/tests/accounts_desk/30_process_rpcs.test.sql
```

- `30_process_rpcs.test.sql`: 139 checks, all passing.
  - Round-off at exactly 2% and exactly ₹500, and 1 paisa over each.
  - Over-bill block, override without permission, override without reason, override that works.
  - Reference validation per mode, including the table CHECK.
  - Lines can't be edited or deleted; void and recapture work.
  - Double gatepass blocked; GP number format; copies 1/2/3 with the DUPLICATE flag; cancel by a manager only; re-issue gets a new number.
  - Senior needed for an individual customer, over the limit, and beyond max days; same-customer open credit counts toward the limit.
  - Approver ≠ requester; reject needs a note and creates an SA Task; revoke; auto-close on full collection; follow-ups and ageing buckets.
  - No charge: SA only, billed 0 only, no capture afterwards, gatepass reason no_charge.
  - The old RPCs still work on the new rules.
  - Permissions and grants.
  - An audit row for every action; the audit log refuses UPDATE / DELETE even for the owner and for admin.
  - Cached status = live status for every row, and amount_received = live lines for every row.
- `10_perf_rpcs.test.sql` (Phase 1): still 22/22. Check 4 now allows the intended round-off difference.
- `20_rls_visibility.test.sql` (Phase 1): 6/6 pass against the Phase 2 database.
- Speed with per-row status (accounts persona, 12k seed): `list_accounts_mechanical_cases_v2` 18–40 ms per 50-row page (Phase 1: 13–21 ms); `accounts_mechanical_summary` ~28 ms; approvals, ageing and audit lists 4–6 ms.

## Production numbers to expect after the backfill

From read-only production queries on 2026-12-12:

- Lines: 79 `bank` → `neft`, 910 `DISCOUNT` → `round_off`, 225 `other` → `legacy`.
- Credit: 13 `approved`, 4 `revoked`. 1 was revoked in the old screen; 3 have an approval but `keep_on_credit = false` and no revoke record, and are migrated as revoked by "unknown".
- Gatepasses: 6 legacy rows.
- `amount_received` drops by the round-off amount on every job card with a DISCOUNT line (910 lines, ₹17.8k in total). `payment_status` doesn't change, because round-off still counts as settled for it.
