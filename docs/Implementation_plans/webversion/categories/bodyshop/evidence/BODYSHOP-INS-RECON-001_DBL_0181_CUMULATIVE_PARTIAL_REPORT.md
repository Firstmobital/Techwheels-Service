# DBL-0181 — Cumulative partial payment reconciliation

## Requirement

Component-scoped cumulative reconciliation: deferred GST or legacy `excluded_from_post` on one tranche must not block independently validated MAIN/TDS. Engine interprets raw insurer facts (e.g. ICICI “Base Amount Paid” + deferred GST corroborated against mail DO); Dot `extracted_payment` payloads unchanged.

## Implementation

- `insurance_recon_derive_mailbox_extract_semantics` — maps `base_amount_paid_labeled_raw` + `deferred_gst_*` → `main_inr` only when `base + deferred ≈ mail_do_inr` (±₹1).
- `sum_insurance_recon_partial_advisory_component` — sums **excluded** `payment_advisory` per component (MAIN/TDS; GST withheld when deferred).
- `sum_insurance_recon_effective_component` — core postable + partial excluded + engine extract (deduped).
- `sum_insurance_recon_engine_extracted_component` — 0179d TDS corroboration retained; dedup vs excluded partial MAIN/TDS.
- `refresh_insurance_recon_cumulative_partial_backfill` — matcher refresh for deferred/partial cohort; ledger auto-sync skipped; optional dry-run sync per card.

## Golden regression

| Match key | Card | MAIN | TDS | GST (paid) |
|-----------|------|------|-----|------------|
| `ICICI Lombard\|MOT18422616` | 1627 | 10213.54 | 205 | 0 (deferred ₹1838.46) |

## Production results (2026-12-10)

Applied via `node scripts/apply-sql-files.mjs supabase/migrations/20261210113000_bodyshop_insurance_recon_cumulative_partial_DBL_0181.sql`.

**Backfill** (`refresh_insurance_recon_cumulative_partial_backfill(true)`):

| Metric | Value |
|--------|------:|
| Matcher keys refreshed | 440 |
| Dry-run sync outcome `eligible` | 156 |
| Ledger auto-sync during refresh | skipped (`bodyshop.insurance_recon_skip_auto_sync`) |

**Golden card 1627** (`ICICI Lombard|MOT18422616`):

- Effective MAIN **10213.54**, TDS **205**, GST paid **0** (deferred ₹1838.46 not auto-paid).
- `bodyshop_recon_has_validated_payment_advice` **true**.
- Dry-run `sync_bodyshop_insurance_recon_for_card(1627, true)`: **eligible**, scoped gaps **0** (posted MAIN/TDS already match targets; DO ₹12052 from mail).

**Deferred / partial cohort** (production snapshot):

| Metric | Value |
|--------|------:|
| Keys with deferred / excluded-partial signal | 485 |
| Linked cards with any validated component | 221 |
| Keys with partial excluded advisory contributing MAIN | 325 |

**Regression SQL**: `20261210113000_insurance_recon_cumulative_partial_DBL_0181_checks.sql` passed on prod.

**Live ledger auto-apply** was not run in this migration; use existing governed `sync_bodyshop_insurance_recon_backfill(false)` after reviewing dry-run for the 156 eligible cards.

---

## DBL-0182 addendum — gross base vs DO (card 1627)

**Why MAIN + TDS + deferred GST looked ₹205 above DO**

| Concept | ₹ | Role |
|--------|---|------|
| Mail DO | 12,052 | Liability = gross body tranche + deferred GST |
| Stated gross base (insurer label) | 10,213.54 | Body tranche **including** TDS withheld |
| TDS | 205 | Withholding on that tranche (separate ledger component) |
| Deferred GST | 1,838.46 | Unpaid GST liability (not in effective GST) |

Summing **10,213.54 + 205 + 1,838.46** double-counts TDS: the stated base already embeds the withholding. Ledger convention (`recalc_bodyshop_settlement`) treats **released = MAIN + GST + TDS** against DO, so MAIN must be **net bank credit** (10,008.54) with TDS 205 separate (gross tranche 10,213.54).

**Incorrect posting (2026-12-10):** After DBL-0181, auto-sync posted MAIN 10,213.54 + TDS 205 → `insurance_due` 1,633.46 (₹205 short). Root causes: gross-base semantics + `_insurance_recon_post_ingest_card_sync` firing during `sync(..., dry_run, refresh_first=true)` matcher refresh. DBL-0182 corrects MAIN to **10,008.54**; `insurance_due` **1,838.46**; safe live backfill **`sync_bodyshop_insurance_recon_partial_safe_live_backfill`**.

**Audit:** `overstated_exact_tds_match` (stated-base/TDS pattern) **11** keys post-0182; broader `eff_main+gst+tds > mail_do` (e.g. Royal Sundaram 2× DO) **166** keys — separate cumulative-tranche review, not blind ledger apply.