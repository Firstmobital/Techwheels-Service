# Dot source evidence register (review before any Dot instructions)

**Purpose:** Source evidence collection only — **not** financial reconciliation, matcher investigation, or backend corrections.  
**Status:** Draft for Accounts / ops review — **do not send to Dot until approved.**  
**Derived from:** `BODYSHOP-INS-RECON-001_PHASE1_NULL_MATCH_KEY.json` (production read-only).  
**Last reviewed:** 2026-12-05 (post P1 batch refresh; null-key set **139** unchanged; Dot continuous source-evidence collection **in progress** — no duplicate outreach from Techwheels).

## Summary (post-deployment 2026-12-05)

| Bucket | Count |
|--------|------:|
| Total events without `match_key` | **139** (unchanged) |
| With recoverable hints (Techwheels internal — **not** Dot) | **60** |
| **Requiring additional claim identifier in source** | **~75** operational |
| Smoke/test ids (exclude from Dot outreach) | **~4** |

**Removed from Dot scope:** rows resolved by Phase 1 rekey/refresh (**0** null-key fixes — none applied yet).

## Required fields per Dot row

For each listed event, Dot should supply on future ingests (or correction re-ingest when authorized later): **claim number** (or explicit `match_key`), preserving existing `source_event_id` and Gmail references.

## Register (operational subset — no claim in stored fields)

| source_event_id | insurer | evidence_type | email_subject (truncated) | missing | existing identifiers |
|-----------------|---------|---------------|---------------------------|---------|----------------------|
| *(Generated JSON rows)* | | | | claim_raw / claim_norm | insurer, vehicle if any, gmail ref in DB |

> **Full machine-readable list:** filter `BODYSHOP-INS-RECON-001_PHASE1_NULL_MATCH_KEY.json` → `events[]` where `hints.length === 0` and `source_event_id` not matching smoke patterns.

### Example actionable rows (from production)

| source_event_id | insurer | missing | notes |
|-----------------|---------|---------|-------|
| `195f1bba49dad221:195f1bba49dad221:batch-row-1` | SBI General | per-claim id on batch row | Subject hints `MVO3052782` — internal repair may map via subject parse (**Techwheels**, not Dot recon) |
| *(see JSON)* | various | claim on insurer advice | Batch-control rows may remain without match_key by design |

## Internal-only recoverable hints (60) — not Dot financial work

Events with `hints[]` populated (payload/subject) are candidates for **Techwheels** `match_key` repair scripts after identity verification — no Dot queue.

## Appendix A — Bajaj `OC271401187000002269` (Oct insurer advisories)

| Field | Value |
|-------|--------|
| **Status** | **`SOURCE_VERIFIED_INGEST_AUTHORIZED`** (execution **PENDING_DOT_MCP**) |
| **Dot verified file** | [`Bajaj-OC271401187000002269-dot-verified-dry-run.json`](Bajaj-OC271401187000002269-dot-verified-dry-run.json) |
| **Machine-readable** | [`BODYSHOP-INS-RECON-001_DOT_APPENDIX_BAJAJ_OC2269_OCT_ADVISORIES.json`](BODYSHOP-INS-RECON-001_DOT_APPENDIX_BAJAJ_OC2269_OCT_ADVISORIES.json) |
| **Canonical `source_event_id`** | `1a148d0f40e49908:…:approval-{101456820\|821\|822}` (not `payment-approval-*`) |
| **Invoice** | **EMBTAI2627007502** · vehicle **RJ60CB5762** · card **#1132** |
| **Production ingest** | **`production_ingest_authorized: true`** (2026-12-05) — **three Oct rows only** |
| **Execution** | Dot → `dotIngestEvent` — [`BAJAJ_OC2269_DOT_PAYLOADS.json`](BODYSHOP-INS-RECON-001_BAJAJ_OC2269_DOT_PAYLOADS.json) + [`DOT_INGEST_INSTRUCTION.md`](BODYSHOP-INS-RECON-001_BAJAJ_OC2269_DOT_INGEST_INSTRUCTION.md) |
| **Pre/post verify** | `node scripts/bajaj-oc2269-production-ingest.mjs preflight|postflight` |
| **Posting** | **Hold** repair card **#1132** (no ledger / job card changes) |

**Preserve unchanged (production):**

| Event ids | Tranche | UTR |
|-----------|---------|-----|
| **237–239** | November **GST_ONLY** (`101456820G`–`822G`) | `SCBLN52026112100639324` |
| **597–599** | October **excluded** bank advice | `SCBLN52026101600760025` |

**Dot verification (2026-12-05):** Oct workbook sha256 `f23bd0…`, rows 3–5 **Report 2**; Nov GST original `1a2023916c4bb74a` + forward `1a20c4ebfc444645` (byte-identical attachment). Production duplicate check: **no** canonical Oct insurer rows; **6** preserved events only.

**Ingest payloads (not submitted):** three October **`Insurer advice`** / **`MAIN`** from Gmail **`1a148d0f40e49908`**; top-level **`gst_inr` omitted**; workbook GST **1064/1258/1472** in `payload.source_workbook`. Simulated effective totals: Main **₹20,659**, GST **₹3,794**, TDS **₹423**.

**Regression:** `insurance_recon_bajaj_oc2269_two_tranche_*.sql` — phase-B uses Dot canonical shape (matcher **v2**, dedup **20261205-dbl-0130**).

**Compare helper:** [`scripts/compare-dot-bajaj2269-verification.mjs`](../../../../scripts/compare-dot-bajaj2269-verification.mjs) — `technical_ingestion_ready` vs `production_ingest_authorized` are separate gates.

## Approval gate

- [ ] Accounts / ops approve register scope  
- [ ] Exclude smoke/test ids  
- [x] Appendix A registered — Dot source verified; ingest awaits Accounts authorization  
- [ ] Issue Dot instruction pack (ingest fields only) — **Dot prompt already running; do not duplicate**  