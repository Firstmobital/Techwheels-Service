# BODYSHOP-INS-RECON-001 — DBL-0186 partial-advisory authority alignment

**Date:** 2026-12-10 (IST)  
**Authority chain:** DBL-0183 cumulative partial tranche → DBL-0186 engine interpretation (no Dot / payload / exclusion-flag changes).

## Problem

Excluded `payment_advisory` rows (GST or component ambiguity) still carried validated MAIN/TDS/UTR on the same event. DBL-0183 `sum_insurance_recon_partial_advisory_component` already fed `effective_*`, but integrity (`gst_double_count_risk`), UTR resolution (`REF_MISSING`), Recovery AR aggregation, and gap UI treated excluded rows as zero advised net.

## Delivered

| Surface | Change |
|---------|--------|
| SQL | `insurance_recon_event_partial_validated_financial`, `insurance_recon_advised_net_inr_for_integrity`, `insurance_recon_integrity_advice_flags`, `insurance_recon_resolve_advice_utr`, `_insurance_recon_effective_mail_do` (prefer non-excluded DO, fallback excluded liability), migration backfill refresh |
| TS | `insuranceReconPartialAdvisoryAuthority`, `insuranceReconMailboxFinancialRowActive`; Recovery / Issues / Gap panel / posting prefill |

**Immutable:** Dot contracts, ingested payloads, `excluded_from_post` on events, AR / `insurance_due` / settlement recalc formulas.

## Production populations (post-apply, 2026-12-10)

| Metric | Pre-audit (thread) | Post-0186 |
|--------|-------------------|-----------|
| Keys `effective_main>0`, no postable PA | ~120 | **120** |
| `partial_advisory_authority` stamped | 0 | **119** |
| Excluded Insurer advice + UTR + OTHER | 35 | **35** (overlap: **1** with partial stamp) |
| `gst_double_count_risk` with mismatch ≤ −₹1k | ~236 | **267** (500 without partial stamp — genuine / mixed-tranche) |
| `REF_MISSING` | ~95 | **73** (−22 from partial UTR resolution) |
| Batch partial-validated violations | — | **0** |
| Mixed postable + excluded PA keys | — | **273** (228 retain `gst_risk` — independent postable net compare) |

**Unstamped key in 120 population:** `ICICI Lombard|MOT18359544` — **no** `payment_advisory` events; `effective_main` from non-partial engine path → correctly **no** `partial_advisory_authority`.

## Financial safety checks

- **Partial validation:** batch/bank **0** violations; supersede via `insurance_recon_excluded_payment_superseded_by_postable` unchanged in 0183.
- **Integrity:** compare uses postable `net_inr` sum **or** partial MAIN (+ effective GST) when postable net = 0 — **not** `effective_main` alone (**0** partial-stamped keys have postable net > 0).
- **Excluded DO:** mail DO fallback only when `insurance_do` row on same `match_key` with liability amount — **19** keys use excluded-only DO; claim identity via `match_key` + matcher refresh.
- **UTR vs ledger ref:** `suggested_reference` from resolver; empty settlement `reference` on ledger lines remains a **posting** field, not cleared by 0186.
- **Idempotency:** double `refresh_insurance_recon_match('Tata AIG|TP20044608')` stable.

## Reference: Tata AIG\|TP20044608 (card **1714**)

| Field | Value |
|-------|-------|
| DO | ₹15,750.98 |
| MAIN / TDS posted | ₹15,487.05 / ₹263.93 |
| UTR | DEUTH00633903112X |
| GST posted | none |
| Event **3232** | `excluded_from_post=true`, payload unchanged |
| Flags | `partial_advisory_authority`, `gst_component_unresolved`; no `gst_double_count_risk` |
| `action_code` | OK |
| Customer diff | ₹1,000.02 (`bodyshop_settlements`) |
| Insurance due | ₹0 |

## Validation

- `supabase/sql_checks/20261210180500_DBL_0186_partial_authority_checks.sql` — pass
- `supabase/sql_checks/20261210180600_DBL_0186_population_and_safety_audit.sql` — executed
- `scripts/insurance-recon-partial-authority.harness.ts` — pass
- `npm run build`, `bodyshop-ar-position.harness` — pass

## Insurer-wise `partial_advisory_authority` (top)

Tata AIG 37, IFFCO Tokio 20, Royal Sundaram 14, Oriental 12, United India 10, Universal Sompo 11, SBI General 6, HDFC ERGO 5, Bajaj 2, New India 1, Zuno 1.

No insurer-specific rules added; existing P2/P5 and partial-component functions only.