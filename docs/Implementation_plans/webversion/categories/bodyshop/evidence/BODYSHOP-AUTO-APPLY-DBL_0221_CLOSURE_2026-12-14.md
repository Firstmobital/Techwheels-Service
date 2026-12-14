# DBL-0221 / 0221b / 0221c — production closure

**Date:** 2026-12-14 IST  
**DB revision:** `20261214-dbl-0221`  
**Migrations applied:** `20261214170000`, `20261214170500`, `20261214171000`

## Delivered

| Area | Status |
|------|--------|
| Cumulative Applied Auto KPIs (DO / Advice / Invoice) | **Unchanged** semantics — `buildAppliedAutoDashboard` |
| Operations panel (5h / 24h / 48h) | **9 metrics + financial update row**, DO & Advice counts/₹, clickable drill via `details[]` |
| `first_applied_at` / `last_activity_at` / `previous_amount_inr` | Live + backfill |
| `first_applied_provenance` | `verified_live` \| `verified_ledger` \| `verified_settlement` \| `unverified_estimated` |
| DO-only sync (confidence ≥70, mail DO, safeguards) | **0221b** restores full **DBL-0219** guards |
| `insurance_recon_auto_apply_do_capture_missing_batch` | On 3-min drain (with POST_MISSING) |
| `list_bodyshop_applied_auto_operations(p_hours)` | Admin RPC, nine-bucket lanes |

## Production verification (post-0221c)

| Check | Result |
|-------|--------|
| Cumulative KPI (table) | DO **108**, Advice **408**, Invoice **17** |
| `first_applied_provenance` | Ledger **408**, settlement **104**, unverified **21** (excluded from “newly applied” in ops) |
| 48h ledger MAIN posted | **₹573,775.74** |
| `DO_CAPTURE_MISSING` + card | **0** |
| POST_MISSING eligible | **7** (safeguard-flagged on sync, not forced) |
| Deferred queue pending | **0** |
| Frontend `npm run build` | **Pass** (`dist/` ready) |

## Unattended processing

- **DO-only:** batch + sync path; card **1260** processed; **954** DO captured then **flagged** `mail_claim_mismatch` (0219 safeguard).
- **Advice-only:** POST_MISSING batch attempts; remaining eligible **flagged** (mismatch / duplicate / multi-key / cash_or_foc).
- **DO revisions:** `upsert` + `previous_amount_inr`; settlement `insurance-recon-auto@system` updates counted under **financial_update**.
- **3-min cron:** unchanged; drain `outcome: empty` runs both batches.

## Dashboard accuracy notes

- **Cumulative** chips = cards in Recovery Preview invoice period with a log row (not windowed).
- **Operations** “newly applied” = `first_applied_at` in window ∧ provenance ≠ `unverified_estimated`.
- **Historical first KPI times** corrected downward only where **ledger/settlement** proves earlier activity; otherwise marked **unverified_estimated** (not shown as new in-window).
- RPC + UI deployed in **DB**; **host the new `dist/`** build on your static host to see Operations in production UI.

## Genuine remaining exceptions (fleet)

| Class | ~Count |
|-------|--------|
| NO_CARD | 741 |
| POST_MISSING eligible (safeguard-blocked) | 7 |
| DUPLICATE_FINANCIAL | 11 |
| Low confidence + financial signal | 39 |

## Frontend deploy

Run your standard release after pulling this commit: `npm run build` → publish `dist/` to the Techwheels admin host. Backend RPC/schema already live on `jmdndcphkmaljhwgzqxq`.