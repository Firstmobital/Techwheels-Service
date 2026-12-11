# BODYSHOP-INS-RECON-001 — DBL-0190 / DBL-0191 financial closure report (2026-12-11)

## A. Reproducible financial baseline

| Scope | MAIN | GST | TDS | Notes |
|-------|------|-----|-----|-------|
| **Insurance `do_component`, not reversed** (prod, post-closure) | ₹37,489,027.73 | ₹2,413,067.55 | ₹699,918.33 | `supabase/sql_checks/20261211153000_financial_closure_execution.sql` |
| **Applicable linked cards** (`tmp_closure`, 671 rows) | Scoped targets per `bodyshop_recon_scoped_advice_target` | same | same | Cancelled/cash/FOC excluded |

**DBL-0188 / DBL-0190 deployment (production):** migrations applied via `apply-sql-files.mjs` on **2026-12-10** (0188: `20261210184500`) and **2026-12-11** (0190/0190b/0190c). Activity before those timestamps is not attributed to post-deploy engine semantics.

**₹57.99M MAIN triad (audit discrepancy):** not reproduced on the active `do_component` ledger aggregate above. The earlier figure aligns with a different observation window (e.g. `20261210180500_DBL_implementation_closure_snapshot.sql` “posted today” / mixed filters), not all-time active insurance component lines.

**671 vs 541 dry gap cards:** Gap apply (`sync_bodyshop_insurance_recon_validated_gap_apply`) paginates linked cards with `effective_main + effective_gst + effective_tds > 0`, skips DO-bridge excess, and counts **27 flagged/excess** (25+2 across two pages). Cards with DO-only eligibility are handled via per-card `sync_bodyshop_insurance_recon_for_card`, not the gap scanner sum.

## B. 92 “validated advice, null scoped MAIN” cases

On the **671 linked applicable** population:

| Class | Count | Financial exposure |
|-------|------:|-------------------:|
| **A — Legitimate GST/TDS-only advice** | **92** | ₹468,825.15 (GST+TDS components; MAIN intentionally null) |
| B–F engine defects | **0** | — |

No change to `bodyshop_recon_advised_components` required: `has_validated_payment_advice` is true while `bodyshop_recon_scoped_advice_target(..., 'MAIN')` is null because effective MAIN is zero and only GST/TDS are postable.

## C. Card 1592 double posting (Bajaj `OC271401180100004669`)

**Root cause (layered):**

1. **Recognition (pre-0190b):** Bank payee row and Bajaj workbook row both counted toward effective MAIN/TDS → scoped target **₹38,164 / ₹782** vs evidence **₹19,082 / ₹391**.
2. **Automation path:** `refresh_insurance_recon_workbook_mailbox_population()` called `refresh_insurance_recon_match` → `_insurance_recon_post_ingest_card_sync` **without** `skip_auto_sync`, issuing **live** `sync_bodyshop_insurance_recon_for_card` during batch refresh.
3. **Sync ordering (pre-0191):** Component gap-fill could run before structural-excess guard when ledger already exceeded revised targets.

**Corrections:**

| ID | Fix |
|----|-----|
| DBL-0190b | Workbook-vs-bank financial dedup (prefer workbook) |
| DBL-0191 | `skip_auto_sync` on workbook population refresh; block gap-fill when ledger structurally exceeds scoped targets; UTR fallback on gap post |
| Ledger | Reversal lines net duplicate `do_component`; active **MAIN ₹19,082**, **TDS ₹391** (lines 4991/4992) |

**Idempotency:** Dry sync ×2 on card 1592 → gaps **0**, `scoped_gap_inr_sum` **0** on full historical dry scan.

## D. 606 validated claims without repair cards

All **606** rows: `action_code = NO_CARD` (no linked `repair_card_id`). Insurer concentration (top): ICICI 165, Tata AIG 155, New India 77, Go Digit 53, …

**Action:** No deterministic matcher changes applied (would require per-claim evidence). Retained for operational linking per existing `refresh_insurance_recon_match` / identity authorities.

## E. Historical DO differences

| Card | Issue | Resolution |
|------|-------|------------|
| **1444** (`ICICI Lombard\|MOT17727953`) | Mail DO ₹4,372; card DO ₹0 | Live sync **DO captured** → `do_amount = 4372` |
| **1275** (`SBI General\|MVO4307160`) | Mail DO ₹10,235.92 vs card ₹10,235 | Live sync **DO corrected** → `do_amount = 10235.92` |

Net DO mismatch vs liability target: **~₹4,374** closed.

## F. MAIN / GST / TDS under- and over-applied (671 linked)

Post-audit state (unchanged component posting in this closure except DO captures above):

| Component | Under-applied | Over-applied |
|-----------|---------------|--------------|
| MAIN | 2 claims / ₹27,749 (incl. Royal bridge-blocked ₹27,748.36; SBI ₹0.96 rounding) | 6 / ₹68,150 — **retained** (ledger may reflect valid tranches; not reversed without independent incorrect-posting proof) |
| GST | 4 / ₹3,926 | 1 / ₹9,683 — retained |
| TDS | 3 / ₹838 | 7 / ₹7,769 — retained |

**Historical dry gap scan (post-0191):** `scoped_gap_inr_sum = 0.00` (pages 1+2). **No live component gap_apply** executed.

## G. Royal Sundaram `PT01049650` (card 1387)

| Field | Value |
|-------|------:|
| Mail DO | ₹28,335 |
| Scoped MAIN target | ₹56,083.36 |
| Posted MAIN | ₹28,335 |
| DO-bridge excess | ₹27,748.36 |

**Outcome:** **Blocked** by `insurance_recon_partial_do_bridge_excess_inr` (DBL-0184 safeguard preserved). Interpretation: cumulative / revised advice MAIN exceeds mail DO bridge; requires business review of tranche evidence — **not** auto-filled.

## H. Workbook mailbox population (13 keys)

Engine refresh RPC: `refresh_insurance_recon_workbook_mailbox_population()` (DBL-0191: auto-sync suppressed during batch).

**Unvalidated / unmatched (operational):**

- `New India|33170131260390000111` — no card
- `ICICI Lombard|MOT18361714` — card 1347, validation gap
- `IFFCO Tokio|38C39992` — validated, no card

**Blank `match_key`:** ingest rows exist (e.g. event ids 3781, 4029, 4974) — Dot/ingest out of scope; no engine mutation.

## I. Historical recovery lifecycle

Existing triggers remain authoritative: ingest → `refresh_insurance_recon_match` → conditional `_insurance_recon_post_ingest_card_sync`; bulk historical posting → `sync_bodyshop_insurance_recon_validated_gap_apply` with `skip_auto_sync` and DO-bridge skip.

**DBL-0191** closes a demonstrated gap: workbook population refresh no longer causes live financial posts.

## J. Historical dry-run / live recovery

| Step | Result |
|------|--------|
| Dry gap apply p1+p2 | `scoped_gap_inr_sum` **0.00**; flagged 27 |
| Live gap apply | **Not run** (no eligible unblocked gaps) |
| Live DO capture | Cards **1444**, **1275** only |

## K. Before/after eligible unapplied

| Metric | Before (11 Dec audit) | After closure |
|--------|----------------------|---------------|
| Scoped gap sum (dry) | 0 | **0** |
| DO mismatches > ₹0.50 | 2 | **0** |

## L. Postings in this session

| Type | Detail |
|------|--------|
| DO capture | Card 1444 ₹4,372; card 1275 DO 10235→10235.92 |
| Component gaps | None |
| Reversals / reference backfill | None in this closure |

## M. Automatic UTR completeness

Since **2026-12-10** txn_date: **16 / 21** auto MAIN lines lack `reference`. **DBL-0191** applies `insurance_recon_resolve_advice_utr` on future gap posts when `suggested_reference` is empty. Governed backfill remains **`bodyshop.settlement_reference_backfill=1`** (DBL-0188); not bulk-run here.

## N. Safety / idempotency

- Card **1592**: dry sync ×2, gaps 0; import_row_token dedup on `_bodyshop_insurance_recon_post_do_gap` unchanged.
- Golden **Tata AIG|TP20044608**: scoped MAIN target present (check PASS).

## O. Artifacts

| Artifact | Path |
|----------|------|
| Migration | `supabase/migrations/20261211150000_bodyshop_insurance_recon_closure_safeguards_DBL_0191.sql` |
| Checks | `supabase/sql_checks/20261211150000_DBL_0191_closure_safeguards_checks.sql` |
| Execution log | `supabase/sql_checks/evidence/20261211_closure_execution_output.txt` |
| Audit (read-only) | `supabase/sql_checks/ad_hoc_20261211_financial_application_audit.sql` |

## P. Production status

| Item | Status |
|------|--------|
| DBL-0191 | **Applied** production (`apply-sql-files.mjs`, 2026-12-11) |
| Git commit / deploy | **Not committed** in this session (awaiting explicit request) |

## Q. Remaining genuine exceptions

| Exception | Blocker |
|-----------|---------|
| Royal 1387 MAIN gap | DO-bridge excess / cumulative advice review |
| 606 NO_CARD validated | No repair card match |
| Over-applied MAIN/GST/TDS (671 cohort) | No independent incorrect-posting proof |
| 16 auto MAIN refs empty (since 10 Dec) | Optional governed 0188 backfill |
| Workbook unvalidated + blank match_key | Ingest/ops |

## R. Scope confirmation

**Unchanged:** Dot instructions/config, Gmail extraction, ingestion contracts, original payloads, `excluded_from_post`, approved AR / `insurance_due` / outstanding calculation logic.