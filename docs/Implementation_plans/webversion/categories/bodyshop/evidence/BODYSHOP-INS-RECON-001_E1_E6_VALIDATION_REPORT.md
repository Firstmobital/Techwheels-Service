# BODYSHOP-INS-RECON-001 — E1–E6 final validation report

**Branch:** `main`  
**Date:** 2026-12-04  
**Production:** No migrations, edge deploy, or matcher v3 activation on production.

---

## 1. Test execution summary

**Runner:** `node scripts/insurance-recon-regression.mjs`  
**Database:** Local Docker `supabase_db_jmdndcphkmaljhwgzqxq` (migrations through DBL-0123 + DBL-0124 via regression script).  
**Note:** Full `supabase db reset` from host still fails (`postgres` role login SQLSTATE 28000); use `scripts/supabase-local-db-reset-via-docker.sh` for broader schema apply.

| Result | Count |
|--------|------:|
| **PASS** | **7** |
| **FAIL** | **0** |
| **SKIP** | **2** |
| **Total** | **9** |

| Test | Result |
|------|--------|
| `db_migrations_insurance_recon` | PASS |
| `db_e1_payment_component_column` | PASS |
| `insurance_recon_golden_fixtures.sql` | PASS |
| `insurance_recon_golden_assertions.sql` | PASS |
| `insurance_recon_extended_assertions.sql` | PASS |
| `legacy_ingest_without_new_fields` | PASS |
| `correction_dry_run` | PASS |
| `mcp_oauth_scope_ingest_only_blocks_correct` | SKIP (needs local edge + JWT mint) |
| `dashboard_integrity_panel_screenshot` | SKIP (manual UI) |

**Defect fixed during validation:** typo `ELS IF` → `ELSIF` in DBL-0123 `refresh_insurance_recon_match`.

---

## 2. Golden cases — expected vs actual (local v3)

| Case | Expected | Actual (local) |
|------|----------|----------------|
| **MOT18182634** effective MAIN | ₹0 (GST-only only) | PASS — MAIN 0 |
| **MOT18182634** effective GST | ₹2,089.24 | PASS |
| **MOT18182634** v3 suggested_main/gst | 0 / 2089.24 | PASS |
| **MOT18182634** main ₹11,606.76 | Excluded (dispute) | Excluded row ingested; not in sums |
| **TP20038298** effective MAIN | ₹63,027.92 | PASS |
| **TP20038298** liability (pre-correction) | ₹46,895.70 active DO | PASS |
| **TP20038298** supersede correction | DO 644 → `superseded` | PASS (`golden-supersede-tp644`) |
| **TP20038298** revised ₹64,111.50 effective liability | Requires liability_amount_inr ingest/correction | **Partial** — supersede marks old DO; **effective liability RPC still reflects latest active DO row unless new liability row ingested** (E4 historical workflow) |
| **3001672209** MAIN / GST | ₹19,724.07 / ₹3,060.18 | PASS |
| **3001672209** liability | ₹20,061.03 | PASS |
| **3001672209** DO GST vs payment GST | Different fields/documents | DO GST 2191.20 stored separately; payment GST 3060.18 — **no double-count in suggested/effective GST** |

**Duplicate ingest:** `golden:mot:gst511` → `status: duplicate` with read-back — PASS.

---

## 3. MCP tool coverage

| Capability | Tool / path |
|------------|-------------|
| Insert evidence | `dotIngestEvent` |
| Read claim state + events | `dotGetClaimReconState` |
| Detect processed `source_event_id` | `dotLookupSourceEvent` + ingest duplicate |
| Duplicate financial retry | ingest 409/`duplicate` |
| Correct fields | `dotApplyCorrection` → `submit_insurance_recon_correction` |
| Supersede liability | correction_kind `supersede_liability` |
| Effective totals | `dotGetClaimReconState` / `dotCompareMatcherShadow` |
| Read-back verification | `dotVerifyEventReadback` + ingest `readback` |
| Unresolved exceptions | `dotListUnresolvedExceptions` |
| Matcher v2 vs v3 | `dotCompareMatcherShadow` |

**OAuth (design):** ingest / read / correct scopes in metadata; **default Dot token remains ingest-only** until re-consent. Scope enforcement tests **SKIP** without local edge secrets.

---

## 4. Security / failure tests

| Area | Local result |
|------|----------------|
| Dry-run correction | PASS — no row mutation |
| Correction RPC guard (authenticated uid) | Service-role path used for ingest read-back; UI uses `insurance_recon_can_correct` |
| Ingest-only → correct tool | SKIP (edge) |
| OAuth refresh / rotation | Not exercised (production W3c continues separately) |
| Ledger / job card writes via recon RPC | No RPC grants modification to settlement lines |

---

## 5. Dashboard

**SKIP:** Integrity panel requires frontend against DB with new RPCs deployed. Component: `InsuranceReconIntegrityPanel` (Mailbox recon workspace).

---

## 6. Historical / Dot 121

- **Legacy ingest** without `payment_component` — PASS (`created`).  
- **No silent reclassification** on existing rows without correction/ingest supersede.  
- **Dot 121 CSV** — still **pending**; use `scripts/e0-dot-audit-diff.mjs` when available.  
- **1 Mar 2026 onward correction strategy:** `BODYSHOP-INS-RECON-001_E1_HISTORICAL_CORRECTION_STRATEGY.md`.

---

## 7. Remaining blockers (production gate)

1. Apply DBL-0120–0124 on **non-prod then prod** during approved window.  
2. Manual Edge deploy (`insurance-recon-mcp`, `insurance-recon-dot-oauth`) — workflow_dispatch `DEPLOY`.  
3. Dot OAuth re-consent for `insurance_recon:read` / `insurance_recon:correct`.  
4. Shadow `compare_insurance_recon_matcher_v2_v3` on prod read-only population.  
5. Flip `matcher_version` to `v3` after shadow sign-off.  
6. W3c Phase B + Dot 121 audit + Accounts sign-off.

---

## 8. Deployment & rollback

See [`BODYSHOP-INS-RECON-001_E1_E6_READINESS_REPORT.md`](./BODYSHOP-INS-RECON-001_E1_E6_READINESS_REPORT.md) — migration order now includes **DBL-0124**.

**CI/CD (verified):** Edge functions **manual only**; `docs-validate` on `docs/**` push. Confirm Vercel/hosting separately before frontend push.

**Rollback:** Set `matcher_version` = `v2`; redeploy prior edge bundle; corrections are append-only.

---

## 9. One-time operator actions

1. Plugin / MCP tool discovery refresh in Dot.  
2. OAuth authorization for read/correct scopes (separate from ingest Dot token).  
3. Run `node scripts/insurance-recon-regression.mjs` after local DB prep.