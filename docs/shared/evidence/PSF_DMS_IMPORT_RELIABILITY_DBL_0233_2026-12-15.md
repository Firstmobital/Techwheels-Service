# PSF Revenue Report (DMS) import reliability — DBL-0233

Date: 2026-12-15  
Status: **PRODUCTION VERIFIED** (DB + RPC replay); **frontend follow-up** — push `0233d` + ImportPage drain params (`15` / `45000`)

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
- `20261225145000_psf_revenue_dms_drain_gateway_safe_DBL_0233d.sql` (live; drain RPC returns `revision: dbl-0233d`)

## Production verification closure (2026-12-15)

| Check | Evidence |
|-------|----------|
| Deployed web build | `https://techwheels-service.vercel.app` → `ImportPage-CbRGkIt0.js` (git `6a052ef7`): `psf_revenue_dms_drain_downstream_queue`, wrong-card copy, `No upload this session` |
| Original 106-row CSV (13 Dec) | `dbl-0233-prod-verify.ts`: import 320 ms, reimport 229 ms, concurrent OK, drain pending **0** |
| Original 593-row CSV (15 Dec) | Same script: import 970 ms, 587 canonical, reimport 879 ms, concurrent OK, drain pending **0** |
| JSON artifact | `docs/shared/evidence/PSF_DMS_IMPORT_RELIABILITY_DBL_0233_PROD_VERIFY.json` |
| Duplicate DMS rows | `duplicate_canonical_keys` **0** |
| Downstream queue | `pending` **0**, `completed` **754**, queue errors **0** |
| Financial duplicates | `duplicate_mechanical_voucher_nos` **0**, `duplicate_bodyshop_settlement_voucher_nos` **0** |
| Migration filename order | On disk: `…25120000` (DBL-0232) → `25143000–25145000` (DBL-0233a–d); lexicographic order correct. `schema_migrations` has no `20261225*` rows (applied via Management API — CLI fresh-apply risk documented below). |

### Defect resolved during verification

Large-file **drain** via PostgREST could hit `statement timeout` when many JCs were queued (~575 pending). **0233d** caps each drain RPC (default **15** JCs / **45s** budget, per-JC timeout **50s**). Service-role replay with **15 / 45000** passes end-to-end.

**Remaining gap:** production Vercel bundle still calls drain with **`p_limit: 25`, `p_max_ms: 90000`** (committed in `6a052ef7`). Local `ImportPage.tsx` already uses **15 / 45000** (unpushed). Until redeploy, a browser upload of the 593-row file may need **pg_cron** (*/2) or operator SQL drain to finish the queue; import itself succeeds.

### Manual sign-off still recommended

Authenticated upload on `/import` → **PSF Revenue Report (DMS)** for both original CSVs (UI validation, wrong-card messaging, progress toasts). Service-role replay does not replace clerk UX sign-off.