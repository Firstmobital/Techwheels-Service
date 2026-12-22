# BODYSHOP Applied Auto provenance — DBL-0251 production closure

**Date:** 2026-12-22  
**Status:** **VERIFIED** (database applied earlier; web deployed; read-only production validation complete)

## Deployment

| Layer | Evidence |
| --- | --- |
| Database | `20261222143000_bodyshop_applied_auto_provenance_DBL_0251.sql` applied 2026-12-22 via `apply-sql-files.mjs` |
| Web | Vercel Production includes commit `c8a1de54` (deployment head `7c6e1a91`). Lazy chunk `BodyshopRecoveryPreviewPage-qR4hrVsY.js` contains `Advice total (auto)` and the multi-advisory apply disclaimer. |
| Harness | `scripts/bodyshop-applied-auto-provenance.harness.ts` — match_key-only linkage, no amount fallback |

## Requirement checklist

| Requirement | Result |
| --- | --- |
| Claim-level evidence linkage (`match_key` in auto-apply evidence; gap join) | Pass |
| Advice mail from **operational** `payment_advisory`, not excluded `mailbox_evidence` alone | Pass (UI + SQL) |
| Historical `source_email_received_at` hydration (thread + `match_key` twin) | Pass — **618** operational rows hydrated |
| Ingest trigger for new operational rows | Implemented (migration) |
| Claim No., DO Apply, Advice Apply, advice total label, expandable history | Pass in production bundle |
| Unique KPI preservation | Pass — event-table distinct card counts unchanged in spirit (+1 advice card vs audit day) |
| Build / validation script | Pass — `node scripts/bodyshop-applied-auto-provenance-validation.mjs` |

## A. Is 25 July 2026 correct for card 594?

**Operational display (after DBL-0251):** `2026-07-25T23:19:59+05:30` on PA event **1516**, copied from mailbox twin **10600** with audit row `mailbox_evidence_twin`.

**Independent Gmail anchors on twin payload (event 10600):**

- Gmail thread / message id: `19f9a65f3fd2e5f1` (see `gmail_references` in payload)
- `gmail_internal_date_ms` → same instant as stored `source_email_received_at` (UTC `17:49:59` = IST **23:19:59**)
- Insurer email body parse: `printed_payment_datetime` = **25-07-2026 23:19**

**Conclusion:** The date is not “invented” at hydration time; it is the ingest-captured Gmail/internal timestamp already on the excluded mailbox row for the **same message thread** as the operational advisory. A fresh Gmail API pull was not re-run for this closure packet.

## B. Multiple advisories / identical amounts

| Control | Mechanism |
| --- | --- |
| Row ↔ claim linkage | `evidence.match_key` only for advice (no amount-based key guess) |
| Expandable history — **apply** time | `linkApplyToEvent`: one ledger batch per claim token + **net_inr** fingerprint; if 0 or >1 batch matches → apply shown as unverified |
| Identical net_inr on same claim | Production: **2** advice-auto cards on **1** match_key with duplicate net_inr groups; UI note warns on multi-advisory cards |

Engine **application** timestamps on the main grid remain `bodyshop_auto_apply_event.applied_at` (22 Dec 2026 for card 594).

## Population — audit baseline vs after (production)

| Metric | Audit (2026-12-22 pre-closure) | After DBL-0251 |
| --- | ---: | ---: |
| Advice auto-applied cards | 445 | 446 |
| Evidence without `match_key` | 7 | 7 |
| Claims with multiple operational payment advisories | 330 | 330 |
| Advice cards with multiple operational PAs | — | 128 |
| Advice mail **Unverified** (strict: linked operational PA missing `source_email_received_at`) | ~322 (audit narrative) | **163** |
| Advice cards whose linked operational PA was hydrated from mailbox twin | — | **164** |
| Operational PA/DO rows hydrated (global) | — | **618** |
| Advice cards on identical net_inr PA groups (ambiguous apply UI risk) | — | **2** |

Full machine-readable output: `BODYSHOP-APPLIED-AUTO-PROVENANCE-VALIDATION_2026-12-22.json`.

## Remaining Unverified (expected)

- **163** advice-auto cards: operational advisory on `match_key` still has no received timestamp (no qualifying twin or no `match_key`).
- **7** cards: auto-apply evidence still lacks `match_key` → claim/mail linkage stays Unverified by design.

Ledger balances, settlement snapshots, and outstanding math were not altered by hydration (migration enforces unchanged `insurance_recon_financial_fingerprint`; financial columns only on email metadata).

## Sign-off

DBL-0251 is **closed for production** with the above residual Unverified population documented. Further reduction requires additional ingest/Gmail correction on the remaining operational rows, not UI-only changes.