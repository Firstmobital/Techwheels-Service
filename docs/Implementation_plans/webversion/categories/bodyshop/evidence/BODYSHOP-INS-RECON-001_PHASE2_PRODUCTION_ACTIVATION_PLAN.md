# Phase 2 production activation plan (Deliverables D & E)

**Date:** 2026-12-05  
**Production today:** Matcher **v2**, P1 dedup **on** (`20261205-dbl-0130`). **DBL-0140+ not applied** on production.

## Migration separation

| Stage | Migration | Content | Financial impact | Default gate |
|-------|-----------|---------|------------------|--------------|
| **S0** | *(none)* | Bajaj Oct ingest via Dot MCP | +3 events on one claim | N/A (evidence only) |
| **S1** | **DBL-0140** | Tables: classifications, liability_versions, accounts_approvals; preview RPC | **None** (additive) | N/A |
| **S1** | **DBL-0143** | Feature gate settings (all `false`), evidence_revisions, recalc_queue, gated outstanding | **None** until gates on | `phase2_*_active=false` |
| **S2** | **DBL-0141** | `insurance_recon_record_payment_classification` | **None** (audit rows only) | optional |
| **S2** | **DBL-0142** | P2 classify + shadow batch, P3/P4/P7/P8 RPCs | **None** until gates / refresh | classification gate |
| **S3** | *future* | Matcher/sum changes tied to P2 tranche rules in **effective** sums | **Yes** — batched `refresh_insurance_recon_match` | `phase2_p2_classification_active` |
| **S4** | *future* | P3 liability version selection in KPI | **Yes** — liability KPI | `phase2_p3_liability_version_active` |
| **S5** | *future* | P4 dashboard outstanding RPC | **UI only** if gate off uses effective_* | `phase2_p4_outstanding_authoritative_active` |
| **S6** | *future* | P6 recalc queue processor / trigger | **Refresh load** | `phase2_p6_recalc_queue_active` |
| **S7** | *future* | P7 enforcement on posting paths | **Authorization** | `phase2_p7_accounts_gate_active` |
| **S8** | *future* | P8 managed exceptions UI | **Exception UX** | `phase2_p8_managed_exceptions_active` |

**Rule:** Apply **S1 (0140+0143)** together on production without turning any `phase2_*` gate **true**.

**Do not** apply **0142** financial coupling to `sum_insurance_recon_effective_component` until S3 is designed and piloted.

## Historical repair (resumable)

1. **Snapshot:** `insurance_recon_claim_status` + event ids for pilot keys (already used in P1).  
2. **Pilot keys:** golden set + 50 high-volume ICICI/Tata keys from audit.  
3. **Job:** `insurance_recon_p2_shadow_classify_batch` (local) → compare; production only after S3 gate.  
4. **Refresh:** batched `refresh_insurance_recon_match` (never `refresh_all` unauthorized).  
5. **Resume:** `insurance_recon_recalc_queue` match_keys with `completed_at` null.  
6. **Rollback:** set gates `false`; re-run P1 refresh for pilot keys from snapshot JSON.

## Pilot acceptance

- Golden regressions **16/16** (local).  
- Pilot **0** material effective vs suggested diff (same bar as P1).  
- Bajaj / ICICI / Tata / SBI spot checks.  
- Dot ingest continues; duplicate rate unchanged.

## Read-only audit baseline (since 2026-03-01)

See `BODYSHOP-INS-RECON-001_ALL_INSURER_HISTORICAL_AUDIT.json`: **3205** events, **1327** keys, **1124** keys with shadow findings, **7** duplicate fingerprint groups, **139** null `match_key`.

## GO / NO-GO by stage

| Stage | Recommendation | Blockers |
|-------|----------------|----------|
| **S0 Bajaj Dot ingest** | **GO** (authorized) | Dot execution + postflight |
| **S1 0140+0143 schema/gates** | **GO** for additive deploy | Ops migration window; no gates enabled |
| **S2 0141+0142 diagnostics** | **GO** local; **CONDITIONAL** prod | Split 0142 read-only RPCs from any sum changes |
| **S3 P2 effective tranche rules** | **NO-GO** | Needs pilot + before/after on ICICI/Tata combined rows |
| **S4–S8** | **NO-GO** | P3 TP regression E2E; P7 JWT tests; P8 UI; bank receipt in P4 |

## Regression

`node scripts/insurance-recon-regression.mjs` — expect **16+** with P2 assert after local Docker migrations.

## Security

- P7: `insurance_recon_p7_record_accounts_action` requires `auth.uid()` + `insurance_recon_can_correct()`.  
- Evidence revision: `submit_insurance_recon_evidence_revision` dry_run default; apply requires gate or correct role.  
- Dot: unchanged OAuth ingest scope.