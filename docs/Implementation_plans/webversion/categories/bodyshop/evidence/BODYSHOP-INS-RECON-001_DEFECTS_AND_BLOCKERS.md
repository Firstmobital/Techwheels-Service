# BODYSHOP-INS-RECON-001 — Defects & blockers register

**Verdict:** **NO-GO** for production E1 deploy (unchanged).  
**Last updated:** 2026-12-04 (interim; refresh after W3c end ~2026-12-07 13:25 IST).

---

## Approval blockers (must clear before Stage 1)

| ID | Blocker | Status |
|----|---------|--------|
| BL-01 | Written **Accounts + Platform** approval for E1 production | PENDING |
| BL-02 | Production **backup** recorded (execute-time) | PENDING |
| BL-03 | **W3c Phase B** complete **or** Platform waiver before Stage 2 OAuth expansion | IN PROGRESS |
| BL-04 | **MCP CI** workflow **FAIL** (see BL-10–12) or approved exception | FAIL |
| BL-05 | Production **DBL-0120–0125** not applied | PENDING (expected pre-Stage-1) |
| BL-06 | Production edge still **2 tools** | PENDING (expected pre-Stage-1) |
| BL-07 | Dot **121** GST export **not in repo** — reconciliation open | PENDING |
| BL-08 | Accounts approval for Stage 3 corrections / Stage 4 v3 | PENDING |

---

## CI / quality defects (repo-wide — block MCP CI gate)

| ID | Defect | Scope | Recon-specific? |
|----|--------|-------|-----------------|
| BL-10 | `eslint` failures (9 errors) on `main` | Web root job | No |
| BL-11 | Mobile `tsc` failures | Expo app | No |
| BL-12 | `deno check` SyntaxError `list-users-with-phone/index.ts:339` | Supabase validation (all edge fns) | No |

**Recon mitigations recorded (local, not CI):** `deno check` **PASS** on `insurance-recon-mcp`, `insurance-recon-dot-oauth`, `insurance-recon-ingest`; regression **11/11**; MCP E2E **18/18**.

---

## Production / product gaps (post-deploy unless noted)

| ID | Gap | Notes |
|----|-----|-------|
| GAP-01 | Integrity panel RPCs missing until E1 DB on prod | Expected pre-Stage-1 |
| GAP-02 | Matcher **v3** not activated | By design until Stage 4 |
| GAP-03 | ICICI broad-only GST rows (8 events) — mail evidence review | E0 heuristic; not proven ingest bug |

---

## W3c monitoring (read-only — Dot not interrupted)

See [W3C_MONITOR_SNAPSHOT.json](./BODYSHOP-INS-RECON-001_W3C_MONITOR_SNAPSHOT.json).  
**No** OAuth scope expansion and **no** plugin reconnect performed during this monitoring pass.

---

## GST audit reconciliation (when export available)

1. Save Dot CSV to `docs/.../evidence/DOT_GST_ONLY_AUDIT_121.csv` (path per [E0_DOT_121](./BODYSHOP-INS-RECON-001_E0_DOT_121_RECONCILIATION.md)).  
2. Run: `node scripts/e0-dot-audit-diff.mjs <dot.csv>`  
3. Attach `BODYSHOP-INS-RECON-001_E0_DOT_DB_DIFF.json` and update blocker **BL-07**.

**Current:** Export **not available** in repository — procedure documented only.