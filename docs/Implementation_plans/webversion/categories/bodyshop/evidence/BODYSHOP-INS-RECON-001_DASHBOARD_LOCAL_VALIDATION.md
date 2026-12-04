# BODYSHOP-INS-RECON-001 — Local dashboard validation

**Date:** 2026-12-04  
**Stack:** `supabase start` + `scripts/run-local-dashboard-recon.sh` (Vite `:5174` → local API `127.0.0.1:54321`).  
**Production:** Not used for this run.

## UI gate

Staff sign-in is required for `/bodyshop-recovery` (`RequireAccess` → `bodyshop_recovery` module). No automated staff credentials are stored in the repo.

![Local sign-in gate](./dashboard/01-local-signin-gate.png)

**Production UAT (2026-12-04, `admin@firstmobital.com`, https://techwheels-service.vercel.app):**

| Screenshot | Content |
|------------|---------|
| `01-production-signin-gate.png` | Staff sign-in |
| `02-mailbox-recon-workspace-prod.png` | Mailbox recon tile + workspace |
| `04-ingestion-health-prod.png` | **Ingestion health** — MCP OAuth refresh OK; last ingest ~17:52 IST; event id ~2405 |
| `05-integrity-and-audit-prod.png` | **Data integrity (matcher v2 vs effective)** + ingest totals; queue filters |
| `03-mailbox-queue-filters-prod.png` | Mailbox recon filters (audit load error state) |

**Observed on production (pre–DBL-0120 edge):**

- `Could not load insurance recon audit` / `Could not load integrity alerts` — expected until `list_insurance_recon_integrity_alerts` and E1 `effective_*` RPCs are applied (migrations not on prod yet).
- Dot ingest path **healthy** (OAuth refresh + API ingest timestamps current).
- Matcher remains **v2** in production DB; integrity panel UI is present.

**Post-migration UAT (staging/prod after E1 apply):** re-capture golden claims `TP20038298`, `3001672209`, `MOT18182634` in mailbox queue; verify **Eff. liability** / **Eff. TDS** columns.

## Effective figures vs database (MCP `dotGetClaimReconState`, local golden DB)

| Claim | Field | Expected | MCP / DB verified |
|-------|--------|----------|-------------------|
| **TP20038298** | Historical liability (superseded DO 644) | ₹46,895.70 | Superseded row preserved (`golden:tp:do644`) |
| **TP20038298** | Effective liability | ₹64,111.50 | PASS — `dotApplyCorrection` `mcp-tp-supersede-e2e` |
| **TP20038298** | Effective MAIN | ₹63,027.92 | PASS |
| **TP20038298** | Effective TDS | ₹1,083.58 | PASS |
| **3001672209** | Effective TDS | ₹336.97 | PASS — payment `tds_inr` null; DO TDS used |
| **3001672209** | Effective GST | ₹3,060.18 | PASS — payment GST only (not DO ₹2,191.20) |
| **3001672209** | Effective MAIN | ₹19,724.07 | PASS |
| **MOT18182634** | Effective GST | ₹2,089.24 | PASS — GST-only payments; MAIN ₹0 |

**Null vs zero:** Payment advisory for 3001672209 stores `tds_inr` null (unknown), not `0`; effective TDS still ₹336.97 from active DO.

## Regression alignment

`node scripts/insurance-recon-regression.mjs` — golden + TP revision + TA TDS assertions (see E1_E6 validation report).