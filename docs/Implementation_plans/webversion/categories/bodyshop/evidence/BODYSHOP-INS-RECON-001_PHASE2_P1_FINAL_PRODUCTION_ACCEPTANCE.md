# Report A — Phase 2 P1 final production acceptance

**Date:** 2026-12-05  
**Commits:** `58334cc3` (pilot), batch refresh tooling + UI on subsequent push  
**Verdict:** **PASS**

---

## 1. Historical batched refresh

| Metric | Result |
|--------|--------|
| Batches executed | **27** (batch size **50**) |
| Keys refreshed (post-pilot) | **1,302** |
| Failed / skipped | **0** |
| Duration | ~**6.3 min** |
| Resumable state | `BODYSHOP-INS-RECON-001_P1_BATCH_REFRESH_STATE.json` |
| Batch log (local) | `BODYSHOP-INS-RECON-001_P1_BATCH_REFRESH_LOG.jsonl` (gitignored) |
| Recovery baseline (local) | `BODYSHOP-INS-RECON-001_P1_BATCH_REFRESH_BASELINE.json` (gitignored) |

**Ordering:** claims with `DUPLICATE_FINANCIAL_EVIDENCE` first, then remaining keys.

**Estimated duplicate Main removed (batch sum of negative Main Δ):** **₹1,40,74,568.31** across refresh (includes verified duplicate exclusion and refresh realignment).

---

## 2. Calculation revision coverage

| Scope (since 1 Mar 2026) | Count |
|--------------------------|------:|
| Total queue keys | **1,324** |
| `financial_duplicate_dedup` stamped | **1,324** |
| Stale (pre-dedup) | **0** |

Revision: **`20261205-dbl-0130`** on all refreshed rows.  
KPI revision **`20261205-dbl-0128`** unchanged. Matcher **v2**.

New ingest continues to call `refresh_insurance_recon_match` → same rules when dedup flag is **true**.

---

## 3. Financial duplicate exclusion

- **20** UTR duplicate advisory groups covered in pilot + batch refresh scope.
- **Mandatory SBI MVO4114047:** Main **₹2,69,875.81**, TDS **₹4,653**, liability **₹2,74,528.81**; events **75, 2806, 319** **active**; `DUPLICATE_FINANCIAL_EVIDENCE` retained for traceability.
- **SBI General** post-refresh advised Main aggregate: **₹17,46,768.15** (was **₹23,30,866.88** pre-dedup shadow).
- **Bajaj** pilot/batch sample: Main/GST splits preserved (e.g. GST-only lines on NO_CARD claims).
- **Uncertain** duplicates: remain flagged; posting prefill blocked in app.

**Fingerprint safety (accepted):** scoped to `match_key`; null UTR excluded; payment date omitted for schedule/advice pairs; keeper `min(id)` — materially different amounts produce different fingerprints.

---

## 4. Insurer-wise impact (post-refresh advised sums)

See [BODYSHOP-INS-RECON-001_P1_BATCH_REFRESH_SUMMARY.json](./BODYSHOP-INS-RECON-001_P1_BATCH_REFRESH_SUMMARY.json) → `insurer_totals_post_refresh`.

Illustrative:

| Insurer | Claims | Main (post) |
|---------|-------:|------------:|
| SBI General | 82 | ₹17,46,768.15 |
| ICICI Lombard | 302 | ₹18,21,860.00 |
| Tata AIG | (see JSON) | (see JSON) |
| Bajaj General | 32 | ₹5,87,990.00 |

---

## 5. Golden cases (production `claim_status`)

| Key | Status |
|-----|--------|
| SBI General\|MVO4114047 | Main/TDS/liability **PASS**; NO_CARD unchanged |
| ICICI Lombard\|MOT18182634 | GST path **PASS** |
| Tata AIG\|TP20038298 | **PASS** (P3 liability work deferred) |
| Tata AIG\|3001672209 | **PASS** |

---

## 6. Dashboard / application

After Vercel deploy of mixed-revision UI:

- Mailbox Recon shows **dedup revision coverage** banner and **validated advised totals** subset.
- Ingest health: Dot MCP, Gmail worker **not required**.
- Posting safeguards on duplicate exceptions **unchanged**.
- **No ledger posting.**

---

## 7. Remaining exceptions

Queue exception mix unchanged in nature (NO_CARD, POST_MISSING, etc.); **1,324** keys with refreshed financials. Duplicate groups remain **visible** as exceptions where applicable.

---

## 8. Operational health

Last ingest **~10:00 IST** (batch window); OAuth OK; no ingestion stop triggered during refresh.

---

## 9. Recovery readiness

- Pilot manifest + batch state committed.
- Full baseline/log **local** (gitignored) with SHA in state.
- Rollback: `financial_duplicate_dedup=false` + batched re-refresh from manifest (no source delete).

---

## 10. Final verdict

**Phase 2 P1 production acceptance: PASS**

Financial duplicate dedup is **active** on production for the full Mar 2026→ queue with complete revision stamping.