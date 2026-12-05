# BODYSHOP-INS-RECON-001 — Phase 1 Production Readiness Report

**Date:** 2026-12-05  
**Repo:** `dbf09f23` (+ DBL-0128 `kpi_calculation` metadata amendment in working tree)  
**Production:** read-only validation only — **DBL-0128 not applied**  
**Evidence artifacts:** `BODYSHOP-INS-RECON-001_PHASE1_*.json` in this folder  

---

## Executive recommendation

| Decision | Recommendation |
|----------|----------------|
| Apply DBL-0128 to production | **CONDITIONAL GO** — staged activation (§10); not a single big-bang without rekey plan |
| Production-wide `refresh_insurance_recon_match_all` | **GO only after** Step 1 migration + rekey script reviewed |
| Matcher v3 / Dot correct / live corrections | **NO-GO** (unchanged) |
| Frontend `effective_*` preference (deployed) | **ACKNOWLEDGE** — already shifts mailbox display pre-0128 (§8); align labels or complete refresh promptly after migration |

---

## 1. DBL-0128 technical review

### Functions modified

| Function | Change |
|----------|--------|
| `normalize_insurer_for_recon` | Indirect — new alias rows |
| `insurance_recon_build_match_key` | **New** — canonical `match_key` |
| `insurance_recon_infer_payment_component` | Stricter `GST_ONLY` (advisory + net≈gst≥99%) |
| `ingest_insurance_recon_event` | Raw `insurer` preserved; canonical `match_key`; infer component on insert |
| `refresh_insurance_recon_match` | Effective sums drive `suggested_*` + exception thresholds; invoice from `payload`; duplicate-financial flag; `integrity_flags.kpi_calculation*` |

### Tables / records affected

| Object | Impact |
|--------|--------|
| `insurance_recon_insurer_aliases` | Upsert ~20 alias keys |
| `insurance_recon_events` | **No row rewrite** in migration; **new ingests** only |
| `insurance_recon_claim_status` | Updated **only when** `refresh_insurance_recon_match` runs |
| All other tables | **None** |

### Ingestion behavior (realtime)

| Before | After 0128 apply |
|--------|------------------|
| `match_key = raw_insurer \| claim_norm` | `match_key = canonical_insurer \| claim_norm` when insurer+claim present |
| Raw insurer sometimes overwritten in old paths | **Raw insurer always stored** |
| `payment_component` infer (0123) | Stricter GST_ONLY infer |

**Yes — applying 0128 alone changes financial behavior for newly ingested evidence** before historical refresh: each ingest still calls `refresh_insurance_recon_match`, which will use **post-0128** refresh logic (effective-based `suggested_*`, duplicate flag, invoice resolve). Historical rows unchanged until refresh/rekey.

### Financial calculations

- **Raw sums** still computed for `integrity_flags.gst_double_count_risk` only.
- **Posted suggestions / exceptions** use `sum_insurance_recon_effective_component` (already on prod since DBL-0122) for Main/GST/TDS after refresh.
- **DO / liability** unchanged functions (`_insurance_recon_effective_mail_do`, `insurance_recon_effective_liability_inr`).

### Claim matching

- Invoice fields from `payload` (`invoice_number` / `invoice_no` / `invoice`) passed to `resolve_bodyshop_card_for_recon`.
- No change to resolver SQL; no vehicle-only multi-claim matching added.

### Dashboard / posting suggestions

- DB `suggested_*` aligns to effective after refresh.
- SPA (`loadInsuranceReconGapRows`) already prefers `effective_*` when set (**§8**).
- `buildReconDoPaymentPrefill` uses gap rows → follows same advised amounts.

### Historical vs realtime

| Path | Effect of 0128 without refresh |
|------|--------------------------------|
| New Dot ingests | New match_key rules + new refresh math immediately |
| Existing `match_key`s | Stale `suggested_*` until refresh |
| Split alias keys (SBI, ACKO) | Remain split until **rekey** (§7) |

### Migration / rollback risks

| Risk | Mitigation |
|------|------------|
| Replace `ingest_*` / `refresh_*` | Roll back to 0123 function bodies |
| Alias upserts | Reversible; no deletes |
| Concurrent ingest during migration | Brief DDL lock on `CREATE OR REPLACE`; ingest retries |
| Refresh not run | **Split-brain**: UI shows `effective_*`, DB `suggested_*` differs — already true today |
| Full row backup deferred | Rollback relies on function revert + optional metadata backup; **cannot** restore mass `claim_status` without refresh re-run |

---

## 2. Matcher version integrity

### Why `matcher_version_used` stays `v2`

- `insurance_recon_matcher_version()` setting remains **`v2`** by policy (no matcher v3 activation).
- Phase 1 **does not** change exception priority, card resolution algorithm, or posting line queries — it changes **which numeric inputs** feed those rules (effective component sums instead of raw `net_inr` sum).

### Auditable recording (amendment)

To avoid silent KPI logic under label `v2`, DBL-0128 now sets on every refresh:

```json
integrity_flags: {
  "kpi_calculation": "effective_component_sums",
  "kpi_calculation_revision": "20261205-dbl-0128",
  "matcher_setting": "v2"
}
```

**Interpretation:** `matcher_version_used = v2` = **exception/matcher generation**; `kpi_calculation_revision` = **financial aggregation rule set**. Matcher v3 remains a separate, unactivated flag.

---

## 3. Complete financial simulation (read-only)

**Method:** For all **1,335** queue keys (`last_event_at ≥ 1 Mar 2026`), compare existing `suggested_*` vs proposed (= stored `effective_*`, which 0128 refresh copies into `suggested_*`). Posted lines from `bodyshop_settlement_lines`. **No production writes.**

Full per-claim rows: `BODYSHOP-INS-RECON-001_PHASE1_FINANCIAL_SIMULATION.json`.

### Aggregate Main deltas (₹)

| Measure | INR |
|---------|-----|
| **Sum of absolute ΔMain** (per claim) | **1,45,21,888.84** |
| **Signed net ΔMain** (sum per claim) | **+1,37,80,088.00** |
| Sum of positive ΔMain only | +1,41,50,988.42 |
| Sum of negative ΔMain only | −3,70,900.42 |

### Explaining ₹1.45 crore **absolute** Main difference

- This is **Σ \|Δmain\| across 436 keys**, not net P&L impact.
- **Signed net** (~**+1.38 Cr**) is the directional change in summed Main advice if every key moved from raw-sum `suggested_main` to effective Main.
- **398 / 436** material keys classify as **`definition_gst_channel_split`** (integrity flag `gst_double_count_risk`): v2 **`suggested_main`** often equals **sum of `net_inr`**, incorrectly including **GST-only-shaped rows** and sometimes **excluding MAIN** where component logic allocates across events (e.g. **ICICI MOT18182634**: suggested main ₹2,089 vs effective main ₹11,606 — **GST unchanged** at ₹2,089).
- **Not** primarily new money from Dot; **reconciliation definition** aligning Main channel with DBL-0120 component rules already used in `effective_*`.
- **DO / liability** unchanged in simulation where both sides read the same `effective_liability_inr` / mail DO columns.
- **Outstanding Main gap** (summed advised − posted): **₹26,99,004 → ₹31,18,665** (+**₹4,19,662**) if effective Main used — expected when Main advice increases on GST-split claims.

### GST / TDS / status

| Channel | Material keys |
|---------|----------------|
| Main | 436 |
| GST | 38 (subset; many GST splits already aligned) |
| TDS | e.g. Tata AIG 3001672209: `suggested_tds` null vs effective ₹336.97 — refresh fixes suggestion, not new evidence |

**Posting / action_code:** Most status codes unchanged where thresholds already used effective via split fields; keys moving from understated Main may **retain or worsen** `POST_MISSING` / `AMOUNT_MISMATCH` (intended — surfaces true gap).

### Insurer coverage

All insurers with queue keys appear in simulation `by_insurer`; top absolute Main impact: **ICICI Lombard**, **Royal Sundaram**, **Tata AIG**, **IFFCO Tokio**, **SBI General** (see JSON).

---

## 4. NO_CARD root cause (all 803)

Artifact: `BODYSHOP-INS-RECON-001_PHASE1_NOCARD_ROOT_CAUSE.json`.

| Cause | Count | Internally resolvable |
|-------|------:|----------------------:|
| Genuinely unavailable job card (no tracker claim match) | **779** | No |
| Insurer alias mismatch (peer `match_key` same claim) | **21** | Yes (rekey + refresh) |
| Job card matching defect (claim exists in tracker, resolver miss) | **3** | Yes (invoice/refresh fix — verify each) |
| Claim / vehicle / invoice / ambiguous | **0** in this pass | — |

**Conclusion:** **~97%** of NO_CARD is **missing bodyshop repair card** for the normalized claim, not Dot extraction. **24** keys flagged internally resolvable without forcing uncertain matches.

---

## 5. Missing `match_key` (all 139 events)

Artifact: `BODYSHOP-INS-RECON-001_PHASE1_NULL_MATCH_KEY.json`.

| Bucket | Count |
|--------|------:|
| Hints in payload / subject / related fields (internally recoverable **if** policy allows re-ingest/repair) | **60** |
| No recoverable claim identifier in DB row | **79** |

Includes **smoke/test** source ids (e.g. `w1-smoke-batch-001`) — operational subset smaller.

**Dot evidence requests (ingest only, not financial reconciliation):** For the **~79** rows with no claim in stored fields, request **claim number or explicit match_key** on insurer advice rows (batch-control rows may remain intentionally null).

---

## 6. GST + financial duplicate validation

### GST strict shape (129 rows)

Artifact: `BODYSHOP-INS-RECON-001_PHASE1_GST_VALIDATION.json`.

| Finding | Value |
|---------|------:|
| Strict GST-shaped advisories | **129** |
| `payment_component` null | **129** |
| Explicit `GST_ONLY` | **0** |

**Text “GST” in notes/subject:** sparse in automated scan — **amount shape dominates**.

**Evidence assessment:** For **`payment_advisory`** with **Dot-populated `gst_inr`** and **insurer advice** evidence, classification is **structured extraction evidence**, not amount equality alone. **Recommendation:** adopt 0128 infer for new ingests; on historical refresh, review **sample of 10** strict-shape rows without `gst_inr` before inferring. Combined Main+GST (net ≫ gst) **not** inferred as GST_ONLY.

### Financial duplicates

Artifact: `BODYSHOP-INS-RECON-001_PHASE1_DUPLICATE_FINANCIAL.json`.

| Metric | Value |
|--------|------:|
| Duplicate UTR+amount+component **within same `match_key`** | **8 groups** |
| Groups with **distinct `source_event_id`** | **8** (forwarded/repeat advisories — **flag**, do not auto-exclude from sums) |

**SBI 75 vs 2806:** Different `match_key`s (`SBI General|` vs `SBI General Insurance|`) — duplicate rule does **not** merge across keys; **alias rekey** required. Event 75: main payment + TDS; 2806 on split key — regression case for rekey + optional manual duplicate review.

**Legitimate separate payments:** Rule is **per match_key** + full amount tuple; same UTR on **different claims** not flagged.

---

## 7. Historical rekeying and refresh safety

### Proposed mechanism (not in 0128 — separate controlled script)

1. **Discover** groups: same `claim_norm`, multiple insurer prefixes where `normalize_insurer_for_recon(raw) = canonical`.
2. **Select canonical `match_key`** per group (canonical insurer prefix).
3. **`UPDATE insurance_recon_events SET match_key = canonical`** only where `insurance_recon_build_match_key(insurer, claim_norm)` matches target; **never** change `source_event_id`, amounts, or `insurer` raw text.
4. **`refresh_insurance_recon_match(canonical_key)`**.
5. **Orphan `claim_status` rows** for old keys: delete only after verifying zero events reference old key (admin RPC; audit log).

### Safety properties

| Concern | Control |
|---------|---------|
| Duplicate claims | One canonical key per insurer+claim_norm |
| Stale `claim_status` | Explicit orphan cleanup after event rekey |
| Source evidence | Event rows preserved; only `match_key` pointer changes |
| Job card associations | Re-resolved on refresh; `repair_card_id` updated |
| Correction history | Corrections reference `event_id`; unaffected |
| Double-count | Effective sums dedupe by event row, not by forward count; duplicate **flag** only |
| Idempotency | `refresh_insurance_recon_match` is upsert — repeated runs stable |
| Concurrent ingest | Ingest + refresh per key in same transaction path — rekey window should be **low-traffic** or pause ingest briefly |

---

## 8. Dashboard consistency

| Surface | Behavior today (post-`dbf09f23`) |
|---------|--------------------------------|
| Mailbox recon advised columns | **`effective_*` preferred** over `suggested_*` when populated |
| Integrity panel | Shows **`effective_*`** and `matcher_version_used` |
| DB `suggested_*` (pre-refresh) | Often **lower** Main (raw sum) |

**Yes — deployed frontend can already show different Main/GST than legacy `suggested_*` in DB** for **398+** keys where `effective_main` is set. That is **effective_component rules already persisted on claim_status**, not matcher v3.

**Risk:** Users may treat mailbox as finalized while DB KPI exports use `suggested_*`. **Mitigation:** apply 0128 + refresh to align `suggested_*`, and/or show `integrity_flags.kpi_calculation_revision` in UI (future).

**Posting prefill:** Uses gap advised amounts → aligned with effective preference.

---

## 9. Mandatory regression cases

Artifact: `BODYSHOP-INS-RECON-001_PHASE1_GOLDEN_REGRESSION.json`.

| Case | Existing → proposed Main | Status / notes |
|------|-------------------------|----------------|
| **ICICI MOT18182634** | ₹2,089 → **₹11,607**; GST flat ₹2,089 | POST_MISSING; liability ₹13,696 unchanged — **definition correction** |
| **Tata AIG TP20038298** | No Main change | AMOUNT_MISMATCH — revised liability / posting judgment **(3)** |
| **Tata AIG 3001672209** | Main/GST unchanged; **TDS** suggested null → **₹336.97** | DO_AMOUNT_MISMATCH + POST_MISSING |
| **SBI MVO4114047 (75)** | Unchanged on this key | NO_CARD; **2806 on split key** — rekey case |
| GST-only (129 population) | Main ↓ on affected keys when refresh runs | Infer + effective sum |
| Combined payments | No GST_ONLY infer when net ≫ gst | Unchanged |
| Duplicate advisories | 8 flagged groups | Exception only |
| Null `match_key` | 139 | See §5 |

Local SQL: `supabase/sql_checks/insurance_recon_phase1_regression.sql` after dev apply.

---

## 10. Controlled deployment proposal

### Staged activation (recommended)

| Step | Action | Financial exposure |
|------|--------|-------------------|
| **0** | Pre-checks (below) | None |
| **1** | Apply **DBL-0128** (functions + aliases) | **New ingests only** use new rules |
| **2** | Deploy UI label tweak (optional): show KPI calc revision | Low |
| **3** | **Controlled rekey** (SBI/ACKO/New India alias peers) off-peak | Merges event groups; no amount edits |
| **4** | **Batched refresh** `refresh_insurance_recon_match` / `refresh_insurance_recon_match_all(since)` admin | Updates `suggested_*` + exceptions |
| **5** | Post-validation scripts + golden cases | Read-only |
| **Defer** | Matcher v3, corrections, ledger posts | — |

**Alternative:** Applying steps 1+4 together in one window — simpler but higher blast radius.

### Pre-deployment checks

- Confirm `insurance_recon_matcher_version() = v2`
- Run `insurance-recon-phase1-full-validation.mjs` snapshot (baseline JSON archived)
- Verify Dot ingest smoke on staging with 0128
- Confirm Vercel commit for mailbox effective preference

### Monitoring

- Ingest error rate / read-back failures
- Count `integrity_flags.kpi_calculation_revision`
- `material_diff_keys` → target **0** after refresh
- Duplicate exception rate (should be **≤8** groups initially)

### Rollback

1. Redeploy 0123 function definitions for ingest + refresh  
2. Re-run refresh to restore prior `suggested_*` semantics (if needed)  
3. **Cannot** fully restore claim_status without backup — metadata backup only (deferred full row backup)

---

## 11. Regression test results

| Test | Result |
|------|--------|
| Read-only financial simulation (1,335 keys) | **PASS** — artifacts generated |
| NO_CARD classification (803) | **PASS** |
| Null `match_key` (139) | **PASS** |
| GST 129 / duplicate 8 groups | **PASS** |
| Golden JSON | **PASS** |
| Local SQL regression | **PENDING** — requires dev DB with 0128 applied |

---

## 12. GO / NO-GO summary

| Item | GO / NO-GO |
|------|------------|
| Staged **DBL-0128** apply + rekey plan + batched refresh | **CONDITIONAL GO** |
| Single-step prod apply + immediate full refresh without rekey review | **NO-GO** |
| Matcher v3, live corrections, Dot scope expansion | **NO-GO** |
| Accept frontend effective-first display without DB refresh plan | **NO-GO** (operational inconsistency) |

**Objective:** Permanent accurate backend processing of Dot evidence — Phase 1 aligns **published KPIs** with **effective component rules** already computed on production, fixes **ingest identity** for aliases, and surfaces **duplicate** / **GST** risks without assigning matcher deltas to Dot.

---

*Submitted for approval before production execution.*