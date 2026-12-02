# BODYSHOP-INS-RECON-001 — Manual Test Matrix

**Plan:** `BODYSHOP-INS-RECON-001_MAILBOX_INSURANCE_RECONCILIATION_PLAN_2026-12-02.md`  
**Created:** 2026-12-02  
**Updated:** 2026-12-02 (Dot realtime ingest)  
**Dot spec:** `BODYSHOP-INS-RECON-001_DOT_INTEGRATION.md`  
**Purpose:** Staging/production QA before Accounts sign-off on mailbox recon ingest and posting assist.  
**Pilot batch:** November 2026 workbook (`Techwheels_Insurance_Reconciliation_November_2026.xlsx`).  
**Golden cases:** Claim `OC-27-1401-1801-00004240` / `RJ45CX8884` / `IMBTAI2627009997`; ledger contract `JC-MBTPLT-JP1-2627-005071`.

---

## Preconditions

- [ ] DBL-0107 APPLIED (staging tables) and sql_checks passed; `full_metadata.sql` refreshed after apply
- [ ] DBL-0108 APPLIED (audit RPCs) and sql_checks passed
- [ ] Tester has `bodyshop_recovery` view (audit) and post permission (`bodyshop_settlement_can_post_do` or Accounts)
- [ ] November batch ingested on staging with row counts within ~5% of workbook Dashboard
- [ ] Recovery payment import unchanged for rows without recon columns (backward compatible export)
- [ ] Dot staging secret configured; Edge `insurance-recon-ingest` deployed
- [ ] Dot custom instructions pasted from Dot integration doc §2

---

## Dot realtime ingest (Phase 1.5)

| ID | Action | Expected | Pass |
|----|--------|----------|------|
| D1 | POST event with new `source_event_id` | HTTP 201; row in `insurance_recon_events` | [ ] |
| D2 | Repeat same `source_event_id` | HTTP 409; row count unchanged | [ ] |
| D3 | Batch control payload | `excluded_from_post=true`; no post suggestion | [ ] |
| D4 | Dot automation on 1 new mail | ≥1 event ingested; Recovery recent feed updates | [ ] |
| D5 | API down then Dot catch-up §3.3 | Missing days backfilled without duplicate keys | [ ] |
| D6 | Invalid secret | HTTP 401; Dot logs failure, no partial card writes | [ ] |
| D7 | Within 15 min of D4 | `list_bodyshop_insurance_recon_recent` shows match attempt | [ ] |

---

## Matcher reference

```
claim_norm = uppercase alphanumeric only (strip punctuation)
match_key  = insurer_display + '|' + claim_norm   (workbook convention)
confidence 100 = claim_norm + insurer alias + reg match
confidence  80 = claim_norm + insurer alias (reg mismatch → manual)
confidence  60 = reg + invoice month window only → manual queue
```

**Excluded from post suggestions:** `evidence_type` / `source_type` in `Batch control`, `Bank advice only`.

---

## Golden case — OC-27-1401-1801-00004240

| ID | Action | Expected | Pass |
|----|--------|----------|------|
| R1 | Audit list for batch | Card found; `match_key` = `Bajaj General\|OC271401180100004240` | [ ] |
| R2 | Posted vs advice | If MAIN = batch ₹34,060, `action_code` flags **BATCH_LEAK** or equivalent | [ ] |
| R3 | Suggested split | Suggested Main/GST/TDS sum to claim advice (~₹22,426 net + components), not batch total | [ ] |
| R4 | UTR reference | Suggestion uses `SCBLN52026110900643817` on all three components | [ ] |
| R5 | Preview import | `identitiesMatch` passes for JC + RJ45CX8884 + IMBTAI2627009997 | [ ] |
| R6 | Commit post | Only after preview valid; new lines get `import_row_token`; no duplicate token+component | [ ] |

---

## Ingest (DBL-0107)

| ID | Action | Expected | Pass |
|----|--------|----------|------|
| I1 | Re-upload same file SHA | Rejected or new batch version; no duplicate advisory primary keys per batch | [ ] |
| I2 | Payment Advisories row counts | ~229 insurer advice rows (excludes header); batch controls stored with `excluded_from_post=true` | [ ] |
| I3 | Claim Reconciliation import | Flags preserved (`Unmatched advisory`, etc.) | [ ] |
| I4 | RLS anon | Cannot SELECT staging | [ ] |
| I5 | Recovery view user | Can SELECT staging + audit RPC | [ ] |

---

## Audit RPC (DBL-0108)

| ID | Action | Expected | Pass |
|----|--------|----------|------|
| A1 | `list_bodyshop_insurance_recon_audit` | Returns JSON array; no mutation | [ ] |
| A2 | NO_CARD row | Claim in workbook, no card — listed with reason | [ ] |
| A3 | POST_MISSING | Advice + card + zero insurance lines — suggests components | [ ] |
| A4 | FIX_REFERENCE | Lines posted, `reference` null — flagged | [ ] |
| A5 | OK | Posted amounts match advice; reference present | [ ] |

---

## Recovery UI + template (Phase 3)

| ID | Action | Expected | Pass |
|----|--------|----------|------|
| U1 | Export template with recon columns | Hidden `_suggested_*` populated where match exists | [ ] |
| U2 | Import file without recon columns | Legacy template still previews/commits | [ ] |
| U3 | Recon filter on Recovery | Shows only gap rows for selected batch month | [ ] |
| U4 | Batch control only | No suggestion rows in export for excluded advisories | [ ] |

---

## Regression — settlement ledger

| ID | Action | Expected | Pass |
|----|--------|----------|------|
| L1 | `add_bodyshop_settlement_line` without staging | Unchanged behaviour | [ ] |
| L2 | Reverse incorrect post | Reversal line; staging unchanged | [ ] |
| L3 | `recalc_bodyshop_settlement` | Insurance due matches Main+GST+TDS after fix | [ ] |

---

## Sign-off

| Tester | Environment | Date | Result |
|--------|-------------|------|--------|
| | staging | | |
| | prod (pilot read-only audit only) | | |
| Accounts | | | |