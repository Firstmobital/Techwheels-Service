# BODYSHOP-INS-RECON-001 — Phase 2 P1 implementation report

**Date:** 2026-12-05  
**Scope:** Centralized **financial duplicate exclusion** in effective sums (gated), ingest health telemetry, candidate window 60d (max 120d), dashboard UX. **No** production financial activation.

---

## 1. Implementation

### Database (DBL-0130) — **APPLIED** production

| Item | Detail |
|------|--------|
| Setting | `financial_duplicate_dedup` default **`false`** |
| Gate | `insurance_recon_financial_duplicate_dedup_enabled()` |
| Fingerprint | UTR + rounded net + gst + `payment_component` **within `match_key`** (payment date **excluded** so schedule vs advice rows dedupe like Phase 1 flag) |
| Sums | `sum_insurance_recon_effective_component` drops duplicate advisories (keeps lowest `id` per fingerprint) when gate ON |
| Health | Activity windows; `gmail_worker.status = not_required`; `ingestion_path = dot_mcp` |
| Candidates | `list_bodyshop_insurance_recon_candidates` / `resolve_bodyshop_recon_candidates` default **60d** window (max **120d**) |

**Preserved:** All source rows, Gmail refs, and liability (`insurance_do`) events — dedup applies only to operational payment advisories in effective **payment** channels.

### Application (main — deploy via Vercel)

- `insuranceReconIngestHealth.ts` — operational status vs reconciliation queue
- `InsuranceReconIngestHealthPanel.tsx` — buckets, Dot path, Gmail optional status
- `insuranceReconAudit.ts` — exception labels, `formatInsuranceReconMessages`, block posting prefill on `DUPLICATE_FINANCIAL_EVIDENCE`
- `InsuranceReconGapPanel.tsx` — labels, liability subline

### Scripts

- `scripts/insurance-recon-phase2-p1-shadow.mjs` — read-only shadow (rolled-back txn for dedup ON)

---

## 2. Mandatory regression — SBI MVO4114047

| Event | Type | Net / liability | UTR |
|-------|------|-----------------|-----|
| 75 | payment_advisory | ₹2,69,875.81 | 580491447 |
| 2806 | payment_advisory | ₹2,69,875.81 | 580491447 |
| 319 | insurance_do | ₹2,74,528.81 liability | — |

| Metric | Dedup OFF (prod today) | Dedup ON (shadow) | Expected |
|--------|----------------------|-------------------|----------|
| Effective Main | ₹5,39,751.62 | **₹2,69,875.81** | ₹2,69,875.81 |
| Effective TDS | ₹9,306 | **₹4,653** | ₹4,653 |
| Effective liability | ₹2,74,528.81 | ₹2,74,528.81 | unchanged |

**`sbi_mvo4114047_pass`:** **true** in [PHASE2_P1_SHADOW.json](./BODYSHOP-INS-RECON-001_PHASE2_P1_SHADOW.json).

---

## 3. Duplicate UTR groups

- **20** within-claim groups (UTR + net + component) with count > 1 on payment advisories (broader than Phase 1’s **13** narrative groups — includes multi-line batch patterns).
- **SBI** schedule/advice duplicates (e.g. MVO3681666, 3718218, 4114047, 4264096, 4318475, 4329759) align with Phase 1 analysis.
- **Bajaj** multi-line UTR groups with **distinct** `payment_component` / amounts: **not** collapsed by fingerprint (legitimate Main/GST splits preserved in shadow).

**Rule:** Duplicates excluded only when fingerprint matches **inside the same `match_key`**; uncertain pairs (missing UTR, differing amounts) remain as exceptions — no unsafe posting.

---

## 4. Insurer-wise Main totals (effective sum RPC, all queue keys)

Shadow compares dedup OFF vs ON (transaction rollback). Illustrative delta:

| Insurer | Main total dedup OFF | Main total dedup ON (shadow) | Δ Main |
|---------|---------------------|------------------------------|--------|
| SBI General | ₹23,30,866.88 | ₹17,46,768.15 | **−₹5,84,098.73** |

Other insurers unchanged in shadow where no verified duplicate advisories exist. Full tables: [PHASE2_P1_SHADOW.json](./BODYSHOP-INS-RECON-001_PHASE2_P1_SHADOW.json).

---

## 5. Historical GST classification

- **Phase 1 engine (DBL-0128)** already provides `GST_ONLY` inference and `strict_payment_component_ingest=true` on production.
- **ICICI MOT18182634:** Effective Main **0**, GST **₹2,089.24**, liability **₹13,696** — GST-only advice not double-counted in Main channel.
- **129 GST-strict candidates** from Phase 1 analysis: re-validated opportunistically via golden keys; **no new migration** in P1. Full historical re-classification pass is bundled into **batched refresh after dedup activation**, not P1 schema.

---

## 6. Centralized financial calculation

When `financial_duplicate_dedup=true` **after activation**:

- `refresh_insurance_recon_match` / matcher v2 path already calls `sum_insurance_recon_effective_component` for Main/GST/TDS and `insurance_recon_effective_liability_inr` for DO.
- Dashboard KPIs using approved revision (`insuranceReconAdvisedAmounts`) follow refreshed `claim_status` fields.
- **Today:** Gate OFF — claim_status still reflects pre-dedup sums until pilot refresh.

**Unchanged principles:** Payment advice ≠ bank credit; batch payments not allocated without claim-level evidence.

---

## 7. Golden keys (shadow effective sums)

| Key | Dedup OFF Main | Dedup ON Main |
|-----|----------------|---------------|
| SBI General\|MVO4114047 | 539751.62 | **269875.81** |
| ICICI Lombard\|MOT18182634 | 0 | 0 |
| Tata AIG\|TP20038298 | 63027.92 | 63027.92 |
| Tata AIG\|3001672209 | 19724.07 | 19724.07 |

---

## 8. Production deployment and rollback (financial activation)

**Prerequisites before `financial_duplicate_dedup=true`:**

1. Targeted recovery snapshot (`scripts/insurance-recon-recovery-snapshot.mjs`) for pilot keys + SBI insurer slice.
2. Set `financial_duplicate_dedup=true` in `insurance_recon_settings`.
3. Bump optional integrity flag / KPI revision string in refresh output (documented in runbook).
4. Pilot `refresh_insurance_recon_match` for golden keys + SBI General|MVO4114047.
5. Batched refresh (existing backfill RPC) with monitoring.
6. **Rollback:** set flag `false`; re-run refresh from snapshot manifest (no row deletes).

**Current state:** DBL-0130 applied; flag **false**; **NO-GO** for step 2–5 until Accounts approves activation.

---

## 9. Remaining Phase 2 roadmap (sequence)

1. **P1 activation** — flag, pilot refresh, insurer-wise sign-off (this report).
2. **Effective original/revised DO** — supersession without deleting source DO mails.
3. **Evidence-backed liability supersession** — revised worksheets vs prior DO.
4. **Partial & supplementary payment reconciliation** — multiple advisories same claim, non-duplicate.
5. **Centralized outstanding RPC** — single server function for dashboard + posting suggestions.
6. **Automatic claim recalculation** — on ingest hook (already partial via refresh triggers).
7. **Exception resolution workflow** — resolve/dismiss with audit.
8. **Server-side Accounts approval** — genuine approval gate before ledger post.
9. **Consistent dashboard financial reporting** — one effective-evidence path end-to-end.

Reuse DBL-0120–0129 objects; avoid parallel MCP tools or Gmail worker.

---

## 10. Recommendations

| Item | GO / NO-GO |
|------|------------|
| Deploy app health/UX fixes | **GO** |
| Keep `financial_duplicate_dedup=false` until snapshot + pilot | **GO** |
| Mass enable dedup without refresh | **NO-GO** |
| Dot scope change | **NO-GO** (ingest only; register not issued) |