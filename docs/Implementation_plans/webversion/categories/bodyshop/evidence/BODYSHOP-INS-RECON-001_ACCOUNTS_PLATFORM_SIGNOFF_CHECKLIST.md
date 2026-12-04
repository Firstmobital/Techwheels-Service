# BODYSHOP-INS-RECON-001 — Accounts & Platform sign-off checklist

**Status:** Templates only — **no production deploy** until signed.  
**Rollout:** [PRODUCTION_ROLLOUT_FOUR_STAGES.md](./BODYSHOP-INS-RECON-001_PRODUCTION_ROLLOUT_FOUR_STAGES.md)  
**Gates:** [PRODUCTION_UPGRADE_GO_NOGO.md](./BODYSHOP-INS-RECON-001_PRODUCTION_UPGRADE_GO_NOGO.md)

Same MCP URL, same plugin (**Techwheels Insurance Recon**), same Dot (**Filter Insurance Emails**). **Do not** expand OAuth scopes during W3c Phase B unless explicitly approved.

---

## A. Platform — Stage 1 infrastructure (E1 DB + 8-tool edge, matcher v2)

| # | Item | Evidence required | Accounts | Platform | Date |
|---|------|-------------------|----------|----------|------|
| P1 | **MCP CI** green **or** written exception with local recon deno PASS + regression 11/11 + MCP E2E 18/18 | [MCP_CI_RESULTS.json](./BODYSHOP-INS-RECON-001_MCP_CI_RESULTS.json) | ☐ | ☐ | |
| P2 | Production **backup** + recovery point ID | Ticket / Supabase dashboard | ☐ | ☐ | |
| P3 | **DBL-0120–0125** applied; sql_checks PASS | DB_CHANGE_LEDGER | ☐ | ☐ | |
| P4 | `matcher_version` = **v2** post-migrate | SQL screenshot | ☐ | ☐ | |
| P5 | Edge **`DEPLOY`**; production **`tools/list` = 8** | curl + Actions log | ☐ | ☐ | |
| P6 | Dot **ingest-only** smoke; 15m schedule unchanged | `dotIngestHealth` + event advance | ☐ | ☐ | |
| P7 | **W3c** complete **or** waiver documented before Stage 2 scope | [W3C_PHASE_B_EVIDENCE](./BODYSHOP-INS-RECON-001_W3C_PHASE_B_EVIDENCE.md) | ☐ | ☐ | |

**Platform approver:** _______________  
**Accounts approver (financial impact review):** _______________

---

## B. Platform + Dot operator — Stage 2 read-back (scope + `insurance_recon:read`)

| # | Item | Evidence | Sign-off |
|---|------|----------|----------|
| D1 | W3c Phase B **RESOLVED** or Platform waiver | Consolidated GO/NO-GO §W3c | ☐ |
| D2 | Plugin scope: `insurance_recon:ingest insurance_recon:read offline_access` | Plugin Advanced OAuth screenshot | ☐ |
| D3 | One-time reconnect **only** on existing plugin (no new Dot) | OAuth audit `authorize_approved` / `token_issued` | ☐ |
| D4 | Read tools verified on live claims (lookup, claim state, exceptions, verify readback) | Dot runbook output / ticket | ☐ |
| D5 | 24h monitoring: refresh continues; no routine manual reconnect | `w3c-phase-b-monitor.mjs` after Stage 2 | ☐ |

---

## C. Accounts — Stage 3 controlled corrections

| # | Item | Evidence | Accounts | Platform |
|---|------|----------|----------|----------|
| A1 | Correction window **approved** (claims / idempotency keys listed) | Signed ticket | ☐ | ☐ |
| A2 | Scope includes `insurance_recon:correct` on **same** client after dry-run sign-off | OAuth scope + audit | ☐ | ☐ |
| A3 | **Dry-run** samples approved (`dotApplyCorrection` `dry_run: true`) | Golden claim IDs | ☐ | ☐ |
| A4 | Live apply (`dry_run: false`) **per-claim** approval only | `insurance_recon_corrections` audit rows | ☐ | ☐ |
| A5 | Confirm **no** ledger auto-post / **no** job card mutation | RPC + MCP review | ☐ | ☐ |

---

## D. Accounts — Stage 4 matcher v3 + historical corrections

| # | Item | Evidence | Accounts | Platform |
|---|------|----------|----------|----------|
| M1 | Shadow reconciliation (claim-wise + insurer-wise vs E0 GST exports) | Spreadsheet + SQL compare | ☐ | ☐ |
| M2 | **`matcher_version` → v3** approved | SQL + dashboard UAT | ☐ | ☐ |
| M3 | Verified **historical** corrections completed under audit | Correction table export | ☐ | ☐ |
| M4 | Dot **121** GST reconciliation closed or exceptions documented | [E0_DOT_121](./BODYSHOP-INS-RECON-001_E0_DOT_121_RECONCILIATION.md) + diff JSON | ☐ | ☐ |

---

## E. Runbook pointers (ready — no execute until signed)

| Topic | Document |
|-------|----------|
| Stage 1 migrate + edge order | [GO/NO-GO §3](./BODYSHOP-INS-RECON-001_PRODUCTION_UPGRADE_GO_NOGO.md) |
| Four stages + OAuth progression | [PRODUCTION_ROLLOUT_FOUR_STAGES](./BODYSHOP-INS-RECON-001_PRODUCTION_ROLLOUT_FOUR_STAGES.md) |
| Rollback (matcher v2, edge redeploy, no DB DROP) | [GO/NO-GO §6](./BODYSHOP-INS-RECON-001_PRODUCTION_UPGRADE_GO_NOGO.md) |
| Local validation | [E1_E6_READINESS_REPORT](./BODYSHOP-INS-RECON-001_E1_E6_READINESS_REPORT.md) |
| Plugin reconnect (W3c-safe) | [DOT_PLUGIN_SETUP](./BODYSHOP-INS-RECON-001_DOT_PLUGIN_SETUP.md) |