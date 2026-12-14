# DBL-0221 Applied Auto — before / after (population)

**Deployed:** 2026-12-14 (production `jmdndcphkmaljhwgzqxq`)  
**Revisions:** `20261214-dbl-0221` (+ sync hotfix **0221b**)  
**Evidence base:** `BODYSHOP-DOT-INGEST-5H-*`, `BODYSHOP-DOT-INGEST-48H-AUDIT_*`

## Cumulative dashboard KPI (unchanged semantics)

| Metric | Before (pre-0221) | After deploy + backlog pass |
|--------|-------------------|-----------------------------|
| DO Applied (table-wide) | 106 | **108** (+2 first KPI rows) |
| Advice Applied | 407 | **408** (+1 first KPI row) |
| Invoice Applied | 17 | **17** |

Counts remain **unique repair cards per category** in Recovery Preview invoice period (UI filter unchanged). Operations panel adds **time-windowed** metrics without altering these tiles.

## Financial activity (48h rolling, ledger truth)

| Measure | Before | After |
|---------|--------|-------|
| Insurance MAIN posted | ₹558,198 | **₹573,776** |
| First-time DO KPI in 48h (`first_applied_at`) | 2 | **4** |
| First-time Advice KPI in 48h | ~3 net UI / 20 log touches | **21** (`first_applied_at`; backfill + align) |
| DO_CAPTURE_MISSING (with card) | 2 | **0** (batch + sync) |

## Backend changes (population effects)

1. **Independent DO path:** sync accepts confidence **≥70** with mail DO > 0 and claim compatibility, without validated advice (`DO_AMOUNT_MISMATCH` / duplicate still blocked).
2. **DO capture backlog:** `insurance_recon_auto_apply_do_capture_missing_batch` on empty/spare deferred drain (3-min cron preserved).
3. **Timestamps:** `first_applied_at` backfilled from legacy `applied_at`; no fabricated pre-Dec-7 activity.
4. **Revisable DO log:** settlement DO updates refresh `last_activity_at` and `previous_amount_inr` when mail DO changes.

## POST_MISSING eligible (safeguards retained)

**6** rows still eligible but **flagged** on sync (not forced): `mail_claim_mismatch`, `duplicate_financial_evidence`, `multiple_financial_match_keys`, `cash_or_foc` — per batch samples after deploy. Manual / accounts review still required.

## Genuine remaining exceptions (fleet)

| Class | Approx. count | Handling |
|-------|---------------|----------|
| NO_CARD | 741 | Identity / card bridge (DBL-0217+) |
| Low confidence (<80) with financial signal | 39 | Partially unblocked for DO-only when safe |
| Duplicate financial | 11 | Flagged, no auto-post |
| POST_MISSING eligible stuck on safeguards | 6 | Flag reason on sync |

## Dashboard — Operations panel

Recovery Preview → Applied Auto → **Operations**: Last **5h / 24h / 48h** with DO vs Advice rows for evidence, first KPI, revised activity, financial updates, and fleet blocked/eligible drill-down (RPC `list_bodyshop_applied_auto_operations`).

## Unattended processing

Deferred queue **pending 0**; drain `outcome: empty` runs POST_MISSING + DO_CAPTURE batches without manual scripts. Dot ingest + 3-min sync workflow unchanged.