# BODYSHOP-INS-RECON-001 — Internal Phase 1 Report

**Date:** 2026-12-05  
**Baseline:** [Comprehensive Audit & Proposal](./BODYSHOP-INS-RECON-001_COMPREHENSIVE_AUDIT_AND_PROPOSAL.md) (accepted, on `main`)  
**Production DB:** unchanged in this phase — **DBL-0128 not applied to prod**  
**Matcher:** v2 remains authoritative setting; **no matcher v3 activation**  
**Dot:** ingest-only; **no** `insurance_recon:correct`; responsibility split preserved  

---

## 1. Implemented improvements (repository)

| Area | Change | Migration / code |
|------|--------|------------------|
| **A. Insurer normalization** | Expanded alias seeds (SBI General Insurance, ACKO casing, etc.); `insurance_recon_build_match_key()`; ingest stores **raw** `insurer`, builds **canonical** `match_key` | DBL-0128 |
| **B. Card matching** | `refresh_insurance_recon_match` passes invoice from event `payload` into `resolve_bodyshop_card_for_recon` when claim/card match fails | DBL-0128 |
| **C. Payment classification** | Stricter `GST_ONLY` inference (payment_advisory + net≈gst at ≥99%); refresh uses **effective** component sums for `suggested_*` and exception thresholds while `matcher_version_used` stays v2 | DBL-0128 |
| **D. Duplicate financial evidence** | Flags `duplicate_financial_evidence` + exception `DUPLICATE_FINANCIAL_EVIDENCE` for repeated UTR/net/gst/component on active advisories (SBI 75/2806 regression target) | DBL-0128 |
| **E. Dashboard KPI alignment** | Mailbox gap loader prefers `effective_*` over raw `suggested_*` when present; new exception surfaced in actionable set | `src/lib/insuranceReconAudit.ts` |
| **Analysis** | Read-only prod shadow script | `scripts/insurance-recon-phase1-prod-analysis.mjs` |
| **Regression SQL** | Local checks after 0128 apply | `supabase/sql_checks/insurance_recon_phase1_regression.sql` |

### Reused (no parallel system)

- `normalize_insurer_for_recon`, `sum_insurance_recon_effective_component`, `insurance_recon_effective_liability_inr` (DBL-0120–0122)
- `ingest_insurance_recon_event` v2 shape (DBL-0123) — patched, not replaced
- `refresh_insurance_recon_match` exception model (v2)
- Mailbox PostgREST chunk fix (Vercel **4b72b710+**)
- E1–E6 RPCs; DBL-0126/0127 correction gates (not used on Dot)

---

## 2. Business rules introduced or corrected

1. **Claim identity** = `normalize_insurer_for_recon(raw_insurer) | normalize_insurance_claim_no(claim)` — never duplicate keys for alias variants on **new** ingests.
2. **GST-only** classification requires advisory event type and net≈gst (not amount equality alone on non-advisories).
3. **KPI amounts** on `insurance_recon_claim_status.suggested_*` shall equal **effective** component totals after refresh (matcher flag remains v2).
4. **Duplicate financial evidence** is an exception, not silent double-counting in rollups.
5. **Uncertain card match** — no vehicle-only match when claim_norm absent; invoice fallback only where resolver already allows.

---

## 3. Read-only production shadow (before DBL-0128 apply)

Artifact: `BODYSHOP-INS-RECON-001_PHASE1_PROD_SHADOW_ANALYSIS.json` (2026-12-05).

| Metric | Value | Interpretation |
|--------|-------|----------------|
| Queue keys (since 1 Mar 2026) | 1,335 | — |
| `suggested_*` vs `effective_*` material diffs | **398** keys | Mostly Main channel; GST shape fixes smaller |
| Sum of \|Δ main\| across those keys | **₹1,45,21,888.84** | **Not** confirmed error — includes liability/main splits (e.g. ICICI MOT18182634) |
| `NO_CARD` | **803** | All have claim_norm; all `repair_card_id` null — tracker gap / match key, not missing claim text |
| Events without `match_key` | **139** | Sample: **100%** missing claim fields in payload — classify **(2) additional source evidence** |
| Strict GST-shaped advisories | **129** | **129** with `payment_component` null — classify **(1) internally resolvable** on refresh + infer |
| Insurer alias split groups | **3** (ACKO casing) | **(1)** for new ingests; **(4)** historical rekey deferred |
| SBI events 75 / 2806 | Split keys `SBI General\|…` vs `SBI General Insurance\|…` | **(1)** merge on rekey + **(4)** duplicate flag until refresh |

### Golden cases (production today)

| Case | Classification | Notes |
|------|----------------|-------|
| ICICI Lombard MOT18182634 | **(1)** + **(3)** | `integrity_flags.gst_double_count_risk`; effective main ₹11,606.76 vs suggested ₹2,089.24 — posting still POST_MISSING |
| Tata AIG TP20038298 | See JSON | Revised liability / exception path — Phase 2 supersession |
| Tata AIG 3001672209 | See JSON | Component split — effective alignment expected post-refresh |
| SBI MVO4114047 (75 vs 2806) | **(1)** alias rekey + duplicate evidence | Mandatory regression after controlled refresh |

**436 matcher differences:** Remain **technical reconciliation deltas**, not auto-classified financial errors (per audit). Post-0128 **before/after** requires `refresh_insurance_recon_match_all` on **staging or approved maintenance window** — **not executed on prod** in Phase 1.

---

## 4. NO_CARD root-cause breakdown (read-only)

| Cause | Estimate | Action |
|-------|----------|--------|
| No `bodyshop_repair_cards.claim_intimation_no` match for normalized claim | Majority of 803 | Deterministic matcher only when claim exists in tracker; else exception |
| Insurer alias duplicate keys | Small (SBI + ACKO examples) | 0128 ingest + optional historical rekey (Phase 2) |
| Claim norm present, card genuinely absent | Subset | **(2)** Dot source / workshop intake |
| Invoice-only evidence without claim | Rare in NO_CARD set | Invoice path in refresh may help future ingests |
| Forced vehicle-only match | **Not implemented** | Per policy |

---

## 5. Missing `match_key` (139 events)

| Reason | Count (sample) |
|--------|----------------|
| Missing claim in payload | 139 |
| Missing insurer | 0 |

**Resolution:** Dot must supply claim identifier or explicit `match_key` where evidence allows — backend cannot invent claim numbers. Classify **(2) additional source evidence**.

---

## 6. Local regression

- **SQL:** `supabase/sql_checks/insurance_recon_phase1_regression.sql` — run after applying DBL-0128 on dev.
- **SBI 75/2806:** Covered by duplicate-financial flag + alias `match_key` builder tests.
- **Mailbox chunk:** Existing app tests / manual — no regression expected from effective_* display preference.

---

## 7. Accounts approval (proposal — not implemented)

**Problem:** `accounts_approved` on MCP correction apply is caller-supplied (DBL-0127).

**Proposed mechanism:**

1. Table `insurance_recon_correction_approvals` (`id`, `match_key`, `target_event_id`, `correction_type`, `requested_by` → `auth.users`, `requested_at`, `payload_hash`, `status` pending/approved/rejected, `decided_by`, `decided_at`, `notes`).
2. RPC `request_insurance_recon_correction` creates pending row; `approve_insurance_recon_correction` requires `insurance_recon_can_correct()` **and** module role Accounts (e.g. `has_module_modify('accounts')` or dedicated `insurance_recon_accounts_approve()`).
3. `finalize_insurance_recon_correction` / MCP apply reads **server-side** approval row by id — reject if not `approved` or hash mismatch.
4. Dot token remains **ingest-only**; no scope expansion.

---

## 8. Proposed next phases

| Phase | Scope |
|-------|--------|
| **2** | Effective liability + revised DO; automatic supersession of verified revised evidence; historical `match_key` rekey script (SBI/ACKO) with audit trail |
| **3** | Centralized financial reconciliation record; historical recalculation job with rollback |
| **4** | Exception management UX; Genuine Accounts approval integration |
| **5** | Matcher v3 activation gate (only after suggested=effective stable on shadow) |

---

## 9. Production deployment & rollback (proposal)

**Order:**

1. Apply **DBL-0128** on production (reviewer sign-off).
2. Run **read-only** `insurance-recon-phase1-prod-analysis.mjs` again — expect `material_diff_keys` → **0** after refresh.
3. Admin-only `refresh_insurance_recon_match_all(since)` in maintenance window — **not** Phase 1 default.
4. Deploy **Vercel** frontend (effective_* gap display) — low risk.
5. **Defer** Edge MCP redeploy unless ingest schema change required (0128 is DB-only).

**Rollback:** Revert functions from DBL-0123 via paired down migration; restore claim_status from metadata backup if refresh was run (full row backup still deferred).

---

## 10. GO / NO-GO

| Gate | Recommendation |
|------|----------------|
| Commit audit + Phase 1 code to `main` | **GO** |
| Apply DBL-0128 to production | **NO-GO** until stakeholder review of this report |
| `refresh_insurance_recon_match_all` on prod | **NO-GO** |
| Matcher v3 / live corrections / Dot correct scope | **NO-GO** |
| Frontend effective_* preference deploy | **GO** (aligns dashboard with existing `effective_*` columns) |

**Dot operational continuity:** unchanged — Gmail, 15m schedule, ingest scope, checkpoints, W3c.

**Pre-production validation:** see [Phase 1 Production Readiness](./BODYSHOP-INS-RECON-001_PHASE1_PRODUCTION_READINESS.md) and `BODYSHOP-INS-RECON-001_PHASE1_*.json` artifacts.