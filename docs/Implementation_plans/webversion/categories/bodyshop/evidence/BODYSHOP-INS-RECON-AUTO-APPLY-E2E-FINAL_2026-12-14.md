# Insurance Recon Auto-Apply E2E — Final Report (Dot 14 + POST_MISSING)

**Date:** 2026-12-14  
**Production:** `jmdndcphkmaljhwgzqxq`  
**Revision:** `20261214-dbl-0219` (auto-apply pipeline), builds on DBL-0217/0218  

## Executive summary

Dot’s first resume batch (**event ids 7093–7106 = 14 rows**) was ingested and matched, but **ledger auto-sync did not complete** for the one financially material new case (**TP20043762**) because `sync_bodyshop_insurance_recon_for_card` **hard-stopped on `multiple_match_keys`** (orphan VISOF alias `TAGTMICLM039897` on the same card as settlement mail `TP20043762`). **DBL-0219** replaces that guard with **financial identity counting**, adds a **validated-advice confidence path**, and runs **`insurance_recon_auto_apply_post_missing_batch`** from the existing **3-minute** deferred-sync cron.

**TP20043762** is now **posted MAIN ₹45,869.30** (+ TDS ₹787.75); claim status **`REF_MISSING`** (UTR only — not a posting failure). **`bodyshop_auto_apply_event`** row created **2026-12-14 13:49 IST**.

### Applied Auto dashboard vs database

| Metric | Value | Meaning |
|--------|------:|---------|
| `bodyshop_auto_apply_event` rows **14 Dec IST** | **22** (before fix) → **23** after TP advice log | Append-only log; all categories |
| **New `advice` in Dot batch 7093–7106** | **1** (card **1384** only) | 7093/7103 already had advice logged **9–10 Dec** |
| **Recovery Preview “Applied Auto” drill** | Often **~2 “new” visible** | UI lists only repair cards **in the selected preview period** with settlement primary; lifetime KPI since **7 Dec** does not move per ingest |

The gap between Dot **“14 eligible”** and **“2 new” on dashboard** is explained by: **(a)** only **3/14** rows had validated MAIN advice + card link; **(b)** **2/3** were already auto-applied historically; **(c)** **1/3** was blocked until DBL-0219; **(d)** UI period filter hides cards outside the open recovery window.

---

## Per-row outcome — Dot batch **7093–7106** (14 events)

| id | Insurer / claim | Card | eff MAIN | Claim status (after) | Ledger MAIN posted | Auto-apply advice | E2E verdict |
|----|-----------------|-----:|---------:|----------------------|-------------------:|-------------------|-------------|
| 7093 | Tata AIG TP20038464 | 964 | ₹148,559.17 | OK | ₹479,707.35* | Yes (10 Dec) | **Already applied** — ingest added evidence only |
| 7094 | Royal Sundaram PT01049537 | — | 0 | NO_CARD | — | No | **Unresolved** — no repair card |
| 7095 | Unknown / no claim | — | 0 | — | — | No | **Not eligible** — identity gap |
| 7096 | Unknown MOT18398897 | — | 0 | NO_CARD | — | No | **Unresolved** — insurer unknown + no card |
| 7097–7101 | Unknown threads | — | 0 | — | — | No | **Not eligible** — no claim_norm / VRN |
| 7099 | HDFC ERGO ack | — | 0 | — | — | No | **Not eligible** — registration mail only |
| 7102 | **Tata AIG TP20043762** | **1384** | **₹45,869.30** | **REF_MISSING** | **₹45,869.30** | **Yes (14 Dec)** | **Fixed DBL-0219** — was `POST_MISSING` / blocked |
| 7103 | SBI MVO4386641 | 1580 | ₹15,539.90 | OK | ₹15,539.90 | Yes (9 Dec) | **Already aligned** |
| 7104 | ICICI MOT18395911 | 1461 | 0 | OK | 0 | No | **Liability-only mail** — no advice posting |
| 7105 | Royal Sundaram PT01051058 | — | 0 | NO_CARD | — | No | **Unresolved** — no card |
| 7106 | HDFC bulk payment | — | 0 | — | — | No | **Not eligible** — no claim key on ingest |

\*Card 964 carries **historical multi-advice** ledger lines; matcher **OK** on effective MAIN for this key — accounts review if gross ledger exceeds mailbox target.

---

## Root causes fixed (DBL-0219)

1. **`multiple_match_keys` false positive** — Orphan import alias keys without financial signal counted as a second identity → sync refused. **Fix:** `insurance_recon_distinct_financial_claim_identities_for_card`.
2. **Confidence 90 gate** — Weak JC match (workshop TMPC claim vs mailbox TP id) at **70** blocked sync even with validated MAIN. **Fix:** allow **≥70** when `bodyshop_recon_has_validated_payment_advice` and `insurance_recon_repair_card_claim_compatible`.
3. **POST_MISSING not drained when queue empty** — Deferred cron exited without posting. **Fix:** `insurance_recon_auto_apply_post_missing_batch` on each drain (empty or spare capacity).
4. **Mailbox ingest** still uses `skip_auto_sync` + queue (**unchanged**); **3-minute** cron **`*/3 * * * *`** preserved.

---

## Financial impact (verified)

| Case | Before | After |
|------|--------|-------|
| TP20043762 MAIN posted | **₹0** | **₹45,869.30** |
| TP20043762 TDS posted | partial / gap | **₹787.75** |
| POST_MISSING eligible (validated advice + card) | **7** | **6** (TP cleared; remainder flagged — see below) |
| `bodyshop_auto_apply_event` 14 Dec | 21 | **23** |

---

## Remaining POST_MISSING / NO_CARD (production)

| Bucket | Count | Notes |
|--------|------:|-------|
| **NO_CARD** | **741** | Unmatched / no settlement path |
| **POST_MISSING eligible** | **6** | Auto-batch outcomes: cash_or_foc (**1**), mail_claim_mismatch (**3**), multiple_financial_match_keys (**1**), duplicate_financial_evidence (**1**) — require ops/Dot identity or accounts review |
| **REF_MISSING** (incl. TP20043762) | per-key | Ledger posted; **UTR/reference** missing on mail — not duplicate posting |

---

## Automation verification

- **Cron:** `insurance_recon_drain_deferred_card_sync(10, 150000)` every **3 minutes** (DBL-0204a schedule unchanged).
- **Ingest:** Dot retry / duplicate `source_event_id` unchanged; mailbox rows remain `mailbox_evidence` + `excluded_from_post` with engine semantics for MAIN (DBL-0217).
- **Checks:** `20261214160000_DBL_0219_auto_apply_e2e_checks.sql` pass (card 1384 financial idents = 1; no `multiple_match_keys`).
- **Evidence JSON:** `BODYSHOP-DOT-14-E2E-AUDIT_2026-12-14.json`, script `scripts/audit-dot-14-auto-apply.mjs`.

---

## Publication

- **DB:** `20261214160000_bodyshop_insurance_recon_auto_apply_e2e_DBL_0219.sql` applied via `apply-sql-files.mjs`.
- **Git:** migration, checks, audit script, this report, `DB_CHANGE_LEDGER` row **DBL-0219**.