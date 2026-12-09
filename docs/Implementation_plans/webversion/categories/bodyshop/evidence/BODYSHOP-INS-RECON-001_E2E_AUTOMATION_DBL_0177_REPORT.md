# BODYSHOP-INS-RECON-001 — End-to-End Automation (DBL-0177)

**Date:** 2026-12-09  
**Production:** Supabase `jmdndcphkmaljhwgzqxq`  
**Migration:** `20261209160000_bodyshop_insurance_automation_DBL_0177.sql`  
**Ledger:** DBL-0177

## Objective

Close deterministic automation gaps from read-only audits without redesigning the reconciliation engine: preserve insurer-specific rules, claim identity, matching safeguards, and Auto Apply behaviour.

## Implemented (repository + production)

| Area | Change | Evidence |
|------|--------|----------|
| Insurer alias duplication | Aliases for Digit / Zurich Kotak; historical rekey via `insurance_recon_recanonicalize_match_keys` | 103 events rekeyed, 54 match_keys refreshed; cards **643 / 692 / 1142** each have **one** key; **multi-match cards 3 → 0** |
| Canonical ingest | `match_key_canonical_ingest` = **true** | New ingests use `insurance_recon_build_match_key` |
| New India / REF_MISSING | `insurance_recon_resolve_advice_utr`, payload/notes backfill, duplicate-ingest `payment_reference_enrich` | **57** remain — no UTR in stored mail payload/notes (Dot §5.4 replay required) |
| ICICI GST / ledger gaps | Live `sync_bodyshop_insurance_recon_backfill(false)` (DBL-0174 align + gap-fill) | ICICI validated GST mismatch **73 → 2**; **530** cards processed, **9** flagged (structural excess / conflicts) |
| Matcher refresh | `refresh_insurance_recon_match` uses resolver for `suggested_reference` | OK linked validated **367 → 371** |
| NO_CARD | Rekey + refresh only (no forced card link) | **835 → 834** (one additional link) |
| Dot contract | `BODYSHOP-INS-RECON-001_DOT_INTEGRATION.md` §5.4 | UTR replay rules documented |

## Before → after (linked + validated payment advice)

| `action_code` | Before | After |
|---------------|--------|-------|
| OK | 367 | **371** |
| REF_MISSING | 57 | 57 |
| AMOUNT_MISMATCH | 6 | **2** |
| DUPLICATE_FINANCIAL_EVIDENCE | 4 | 4 |
| BATCH_LEAK | 1 | 1 |

## Sync backfill (live)

| Metric | Value |
|--------|------:|
| Cards scanned | 546 |
| Processed | 530 |
| Flagged | 9 |
| Skipped | 7 |
| Dry-run GST gap (INR) | 172,888.90 |
| Live posted gaps (summary) | GST/Main/TDS gap totals ~0 post-run |

## Remaining genuine blockers (not auto-forced)

1. **NO_CARD (834 managed)** — No deterministic invoice/claim/VRN link to a repair card; requires DMS/JC evidence or confident claim backfill (DBL-0163 rules), not registration-only guessing.
2. **REF_MISSING (57)** — MAIN posted but mailbox rows lack UTR/reference in column, payload, and parseable notes. **Dot:** duplicate ingest with Gmail body fields per §5.4.
3. **Excluded-only advisories** (Tata/Oriental/HDFC cohorts in audit) — Only `excluded_from_post` mail rows; needs Dot re-ingest as postable advisories where source mail supports it, or valid exclusion retained.
4. **GST_DOUBLE_COUNT_RISK (254 open managed)** — P2 classification / ledger history; auto-resolve only when matcher clears code (DBL-0171); not bulk-wiped.
5. **ICICI GST (2 residual)** — Structural excess or align_incomplete; flagged by sync, not blind gap-fill.
6. **DUPLICATE_FINANCIAL_EVIDENCE / BATCH_LEAK / AMOUNT_MISMATCH** — Small sets; require mail or ledger evidence review.
7. **DMS invoice auto-recon** — `reconcile_bodyshop_invoice_from_dms_for_card` already on lifecycle (DBL-0171); cards without DMS invoice rows remain blocked until DMS ingest.

## Dot-only actions

- Bulk **UTR/reference** duplicate ingest for 57 REF_MISSING keys (same `source_event_id`, omit financial keys).
- Bulk **Gmail received** replay (DBL-0175/0176) where still `unknown`.
- Re-ingest **excluded-only** payment advisories as postable rows when mailbox is a real insurer advice (not batch control).
- **NO_CARD** population: ensure payload includes `invoice_number`, `claim_norm`, `vehicle` aligned to the correct JC/claim.

## Verification commands

```bash
node scripts/apply-sql-files.mjs supabase/migrations/20261209160000_bodyshop_insurance_automation_DBL_0177.sql  # already applied 2026-12-09
npx tsx scripts/insurance-recon-payment-reference.harness.ts
node scripts/bodyshop-insurance-recon-automation-prod-verify.mjs
# psql / Management API: supabase/sql_checks/20261209160000_bodyshop_insurance_automation_DBL_0177_checks.sql
```

## Safety

- No fabricated UTR or timestamps.
- No bypass of `duplicate_financial_evidence`, `multiple_match_keys`, or `ledger_over_posted` guards.
- Financial postings only via existing `sync_bodyshop_insurance_recon_for_card` / align (DBL-0174).