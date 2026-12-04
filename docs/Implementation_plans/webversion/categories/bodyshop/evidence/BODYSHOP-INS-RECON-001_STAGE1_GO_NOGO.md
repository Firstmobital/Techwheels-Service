# BODYSHOP-INS-RECON-001 — Stage 1 infrastructure GO/NO-GO

**Date:** 2026-12-04 (post–CI fix)  
**Scope:** Stage 1 only — DBL-0120–0125, 8-tool **existing** MCP, **matcher v2**, Dot **ingest-only** scopes unchanged.  
**Out of scope (later stages):** OAuth read/correct expansion, live corrections, matcher v3, Dot 121 financial close.  
**Do not execute** migrate/deploy until **Platform written approval** — this report is readiness, not authorization.

---

## Verdict

| | |
|--|--|
| **Technical readiness** | **GO** — MCP CI [47348826630](https://github.com/Firstmobital/Techwheels-Service/actions/runs/47348826630) **PASS** (`0724afdb`) |
| **Execute Stage 1** | **COMPLETED** 2026-12-04 — [STAGE1_EXECUTION_REPORT](./BODYSHOP-INS-RECON-001_STAGE1_EXECUTION_REPORT.md) |

---

## Stage 1 vs later approvals

| Required **before Stage 1 execute** | Can wait until Stage 2–4 |
|-------------------------------------|---------------------------|
| Platform sign-off for **infrastructure** window (this doc + rollback) | Accounts **correction window** (Stage 3) |
| Production **backup** recorded | **matcher v3** (Stage 4) |
| **MCP CI** all jobs PASS | Dot **121** GST export reconciliation |
| Operator assigned + maintenance window | W3c **formal close** optional for Stage 1\* |

\*Stage 1 keeps Dot OAuth scope **`insurance_recon:ingest offline_access`** — no reconnect. Deploying edge metadata that *lists* read/correct does **not** invalidate ingest tokens. **W3c** still recommended complete before **Stage 2** scope expansion.

---

## W3c impact assessment (Stage 1 edge deploy)

| Question | Assessment |
|----------|------------|
| Does 8-tool deploy require Dot reconnect? | **No** — Retry discovery optional; ingest tools unchanged. |
| Does deploy change `DOT_DEFAULT_SCOPES`? | **No** — ingest-only default preserved in code. |
| Risk to refresh rotation? | **Low** — same `insurance-recon-dot-oauth` URL; no forced reauth. |
| `dotIngestHealth` contract? | Additive fields only; still unauthenticated. |
| Corrections on prod after Stage 1? | **Disabled** for Dot (no `correct` scope); DB RPCs exist but gated. |

---

## Technical gates (today)

| Gate | Status |
|------|--------|
| ESLint (root) | **PASS** (9 CI errors fixed) |
| Mobile `tsc` | **PASS** |
| Edge `deno check` (CI matrix) | **PASS** (`list-users-with-phone` syntax fixed) |
| `npm run build` | **PASS** |
| `insurance-recon-regression.mjs` | **11/11 PASS** |
| Local MCP E2E (prior) | **18/18 PASS** |
| MCP CI workflow | **PASS** — [MCP_CI_RESULTS.json](./BODYSHOP-INS-RECON-001_MCP_CI_RESULTS.json) |

---

## Stage 1 execution sequence (when approved)

1. Announce window; **do not** disable Dot 15m / Gmail / checkpoints.  
2. Supabase **backup** + ticket ID.  
3. Apply **DBL-0120 → 0125** in order ([GO/NO-GO §3](./BODYSHOP-INS-RECON-001_PRODUCTION_UPGRADE_GO_NOGO.md)).  
4. `refresh_insurance_recon_backfill(...)`; confirm **`matcher_version` = v2**.  
5. GitHub **Deploy Edge Functions** → **`DEPLOY`** (`insurance-recon-mcp`, oauth, ingest, gateway).  
6. Verify **`tools/list` = 8**; `dotIngestHealth` ok; **no** prod `dotApplyCorrection` with `dry_run: false`.  
7. Optional **Retry discovery**; **no** scope change on Dot.  
8. Read-only smoke: prod monitor script; Bodyshop Recovery mailbox.

**Rollback:** [GO/NO-GO §6](./BODYSHOP-INS-RECON-001_PRODUCTION_UPGRADE_GO_NOGO.md) — redeploy prior 2-tool edge; **no** DB DROP.

---

## Sign-off (Stage 1 infrastructure only)

| Role | Approve execute | Name | Date |
|------|-----------------|------|------|
| Platform | ☐ | | |
| Accounts (informed — no financial flip in Stage 1) | ☐ | | |
| Dot operator (schedule preserved) | ☐ | |

**Executor:** _______________