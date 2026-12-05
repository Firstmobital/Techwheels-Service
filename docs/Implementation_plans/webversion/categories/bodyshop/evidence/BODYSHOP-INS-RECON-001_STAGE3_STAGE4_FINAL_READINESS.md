# Stage 3 / Stage 4 — final readiness report

**Date:** 2026-12-05  
**Production:** `jmdndcphkmaljhwgzqxq`

---

## 1. Repository & deployment

| Item | Status |
|------|--------|
| `origin/main` at **`4b72b710`** (mailbox chunk + Stage 3 evidence) | **Pushed** |
| Vercel Production deploy | **SHA `4b72b710`** (2026-12-05 ~07:00 IST) |
| Mailbox `Bad Request` root cause | Oversized `match_key` `.in()` — **fixed** in `insuranceReconAudit.ts` (chunk 120) |
| Post-push action | Hard-refresh `/bodyshop-recovery` → Mailbox recon → **Refresh recon** |
| Edge MCP tool schema (DBL-0127 fields) | **Committed** — deploy `insurance-recon-mcp` when edge window allows |
| DBL-0127 apply gates | **Applied** on production DB |

**This commit (pending push):** DBL-0127, correction safety scripts, Dot 436 work queue, deferred backup record, Stage 3/4 docs.

---

## 2. Backup

| Item | Status |
|------|--------|
| Full row backup | **DEFERRED** — [BACKUP_DEFERRED](./BODYSHOP-INS-RECON-001_BACKUP_DEFERRED.md); run **stopped** |
| Metadata backup | **On disk** |

---

## 3. Correction safety (DBL-0126 + DBL-0127)

**Harness:** `node scripts/insurance-recon-correction-safety-prod.mjs` → [CORRECTION_SAFETY_RESULTS](./BODYSHOP-INS-RECON-001_CORRECTION_SAFETY_RESULTS.json) **PASS**

| Control | Verified |
|---------|----------|
| Dry-run requires `evidence_ref` | Yes |
| Same idempotency_key + `dry_run: false` after dry-run | **Blocked** |
| Live without `accounts_approved` | **Blocked** |
| `rejected` finalize | **Blocked** |
| Pending dry-run effective totals | **Unchanged** |

---

## 4. Automated validation — 436 differences

| Bucket | Count | Dot queue |
|--------|------:|-----------|
| Exception queue (priority 1) | **291** | [DOT_436_WORK_QUEUE.json](./BODYSHOP-INS-RECON-001_DOT_436_WORK_QUEUE.json) `phase_1_exception_queue` |
| Other review | **145** | `phase_2_review` |
| Heuristic “likely v3” | **48** | **Must** verify Gmail — not auto-approved |

**Regenerate:** `node scripts/insurance-recon-stage3-classify-diffs.mjs` → `node scripts/insurance-recon-dot-diff-work-queue.mjs`

**Insurer Σ impact (diff claims):** ICICI **6.18M** · Royal Sundaram **2.40M** · Tata AIG **1.17M** — see [STAGE3_MATCHER_DIFF_SUMMARY](./BODYSHOP-INS-RECON-001_STAGE3_MATCHER_DIFF_SUMMARY.json).

**Separators:** `validation_status` `BLOCKED_BY_EXCEPTION` vs `MANUAL_REVIEW_REQUIRED` vs `V3_ALIGNED_PENDING_ACCOUNTS`.

---

## 5. Stage 3 live correction readiness

| Gate | Status |
|------|--------|
| Dry-run matrix | **PASS** |
| Correction apply gates (DBL-0127) | **Applied + tested** |
| OAuth `insurance_recon:correct` | **Prepared** — [STAGE3_CORRECTION_AUTHORIZATION](./BODYSHOP-INS-RECON-001_STAGE3_CORRECTION_AUTHORIZATION.md) |
| Dot reconnect | **Not done** (by design) |
| Full row backup | **Deferred** |
| Accounts window + `approval_reference` | **PENDING** |

**Live correction GO:** **NO-GO** until Accounts approval + optional backup waiver + correct scope reconnect.

---

## 6. Stage 4 matcher v3 readiness

| Gate | Status |
|------|--------|
| Shadow inventory | **Complete** (436 classified) |
| Insurer / alias validation | **In progress** (Dot queue) |
| Activation procedure | [STAGE4_MATCHER_V3_ROLLBACK](./BODYSHOP-INS-RECON-001_STAGE4_MATCHER_V3_ROLLBACK.md) |
| Live `matcher_version` | **`v2`** |

**Matcher v3 GO:** **NO-GO** until exception queue + Accounts shadow sign-off.

---

## 7. Closed loop

[CLOSED_LOOP_RECON](./BODYSHOP-INS-RECON-001_CLOSED_LOOP_RECON.md) — Gmail → ingest → read-back → detect → propose → authorized correct → verify.

---

## 8. Operational continuity

| Item | Status |
|------|--------|
| W3c Phase B | **Ongoing** — use `node scripts/w3c-phase-b-monitor.mjs` |
| OAuth refresh failures | **0** (last runs) |
| Gmail / checkpoints / 15m | **Preserved** |
| Gmail worker | Phase C not deployed |

---

## 9. Remaining blockers

1. **Accounts** — correction window + approval_reference discipline  
2. **Dot** — execute [DOT_436_WORK_QUEUE](./BODYSHOP-INS-RECON-001_DOT_436_WORK_QUEUE.json) (291 exceptions first)  
3. **Platform** — deploy `insurance-recon-mcp` edge after DBL-0127 commit  
4. **Management** — full backup before live financial apply (or written waiver)  
5. **W3c formal close** — recommended ~7 Dec; preparatory work **not** blocked on date