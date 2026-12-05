# Dot source evidence register (review before any Dot instructions)

**Purpose:** Source evidence collection only — **not** financial reconciliation, matcher investigation, or backend corrections.  
**Status:** Draft for Accounts / ops review — **do not send to Dot until approved.**  
**Derived from:** `BODYSHOP-INS-RECON-001_PHASE1_NULL_MATCH_KEY.json` (production read-only, 2026-12-05).

## Summary

| Bucket | Count |
|--------|------:|
| Total events without `match_key` | 139 |
| With recoverable hints (Techwheels internal repair path) | 60 |
| **Requiring additional claim identifier in source** | **~79** |
| Less smoke/test ids (excluded from outreach list below) | ~76 operational |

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

## Approval gate

- [ ] Accounts / ops approve register scope  
- [ ] Exclude smoke/test ids  
- [ ] Issue Dot instruction pack (ingest fields only)  