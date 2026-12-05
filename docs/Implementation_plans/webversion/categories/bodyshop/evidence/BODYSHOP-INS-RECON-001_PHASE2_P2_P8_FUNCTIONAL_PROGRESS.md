# Phase 2 P2–P8 functional progress (not production activated)

**Date:** 2026-12-05  
**Local regression:** **16/16 PASS** (`scripts/insurance-recon-regression.mjs`, incl. `insurance_recon_p2_gst_classification_assertions.sql`)

| Phase | Functional work | Tested locally | Production shadow | Production activated |
|-------|-----------------|----------------|-------------------|----------------------|
| **P2** | `insurance_recon_p2_classify_event`, `insurance_recon_p2_shadow_classify_batch`, Bajaj GST PAID + ICICI GST_ONLY rules | **PASS** | Read-only `insurance-recon-p2-gst-shadow.mjs` (RPC **not** on prod) | **No** — DBL-0142 local only |
| **P3** | `insurance_recon_p3_record_liability_from_event`, `insurance_recon_p3_effective_liability_version_inr` | Partial (TP SQL still uses live matcher liability) | — | **No** |
| **P4** | `insurance_recon_outstanding_authoritative` replaces preview stub semantics in dev | **PASS** (MOT18182634 in P2 assert) | Shadow via claim_status effective fields | **No** |
| **P5** | Still relies on P1 dedup fingerprint + ingest component fields | Golden + Bajaj + SBI cases in suite | — | **No** |
| **P6** | Ingest → `refresh_insurance_recon_match` unchanged | Bajaj auto-recalc in two-tranche assert | — | P1 ingest hook **on** |
| **P7** | `insurance_recon_p7_record_accounts_action` (requires `auth.uid()` + `insurance_recon_can_correct`) | Not E2E with real user JWT in CI | — | **No** |
| **P8** | `insurance_recon_managed_exceptions` + `insurance_recon_p8_upsert_exception` | Not wired to UI | — | **No** |

**Migrations (local/docker only until approved):**

- DBL-0140 scaffold (existing)
- DBL-0141 `insurance_recon_record_payment_classification`
- **DBL-0142** `supabase/migrations/20261205220000_insurance_recon_p2_p8_functional_dev_DBL_0142.sql`

**Activation gates:** separate approval per phase; no Vercel env activation; no `refresh_all`.

**Gaps:** P2 historical backfill at scale on production; P3 TP20038298 version graph E2E; P4 bank receipt join; P5 split-payment UI; P7 posting RPC; P8 auto-resolve rules + dashboard wiring.