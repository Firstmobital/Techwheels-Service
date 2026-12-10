# BODYSHOP-INS-RECON-001 — Implementation closure (posting scope)

**Closed:** 2026-12-10 (IST)  
**Scope:** Automatic **invoice/DO capture** and **MAIN / GST / TDS** ledger posting from validated mail evidence — full and partial advisories, subsequent tranches, consolidated advisories, and revisions — **without duplication**.  
**Out of scope (owner rules later):** outstanding/`insurance_due` formulas, excess KPIs, dashboard classification, recovery UI — **not modified**.

**Dot:** capture and ingest unchanged; engine interprets evidence and posts via existing `sync_bodyshop_insurance_recon_for_card`.

---

## What was delivered (DBL-0181 → DBL-0186)

| ID | Posting behavior |
|----|------------------|
| **0181** | Cumulative per-component effective sums; partial/excluded advisory semantics; deferred GST vs stated-base (ICICI). |
| **0182** | Stated-base MAIN **net of TDS** for DO tranche; block nested live post during matcher refresh. |
| **0183** | Tranche fingerprint dedup (excluded + postable); supersede partial double-count; scoped tranche refresh. |
| **0184** | Apply guard: **scoped advice MAIN+GST** vs mail DO (TDS not double-counted in liability bridge). |
| **0185** | **Paginated** `sync_bodyshop_insurance_recon_validated_gap_apply(..., p_after_repair_card_id)` to finish historical closure. |
| **0186** | Align integrity, UTR, mail DO fallback, Recovery/Gap UI with **0183 partial authority**; Dot payloads and exclusion flags immutable. See [`BODYSHOP-INS-RECON-001_DBL_0186_PARTIAL_AUTHORITY_REPORT.md`](BODYSHOP-INS-RECON-001_DBL_0186_PARTIAL_AUTHORITY_REPORT.md). |

Ledger lines remain **MAIN + GST + TDS** (`do_component`). Idempotency: `_bodyshop_recon_auto_import_token` per match_key+component.

---

## Production closure results

### Historical validated gaps — **complete** (safe path)

Paginated **live** gap apply (60 cards/page, bridge guard **on**): **208** additional cards **ledger-aligned** in final pass (after earlier **37** on first window).  
Full-population **dry** pagination (8 pages): **`scoped_gap_inr_sum` 0**, **`sync_eligible_or_processed` 0** — no remaining gap-fill posting for non-flagged cards.

First-page dry check (post-closure): **200** cards considered, **6** bridge/sync flagged, **₹0** scoped gaps.

### Posted / corrected today (insurance-recon `do_component`, IST)

| | Lines | MAIN (₹) | GST (₹) | TDS (₹) |
|--|-------|----------|---------|---------|
| **Final** | **357** | **90,32,637.92** | **16,84,82.52** | **3,22,00.77** |

(Includes paginated alignment and gap posts; all `updated_by` ∋ `insurance-recon`.)

### Duplication / incorrect posting

- **Engine:** tranche supersede + auto-import tokens prevent duplicate MAIN from excluded/postable pairs (RSGL golden **PV01341057**).
- **Demonstrated structural over-post** (e.g. **HDFC card 1039**, released ≫ DO) remains **flagged** — `structural_component_excess` / accounts review; **not** auto-reversed (financial safeguard; governed correction only per DBL-0179c pattern).
- **8** advice-bridge liability excess keys unchanged — **blocked** from auto apply until evidence resolves DO/advice mismatch.

### KPI note (not redesigned)

**102→95** “legacy cash-sum” diagnostic keys (MAIN+GST+**TDS** > mail DO) vs **8** true **MAIN+GST** excess — see [`BODYSHOP-INS-RECON-001_CUMULATIVE_CLOSURE_REPORT.md`](BODYSHOP-INS-RECON-001_CUMULATIVE_CLOSURE_REPORT.md) § accounting layers. KPI cache **not** rewritten per owner instruction.

---

## Posting restrictions (existing — depend on business rules owner will supply)

These **block or skip** live posting without bypassing safeguards:

| Gate | Where | Effect on posting |
|------|--------|-------------------|
| `insurance_recon_partial_do_bridge_excess_inr > 0.05` | gap apply | Skip card (excess treatment TBD by owner). |
| `bodyshop_recon_do_liability` / `unresolved_do_liability` | sync | No DO capture / no component gaps. |
| `structural_component_excess` / `align_incomplete_remaining` | sync live | Flag accounts review; no further gap post. |
| `duplicate_financial_evidence` | sync | Flag; no post. |
| `multiple_match_keys` | sync | Flag; no post. |
| `mail_claim_mismatch` | sync | Flag; no post. |
| `low_match_confidence` (<90) | sync | Skip. |
| `cash_or_foc` | sync | Skip. |
| Dry-run | sync | **No** settlement line mutations (verified card **1627**). |
| `recalc_bodyshop_settlement` / `insurance_due_amount` | settlement recalc | **Not altered** in this work — outstanding display follows existing settlement math. |

---

## Golden verification (prod)

| Check | Result |
|-------|--------|
| `20261210113000` DBL-0181 | Pass (card **1627** gaps 0) |
| `20261210160000` DBL-0183 | Pass + dry immutability |
| `20261209212000` DBL-0179d | Pass |
| `20261210180500` implementation snapshot | Gaps **0** on dry page; **8** advice excess class |

---

## Repository & publication

- **Prod DB:** DBL-0181–**0185** applied.  
- **Git:** committed on `main` and pushed to `origin` with migrations, sql_checks, ledger **DBL-0185**, and this report.  
- **Paginated live closure:** operational loop documented in `supabase/sql_checks/20261210180000_DBL_0185_paginated_live_gap_closure.sql` (use 60-card pages via `p_after_repair_card_id`; full DO block may timeout — prefer shell pagination as run 2026-12-10).

---

## Remaining owner / evidence queue (not auto-post)

1. **8** advice MAIN+GST excess keys (4 with repair cards: **1039, 1387, 957, 1637**).  
2. Cards with `needs_accounts_review` and bridge excess (**1** in structural_excess snapshot).  
3. Historical **released + due ≠ DO** book outliers (**193** cards) — pre-existing; outside automatic posting scope.

**Implementation status: CLOSED** for validated automatic invoice/DO/MAIN/GST/TDS posting without duplication.