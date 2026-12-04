# BODYSHOP-INS-RECON-001 — E1 regression test plan (draft)

## Golden claims (must pass before matcher v3 prod)

| ID | Claim | UTR / events | Assert |
|----|-------|----------------|--------|
| G1 | Tata AIG 3001672209 | DEUTH00633610586X; 60,116 | Payment net **19,724.07**, GST **3,060.18**, liability **20,061.03**, TDS on DO **336.97**; v3 main/gst match 116; DO GST 2,191.20 **does not** inflate suggested_gst |
| G2 | TP20038298 | 644,636,765 | Effective liability **64,111.50** after supersession; main **63,027.92**; 705 excluded |
| G3 | MOT18182634 | 483,511,705 | GST_ONLY excluded from MAIN; sum gst **2,089.24**; 705 excluded |

## SQL checks (branch)

- `supabase/sql_checks/e0/*` — read-only prod snapshots (reference)  
- New E1: `supabase/sql_checks/_proposed_e1/golden_effective_totals.sql` (to add in E1.1)

## MCP smoke (branch edge)

Extend `insurance-recon-mcp-smoke.sh`:

1. Ingest golden payload fixture (dry branch DB)  
2. `dotGetClaimReconState` matches fixture  
3. `dotApplyCorrection` dry_run with `insurance_recon:correct` token  
4. Ingest token **fails** correct tool with 403

## OAuth

- W3c Phase B on **production** continues existing scopes (no E1 metadata deploy)  
- Branch: metadata lists read/correct; PKCE refresh obtains read-only token

## UI (local)

- Insurance recon panel shows shadow diff column when `VITE_INS_RECON_SHADOW=1`  
- No Vercel prod deploy in this authorization

## Non-regression

- `ingest_insurance_recon_event` without new fields → byte-identical semantics to v1  
- Matcher v2 `refresh_insurance_recon_match` output unchanged when v3 flag off  
- Dot 15m schedule and backfill unaffected

## Sign-off

Accounts + Platform review golden + shadow CSV + this checklist before production migration rename from `_proposed_e1/`.