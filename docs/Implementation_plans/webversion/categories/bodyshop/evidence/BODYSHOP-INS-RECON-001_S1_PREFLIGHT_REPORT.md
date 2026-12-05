# S1 preflight — DBL-0140 + DBL-0143

**Date:** 2026-12-05  
**Status:** Preflight **PASS** — production apply **blocked** (no `SUPABASE_ACCESS_TOKEN` in environment)

## Dependency matrix

| Migration | Requires | Replaces existing financial functions? | Triggers recalc? | Data mutation? |
|-----------|----------|--------------------------------------|------------------|----------------|
| **0140** | `insurance_recon_events`, P1 functions | **No** — tables only; removed preview RPC from 0140 body (moved to gated 0143) | **No** | **No** |
| **0143** | **0140** tables for RLS names; `insurance_recon_settings`; P1 sums | **No** — new `outstanding_authoritative` (gate-off = read sums only); **no** change to `sum_insurance_recon_*` or `refresh_*` | **No** — `enqueue_recalc` refresh only if `phase2_p6_recalc_queue_active=true` (default **false**) | **No** on existing events |
| **0141** | 0140 classifications table | No | No | Inserts classification audit only |
| **0142** | 0140 + 0141 | **No** on sums unless separately activated | Batch classify inserts only | No event column updates |
| **0145** | 0140+0143 | **No** | **No** | **No** — STABLE shadow classify |

**0143 does not depend on 0141 or 0142.** P3 liability RPC reference **removed** from 0143 authoritative branch (safe without 0142).

**Timestamp order:** Apply **0140** then **0143**. Future **0141/0142/0145** remain valid later timestamps; no rewrite of applied history.

## Feature gates (0143) — all default **false**

- `phase2_p2_classification_active`
- `phase2_p3_liability_version_active`
- `phase2_p4_outstanding_authoritative_active`
- `phase2_p5_split_payment_rules_active`
- `phase2_p6_recalc_queue_active`
- `phase2_p7_accounts_gate_active`
- `phase2_p8_managed_exceptions_active`

## Security

- RLS **enabled** on new tables; **SELECT** for `insurance_recon_can_view()`.
- `submit_insurance_recon_evidence_revision`: default **dry_run**; apply needs gate or `insurance_recon_can_correct()` (Dot **not** granted).
- `insurance_recon_enqueue_recalc`: no refresh unless P6 gate on.

## Local rollback test

`supabase/sql_checks/rollback/insurance_recon_s1_rollback_DBL_0140_0143.sql` — **PASS** on Docker; Bajaj golden sum unchanged after rollback (`MAIN=20659` on local fixtures).

## Production apply command

```bash
export SUPABASE_ACCESS_TOKEN=...
export SUPABASE_PROJECT_REF=jmdndcphkmaljhwgzqxq
node scripts/apply-sql-files.mjs \
  supabase/migrations/20261205200000_insurance_recon_phase2_dev_scaffold_DBL_0140.sql \
  supabase/migrations/20261205230000_insurance_recon_phase2_feature_gates_DBL_0143.sql
node scripts/insurance-recon-s1-production-deploy.mjs  # post-verify
```

## MCP / ingest

No Edge deploy required for S1. Ingest path unchanged.