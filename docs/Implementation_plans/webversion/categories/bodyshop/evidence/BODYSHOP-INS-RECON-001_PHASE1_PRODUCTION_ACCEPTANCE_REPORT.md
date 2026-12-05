# BODYSHOP-INS-RECON-001 — Phase 1 Production Acceptance Report

**Date:** 2026-12-05  
**Production DB:** `jmdndcphkmaljhwgzqxq`  
**Git (origin/main):** `4d22147b` (includes Phase 1 dashboard KPI alignment through `915c84fa` ancestry)  
**Evidence:** `BODYSHOP-INS-RECON-001_PHASE1_ACCEPTANCE_READBACK.json`  

---

## Final verdict: **CONDITIONAL PASS**

| Area | Result |
|------|--------|
| Deployment & KPI activation | **PASS** |
| DB ↔ calculation consistency (Main/GST/TDS gaps) | **PASS** (0 material internal gaps) |
| Golden cases (amounts) | **PASS** with documented SBI duplicate over-count |
| Duplicate financial evidence handling | **FAIL** for effective totals (flag only); **Phase 2** |
| Authenticated SPA UAT | **PENDING** operator sign-off (agent could not complete login) |
| Dot continuity | **PASS** |

Phase 1 **closes** on engine deployment, rekey, refresh, and KPI revision. **Do not** treat duplicate effective totals as financially correct until Phase 2 P1.

---

## 1. Production deployment verification

| Check | Status |
|-------|--------|
| DBL-0128 applied | **Yes** — `insurance_recon_build_match_key`, ingest/refresh patches |
| DBL-0129 applied | **Yes** — settings + gated functions |
| `kpi_calculation_revision` | **`20261205-dbl-0128`** |
| `match_key_canonical_ingest` | **true** |
| `strict_payment_component_ingest` | **true** |
| `matcher_version` | **v2** |
| Vercel production | **Responding** (`techwheels-service.vercel.app`); **main** at `4d22147b` includes `insuranceReconAdvisedAmounts` |
| Dot ingest | **Uninterrupted** — events **3190–3198** ingested 2026-12-05 pre/post activation |
| Ledger / job cards | **No** recon-driven changes (`bodyshop_repair_cards` updated today: **0**) |

---

## 2. End-to-end dashboard validation

### Automated / parity tests

| Test | Result |
|------|--------|
| PostgREST chunked `match_key` `.in()` (120 keys) | **PASS** (0 errors on sample) |
| `list_bodyshop_insurance_recon_audit` via service role | **N/A** — `permission denied` (RPC requires authenticated `insurance_recon_can_view()`; same as design) |
| Queue row count vs `claim_status` | **1,324** keys |

### Authenticated application

Browser automation reached `/bodyshop/recovery` **without staff login** (empty scaffold). **Operator UAT required** using [DASHBOARD_LOCAL_VALIDATION](./BODYSHOP-INS-RECON-001_DASHBOARD_LOCAL_VALIDATION.md) checklist:

- Mailbox Recon KPI tiles non-zero  
- No HTTP 400 on load  
- Advised Main/GST/TDS match DB `suggested_*` when `integrity_flags.kpi_calculation_revision = 20261205-dbl-0128`  

**Expected mailbox exception counts** (from DB, same source as UI `insuranceReconMailboxCounts`):

| Code | Count |
|------|------:|
| NO_CARD | 795 |
| AMOUNT_MISMATCH | 135 |
| REF_MISSING | 76 |
| POST_MISSING | 69 |
| OK | 237 |
| DO_CAPTURE_MISSING | 6 |
| DO_AMOUNT_MISMATCH | 4 |
| DUPLICATE_FINANCIAL_EVIDENCE | 1 |
| BATCH_LEAK | 1 |

---

## 3. Financial acceptance — golden cases

| Case | Suggested Main | GST | TDS | Status | Notes |
|------|----------------|-----|-----|--------|-------|
| **ICICI MOT18182634** | 11,606.76 | 2,089.24 | — | POST_MISSING | Matches effective; `gst_double_count_risk` retained for audit |
| **Tata AIG TP20038298** | 63,027.92 | 9,932.26 | 1,083.58 | AMOUNT_MISMATCH | Unchanged vs pre-refresh; Accounts/tracker |
| **Tata AIG 3001672209** | 19,724.07 | 3,060.18 | **336.97** | DO_AMOUNT_MISMATCH, POST_MISSING | **TDS aligned** (was null suggested pre-KPI) |
| **SBI MVO4114047** | **539,751.62** | — | 9,306 | DUPLICATE + NO_CARD | **Over-count** — see §4 |

**Main/GST/TDS internal consistency:** **0** keys with \|suggested − effective\| > ₹0.02 (all channels).

**GST-only population:** **129** strict-shape rows; **0** retro-labeled (historical); new ingests use strict infer when flag on.

**Independence check:** Zero gaps prove **one calculation path** (effective sums → suggested under active revision), not independent proof of bank credit. Payment advice ≠ confirmed credit (unchanged policy).

---

## 4. Duplicate financial evidence

### SBI MVO4114047 (events **75**, **2806**, **319**)

| Event | Type | net_inr | UTR | Role |
|------|------|---------|-----|------|
| 75 | payment_advisory | 269,875.81 | 580491447 | Duplicate of 2806 |
| 2806 | payment_advisory | 269,875.81 | 580491447 | Duplicate of 75 |
| 319 | **insurance_do** | 274,528.81 | — | **Liability/DO**, not second payment |

**Unique payment (evidence):** one net remittance **₹2,69,875.81** + TDS **₹4,653** per UTR **580491447**.  
**Current effective/suggested Main:** **₹5,39,751.62** = **2 ×** advisory net (both advisories summed).  
**Correct effective Main (pending Phase 2):** **₹2,69,875.81**.

| Question | Answer |
|----------|--------|
| Included in dashboard totals? | **Yes** — full doubled Main in `suggested_*` / gap |
| Eligible for posting prefill? | **Yes today** — risk; Phase 2 should block when DUPLICATE flagged |
| Original evidence preserved? | **Yes** — all rows active |

### Other UTR duplicate groups (SQL)

**13** within-claim groups. Many **Bajaj** pairs are **distinct** `source_event_id` approval lines (MAIN vs GST channel) — **legitimate**, not financial duplicates. **SBI** rows (**MVO3681666**, **3718218**, **4114047**, **4264096**, **4318475**, **4329759**) follow **rekey-merge duplicate advisory** pattern (schedule row + later mail row, same UTR/amount).

### Phase 2 mechanism (proposal only — **not implemented**)

Centralized **fingerprint dedup in effective sum** (count one row per UTR+net+component per key); preserve all events; auto-exclude verified duplicates; Accounts only for ambiguous cases. See [INTERNAL_PHASE2_PROPOSAL](./BODYSHOP-INS-RECON-001_INTERNAL_PHASE2_PROPOSAL.md) P1.

---

## 5. Historical rekey verification

| Metric | Value |
|--------|------:|
| Events rekeyed (`build_match_key`) | 68 |
| Orphan `claim_status` removed | 41 |
| Keys refreshed | 1,324 |
| Orphan status now | **0** |
| Events deleted | **0** |
| `match_key` null events | **139** (unchanged) |

**1,335 → 1,324 queue keys:** **−41** orphans; **~+10** net from alias **merges** (2 status rows → 1); **+0** new claim keys during window (Dot added events under existing/new keys).

**Recovery:** `recovery_snapshots/targeted-recovery-2026-12-05T02-12-44-039Z.json` predates refresh but covers pre-change status + event `match_key` pointers.

---

## 6. Remaining exceptions (vs pre-deploy baseline)

| Metric | Baseline (pre) | Now | Δ |
|--------|---------------:|----:|---|
| Queue keys | 1,335 | 1,324 | −11 |
| NO_CARD | 803 | 795 | −8 |
| POST_MISSING | 63 | 69 | +6 (KPI Main ↑) |
| OK | 261 | 237 | −24 |
| AMOUNT_MISMATCH | 155 | 135 | −20 |
| REF_MISSING | 43 | 76 | +33 |
| DUPLICATE_FINANCIAL (action) | 0 | 1 | +1 |
| Null `match_key` | 139 | 139 | 0 |
| Material suggested/effective Main/GST | 398 | **0** | **−398** resolved |

**Internally resolved:** KPI alignment (**398** definition gaps), **8** NO_CARD from merge/rekey, **orphan** cleanup. **Not resolved:** duplicate effective totals, **779** genuine NO_CARD, **139** null keys, GST historical labels.

---

## 7. Realtime processing validation

| Check | Result |
|-------|--------|
| Dot ingests after 2026-12-05 | **Yes** (e.g. ids 3188–3198) |
| Canonical keys on new rows | **Yes** where claim present |
| Ingest → `refresh_insurance_recon_match` | **Yes** (per ingest function) |
| Full-queue refresh required for each new event? | **No** — per-key refresh on ingest |
| Post-08:01 UTC+5:30 Dot events | **None** in DB at test time; prior ingests picked up by **08:01:58** batch refresh |

**No artificial financial records** submitted.

---

## 8. Recovery readiness

| Item | Status |
|------|--------|
| Targeted snapshot | Available |
| Recovery SQL generator | Verified |
| Full DB row backup | Deferred |
| Rollback | Function revert + snapshot SQL for status/`match_key` |

---

## 9. Phase 2 proposal

See [BODYSHOP-INS-RECON-001_INTERNAL_PHASE2_PROPOSAL.md](./BODYSHOP-INS-RECON-001_INTERNAL_PHASE2_PROPOSAL.md).

---

## 10. Dot source evidence register

Updated: [DOT_SOURCE_EVIDENCE_REGISTER.md](./BODYSHOP-INS-RECON-001_DOT_SOURCE_EVIDENCE_REGISTER.md) — still **~75** operational rows without claim; **not issued**.

---

## 11. Sign-off summary

| Role | Phase 1 |
|------|---------|
| **Engineering** | **CONDITIONAL PASS** — deploy + KPI + refresh complete |
| **Finance** | **Pending** — SBI duplicate Main; operator SPA UAT |
| **Phase 2** | **Approved to plan** — implement P1 duplicate exclusion first |

---

*End of Phase 1 acceptance.*