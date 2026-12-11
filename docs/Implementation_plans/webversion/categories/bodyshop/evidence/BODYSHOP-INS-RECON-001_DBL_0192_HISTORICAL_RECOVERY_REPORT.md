# DBL-0192 — Historical card linking & financial recovery (2026-12-11)

## A. Population processed

| Pass | Keys processed | Duration |
|------|----------------:|----------|
| Targeted refresh (earlier) | 14 | ~27s |
| **Wider backfill** (`run-dbl-0192-card-link-backfill.mjs`) | **828** | **1,164,662 ms (~19.4 min)** |
| Failures | **0** | — |

Checkpoint: `DBL_0192_backfill_checkpoint.json` (resumable via `--resume`).

## B. New links by method (actual outcomes)

| Source | New `repair_card_id` links |
|--------|---------------------------:|
| Targeted cohort | **12** |
| Wider backfill | **65** |
| **Net new links (752 − 687 baseline)** | **65** (backfill; targeted 12 already reflected before queue) |

**Backfill insurer mix (samples):** Tata AIG (bulk unique-claim), Go Digit, HDFC ERGO, United India weak-fallback, New India, Oriental, SBI General, National Insurance.

**Matcher methods (DBL-0192):** unique claim despite mail VRN typo; insurer identity compatible (C/O); VRN+date unique @45d; mailbox invoice + VRN where applicable. Ambiguous VRN/date **not** forced.

## C. Unresolved / failed

| Class | Count |
|-------|------:|
| Still `NO_CARD` operational | **765** |
| Refresh failures | **0** |
| Insurer conflict (e.g. `Tata AIG\|TP20031970` vs UI card) | retained NO_CARD |
| Ambiguous multi-card VRN window | retained NO_CARD |

## D. Before / after NO_CARD

| Metric | Before DBL-0192 work | After wider backfill |
|--------|-------------------:|---------------------:|
| Operational `NO_CARD` | ~829 | **765** |
| **Validated advice, no card** | **606** | **539** |
| Linked `claim_status` rows | 687 | **752** |

**Validated NO_CARD reduction:** **67** (606→539).

### Why 12 targeted identity links vs ~10 validated drop (earlier question)

Of the **12** targeted links, **only 9** have `has_validated_payment_advice` today; **3** do not (Liberty ×2 `match_key`s, `Magma General Insurance|C1274101128395`). Validated-NO_CARD counts **distinct validated keys**, not identity links — duplicate Liberty keys and non-validated operational rows explain the gap vs **12** physical links.

## E–I. Financial application (71 unique cards dry-synced)

**Identity refresh used `skip_auto_sync=1`** — linking does **not** auto-post.

**Per-card `sync_bodyshop_insurance_recon_for_card(id, true, false)` (dry):**

| Outcome | Cards |
|---------|------:|
| **eligible** (gaps **0** — already aligned) | **4** |
| **skipped** — `low_match_confidence` (confidence **70**) | **60** |
| **flagged** — `multiple_match_keys` | **7** |

**Governed dry `validated_gap_apply`:** `scoped_gap_inr_sum` **0.00** (page 1).

| Component | Auto-posted this pass | Governed gap_apply live | Remaining eligible gap (dry) |
|-----------|----------------------|-------------------------|-------------------------------|
| DO | Not bulk-captured (sync skipped) | **Not run** (policy) | Per-card DO via sync when unblocked |
| MAIN/GST/TDS | **No new live posts** — most cards blocked at confidence 70 | **0** dry | See skipped/flagged |

**Eligible already correct (examples):** cards **484, 718, 955, 1143** — dry `gaps.main/gst/tds = 0` with posted ≈ targets.

## J. Blocked cases (genuine safeguards)

1. **`match_confidence` 70** — sync skips auto ledger apply (United India 1489/1667/1131/821/1015, many Tata backfill links).
2. **`multiple_match_keys` on one card** — cards 698, 1324, etc. flagged.
3. **Insurer namespace conflict** — unchanged NO_CARD.
4. **No live gap_apply** without scoped dry gap > 0.

**Lifecycle:** `refresh_insurance_recon_match` → `_insurance_recon_post_ingest_card_sync` runs when `skip_auto_sync` off; new ingests use **DBL-0192** resolver (45d window via **0192b**).

## K. Idempotency

- Backfill checkpoint prevents re-processing completed keys (`--resume`).
- Dry sync on **71** cards: repeated calls same outcome class (sample card **484** eligible/gap 0).
- Dry **gap_apply** **0** — no duplicate scoped post path opened.

## L. Execution metadata

| Field | Value |
|-------|-------|
| Script | `scripts/run-dbl-0192-card-link-backfill.mjs` |
| Per-key timeout | 90s |
| Aggregate resolver COUNT | **Not run** (prod timeout) |
| Evidence | `DBL_0192_backfill_run_report.json`, `DBL_0192_backfill_run.log`, `DBL_0192_dry_sync_results.json` |

## M. Authorities reused / changes

- **Reused:** `refresh_insurance_recon_match`, DBL-0192 resolver, `sync_bodyshop_insurance_recon_for_card`, `sync_bodyshop_insurance_recon_validated_gap_apply`.
- **Extended:** backfill script only (validated-first order, checkpoint, reporting) — **no** parallel matcher.

## N. Production verification

- Backfill **completed** 2026-12-11.
- **No** Dot/ingest/payload changes.
- **No** live financial gap_apply in this pass.
- **Next ops step (if desired):** raise `match_confidence` only where identity evidence supports, or manual governed sync for flagged/low-confidence cards — **not** done here to avoid weakening safeguards.

---

**Stop condition:** Applicable NO_CARD queue processed; **65** additional evidence-supported links; financial state verified (mostly **blocked at confidence 70**, dry gap **0**); **539** validated NO_CARD remain.