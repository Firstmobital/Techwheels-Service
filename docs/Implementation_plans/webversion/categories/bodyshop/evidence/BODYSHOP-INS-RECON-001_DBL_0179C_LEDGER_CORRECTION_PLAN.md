# DBL-0179c — Governed ledger correction plan (approval required)

**Status:** **EXECUTED** 2026-12-09 (production). Reversal lines **3879**, **3880**, **3881** for original lines 3874, 3869, 3873.  
**Engine:** DBL-0179c + DBL-0179d applied (targets corrected).  
**Excess posted TDS (insurer evidence):** **₹1,984.40** across three repair cards.

Dot **retains** all mailbox rows and `extracted_payment` facts; only engine corroboration rules changed.

---

## 1. Summary

| Repair card | Match key | Correct TDS (engine) | Posted TDS (before correction) | Excess to reverse |
|-------------|-----------|----------------------|--------------------------------|-------------------|
| **1392** | Shriram General\|100003127N0150247 | ₹1,579.00 | ₹3,158.00 | **₹1,579.00** |
| **1580** | SBI General\|MVO4386641 | ₹268.00 | ₹536.00 | **₹268.00** |
| **1685** | Tata AIG\|TP20045199 | ₹137.40 | ₹274.80 | **₹137.40** |
| | | | **Total** | **₹1,984.40** |

**Preserve (do not reverse):** MAIN lines and the **first** valid TDS line per UTR on each card.

---

## 2. Evidence anchors

### Card 1392

| Role | Line / event | Amount | UTR / reference |
|------|----------------|--------|-----------------|
| Keep TDS | Settlement **3740** (2026-12-08) | 1,579.00 | HDFCN52026120516926722 |
| **Reverse** | Settlement **3874** (2026-12-09 batch) | 1,579.00 | HDFCN52026120516926722 |
| Keep MAIN | Settlement **3747** | 91,587.00 | same UTR |
| Advisory | Event **3436** | TDS 1,579 | HDFCN52026120516926722 |
| Corroboration | Mailbox **3523** (extracted TDS 1,579, UTR in payload) | capture-only | same Gmail `1a24f5f0627adc52` |

### Card 1580

| Role | Line / event | Amount | UTR / reference |
|------|----------------|--------|-----------------|
| Keep TDS | Settlement **3258** (2026-12-07) | 268.00 | 391552650 |
| **Reverse** | Settlement **3869** (batch) | 268.00 | 391552650 |
| Keep MAIN | Settlement **3257** | 15,539.90 | 391552650 |
| Advisory | Event **3432** | TDS 268 | 391552650 |
| Corroboration | Mailbox **3499** (extract TDS 268) | capture-only | thread `1a24eeea754a10fe` |

### Card 1685

| Role | Line / event | Amount | UTR / reference |
|------|----------------|--------|-----------------|
| Keep MAIN | Settlement **3871** | 7,038.02 | DEUTH00634155748X |
| Keep TDS | Settlement **3872** | 137.40 | DEUTH00634155748X |
| **Reverse** | Settlement **3873** (duplicate auto-sync) | 137.40 | DEUTH00634155748X |
| Advisory | Event **3455** | TDS 137.40 / MAIN 7,038.02 | DEUTH00634155748X |
| Corroboration | Mailbox **3518** (payment mail, UTR in extract) | capture-only | `1a25016bf367f962` |
| Corroboration | Mailbox **3522** (DO mail TDS note 137.4) | capture-only | `1a24c1da75f23bae` |

---

## 3. Execution procedure (after approval)

**Pre-checks (read-only):**

```sql
SELECT repair_card_id,
  public._bodyshop_insurance_recon_posted_component(repair_card_id, 'TDS') AS posted_tds,
  (SELECT tds_inr FROM public.bodyshop_recon_advised_components(cs.match_key) a LIMIT 1) AS target_tds
FROM public.insurance_recon_claim_status cs
WHERE repair_card_id IN (1392, 1580, 1685);
```

**Live reversal (service_role / governed apply only when `ALLOW_DBL_0179C_LEDGER_CORRECTION` confirmed):**

Run as one transaction via `scripts/apply-sql-files.mjs` on:

`supabase/sql_governed/20261209210000_DBL_0179c_ledger_correction_APPROVAL_REQUIRED.sql`

That script:

1. Sets `bodyshop.insurance_recon_skip_auto_sync = 1` for the session.
2. Calls `public._bodyshop_insurance_recon_system_reverse_line` on lines **3874**, **3869**, **3873** with reason `DBL-0179c governed correction — duplicate TDS vs payment advisory (engine 0179c/d)`.
3. `recalc_bodyshop_settlement` per affected settlement.
4. Dry-run only: `sync_bodyshop_insurance_recon_for_card(card_id, true, false)` — expect `outcome` eligible or aligned, not flagged excess.
5. **Does not** delete or mutate `insurance_recon_events`.

**Post-check:**

```sql
SELECT id, component, amount, is_reversed, reverses_line_id
FROM public.bodyshop_settlement_lines
WHERE id IN (3874, 3869, 3873) OR reverses_line_id IN (3874, 3869, 3873);
```

---

## 4. Rollback

Reversal rows are `line_type = reversal` with `reverses_line_id` set. Rollback requires Accounts-authorized reversal of the reversal line (standard settlement policy) — not automated here.

---

## 5. Approvals

| Role | Name | Date | Approved |
|------|------|------|----------|
| Accounts | | | ☐ |
| Techwheels Admin | | | ☐ |