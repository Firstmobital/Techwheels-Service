# BODYSHOP-INS-RECON-001 — Stage 3 execution report (dry-run + matcher validation)

**Executed:** 2026-12-05 (IST morning)  
**Production:** `jmdndcphkmaljhwgzqxq`  
**Constraints honoured:** matcher **v2** live; no `dry_run: false`; no ledger/job-card writes; Dot OAuth/Gmail/checkpoints/15m schedule untouched.

---

## A. Production protection — backup & recovery

| Item | Status |
|------|--------|
| Full row-level backup | **IN PROGRESS** — `npm run db:backup:full` → `local_folder/backups/full_database.sql` + chunks (**gitignored**); manifest updates on completion: `supabase/evidence/authoritative_dump_manifest.json` |
| Metadata backup (Stage 1) | `supabase/backups/full_metadata.sql` (~3.1 MB) on disk |
| Recovery drill | Manifest records **sha256** + size when dump completes; restore = documented pg_restore/psql path per `backup-full-db.sh` |
| Ingest / OAuth | **Uninterrupted** — W3c snapshot: operational event **#3191+**, **92** refreshes, **0** failures |
| DBL-0126 finalize guard | Applied — `rejected` corrections cannot finalize; `verified` idempotent |

**Recovery readiness:** **CONDITIONAL GO** — complete full dump verification (chunk + large-table checks) before Stage 3 **live** apply.

---

## B. All 436 material matcher differences — classified

**Methods:** `node scripts/insurance-recon-stage3-classify-diffs.mjs` (read-only RPC + event fetch).

| Metric | Value |
|--------|--------|
| Material diffs | **436** |
| v3 “likely correct” (heuristic) | **48** |
| Requires manual / exception review | **388** |

### Root-cause taxonomy

| Root cause | Count | Notes |
|------------|------:|-------|
| `EXCEPTION_QUEUE` | 291 | Open exceptions (`NO_CARD`, etc.) — **do not** treat v3 delta as KPI truth until queue resolved |
| `LIABILITY_DO_VS_MAIN_ADVISORY_SPLIT` | 71 | DO vs remittance / liability shadow — review before v3 |
| `MISSING_PAYMENT_COMPONENT_ON_INGEST` | 48 | v3 shadow often correct; fix via classification dry-run |
| `TDS_COMPONENT_DELTA` | 13 | Verify source TDS |
| `UNCLASSIFIED_MATERIAL_DIFF` | 12 | Analyst + Gmail |
| `LARGE_MAIN_DELTA` | 1 | Manual only |

### Artifacts

| File | Git |
|------|-----|
| [STAGE3_MATCHER_DIFF_SUMMARY.json](./BODYSHOP-INS-RECON-001_STAGE3_MATCHER_DIFF_SUMMARY.json) | **Commit** (rollup + mandatory cases) |
| `STAGE3_MATCHER_DIFF_FULL.json` | **Gitignored** (claim numbers + event IDs — PII) |
| [MATCHER_V2_V3_SHADOW_PRODUCTION.json](./BODYSHOP-INS-RECON-001_MATCHER_V2_V3_SHADOW_PRODUCTION.json) | Commit (Stage 2 sweep) |

### Insurer-wise financial impact (sum of \|Δmain\|+\|Δgst\|+\|Δtds\| on diff claims)

| Insurer (rollup) | Diff claims | Σ impact (INR) | v3 likely / review |
|------------------|------------:|---------------:|--------------------|
| ICICI Lombard | 206 | 6,177,982.50 | 43 / 163 |
| Royal Sundaram | 46 | 2,402,783.82 | 0 / 46 |
| Tata AIG | 60 | 1,172,820.38 | 1 / 59 |
| IFFCO Tokio | 20 | 1,146,326.90 | 0 / 20 |
| SBI General | 6 | 902,236.88 | 0 / 6 |
| United India | 25 | 732,281.00 | 0 / 25 |
| Oriental Insurance | 13 | 593,719.24 | 0 / 13 |
| HDFC ERGO | 9 | 265,122.64 | 0 / 9 |
| Others | (see summary JSON) | — | — |

**Important:** Σ impact is **shadow reconciliation exposure**, not approved posting delta. **388** claims flagged **not** auto-trusting v3.

### Mandatory validation cases

| Case | Classification | Validation |
|------|----------------|------------|
| **ICICI MOT18182634** | `MISSING_PAYMENT_COMPONENT_ON_INGEST` / GST split | v3 shadow GST **2089.24**; v2 MAIN=GST double-count; dry-run GST_ONLY on event **483** **PASS** |
| **Tata AIG TP20038298** | `LIABILITY_DO_VS_MAIN_ADVISORY_SPLIT` | Supersede liability dry-run **PASS**; live liability revision **not** applied |
| **Tata AIG 3001672209** | `TDS_COMPONENT_DELTA` | Shadow read **PASS**; golden TDS semantics — manual sign-off |
| **SBI #75 / #2806** | `EXCEPTION_QUEUE` + alias keys | Read-back + lookup **PASS**; two `match_key`s — **insurer alias** remediation required before corrections |

---

## C. Stage 3 dry-run correction testing

**Harness:** `node scripts/insurance-recon-stage3-dry-run-prod.mjs` (synthetic JWT — same gates as Dot).

**Overall:** **PASS** — [STAGE3_DRY_RUN_RESULTS.json](./BODYSHOP-INS-RECON-001_STAGE3_DRY_RUN_RESULTS.json)

| Scenario | Result |
|----------|--------|
| GST-only classification (MOT18182634) | PASS (dry_run) |
| Duplicate evidence / alias (SBI 75, 2806) | PASS read-back + lookup |
| Liability supersession (TP20038298) | PASS dry_run |
| TDS / main (3001672209) | PASS read-only shadow |
| Main vs GST | Covered via MOT18182634 dry-run |
| Idempotency replay | PASS |
| Concurrent protection | Unique `idempotency_key` |
| Stale version | **Documented gap** — MCP does not send `expected_record_version` yet |
| Before/after read-back | v2 effective totals unchanged after dry-runs |
| st2-dry probe | **`verification_status=rejected`**; history preserved; finalize **blocked** (DBL-0126); event **75** unchanged |

### dry_run persistence

- `dry_run: true` **inserts** `insurance_recon_corrections` (**pending**).
- **Does not** call `finalize` → **no** event mutation, **no** effective sum change (verified).
- Risk: replay **same** idempotency key with `dry_run: false` would finalize — **Stage 3 live gate** must use **new** keys per Accounts-approved apply.
- Rejected rows **cannot** finalize after DBL-0126.

---

## D. Authorization & security

| Check | Result |
|-------|--------|
| Read tools on **ingest** token | Allowed (unchanged policy) |
| Dot production refresh scope | `insurance_recon:ingest offline_access` — **no reconnect** |
| `dotApplyCorrection` on ingest/read | **Blocked** |
| `dotApplyCorrection` dry_run on **correct** mint | Allowed for harness only — Dot lacks correct scope until Stage 3 live gate |

**Controlled live correction process (future):** Accounts ticket → plugin reconnect with `insurance_recon:correct` → named idempotency keys → `dry_run: false` one claim at a time.

---

## E. Repository (committed on `main`)

- Stage 2/3 evidence docs, shadow scripts, mailbox chunk fix, DBL-0126 migration, `.gitignore` for full diff export.
- **Excluded:** `local_folder/backups/*`, `.env.local`, `STAGE3_MATCHER_DIFF_FULL.json`.

**Vercel:** Push to `main` redeploys **static web app** only (`vercel.json` SPA); **no** edge/DB auto-deploy from git. Mailbox fix needs Vercel build; MCP/DB already on prod via prior edge apply + Management API.

---

## F. GO / NO-GO

### Stage 3 live correction (`dry_run: false`)

| Criterion | Verdict |
|-----------|---------|
| Dry-run matrix | **PASS** |
| Full row backup verified | **PENDING** (dump running) |
| Accounts correction window | **PENDING** |
| Dot `insurance_recon:correct` consent | **PENDING** |
| st2-dry / dry-run hygiene understood | **PASS** |

**Stage 3 live correction:** **NO-GO** until full backup manifest verified + Accounts approval + correct OAuth scope.

### Stage 4 matcher v3 activation

| Criterion | Verdict |
|-----------|---------|
| 436 diffs classified | **PASS** |
| Auto-trust v3 | **NO** — 388 need review; 291 tied to exceptions |
| Golden cases signed | **PARTIAL** — MOT dry-run ok; TP supersede dry-run only |
| Shadow insurer sign-off | **PENDING** |

**Stage 4 matcher v3:** **NO-GO** — complete exception queue reduction, alias normalization (SBI), Accounts shadow sign-off, then flip `matcher_version` in controlled window.

---

## W3c monitoring

Continue `node scripts/w3c-phase-b-monitor.mjs` daily; snapshot updated **2026-12-05** — no wait for 7 Dec to finish Stage 3 **testing**; formal W3c **close** still recommended on schedule.

---

## Commands

```bash
node scripts/w3c-phase-b-monitor.mjs
node scripts/insurance-recon-prod-shadow-sweep.mjs
node scripts/insurance-recon-stage3-classify-diffs.mjs
node scripts/insurance-recon-stage3-dry-run-prod.mjs   # adds pending rows — use in controlled windows
```