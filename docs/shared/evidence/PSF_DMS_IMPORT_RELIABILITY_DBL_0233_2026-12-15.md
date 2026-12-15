# PSF Revenue Report (DMS) import reliability — DBL-0233

Date: 2026-12-15  
Status: VERIFIED (DB + parser); app deploy pending push for Import UI

## Confirmed root cause

1. **Parse (13 Dec):** `parseNumericValue` did not accept accounting parentheses `(Rs.x)` on cancelled invoice lines. No mapper change since Jul 2026; DMS export format surfaced the gap.
2. **Timeout (15 Dec):** `run_psf_revenue_dms_import_batch` upsert fired synchronous `trg_sync_bodyshop_invoice_account_*` → `reconcile_bodyshop_invoice_from_dms` and per-row `trg_psf_revenue_dms_assign_mechanical_vouchers` inside each 75-row chunk. Bodyshop reconcile wiring landed **7 Dec 2026** (`20261207143000_bodyshop_dms_invoice_reconcile.sql`).

## Fix summary

| Layer | Change |
|-------|--------|
| Frontend | `parsePsfRevenueDmsNumericValue` — Rs., commas, `(Rs.)` negatives |
| Frontend | Wrong-card header detection; card copy; “No upload this session” |
| Frontend | Post-import `psf_revenue_dms_drain_downstream_queue` loop |
| Database | Queue table + enqueue/drain; import RPC disables only heavy triggers for upsert duration; cron */2 |

## Production timing (after DBL-0233c)

| Scenario | Before | After |
|----------|--------|-------|
| 1-row idempotent upsert | RPC error (broken CTE / enqueue) | **181 ms** |
| 75-row idempotent batch | statement timeout (~8–120s) | **287 ms** |

## Partial import (15 Dec failure)

`prod_state` query 2026-12-15: `rows_dec14=27`, `rows_dec13=18` (pre-existing data; failed 593-row upload did not leave a large partial batch). Retry of the same file is safe (upsert on `uq_psf_revenue_dms_location_portal_job_card_invoice_date`).

## Commands

- `npm run test:psf-revenue-dms-import`
- `node scripts/apply-sql-files.mjs supabase/migrations/20261225143000_psf_revenue_dms_import_reliability_DBL_0233.sql` (+ 0233b, 0233c)
- `node scripts/psf-dms-import-batch-timing.mjs`
- `npm run build`

## Migrations applied (prod `jmdndcphkmaljhwgzqxq`)

- `20261225143000_psf_revenue_dms_import_reliability_DBL_0233.sql`
- `20261225143500_psf_revenue_dms_import_batch_fix_DBL_0233b.sql`
- `20261225144000_psf_revenue_dms_enqueue_cast_fix_DBL_0233c.sql`