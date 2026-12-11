# BODYSHOP-INS-RECON-001 — DBL-0194 Validated net payment recognition

**Revision:** `20261211-dbl-0194`  
**Migration:** `supabase/migrations/20261211180000_bodyshop_insurance_recon_validated_net_payment_DBL_0194.sql`

## A. Existing behaviour and deficiencies

- **Before:** `insurance_recon_derive_mailbox_extract_semantics` understood top-level `main_inr`, Bajaj `rows[]`, bank `source_report_rows`, and ICICI base+deferred corroboration. It did **not** read nested `extracted_payment.source_facts` (Dot enrich for insurer NEFT instructions).
- **Effect:** Independently validated claim-specific net amounts (e.g. New India NEFT `total_as_printed` with claim-bound `source_rows`) contributed **0** to `sum_insurance_recon_engine_extracted_component(…,'MAIN')` even when `match_key` and DO were correct.
- **Progressive adjustment:** Partial advisory (DBL-0181/0186), cumulative tranche (0183), gap_apply (0184/0185), and ledger align (0172/0191) already handle subsequent TDS/GST/incremental/revised advice once components exist in advisory or enriched extract semantics. No new parallel financial authority was added.

## B. Authorities reused / extended

| Authority | Role |
|-----------|------|
| `sum_insurance_recon_effective_component` | Unchanged composition: core + partial + **engine** |
| `insurance_recon_derive_mailbox_extract_semantics` | Extended (5th arg `p_claim_norm`); backward-compatible |
| `insurance_recon_derive_validated_net_from_source_facts` | **New** immutable validator |
| `sum_insurance_recon_engine_extracted_component` | Passes claim norm; dedup prefers validated-net rule |
| `insurance_recon_integrity_advice_flags` | `validated_net_payment_authority` when advised net = 0 and engine net matches effective MAIN |
| `bodyshop_recon_scoped_advice_target` / `sync_bodyshop_insurance_recon_validated_gap_apply` | Unchanged posting and historical apply |

**Not changed:** Dot, Gmail ingest, `excluded_from_post`, original event payloads, confidence floors (0193).

## C. New India reference case

| Field | Before | After (prod refresh) |
|-------|--------|----------------------|
| Claim | `33170131260390000111` | same |
| Mailbox evidence | 5096 (`total_as_printed` 21,328.99) | unchanged |
| Engine MAIN | 0 | **21,328.99** |
| Effective MAIN | empty | **21,328.99** |
| Effective GST / TDS | empty | empty (not established) |
| Mail DO | 21,697 | 21,697 |
| Liability gap (DO − net MAIN) | — | **368.01** (not inferred as TDS) |
| Scoped MAIN target | — | **21,328.99** |
| Integrity | — | `validated_net_payment_authority: true` |

**Ledger:** No insurance MAIN line on card 1617 yet — `sync_bodyshop_insurance_recon_for_card(1617)` returns **`mail_claim_mismatch`** because DMS `claim_intimation_no` is still `By Mail`. Set claim to `33170131260390000111` to unblock existing auto-sync/gap_apply (no engine change required).

## D. Historical affected claims (insurer)

Prod scan of active mailbox/exception events with `source_facts.document_kind` matching NEFT:

| Insurer | match_key | New engine MAIN |
|---------|-----------|-----------------|
| New India | `New India\|33170131260390000111` | 21,328.99 |

(No other production keys matched the validated-net `source_facts` pattern at apply time.)

## E–G. Amounts, adjustments, ledger

- **Newly recognised MAIN:** 21,328.99 (1 key).
- **GST/TDS:** not fabricated; remain unestablished until explicit evidence.
- **Subsequent TDS ₹368.01:** Would flow through existing partial advisory or new `payment_advisory` / enrich with explicit `tds_inr` — engine net MAIN unchanged; gap_apply posts incremental TDS only.
- **Subsequent GST in MAIN:** Existing ledger align / component gap-fill reclassifies without duplicate cash (0172/0191 safeguards).
- **Dry gap (full book):** `scoped_gap_inr_sum` **0.00** after refresh (global dry run post-0194).

## H. Duplicate prevention / idempotency

- Engine dedup: unchanged 0190b fingerprints + advisory amount match; duplicate NEFT same amount does not double-sum.
- Double `refresh_insurance_recon_match` on reference key: effective MAIN stable at **21,328.99**.
- Golden **Bajaj General\|OC271401180100004669:** MAIN 19,082 / TDS 391 unchanged.
- Golden **Tata AIG\|TP20044608:** MAIN 15,487.05 / partial authority unchanged.

## I. Future automatic processing

Lifecycle: NEFT `source_facts` → engine MAIN → scoped target → gap_apply/sync when card identity and confidence pass. Later detailed advice merges via existing effective-component and partial paths; integrity mode `validated_net_payment_compare` when no postable advisory net exists.

## J. Remaining exceptions

- Card **1617:** `mail_claim_mismatch` until claim field updated.
- **`gst_component_unresolved`** may apply when GST unknown — expected for net-only evidence.

## K. Changed files and validation

- Migration: `20261211180000_bodyshop_insurance_recon_validated_net_payment_DBL_0194.sql`
- Checks: `supabase/sql_checks/20261211180000_DBL_0194_validated_net_payment_checks.sql` (**DO** PASS)
- Prod apply: pooler psql 2026-12-11

## L. Deployment

**APPLIED** to production Supabase (`jmdndcphkmaljhwgzqxq`) via direct migration apply. Commit/push + `apply-sql-files.mjs` on `main` recommended for ledger parity.

## M. Dot / original evidence

No Dot payloads, Gmail extraction, or ingestion contracts modified. Event **5096** and enrich `source_facts` read as-is.