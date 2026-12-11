# BODYSHOP-INS-RECON-001 — DBL-0193 confidence and historical financial closure

**Date:** 2026-12-11  
**Scope:** 71 repair cards newly linked under DBL-0192 (12 targeted + 65 backfill), without repeating NO_CARD backfill.  
**Baseline reused:** `DBL_0192_*` checkpoint, backfill run report, dry sync results.

---

## Executive summary

| Metric | Before DBL-0193 | After DBL-0193 |
|--------|-----------------|----------------|
| Dry sync `low_match_confidence` (threshold 90) | 60 | **6** |
| Dry sync `multiple_match_keys` | 7 | **5** |
| Alias-only multi-key cards unblocked (698, 1324) | flagged | **eligible** (ledger aligned) |
| Cohort `match_confidence` 90+ | 4 eligible + blocked 60 | **65** cards at ≥90 on primary key |
| Dry `eligible` (post-correction) | 4 | **17** |
| Positive component gaps (dry, pre-live) | — | **₹157,968.78** (MAIN+GST+TDS) |
| Live governed apply (9 cards) | 0 | **ledger_align + 1 TDS gap**; post-live dry gaps **0** |

Root cause of mass confidence-70: `refresh_insurance_recon_match` only awarded 90/100 when **normalized JC claim equals mail `claim_norm`**. DBL-0192 links often use placeholder JC text (`BY MAIL` → `BYMAIL`) or empty claim with **VRN + validated payment advice** — identity was strong but confidence stayed 70.

---

## A. Classification of all 60 former confidence-70 cards

| Group | Count | Description | Financial outcome after DBL-0193 |
|-------|------:|-------------|----------------------------------|
| **A1 — Promoted to 90** | **54** | Placeholder/empty JC claim; mail claim present; **VRN match**; **insurer identity compatible**; **validated payment advice**; linked via DBL-0192 weak path (VRN+date / invoice / unique-claim). | 38 `structural_component_excess` (posted already ≥ scoped advice); 9 received live align/gap in this run; remainder already aligned (`eligible`, gaps 0). |
| **A2 — Remains 70** | **6** | Same identity shape as A1 but **`bodyshop_recon_has_validated_payment_advice` = false** (mailbox-only or unvalidated rows). Confidence 70 is appropriate. | `skipped:low_match_confidence` — no posting. |
| **A3 — Was 70, now ≥90 but sync-blocked** | **4** | Confidence promoted; **`mail_claim_mismatch`** safeguard (637, 667, 695, 872). | Flagged; manual review retained. |
| **A4 — Was 70, duplicate evidence** | **1** | 656 — `DUPLICATE_FINANCIAL_EVIDENCE` on advice stream. | Flagged. |
| **A5 — Exact JC claim (pre-existing)** | *(not in 60)* | Cards like 718/1143 already 90/100 before this change. | Unchanged. |

**Matching method (A1, representative):** `insurance_recon_resolve_repair_card_for_match_key` → guarded VRN+invoice window (45d) or unique normalized claim; not date-window uniqueness alone.

**Why score was 70:** `normalize_insurance_claim_no('BY MAIL')` → `BYMAIL` ≠ mail claim → fell through to `ELSE 70` despite VRN + validated advice.

---

## B. Confidence assignment rules and demonstrated deficiencies

| Tier | Rule (pre-0193) | Gap |
|------|-----------------|-----|
| 100 | JC `claim_norm` = mail claim + vehicle present | Placeholder JC never equals mail claim. |
| 90 | JC `claim_norm` = mail claim | **Omitted** placeholder+VRN+insurer+validated path used by DBL-0192. |
| 70 | All other linked cards | **Understated** strong DBL-0192 links. |

**Posting threshold (unchanged):** `sync_bodyshop_insurance_recon_for_card` requires `match_confidence >= 90` (DBL-0191).

---

## C. Confidence authority corrections (DBL-0193)

**Migration:** `supabase/migrations/20261211170000_bodyshop_insurance_recon_confidence_financial_DBL_0193.sql`

1. **`insurance_recon_compute_match_confidence`** — centralizes tiers:
   - 100 / 90: non-placeholder JC claim matches mail claim (VRN required for 100).
   - **90 (new):** placeholder/empty JC + `repair_card_claim_compatible` + **VRN match** + **insurer_identity_compatible** + **validated payment advice**.
   - 70: weak fallbacks only.
2. **`refresh_insurance_recon_match`** — uses compute function; preserve-link window **15 → 45** days (align DBL-0192b).
3. **`insurance_recon_distinct_claim_identities_for_card`** + **`sync_bodyshop_insurance_recon_for_card`** — multi-key guard counts **distinct mail claim identities**, not raw `match_key` strings; primary key selection prefers validated advice + highest confidence.

No global threshold reduction. No blanket promotion without VRN + validated advice.

---

## D. Seven `multiple_match_keys` cards — classification and resolution

| Card | Keys | Classification | Resolution |
|------|------|----------------|------------|
| **698** | Liberty / Unspecified aliases, same claim `200102201126110170701` | Insurer alias + formatting | **Unblocked** — distinct identity count = 1 |
| **1324** | Magma HDI / General / Unknown aliases, same `C1274101128395` | Insurer alias | **Unblocked** — distinct identity count = 1; uses validated `Magma HDI|…` key |
| **1441** | `MOT17458133`, `MOT17668097` | **Two genuine ICICI claims** on one JC | **Remain flagged** — correct safeguard |
| **1539** | `MOT17507357`, `MOT17717514` | Two genuine claims | **Remain flagged** |
| **1562** | `MOT17510639`, `MOT17711606` | Two genuine claims | **Remain flagged** |
| **1465** | `3000914962` (no validated) vs `TP20024617` (validated) | **Multiple genuine Tata claims** | **Remain flagged** |
| **1486** | `3001096758` vs `TP20029946` | Multiple genuine Tata claims | **Remain flagged** |

No merges across different claims; no evidence payload changes.

---

## E. Expected vs actual DO / MAIN / GST / TDS (71 cards)

Full per-card export (dry sync after DBL-0193 refresh):

`docs/Implementation_plans/webversion/categories/bodyshop/evidence/DBL_0193_financial_cohort.csv`

Columns: `exp_do`, `act_do`, scoped advice targets, posted components, dry `gaps`, `sync_outcome`, `sync_reason`.

---

## F. Financial differences before and after corrections

| Phase | Scoped under-gap (dry MAIN+GST+TDS) | Notes |
|-------|-------------------------------------|-------|
| DBL-0192 dry cohort | **0** (misleading — 60 cards excluded at confidence 70) | `DBL_0192_dry_sync_results.json` |
| DBL-0193 dry (pre-live) | **₹157,968.78** on 9 cards | See live list below |
| DBL-0193 post-live dry | **₹0** on eligible bucket | 9 cards processed |

---

## G. Newly eligible application counts and amounts

**Dry-eligible with positive gaps (pre-live):** 9 cards

| Card | MAIN | GST | TDS | Mechanism |
|------|-----:|----:|----:|-----------|
| 790 | 90,488 | 0 | 0 | ledger_align |
| 1575 | 25,128 | 11,306 | 625 | ledger_align |
| 1131 | 19,804 | 0 | 350 | ledger_align |
| 1606 | 0 | 5,863 | 652 | ledger_align |
| 1633 | 1,861 | 342 | 31 | ledger_align |
| 1233 | 0 | 1,457 | 0 | ledger_align |
| 1467 | 0 | 0 | 62 | ledger_align |
| 1471 | 0 | 0 | 0 | ledger_align (minor) |
| 1547 | 0 | 0 | 0.01 | gap post TDS |

Evidence: `DBL_0193_live_sync_results.json`

---

## H. Actual historical financial postings

All changes via existing `sync_bodyshop_insurance_recon_for_card(..., false, false)` (ledger align + governed gap post). **No** `validated_gap_apply` batch run. **No** Dot / ingest changes.

---

## I. Remaining blocked cards, amounts, reasons

| Reason | Cards | Count | Notes |
|--------|-------|------:|-------|
| `structural_component_excess` | See CSV | 38 | Posted insurance components already above scoped advice — gap-fill blocked (DBL-0191) |
| `multiple_match_keys` | 1441, 1465, 1486, 1539, 1562 | 5 | Genuine multi-claim on one JC |
| `low_match_confidence` | 1334, 1417, 1526, 1529, 1617, 1673 | 6 | No validated payment advice |
| `mail_claim_mismatch` | 637, 667, 695, 872 | 4 | Ledger/advice vs JC claim safeguard |
| `duplicate_financial_evidence` | 656 | 1 | Repeated advice identity |

Blocked amounts are **not** aggregated as “missing money” — many structural-excess cases are over-posted vs mail scope, not under-applied.

---

## J. Duplicate prevention and idempotency

- Second live `sync_bodyshop_insurance_recon_for_card(790, false, false)` → `outcome: processed`, **empty `lines_posted`**, gaps 0.
- Auto-import tokens unchanged (`_bodyshop_recon_auto_import_token`).
- No duplicate lines on re-sync of the 9-card apply set.

---

## K. Future automatic matching and financial reconsideration

- **`_insurance_recon_post_ingest_card_sync`:** calls live sync when `bodyshop.insurance_recon_skip_auto_sync` ≠ `1` (DBL-0182).
- **DBL-0192 backfill** intentionally set `skip_auto_sync=1` — suppressed auto financial apply during identity-only recovery; **not** a production lifecycle defect.
- **Normal ingest / refresh:** matcher refresh → post-ingest sync → confidence from DBL-0193 compute → financial sync at ≥90 when safeguards pass.

---

## L. Changed files, commands, validation

| Artifact | Path |
|----------|------|
| Migration | `supabase/migrations/20261211170000_bodyshop_insurance_recon_confidence_financial_DBL_0193.sql` |
| Dry sync results | `DBL_0193_dry_sync_results.json` |
| Live sync results | `DBL_0193_live_sync_results.json` |
| Financial cohort | `DBL_0193_financial_cohort.csv` |

**Commands (production):**

```bash
node scripts/apply-sql-files.mjs supabase/migrations/20261211170000_bodyshop_insurance_recon_confidence_financial_DBL_0193.sql
# Refresh cohort match keys (skip_auto_sync=1) — 82 keys / 71 cards
# Dry then live sync per scripts in agent transcript / JSON drivers above
```

---

## M. Deployment status

| Step | Status |
|------|--------|
| DBL-0193 SQL on production | **Applied** (`apply-sql-files.mjs`, 2026-12-11) |
| Cohort matcher refresh | **Done** (82 keys) |
| Live financial apply (9 cards) | **Done** |
| Git commit / PR | **Not requested** — repo contains migration + evidence |

---

## N. Restrictions confirmation

| Restriction | Status |
|-------------|--------|
| Dot / Gmail ingest | Unchanged |
| Original event payloads / `excluded_from_post` | Unchanged |
| Approved outstanding calculations | Unchanged |
| Global confidence threshold &lt; 90 | Not lowered |
| Full NO_CARD backfill repeat | Not run |

---

## Stop condition

Every newly linked card in the 71-card cohort has an evidence-supported **financial eligibility class** (eligible, structural excess, multi-claim, mail mismatch, low confidence, duplicate advice). **All dry-validated under-gaps** on promoted-confidence cards were applied via governed sync. Genuine ambiguity (multi-claim, no validated advice, mail mismatch) remains **blocked by design**.