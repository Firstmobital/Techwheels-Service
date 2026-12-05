# Report B — Remaining Phase 2 development and readiness

**Date:** 2026-12-05 (updated after Bajaj Dot verification)  
**Status:** P1 **closed** on production; **Bajaj OC2269** `SOURCE_VERIFIED_PENDING_INGEST_APPROVAL`; local P2–P8 **continuing** (DBL-0140/0141 — **not** production)

---

## 1. Implemented / reused (P1 complete on production)

| Component | Reuse |
|-----------|--------|
| `sum_insurance_recon_effective_component` | Main/GST/TDS/liability effective sums |
| `refresh_insurance_recon_match` | Matcher v2 + dedup stamp |
| `ingest_insurance_recon_event` | Auto-refresh on ingest |
| `insurance_recon_financial_duplicate_fingerprint` | P1 dedup |
| App: `insuranceReconAdvisedAmounts`, mailbox UX, ingest health | Dashboard parity |

---

## 2. Local development started (P2–P8)

| Phase | Deliverable (repo) | Prod |
|-------|-------------------|------|
| **P2 GST classification** | Table `insurance_recon_payment_component_classifications` + **`insurance_recon_record_payment_classification`** (DBL-0141); deferred GST tranche rules (Bajaj OC2269) | **OFF** (local/docker only) |
| **P3 DO / liability supersession** | Table `insurance_recon_liability_versions` | **OFF** |
| **P4 Outstanding** | RPC stub `insurance_recon_outstanding_preview` | **OFF** |
| **P5 Partial/supplementary** | Design in [INTERNAL_PHASE2_PROPOSAL](./BODYSHOP-INS-RECON-001_INTERNAL_PHASE2_PROPOSAL.md); implement atop effective sums | **OFF** |
| **P6 Auto recalc** | Ingest already refreshes; extend triggers for correction/supersession | **OFF** |
| **P7 Accounts approval** | Table `insurance_recon_accounts_approvals` | **OFF** |
| **P8 Exception automation** | Classifier map in app + future RPC | **OFF** |

Migration: `supabase/migrations/20261205200000_insurance_recon_phase2_dev_scaffold_DBL_0140.sql`  
Apply only via local Docker reset / dev project until phase-specific GO.

---

## 3. Required migrations (planned)

| ID | Phase | Summary |
|----|-------|---------|
| DBL-0140 | scaffold | Tables + outstanding preview (dev) |
| DBL-0141+ | P2 | Backfill GST classifications + RPC |
| DBL-0142+ | P3 | Effective liability supersession + Tata AIG TP20038298 regression |
| DBL-0143+ | P4 | Authoritative `insurance_recon_outstanding` |
| DBL-0144+ | P7 | RLS + `approve_insurance_recon_posting` RPC |

---

## 4. Business rules (summary)

- **P2:** Classify from evidence type, GST amount vs net, insurer patterns — not amount equality alone.
- **P3:** Latest DO **not** auto-wins; supersession requires evidence link; **TP20038298** regression mandatory.
- **P4:** Advice ≠ bank credit; batch ≠ claim allocation without claim-level proof.
- **P5:** Distinct fingerprints for installments; dedup only verified duplicates.
- **P7:** `auth.uid()` + module permission; reject client `accounts_approved` flags.

---

## 5. Regression / shadow (local + read-only prod)

**Golden:** ICICI MOT18182634, Tata AIG TP20038298 & 3001672209, SBI MVO4114047, all duplicate groups, Bajaj Main/GST, partial/revised/out-of-order fixtures, **Bajaj OC271401187000002269 two-tranche** (phase-A missing Oct insurer; phase-B **Dot canonical** MAIN without top-level `gst_inr` → effective Main **20659**, GST **3794**, TDS **423**; matcher **v2** + dedup **20261205-dbl-0130**).

**Scripts:** `insurance-recon-regression.mjs` — **15/15 PASS** (2026-12-05, post Dot canonical fixture change); `compare-dot-bajaj2269-verification.mjs`; `insurance-recon-phase2-p1-shadow.mjs`.

**P2 insurer rule (Bajaj, documented for Dot/backend):** Nov GST release rows — `Remarks = GST PAID`, amount in **Payment Amt**, **Service Tax Gst** / **Tds Amount Gst** zero → classify **GST_ONLY** (not amount-equality inference). Oct MAIN ingest omits monetary `gst_inr`; preserve workbook GST in `payload.source_workbook`.

**P1 prod shadow:** PASS (documented in P1 pilot + batch summary).

---

## 6. Financial impact (P2–P8 preview)

No production financial rule changes until per-phase activation. P3/P4 may shift **outstanding** and **liability** KPIs without altering stored source events.

---

## 7. Gaps

- P2 historical backfill job for 129 GST-strict candidates.
- P3 TP20038298 liability revision model.
- P4 unified outstanding vs mailbox gap columns.
- P7 UI wiring to server approval RPC.
- P8 auto-resolve only high-confidence internal cases.

---

## 8. Proposed production activation sequence

1. ~~P1 dedup pilot + batch refresh~~ **DONE**  
2. P2 shadow on GST classifications → pilot insurers → batch classify (read-only flag)  
3. P3 liability shadow → pilot → refresh  
4. P4 outstanding RPC → dashboard switch (feature flag)  
5. P5–P6 payment logic → ingest regression  
6. P7 Accounts approval → posting gate  
7. P8 exception workflows  

Each step: targeted recovery snapshot → flag → pilot keys → batched refresh → acceptance report.

---

## 9. GO / NO-GO

| Item | Recommendation |
|------|----------------|
| P1 production | **GO** (complete) |
| Apply DBL-0140+ to production | **NO-GO** until phase validation |
| Matcher v3 / Dot correct / ledger post | **NO-GO** |

---

## 10. Dot

Register updated in repo; **not issued**. Dot remains ingest-only.