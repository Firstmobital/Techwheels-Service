# Phase 2 P1 — final closure and production acceptance (2026-12-05)

**Verdict:** **PASS** (P1 financial duplicate dedup + KPI revision on production; matcher **v2** unchanged)

---

## 1. Local regression (executed)

| Metric | Result |
|--------|--------|
| Runner | `node scripts/insurance-recon-regression.mjs` |
| Outcome | **15 / 15 PASS** |
| Evidence | [`BODYSHOP-INS-RECON-001_REGRESSION_RUN_2026-12-05.json`](./BODYSHOP-INS-RECON-001_REGRESSION_RUN_2026-12-05.json) |

**Covered:** P1 effective-sum dedup definition, golden cases (v2 + dedup KPI), Bajaj OC2269 two-tranche (missing Oct insurer, excluded bank, out-of-order ingest, TDS, GST double-count stamp on Phase-B, suggested/effective KPI), TP liability supersession, TA TDS, UI/backend revision parity, MCP ingest-only scope.

**Local infra fix:** Regression no longer re-applies DBL-0125 (which overwrote P1 `sum_insurance_recon_effective_component`). `supabase-local-db-reset-via-docker.sh` uses `psql -1` for migration transactions.

---

## 2. Production state (read-only, post-baseline)

| Check | Result |
|-------|--------|
| Queue keys (since 1 Mar 2026) | **1,325** (+1 vs 1,324 batch baseline — new ingest) |
| Dedup stamped (`financial_duplicate_dedup` on `integrity_flags`) | **1,325** |
| Stale pre-dedup rows | **0** |
| `suggested_*` vs `effective_*` material diff | **0** keys |
| `financial_duplicate_dedup` setting (production) | **true** ([`PHASE2_P1_SHADOW.json`](./BODYSHOP-INS-RECON-001_PHASE2_P1_SHADOW.json)) |
| `matcher_version` | **v2** (v3 **not** activated) |
| KPI revision | **20261205-dbl-0128** |
| Dedup revision | **20261205-dbl-0130** |
| Golden keys (MVO4114047, MOT18182634, TP20038298, 3001672209) | **PASS** (batch summary + shadow) |
| Dot / OAuth ingest path | Operational per ingest health snapshot in shadow run |
| Original evidence rows | Preserved (dedup uses fingerprint keeper `min(id)`; excluded bank/batch unchanged) |

**Dashboard:** Mailbox recon uses `insuranceReconAdvisedAmounts` with dedup revision → **effective** component sums aligned with backend refresh.

**Bajaj OC2269:** Oct ingest **not** authorized; events **237–239**, **597–599** unchanged; appendix **DRY_RUN_PENDING_SOURCE_VERIFICATION**.

---

## 3. Bajaj comparison helper

- **Script:** [`scripts/compare-dot-bajaj2269-verification.mjs`](../../../../scripts/compare-dot-bajaj2269-verification.mjs)
- **Mode:** Read-only; optional production duplicate lookup via service key.
- **Ingest vs posting:** Separate `ingestion_ready` and `posting_ready` (posting remains blocked on card **#1132**).

---

## 4. Phase 2 continued development (local)

| Phase | Status |
|-------|--------|
| P1 | **Closed** on production |
| P2 GST tranche classification | **DBL-0141** `insurance_recon_record_payment_classification` (local migrations only) |
| P3–P8 | Scaffold **DBL-0140** tables/RPC preview; implementation continues on main without production activation |

**Deployment guard:** Financial behaviour is gated by **Supabase settings** (`financial_duplicate_dedup`, `kpi_calculation_revision`, `matcher_version`) — not Vercel env. New migrations **DBL-0140+** are **not** applied to production until separate GO.

---

## 5. Proposed controlled activation sequence (P2+)

1. Apply **DBL-0141+** to **local/docker** only; extend regression for GST tranche double-count prevention rules.
2. Read-only production shadow for classification candidates (no writes).
3. Accounts sign-off on P2 scope + backfill plan.
4. Single-phase production migration apply + pilot keys + batched refresh (same pattern as P1).
5. P3 liability supersession (TP20038298 regression mandatory) → P4 outstanding RPC → P7 Accounts RPC → P8 exception automation.

---

## 6. Blockers requiring user intervention

| Blocker | Owner |
|---------|--------|
| Dot verified JSON for Bajaj Oct three approvals | Dot (continuous collection running) |
| `production_ingest_authorized` on appendix | Accounts |
| Bank statement confirmation Oct + Nov UTRs | Accounts |
| Tracker DO on repair card **#1132** | Ops / Bodyshop |
| Explicit posting approval | Accounts (P7) |

---

**Signed-off scope:** P1 production financial dedup + KPI alignment. **Not signed-off:** P2–P8 production activation, Bajaj Oct ingest, ledger posting.