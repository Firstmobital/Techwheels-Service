# BODYSHOP-INS-RECON-001 — Local dashboard validation

**Date:** 2026-12-04  
**Stack:** `supabase start` + `scripts/run-local-dashboard-recon.sh` (Vite `:5174` → local API `127.0.0.1:54321`).  
**Production:** Not used for this run.

## UI gate

Staff sign-in is required for `/bodyshop-recovery` (`RequireAccess` → `bodyshop_recovery` module). No automated staff credentials are stored in the repo.

![Local sign-in gate](./dashboard/01-local-signin-gate.png)

**Operator capture (after sign-in with `bodyshop_recovery` access):**

1. Recovery → **Mailbox recon** workspace — golden rows `TP20038298`, `3001672209`, `MOT18182634`.
2. **Data integrity** panel — columns **Eff. liability**, **Eff. TDS**, GST flags.
3. **Correction history** — `list_insurance_recon_corrections` via claim state RPC (MCP `dotGetClaimReconState` includes `correction_history`).
4. **Unresolved exceptions** — `golden:tp:rev765` on TP20038298.

Save PNGs under `evidence/dashboard/` as `02-mailbox-recon.png`, `03-integrity-panel.png`, etc.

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