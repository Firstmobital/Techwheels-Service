# BODYSHOP-INS-RECON-001 — Controlled execution report (Phase 1)

**Date:** 2026-12-05  
**Approval:** Conditional production approval acknowledged  
**Production DB:** `jmdndcphkmaljhwgzqxq` — **DBL-0128/0129 not yet applied** (agent lacks Supabase migration permission; ops must apply)  

---

## 1. Pre-deployment safety — **COMPLETE (read-only)**

| Check | Result |
|-------|--------|
| Matcher setting | `v2` |
| KPI revision (pre-0129) | `not_set` → defaults to `legacy_raw_sum_v2` after 0129 |
| Queue `claim_status` keys | **1,335** |
| Operational events since 1 Mar 2026 | **3,197** |
| Exception distribution | NO_CARD **803**, AMOUNT_MISMATCH **155**, POST_MISSING **63**, OK **261**, … |
| Material suggested vs effective (Main/GST **> ₹0.02**) | **398** keys |
| Golden case baselines | Captured in `recovery_snapshots/pre-dbl0128-baseline-*.json` |
| Targeted recovery snapshot | **1,335** claim_status + **3,058** events — `targeted-recovery-*.json` |
| Recovery SQL generation | **PASS** — `insurance-recon-recovery-verify.mjs` → `.recovery.sql` (demonstrable restore of status + `match_key`) |
| Full row DB backup | **Deferred** (per management) |
| Metadata backup | Preserve existing process |

**Recovery blocker:** None — targeted restore demonstrated for affected queue scope.

---

## 2. Calculation activation control — **IMPLEMENTED (repo)**

**Migration DBL-0129** adds settings (defaults safe):

| Setting | Default | Purpose |
|---------|---------|---------|
| `kpi_calculation_revision` | `legacy_raw_sum_v2` | Financial KPI / exception thresholds |
| `match_key_canonical_ingest` | `false` | Canonical `match_key` on ingest |
| `strict_payment_component_ingest` | `false` | 0128 GST infer on ingest |

**Activation sequence (ops):**

1. Apply **0128** + **0129** (flags remain legacy).
2. **Rekey** batches (canonical ingest **off**).
3. Enable `match_key_canonical_ingest` = `true`.
4. Enable `strict_payment_component_ingest` = `true` (GST infer on **new** rows only with evidence rules).
5. Set `kpi_calculation_revision` = `20261205-dbl-0128`.
6. Pilot **refresh** golden keys → verify → batched refresh.

**Auditing:** `integrity_flags.kpi_calculation_revision` on each refresh; `matcher_version_used` remains **v2**.

**Frontend (pending deploy):** Mailbox advised amounts use **approved revision only** (`insuranceReconAdvisedAmounts`) — no shadow effective display while legacy.

---

## 3. DBL-0128 apply — **PENDING OPS**

Apply in order:

1. `20261205150000_insurance_recon_phase1_engine_DBL_0128.sql`
2. `20261205160000_insurance_recon_phase1_activation_gates_DBL_0129.sql`

Post-apply verify (SQL):

- `SELECT insurance_recon_kpi_calculation_revision();` → `legacy_raw_sum_v2`
- `ingest_insurance_recon_event` / `refresh_insurance_recon_match` exist
- Dot MCP unchanged; OAuth unchanged

---

## 4–9. Rekey / recoverable / GST / duplicates / batched refresh — **PENDING** (after migration)

| Work item | Tool / artifact |
|-----------|-----------------|
| Rekey plan | `node scripts/insurance-recon-controlled-rollout.mjs plan-rekey` → `REKEY_BATCH_PLAN.json` |
| Pilot refresh | `refresh-pilot` (dry-run default; `--apply` after KPI flag on) |
| NO_CARD 21+3 internal | Investigate post-rekey + invoice resolve; no job card edits |
| 60 null-key hints | Internal repair scripts — evidence-gated |
| 129 GST-strict | Activate strict ingest + refresh; **do not** GST_ONLY without `gst_inr` + advisory type |
| 8 duplicate groups | Exception flag only; SBI 75/2806 after rekey |

---

## 10. Golden cases — baseline captured

See baseline JSON. Expected post-KPI-activation (from readiness sim):

- **ICICI MOT18182634:** Main suggestion **₹11,606.76** (GST **₹2,089.24** unchanged)
- **Tata AIG TP20038298:** Unchanged amounts; AMOUNT_MISMATCH remains (Accounts)
- **Tata AIG 3001672209:** TDS suggestion **₹336.97** when KPI active
- **SBI 75 / 2806:** Merge keys then duplicate review

---

## 11. Dashboard alignment — **CODE READY**

After Vercel deploy of `insuranceReconAdvisedAmounts` fix: legacy KPI shows `suggested_*` only until `integrity_flags.kpi_calculation_revision = 20261205-dbl-0128`.

---

## 12. Dot source evidence register

**Separate doc:** [DOT_SOURCE_EVIDENCE_REGISTER](./BODYSHOP-INS-RECON-001_DOT_SOURCE_EVIDENCE_REGISTER.md) — **~75–79** operational rows; **not issued**.

---

## 13. Rollback / recovery

1. Restore from `targeted-recovery-*.recovery.sql` (claim_status + event `match_key`).
2. Revert functions to DBL-0123 bodies.
3. Reset settings to `legacy_raw_sum_v2`.
4. **Limitation:** No full-row backup — events not in snapshot unchanged; Dot ingests during rollback preserved by not deleting events.

---

## 14–15. Restrictions & continuity

Unchanged: no matcher v3, no Dot `correct`, no ledger/job card changes, Dot ingest uninterrupted.

---

## 16. 398 vs 436 reconciliation

| Metric | Definition | Count |
|--------|------------|------:|
| **398** | \|ΔMain\| > 0.02 **or** \|ΔGst\| > 0.02 (`suggested_*` vs `effective_*`) | Baseline + readiness |
| **436** | Above **or** \|ΔTds\| > 0.02 (e.g. Tata 3001672209) | Full financial simulation JSON |

Same snapshot boundary: **1,335** keys, `last_event_at ≥ 1 Mar 2026 IST`.

---

## GO / NO-GO

| Step | Status |
|------|--------|
| Pre-deploy baseline + targeted recovery | **GO** |
| Apply 0128+0129 with defaults | **GO** (ops execution) |
| Enable KPI + pilot refresh | **GO** after apply |
| Full batched refresh | **GO** after pilot pass |
| Dot evidence register issuance | **HOLD** until register review |
| Phase 2 / matcher v3 | **NO-GO** |

---

## Proposed Phase 2 (preview)

Effective liability supersession, historical `payment_component` backfill with evidence review, Accounts approval table, exception register UX, controlled `payment_component` on historical rows without amount-only GST_ONLY.