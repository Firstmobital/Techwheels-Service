# BODYSHOP-INS-RECON-001 — E1–E6 final validation report

**Branch:** `main` (no feature branches)  
**Date:** 2026-12-04  
**Production:** No migrations, edge deploy, matcher v3 flip, or Dot OAuth changes on production.

---

## 1. Test execution summary

| Suite | Runner | Result |
|-------|--------|--------|
| **SQL + RPC regression** | `node scripts/insurance-recon-regression.mjs` | **11 PASS / 0 FAIL / 0 SKIP** |
| **MCP + OAuth E2E** | `bash scripts/run-local-mcp-e2e.sh` | **18 PASS / 0 FAIL** |
| **Dashboard (local)** | `scripts/run-local-dashboard-recon.sh` + staff gate | Sign-in gate captured; figures cross-checked via MCP (see [dashboard doc](./BODYSHOP-INS-RECON-001_DASHBOARD_LOCAL_VALIDATION.md)) |

**Database:** Local Docker `supabase_db_jmdndcphkmaljhwgzqxq`. Migrations applied through **DBL-0125** via regression script.  
**Full `supabase db reset` from host:** still blocked (`postgres` role SQLSTATE 28000); use `scripts/supabase-local-db-reset-via-docker.sh` when a clean slate is required.

### Regression items

| Test | Result |
|------|--------|
| `db_migrations_insurance_recon` | PASS |
| `db_e1_payment_component_column` | PASS |
| `insurance_recon_golden_fixtures.sql` | PASS |
| `insurance_recon_golden_assertions.sql` | PASS |
| `insurance_recon_extended_assertions.sql` | PASS |
| `insurance_recon_tp_liability_revision.sql` | PASS |
| `insurance_recon_ta_tds_assertions.sql` | PASS |
| `legacy_ingest_without_new_fields` | PASS |
| `correction_dry_run` | PASS |
| `mcp_oauth_scope_ingest_only_blocks_correct` | PASS (via MCP E2E) |
| `dashboard_integrity_panel_screenshot` | PASS (local sign-in gate + MCP figure alignment) |

---

## 2. TP20038298 revised liability (complete)

| Requirement | Verification |
|-------------|----------------|
| Historical liability ₹46,895.70 preserved | Superseded `golden:tp:do644` row unchanged (`insurance_recon_tp_liability_revision.sql`) |
| Effective liability ₹64,111.50 | Active revision DO `correction:*` + `insurance_recon_effective_liability_inr` |
| Remittance MAIN ₹63,027.92 | Unchanged payment `golden:tp:pay636` |
| TDS ₹1,083.58 | `insurance_recon_effective_tds_inr` |
| No duplicate liability/payment rows | Exactly one active `insurance_do` after supersede |
| **MCP path** | `dotApplyCorrection` idempotency `mcp-tp-supersede-e2e` — PASS in [MCP E2E JSON](./BODYSHOP-INS-RECON-001_MCP_LOCAL_E2E_RESULTS.json) |

**DBL-0125 fix:** `finalize_insurance_recon_correction` inserts revision `insurance_do` on `supersede_liability` (typo `v_correction_id` → `p_correction_id` corrected).

---

## 3. MCP tools — `tools/list` (8 tools) and `tools/call`

**Endpoint (local):** `http://127.0.0.1:54321/functions/v1/insurance-recon-mcp`  
**Full redacted matrix:** [`BODYSHOP-INS-RECON-001_MCP_LOCAL_E2E_RESULTS.json`](./BODYSHOP-INS-RECON-001_MCP_LOCAL_E2E_RESULTS.json)

| Tool | Expected | Local status |
|------|----------|--------------|
| `dotIngestHealth` | 200 + service ok | PASS |
| `dotIngestEvent` | create + duplicate | PASS |
| `dotGetClaimReconState` | effective_totals + events | PASS |
| `dotCompareMatcherShadow` | matcher_v3_shadow | PASS |
| `dotVerifyEventReadback` | ok true | PASS |
| `dotApplyCorrection` | dry_run + TP supersede + idempotency | PASS |
| `dotLookupSourceEvent` | found true | PASS |
| `dotListUnresolvedExceptions` | TP exception row | PASS |

**Local OAuth:** `DOT_RECON_FUNCTIONS_BASE_URL` + `DOT_OAUTH_JWT_SIGNING_SECRET` in `supabase/.env.local` (DOT_* only; CLI injects `SUPABASE_*`). Mint: `scripts/mint-dot-oauth-token.sh`.

---

## 4. Security / failure tests (local, not skipped)

| Test | Result |
|------|--------|
| Ingest token → `dotApplyCorrection` | PASS — 401 / Insufficient scope |
| Read token → `dotApplyCorrection` | PASS — Insufficient scope |
| Correct token `dry_run: true` | PASS — no mutation |
| Correct token authorized supersede (TP) | PASS |
| Idempotency replay (same `idempotency_key`) | PASS — no double liability row |
| Token re-mint (rotation) | PASS |
| Production Dot default scopes | Unchanged — ingest-only until re-consent |

---

## 5. Financial validation — Tata AIG `3001672209`

| Check | Result |
|-------|--------|
| Effective TDS ₹336.97 | PASS — SQL + MCP claim state |
| GST from payment ₹3,060.18 only | PASS — DO GST ₹2,191.20 not summed into effective GST |
| Payment `tds_inr` null | Distinguished from zero — effective TDS from DO |
| Effective MAIN ₹19,724.07 | PASS |

---

## 6. Dashboard

- **Local Vite:** `:5174` → local Supabase anon key (`run-local-dashboard-recon.sh`).
- **Staff sign-in** required for mailbox / integrity panels — screenshot: `evidence/dashboard/01-local-signin-gate.png`.
- **Numeric parity:** MCP `dotGetClaimReconState` matches regression SQL (see dashboard doc).
- **UI columns:** `InsuranceReconIntegrityPanel` shows **Eff. liability** and **Eff. TDS** for integrity queue rows.

---

## 7. Git history (reconciled)

| Commit | On `main` | Notes |
|--------|-----------|-------|
| `63f1c05b` | pushed | E0 + E1 design |
| `618cd75c` | pushed | E2–E6 MCP, matcher v3, integrity UI |
| `15b86ffc` | **ahead of `origin/main` by 1** | DBL-0123/0124 regression fixes |
| Working tree | uncommitted | DBL-0125, MCP E2E scripts, TP/TDS SQL, OAuth local base URL, integrity columns |

Earlier “ahead by 2” reflected mixed pushed/unpushed counts; **`origin/main` is 1 commit behind local HEAD** until an explicit push is approved.

---

## 8. Production deployment & rollback (prepared, not executed)

**Order**

1. **Migrations (maintenance window):** DBL-0120 → 0121 → 0122 → 0123 → 0124 → **0125** on staging, then production. Keep `insurance_recon_settings.matcher_version` = `v2` until shadow sign-off.
2. **Edge (manual `workflow_dispatch`, `DEPLOY`):** `insurance-recon-mcp`, `insurance-recon-dot-oauth`, `insurance-recon-ingest` — **preserve existing MCP URL and plugin identity**; set production `DOT_OAUTH_JWT_SIGNING_SECRET` / `DOT_INGEST_SECRET` (no URL change).
3. **Frontend:** Vercel/hosting after RPCs live — integrity panel columns.
4. **Dot:** Optional re-consent for `insurance_recon:read` / `insurance_recon:correct`; **do not** alter default ingest-only production token until approved.
5. **Unchanged in this window:** Gmail connections, W3c Phase B 15m schedule, historical backfill, self-audit jobs.

**Rollback**

1. Set `matcher_version` = `v2`.
2. Redeploy previous edge function bundle (MCP + OAuth + ingest).
3. DB: leave `insurance_recon_corrections` append-only; supersede revisions remain auditable — revert effective liability operationally via correction, not row deletes.
4. Frontend: revert previous build if integrity UI regresses.

---

## 9. Remaining production gate (operator)

1. Push `15b86ffc` + validation commits when approved (not done in this validation pass).
2. Staging/prod migration apply for DBL-0120–0125.
3. Shadow `compare_insurance_recon_matcher_v2_v3` on production read-only data.
4. Dot 121 CSV audit (`scripts/e0-dot-audit-diff.mjs`).
5. Accounts sign-off + matcher v3 flip.