# BODYSHOP-INS-RECON-001 — Internal Phase 2 Proposal

**Date:** 2026-12-05  
**Prerequisite:** Phase 1 production acceptance (see acceptance report)  
**Scope:** Backend systematic improvements — **no** matcher v3, **no** Dot `correct`, **no** ledger/job card edits without approval.

---

## Already implemented (reuse)

| Capability | Location |
|------------|----------|
| Canonical `match_key` at ingest | `insurance_recon_build_match_key`, setting `match_key_canonical_ingest` |
| KPI revision gating | `kpi_calculation_revision`, `integrity_flags` |
| Effective component sums | `sum_insurance_recon_effective_component` (DBL-0120) |
| Matcher v2 exceptions | `refresh_insurance_recon_match` |
| Duplicate **flag** (not dedup) | `DUPLICATE_FINANCIAL_EVIDENCE` |
| Liability / DO events | `insurance_do`, `insurance_recon_effective_liability_inr` |
| Corrections + finalize gates | DBL-0126/0127 (not Dot-authorized) |
| Mailbox chunk load | `RECON_IN_QUERY_CHUNK` in `insuranceReconAudit.ts` |
| Recovery snapshots | `recovery_snapshots/*.json` |

---

## Phase 2 development priorities

### P1 — Verified financial duplicate exclusion (centralized)

**Problem:** Same UTR + net + component on one `match_key` (e.g. SBI **75** + **2806**) still **sums both** in effective Main/TDS after rekey merge.

**Proposal:**

1. Add `insurance_recon_financial_fingerprint(event)` → hash(insurer, claim_norm, utr, net, gst, component).
2. In `sum_insurance_recon_effective_component`, for payment advisories only count **one active row per fingerprint** (lowest `id` wins; others remain `effective_status=active` but `financial_weight=0` **derived in sum only** — preserve rows).
3. Auto-exclude when: same fingerprint + distinct `source_event_id` + ingest window overlap **or** Dot `payload.duplicate_of` (future optional).
4. Leave **ambiguous** pairs (different amounts, same UTR batch) as exceptions for **Accounts** — not all duplicates.
5. UI: block `buildReconDoPaymentPrefill` when `DUPLICATE_FINANCIAL_EVIDENCE` unless Accounts release (Phase 2b authorization).

**Outcome:** SBI MVO4114047 effective Main **₹2,69,875.81** (not ₹5,39,751.62); evidence rows preserved.

### P2 — GST-only historical classification (evidence-backed)

**Problem:** **129** strict-shape rows; **0** labeled `GST_ONLY` on historical rows (strict infer only on new ingests).

**Proposal:** Admin-gated batch job: set `payment_component` only when `payment_advisory` + `gst_inr` populated + (explicit GST channel in notes **or** paired MAIN row exists on same claim with separate UTR). **Never** amount-only retro label.

### P3 — Revised DO and liability supersession

**Problem:** Event **319** (`insurance_do`, ₹2,74,528.81) vs payment advisories — liability channel separate; revised DO mail not auto-superseding tracker DO (Tata TP20038298, 3001672209).

**Proposal:** Extend E1 `supersedes_event_id` workflow + `insurance_recon_effective_liability_inr` precedence: latest verified `insurance_do` over stale mail DO when evidence type ranks higher.

### P4 — Outstanding amount (single definition)

**Proposal:** RPC `insurance_recon_outstanding_inr(match_key)` = effective Main − posted Main (insurance settlement lines), same source for dashboard KPIs and gap panel.

### P5 — Server-side Accounts authorization

**Proposal:** `insurance_recon_correction_approvals` table + RPC; decouple from caller `accounts_approved` boolean (DBL-0127).

### P6 — Exception register + null `match_key` repair

Internal repair for hint-backed rows (60); maintain register for **~75** Dot source-only gaps.

---

## Sequencing

1. **P1** duplicate exclusion (highest financial risk)  
2. **P2** GST historical (read-only analysis pass first)  
3. **P4** outstanding RPC + dashboard wire-up  
4. **P3** liability supersession  
5. **P5** Accounts auth  
6. **P6** exception UX  

---

## Out of scope (Phase 2)

- Matcher v3 activation  
- Dot `insurance_recon:correct`  
- Ledger posting automation  
- Job card creation/edits  

---

*Submit for approval before implementation.*