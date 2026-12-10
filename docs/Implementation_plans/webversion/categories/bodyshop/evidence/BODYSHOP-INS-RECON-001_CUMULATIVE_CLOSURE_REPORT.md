# BODYSHOP-INS-RECON-001 — Cumulative partial reconciliation closure (DBL-0181 → DBL-0184)

**Date:** 2026-12-10 (IST)  
**Scope:** All insurers with validated payment advice; component-scoped MAIN/GST/TDS; mail-DO liability bridge for auto-apply; Dot capture/ingest unchanged.  
**Production apply:** `scripts/apply-sql-files.mjs` (linked Supabase prod).

## Accounting conventions (post-0184)

| Layer | Rule |
|--------|------|
| Ledger released (`do_released_amount`) | MAIN + GST + TDS vs settlement `do_amount` |
| Auto-apply guard (`insurance_recon_partial_do_bridge_excess_inr`) | **Scoped advice** MAIN + GST vs mail DO (same targets as `sync_bodyshop_insurance_recon_for_card`; TDS excluded) |
| KPI / audit “legacy cash-sum” | Cached `claim_status.effective_*`: MAIN + GST + **TDS** vs mail DO — **diagnostic only** (`insurance_recon_cash_bridge_excess_inr`) |
| ICICI stated-base partial | Gross “base paid” MAIN is **net of TDS** when corroborated (DBL-0182) |
| Tranche dedup | Excluded `payment_advisory` superseded by postable same UTR/net fingerprint dropped from partial sums (DBL-0183) |

## Population — before vs after engine fixes

| Metric | Before (pre-0183 audit) | After (2026-12-10 prod) |
|--------|-------------------------|-------------------------|
| Keys with cash-sum MAIN+GST+TDS > mail DO | **166** → **106** (classify run) | **102** (claim_status KPI) |
| Keys with **true** liability excess MAIN+GST > mail DO + ₹0.05 | — | **8** (auto-apply blocked) |
| Royal Sundaram “~2× DO” (effective MAIN ≈ 2× mail DO) | **30** | **0** |
| Below-DO keys with superseded excluded/postable pair | — | **32** keys / **34** excluded events |
| Legacy pattern `main_plus_gst_over_do` (mostly TDS-in-sum vs DO, not overrun) | — | **83** of 102 legacy excess rows |

### Why **102** legacy excess ≠ **8** liability excess (ledger still MAIN+GST+TDS)

**Posted settlement** correctly sums **MAIN + GST + TDS** into `do_released_amount`. **Insurer outstanding** on the card is `insurance_due_amount` ≈ `do_amount − released` when the card is well-formed (golden **1627**: 10,213.54 + 1,838.46 = 12,052).

The two population counts answer **different questions**:

| Count | Formula | Meaning |
|-------|---------|---------|
| **102** | `effective_main + effective_gst + effective_tds > mail_do` | “Cash-sum” on **matcher KPI cache** — treats TDS as a third liability slice on top of MAIN that is already **net-of-TDS** for ICICI stated-base partials. |
| **8** | `effective_main + effective_gst > mail_do + ₹0.05` (prod reclassify; matches **scoped advice** bridge on excess cohort) | **Economic liability** before TDS withholding: paying MAIN+GST implied by advice vs mail DO. |

For a typical ICICI partial: mail DO ≈ **net MAIN + TDS** (one tranche). KPI adds **TDS again** → legacy excess ≈ **TDS** (see `20261210175000_DBL_0184_financial_closure_proof.sql`: **69** keys have legacy cash-sum excess but **advice bridge ≤ ₹0.05**; **57** of those are ICICI). Those keys are **not** blocked from governed apply; ledger **released + due** is still authoritative.

Only the **8** advice-bridge excess keys are true unresolved **over-liability** (duplicate tranche, wrong DO anchor, or GST still in effective totals while mail DO is base-only). They appear in the worst insurer book deltas (e.g. card **1039** released >> DO).

Among keys with `has_validated_payment_advice`, **77** show legacy cash-sum excess; **8** show advice MAIN+GST excess (**69** legacy-only / TDS-double-count class).

## Engine defects corrected

1. **Partial double-count** (Royal Sundaram and cohort): excluded + postable advisories with same financial fingerprint — fixed by tranche fingerprint + supersede (DBL-0183). Golden **card 624** `Royal Sundaram|PV01341057`: effective MAIN **280,414** + TDS **720** = mail DO **281,134**.
2. **ICICI stated-base gross MAIN** counted alongside TDS — partial MAIN net-of-TDS + `sync_depth` guard (DBL-0182). Golden **card 1627** `ICICI Lombard|MOT18422616`: posted MAIN **10,008.54**, TDS **205**, deferred GST **`insurance_due` 1,838.46** (DO **12,052**).
3. **DO bridge guard** for apply batches uses MAIN+GST only (DBL-0184); diagnostics retain MAIN+GST+TDS cash-sum.
4. **Gap-apply overload** ambiguity (3-arg vs 4-arg) — dropped 3-arg overload (DBL-0184c).
5. **Live apply during matcher refresh** — `p_refresh_first` default **false**; batch apply without per-card refresh (DBL-0184b).

## Safe auto-apply — production totals (2026-12-10)

**Insurance `do_component` lines** (`updated_by` ∋ `insurance-recon`), IST day:

| Component | INR (rounded) | Lines |
|-----------|---------------|-------|
| MAIN | 2,945,233.55 | (in 111 lines total) |
| GST | 131,223.04 | |
| TDS | 11,357.54 | |
| **Line count** | | **111** |

**Closure live batches** (`sync_bodyshop_insurance_recon_validated_gap_apply(false, true, 100, false)`): first batch **37** cards processed/aligned; subsequent batches **0** eligible (scoped gaps exhausted). Earlier session totals (0183 live + safe backfill) remain in ledger DBL-0182/0183 validation evidence.

**Dry-run immutability:** `20261210160000_insurance_recon_cumulative_tranche_DBL_0183_checks.sql` — card **1627** ledger unchanged on `dry_run=true` + `refresh_first=true`.

**Remaining validated posting gaps (dry-run, prod 2026-12-10 ~11:00 IST):** `gap_apply(true, true, 500, false)` → **50** cards, **₹4,11,708.46** scoped gap INR; **161** flagged on that page (bridge excess or sync flagged). Safe live apply on the first closure page is **exhausted** (`scoped_gap_inr_sum` **0**); further gaps need **pagination** or resolution of flagged cards, not full-population live apply.

**Insurer book sanity (all active cards with DO):** **677 / 870** have `|do_released + insurance_due − do_amount| ≤ ₹1`. **₹6,08,921** aggregate positive delta is concentrated in manual-review / historical over-release cases (top: cards **498**, **1039**, **476** — not introduced by today’s batches). See `20261210175200_DBL_insurer_book_identity.sql`.

**Portfolio outstanding (active, DO > 0):** `insurance_due` **₹46,79,549.18** on **344** cards; `do_released` **₹4,00,62,995.40** vs `do_amount` **₹4,41,37,015.99** (book-wide released+due−DO **₹6,05,528.59** — driven by the 193 off-identity cards above, not by golden partial cohort).

## Remaining manual review (evidence-first)

### A — Liability bridge excess (8 keys, auto-apply blocked)

| Match key | Card | Mail DO | MAIN+GST − DO |
|-----------|------|---------|----------------|
| HDFC ERGO\|C230026185146 | 1039 | 10,921 | **96,450.50** |
| Royal Sundaram\|PT01049650 | 1387 | 28,335 | **27,748.36** |
| Tata AIG\|TP20038298 | 957 | 46,895.70 | **16,132.22** |
| Royal Sundaram\|PT01050332 | — | 9,581 | **9,181.64** |
| ICICI Lombard\|MOT17250057 | — | 60,449 | **7,170.98** |
| ICICI Lombard\|MOT17279001 | — | 54,640 | **6,480.84** |
| Bajaj General\|OC271401182500000250 | — | 38,667 | **5,242.00** |
| Tata AIG\|TP20023726 | 1637 | 25,825.01 | **600.68** |

**Nature:** HDFC row is extreme mail-DO mismatch (likely wrong DO anchor or duplicate claim). RSGL PT01049650 / PT01050332 fit **multi-tranche or duplicate** (≈2× MAIN). ICICI MOT172* rows match **deferred GST still in effective GST** while mail DO is base-only. Tata 1637 is partial cumulative within guard tolerance.

### B — Gap-apply flagged on active cards (4 with card id, bridge guard)

Same as subset of table A with `repair_card_id` not null: **1039, 1387, 957, 1637**.

### C — KPI nuance (card 1627)

Sole `payment_advisory` is `excluded_from_post`; effective KPI MAIN is null but **ledger + dry-sync `posted.main`** = **10,008.54** and gaps = **0**. `bodyshop_recon_has_validated_payment_advice` is true via TDS > 0.

## Verification scripts (prod)

| Check | File |
|-------|------|
| DBL-0181 golden + blind-map guard | `supabase/sql_checks/20261210113000_insurance_recon_cumulative_partial_DBL_0181_checks.sql` |
| DBL-0182 net-of-TDS | `supabase/sql_checks/20261210150000_insurance_recon_partial_main_net_DBL_0182_checks.sql` |
| DBL-0183 RSGL + dry immutability | `supabase/sql_checks/20261210160000_insurance_recon_cumulative_tranche_DBL_0183_checks.sql` |
| Excess classify + hidden dup | `supabase/sql_checks/20261210170000_DBL_0183_excess_classify_and_hidden_dup.sql` |
| Fast reclassify | `supabase/sql_checks/20261210171500_DBL_0184_fast_reclassify.sql` |
| Posted today + live batch | `supabase/sql_checks/20261210172500_DBL_closure_posted_today.sql` |
| Review queue | `supabase/sql_checks/20261210174000_DBL_review_queue_liability_excess.sql` |
| Financial 102 vs 8 proof | `supabase/sql_checks/20261210175000_DBL_0184_financial_closure_proof.sql` |
| Dry gap (500) | `supabase/sql_checks/20261210175100_DBL_validated_gap_dry_run.sql` |
| Insurer book identity | `supabase/sql_checks/20261210175200_DBL_insurer_book_identity.sql` |

## Repository publication status (2026-12-10)

- **Production DB:** DBL-0181–0184c **applied and re-verified** (`apply-sql-files.mjs`; golden checks pass).
- **Git:** Migrations, sql_checks, closure report, and ledger updates are **local** on `main` — **not committed/pushed** to `origin` (many untracked `202612101*` files; `DB_CHANGE_LEDGER.md` modified). Commit/push when ready for org-wide repo governance.

## Migrations (prospective ledger)

| ID | Files |
|----|--------|
| DBL-0181 | `20261210113000_bodyshop_insurance_recon_cumulative_partial_DBL_0181.sql` |
| DBL-0182 | `20261210150000_bodyshop_insurance_recon_partial_main_net_DBL_0182.sql` |
| DBL-0183 | `20261210160000_*_DBL_0183.sql`, `20261210161500_*_0183b.sql`, `20261210162000_*_0183c.sql`, `20261210162500_*_0183d.sql` |
| DBL-0184 | `20261210170000_*_DBL_0184.sql`, `20261210170500_*_0184b.sql`, `20261210171000_*_0184c.sql` |

## Dot boundary

No changes to Dot ingest payloads, MCP ingest authorization, or mailbox capture. All corrections are **engine interpretation**, **matcher refresh**, and **governed settlement line align** via existing `sync_bodyshop_insurance_recon_for_card` / gap-apply RPCs.