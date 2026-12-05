# BODYSHOP-INS-RECON-001 — Phase 1 final closure (2026-12-05)

**Authority:** Production project `jmdndcphkmaljhwgzqxq`, matcher **v2**, KPI revision **`20261205-dbl-0128`**, DBL-0128/0129 **applied**, DBL-0130 **applied** (P1 plumbing; financial dedup **OFF**).

---

## 1. Production ingestion health

| Check | Result |
|--------|--------|
| Latest operational event id | **3199** |
| Last API ingest (`ingested_at`) | **2026-12-05 ~10:00 IST** |
| Events last 30m / 1h / 6h / 24h | **1 / 1 / 17 / 3042** |
| Events today (IST) | **66** |
| OAuth last refresh | **2026-12-05 ~09:57 IST** (success after prior-day failure) |
| Latest OAuth error code (historical) | `invalid_request` (superseded by successful refresh) |
| Ingestion path | **Dot → MCP** (`ingestion_path: dot_mcp`) |
| Gmail worker Phase C | **Not required** — Dot reads both mailboxes; no parallel worker deployed |

**Conclusion:** Ingestion is **not stalled**. The prior dashboard banner was a **false positive**: it treated **open reconciliation exceptions** as proof of missing email ingest.

**Regression after DBL-0128/0129:** None observed on ingest volume, OAuth, or acceptance of new events.

---

## 2. Dashboard warning root cause

- **Old logic:** `ingestStallLikely()` when `mailboxNeedsAction > 0` **and** last ingest **> 30 minutes**.
- **Fix (app, pending Vercel deploy):** `ingestOperationalStatus()` decouples reconciliation queue from ingest; stall banner only for **OAuth failure** or **unknown** ingest timestamps. Gmail worker shows **“Not required — Dot reads Gmail”** when health RPC returns `not_required`.

**Production RPC (DBL-0130):** `get_insurance_recon_ingest_health()` now exposes activity buckets and Gmail worker metadata.

---

## 3. Phase 1 acceptance status

| Criterion | Status |
|-----------|--------|
| Matcher v2 + DBL-0128 effective KPI alignment | **PASS** |
| Canonical `match_key` ingest + refresh gates | **PASS** (`match_key_canonical_ingest`, `strict_payment_component_ingest`) |
| Mailbox Recon loads with UAT-scale KPIs | **PASS** (user screenshot baseline) |
| Operational ingest | **PASS** |
| Duplicate **flagging** (no sum dedup yet) | **PASS** |
| SBI MVO4114047 financial accuracy | **FAIL until P1 activation** (see Phase 2 P1 report) |

**Phase 1:** **ACCEPTED** for engine, ingest, dashboard, and exception queue **with** P1 financial dedup held behind a separate activation gate.

### UAT baseline vs production read-back (2026-12-05)

| KPI | UAT (screenshot) | Production read-back |
|-----|------------------|----------------------|
| Total queue | 1,324 | **1,324** keys |
| Needs action | 1,087 | **1,082** unique claims (`action_code <> OK`) |
| NO_CARD | 795 | **795** |
| DO missing | 7 | **6** (`DO_CAPTURE_MISSING`) |
| DO mismatch | 4 | **4** |
| Post missing | 75 | **64** (`POST_MISSING` — drift from refresh timing) |
| Ref missing | 76 | **76** |
| Amount mismatch | 163 | **135** (`AMOUNT_MISMATCH`) |
| Excluded evidence | 453 | Via `evidence_excluded` filter in app |
| Batch / Bank | 1 | **1** (`BATCH_LEAK`) |
| Duplicate financial | — | **1** claim with `DUPLICATE_FINANCIAL_EVIDENCE` |

**UI fixes (app):** Human-readable exception labels, structured `messages` parsing (no raw JSON in Action), liability (DO) subline when liability ≠ suggested Main, posting prefill blocked on verified duplicate exception.

---

## 4. Phase 2 P1 (summary)

See [PHASE2_P1_IMPLEMENTATION_REPORT](./BODYSHOP-INS-RECON-001_PHASE2_P1_IMPLEMENTATION_REPORT.md).

- **DBL-0130** on production; `financial_duplicate_dedup=false`.
- Shadow validation: **SBI MVO4114047** Main **₹5,39,751.62 → ₹2,69,875.81** when dedup enabled in rolled-back transaction; TDS **₹9,306 → ₹4,653**.
- **Production financial activation:** **NO-GO** until controlled flag enable + pilot refresh + targeted recovery snapshot (§11).

---

## 5. Dot source evidence register

Updated register: [BODYSHOP-INS-RECON-001_DOT_SOURCE_EVIDENCE_REGISTER.md](./BODYSHOP-INS-RECON-001_DOT_SOURCE_EVIDENCE_REGISTER.md). **Not issued to Dot.** Scope unchanged: **~139** null `match_key` events, **~75** requiring claim in source, **~60** Techwheels-hint recoverable.

---

## 6. Production GO/NO-GO

| Action | Recommendation |
|--------|----------------|
| Continue Dot ingest (MCP, 15m schedule, both Gmail) | **GO** |
| Phase 1 dashboard / health UX deploy (Vercel) | **GO** |
| Enable `financial_duplicate_dedup` + mass refresh | **NO-GO** until P1 activation checklist complete |

---

## Evidence artifacts

- [BODYSHOP-INS-RECON-001_PHASE1_ACCEPTANCE_READBACK.json](./BODYSHOP-INS-RECON-001_PHASE1_ACCEPTANCE_READBACK.json)
- [BODYSHOP-INS-RECON-001_PHASE2_P1_SHADOW.json](./BODYSHOP-INS-RECON-001_PHASE2_P1_SHADOW.json)
- Migration: `supabase/migrations/20261205170000_insurance_recon_phase2_p1_duplicate_dedup_DBL_0130.sql`