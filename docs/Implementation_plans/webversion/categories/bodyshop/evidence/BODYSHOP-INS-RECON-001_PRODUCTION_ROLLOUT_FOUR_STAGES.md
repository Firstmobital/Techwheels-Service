# BODYSHOP-INS-RECON-001 — Four-stage production rollout (existing MCP + Dot)

**Objective:** The **same** Techwheels Insurance Recon MCP URL and **same** ChatGPT plugin/Dot must support **ingest, read-back, verification, dry-run correction, staged correction, and supersession** — not only advertise eight tools.

**Constraints:** No new MCP server, no second Dot, no new plugin entry unless discovery/OAuth technically fails on the existing one. **Matcher v2** until Stage 4 Accounts gate. **No** automatic ledger posting or job card mutation. **Do not execute** until explicit approval.

**Code baseline:** `origin/main` (incl. DBL-0120–0125 migrations, eight-tool `insurance-recon-mcp`, local 11/11 regression + 18/18 MCP E2E).

**MCP URL (unchanged):** `https://jmdndcphkmaljhwgzqxq.supabase.co/functions/v1/insurance-recon-mcp`

---

## OAuth: one client, expanded scopes (no second plugin)

| Question | Answer |
|----------|--------|
| Can **`techwheels-dot-ingest`** gain read/correct safely? | **Yes**, via standard OAuth **authorization code + PKCE** on the **existing** plugin connection — **one-time reauthorization** with a broader **Scope** string; **disconnect/reconnect** on the same MCP entry (see [DOT_PLUGIN_SETUP.md](./BODYSHOP-INS-RECON-001_DOT_PLUGIN_SETUP.md) W3c reconnect — **do not** delete the Dot or 15m schedule). |
| Is ingest preserved? | **Yes.** `parseScopeList()` **always adds** `insurance_recon:ingest`; refresh rotation re-issues access tokens from the **stored scope** on the refresh token row. |
| Recommended scope progression | **Stage 1 (unchanged):** `insurance_recon:ingest offline_access` · **Stage 2:** add `insurance_recon:read` · **Stage 3:** add `insurance_recon:correct` (only after Stage 2 stable + Accounts dry-run gate). |
| Separate Dot? | **Avoid.** Use scope expansion on the **Filter Insurance Emails** plugin connection. Separate client_id only if ChatGPT connector cannot hold correct scope (document as escalation). |
| Admin UI corrections | Supabase session + `insurance_recon_can_correct()` — parallel path; not a substitute for Dot read/correct if Dot must operate autonomously. |
| MCP default for corrections | `dotApplyCorrection` defaults **`dry_run: true`** unless `dry_run: false` explicitly sent. |

**After edge deploy:** OAuth protected-resource metadata lists `read` and `correct`; **existing** ingest-only refresh tokens **continue to work** until reauthorization; new tools return **403/401** until scope includes read/correct.

---

## Pre-rollout: manual MCP CI (mandatory before Stage 1 edge deploy)

Workflow: **MCP CI** (`.github/workflows/mcp-ci.yml`) — **`workflow_dispatch` only**.

1. GitHub → Actions → **MCP CI** → Run workflow, **or** CLI:

   ```bash
   gh workflow run mcp-ci.yml -f change_id=BODYSHOP-INS-RECON-001-E6-PROD
   ```

2. **MCP authorized change ID:** use your registered ID (example above).  
3. Require **all jobs green:** Root/web (lint, build, docs), Mobile, Supabase (secret scan, migration order, `deno check` on edge functions).  
4. Attach run URL to rollout ticket.

**Note:** This does **not** replace local `scripts/insurance-recon-regression.mjs` / `run-local-mcp-e2e.sh`; run those in the maintenance window after DB apply.

---

## Current operational status (Dot / W3c — not deployment tasks)

| Item | Status (2026-12-04 evening IST) | Source |
|------|----------------------------------|--------|
| **W3c Phase B 72h test** | **IN PROGRESS** — ends **~2026-12-07 13:25 IST**; **NOT RESOLVED** | [W3C_PHASE_B_EVIDENCE.md](./BODYSHOP-INS-RECON-001_W3C_PHASE_B_EVIDENCE.md) |
| B0 Reauth + ingest | **PASS** (event **158**) | Same |
| B1 Auto refresh | **PASS** (33+ refreshes; 0 failures) | [W3C_MONITOR_SNAPSHOT.json](./BODYSHOP-INS-RECON-001_W3C_MONITOR_SNAPSHOT.json) |
| B2–B3 Post-expiry ingest | **IN PROGRESS** / likely pass | Consolidated review post-72h |
| B4–B6 72h unattended / backfill / pending | **IN PROGRESS** | Same |
| **Prod ingest health (UI)** | **PASS** — OAuth refresh OK, ingest advancing | Dashboard UAT |
| **Historical backfill** | **IN PROGRESS** — checkpoint in **Dot task/memory** (not Postgres); 15m schedule runs realtime + checkpoint resume | [DOT_INTEGRATION.md](./BODYSHOP-INS-RECON-001_DOT_INTEGRATION.md) §3.3c |
| **Self-audit (121 GST / operator counts)** | **PENDING** — Dot 121 CSV diff not closed | [E0_DOT_121_RECONCILIATION.md](./BODYSHOP-INS-RECON-001_E0_DOT_121_RECONCILIATION.md) |
| **Production E1 DB / 8-tool edge** | **Not deployed** | [PRODUCTION_UPGRADE_GO_NOGO.md](./BODYSHOP-INS-RECON-001_PRODUCTION_UPGRADE_GO_NOGO.md) |

**Rollout coupling:** Prefer completing **W3c Phase B** (or explicit Platform waiver) **before Stage 2 scope expansion**, so read/correct reauthorization does not confound the 72h ingest-only acceptance test. **Stage 1** can proceed in a window that **does not** change Dot scope (ingest-only metadata expansion is OK if tokens unchanged).

---

## Stage 1 — Infrastructure

**Goal:** DB + edge support all eight tools; **matcher v2**; Dot **ingest-only** behaviour unchanged.

| Step | Action | Verify |
|------|--------|--------|
| 1.0 | Run **MCP CI** `workflow_dispatch` (see above) | All jobs PASS |
| 1.1 | Production **backup** + record recovery point | Ticket + ledger note |
| 1.2 | Apply **DBL-0120 → 0125** in order | `supabase/sql_checks` + ledger DBL-0120–0125 |
| 1.3 | `refresh_insurance_recon_backfill('2026-03-01T00:00:00+05:30')` or approved backfill | `effective_*` populated; ingest rows untouched |
| 1.4 | Confirm `insurance_recon_settings.matcher_version` = **`v2`** | SQL |
| 1.5 | GitHub **Deploy Supabase Edge Functions** → **`DEPLOY`** | `insurance-recon-mcp`, `insurance-recon-dot-oauth`, ingest, gateway |
| 1.6 | `tools/list` → **8** tools; `dotIngestHealth.operations` length **8** | curl |
| 1.7 | **Do not** change Dot OAuth scope yet | Metadata may list read/correct; ingest token unchanged |
| 1.8 | Dot smoke: `dotIngestHealth` + scheduled run | 15m task still on; event id advances |
| 1.9 | **Retry discovery** (optional) | Plugin still 2-tool **usable** with ingest-only token; new tools visible but blocked until Stage 2 |

**Exit criteria:** Eight tools live; ingest + refresh unchanged; mailbox RPCs work on prod UI.

---

## Stage 2 — Dot read-back

**Goal:** **Same plugin** can call read tools with stored refresh.

| Step | Action | Verify |
|------|--------|--------|
| 2.1 | Complete or waive **W3c Phase B** per Platform policy | B1–B3 evidence or waiver doc |
| 2.2 | Plugin **Advanced OAuth** → Scope: `insurance_recon:ingest insurance_recon:read offline_access` | PKCE S256, Resource = `.../insurance-recon-mcp` |
| 2.3 | **Disconnect → Connect** on **existing** plugin (not delete Dot) | New refresh token row; `offline_access` |
| 2.4 | **Retry discovery** | 8 tools |
| 2.5 | Dot prompt: `dotLookupSourceEvent` duplicate path | `duplicate` ingest + lookup `found` |
| 2.6 | `dotGetClaimReconState` on live `match_key` | Events + `effective_totals` (v2 matcher fields) |
| 2.7 | `dotListUnresolvedExceptions` | Exception rows for sample claim |
| 2.8 | `dotVerifyEventReadback` after ingest | `ok: true` |
| 2.9 | `dotCompareMatcherShadow` | v2 vs v3 shadow readable (v3 not active) |
| 2.10 | Monitor **72h**: `token_refreshed` in `insurance_recon_oauth_audit` | Ingestion health panel |

**Exit criteria:** Dot instructions updated to call read/verify tools after ingest; no routine manual reconnect; ingest continues.

---

## Stage 3 — Controlled corrections

**Goal:** Dot (or Accounts operator via same plugin session) can **propose** and later **apply** corrections with full audit; **never** ledger/job card writes.

| Step | Action | Verify |
|------|--------|--------|
| 3.1 | **Accounts approval** for correction window | Signed ticket |
| 3.2 | Reauthorize scope: `insurance_recon:ingest insurance_recon:read insurance_recon:correct offline_access` | Same plugin; ingest still in token |
| 3.3 | **Dry-run only** in Dot instructions: `dotApplyCorrection` with `dry_run: true` | No `insurance_recon_corrections` finalize / no supersede rows |
| 3.4 | Golden claims: propose supersede / classification; compare `payload_after` to Gmail evidence | Accounts sign dry-run samples |
| 3.5 | **Explicit approval** to enable `dry_run: false` for named idempotency keys | One claim at a time |
| 3.6 | Verify: supersede creates revision DO; original row **superseded** not deleted; `correction_history` in claim state | TP-style golden |
| 3.7 | Idempotency replay | No duplicate liability rows |
| 3.8 | Confirm RPCs **do not** post settlement lines or mutate `bodyshop_repair_cards` | Code + sql_checks |

**Exit criteria:** Production corrections allowed under idempotency + Accounts approval; audit table complete; Dot schedule uninterrupted.

---

## Stage 4 — Matcher v3 + historical corrections

**Goal:** Flip matcher; execute **verified** historical corrections at scale.

| Step | Action | Verify |
|------|--------|--------|
| 4.1 | Shadow: `dotCompareMatcherShadow` / SQL compare v2 vs v3 — **claim-wise + insurer-wise** (E0 GST CSV keys) | Sign-off spreadsheet |
| 4.2 | **Accounts approval** for v3 | Written |
| 4.3 | `UPDATE insurance_recon_settings SET value = 'v3' WHERE key = 'matcher_version'` | Canary `match_key`s first optional |
| 4.4 | `refresh_insurance_recon_match_all` or scoped refresh | Dashboard suggested_* vs effective_* |
| 4.5 | **Verified historical corrections** via `dotApplyCorrection` / UI RPC (no bulk silent rewrite) | Per-claim audit |
| 4.6 | Mailbox + integrity panel match DB | Recovery UAT screenshots |
| 4.7 | Close Dot **121** reconciliation where applicable | E0 dot audit diff |

**Exit criteria:** Matcher v3 in prod; Accounts accepts financial totals; W3c + backfill + self-audit programme closed or tracked.

---

## Dot capability matrix (by stage)

| Capability | Tool(s) | Stage | Scope |
|------------|---------|-------|--------|
| Ingest | `dotIngestEvent`, `dotIngestHealth` | 1+ | ingest |
| Duplicate detection | ingest + `dotLookupSourceEvent` | 2+ | read |
| Claim evidence | `dotGetClaimReconState` | 2+ | read |
| Exceptions | `dotListUnresolvedExceptions` | 2+ | read |
| Read-back | `dotVerifyEventReadback` | 2+ | read |
| Shadow (pre-v3) | `dotCompareMatcherShadow` | 2+ | read |
| Propose correction | `dotApplyCorrection` dry_run | 3+ | correct |
| Supersede / apply | `dotApplyCorrection` | 3+ (gated) | correct |

---

## Related documents

- [PRODUCTION_UPGRADE_GO_NOGO.md](./BODYSHOP-INS-RECON-001_PRODUCTION_UPGRADE_GO_NOGO.md) — blockers vs deployment checklist (updated)  
- [DOT_PLUGIN_SETUP.md](./BODYSHOP-INS-RECON-001_DOT_PLUGIN_SETUP.md) — reconnect procedure  
- [E1_SECURITY_DESIGN.md](./BODYSHOP-INS-RECON-001_E1_SECURITY_DESIGN.md) — scope separation (interpreted as progressive scope on same client for Dot autonomy)  
- [E1_E6_VALIDATION_REPORT.md](./BODYSHOP-INS-RECON-001_E1_E6_VALIDATION_REPORT.md) — local test evidence