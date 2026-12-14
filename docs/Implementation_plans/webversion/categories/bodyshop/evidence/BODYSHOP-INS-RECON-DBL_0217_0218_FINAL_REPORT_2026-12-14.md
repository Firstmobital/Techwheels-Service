# BODYSHOP Insurance Recon — DBL-0217 / DBL-0218 Final Report

**Date:** 2026-12-14  
**Production:** `jmdndcphkmaljhwgzqxq`  
**Revisions:** `20261214-dbl-0217` (identity + semantics), `20261214-dbl-0218` (invoice perf + batched ops)

## Scope delivered

Cross-insurer reconciliation hardening from the audit tranche:

1. **Identity / invoice depth** — `source_facts`, `attachment_native_read`, cross-email `match_key` bridge on ingest, workshop claim preserved on card (no VISOF import overwrite).
2. **Financial capture** — Tata AIG `body_parsed` full-and-final MAIN; engine extract uses `claim_norm` and positive-MAIN shaped dedup (fixes zero-MAIN settlement cohort).
3. **Historical repair** — bridge backfill, batched matcher refresh, bounded NO_CARD relink, deferred ledger sync drain (DBL-0204a cron unchanged).
4. **Performance** — eliminated full-table `extract_invoice` in `WHERE`; VRN index + short-circuit extract + capped VRN mailbox scan (120 rows).

**Repo / DB:**  
`20261214140000…DBL_0217.sql`, `20261214150000…DBL_0218.sql`, sql_checks, `scripts/run-dbl-0218-historical-refresh.mjs`, `DB_CHANGE_LEDGER` rows **DBL-0217**, **DBL-0218**.

## Financial results (verified production)

| Key / case | Before (audit) | After |
|------------|----------------|-------|
| `Tata AIG\|TP20043762` effective MAIN | **0** | **₹45,869.30** (event #7102 semantics) |
| `SBI General\|MVO4400336` effective MAIN | (0204 golden) | **₹69,382.64** (regression pass) |
| Bridge-inferred events | — | **218** events updated (277 scanned) |
| Fleet “missed MAIN” (audit) | 1 confirmed key | **0** open missed-MAIN keys from that cohort |

**TP20043762 / card #1384**

- Identity invoice: **IMBTAI2627011563**, VRN **RJ45CH5128**, matcher → repair card **1384** (confidence **70**).
- Claim status: **`POST_MISSING`** with card linked — ledger auto-sync ran via deferred drain; **Dot must post** missing ledger lines (platform does not invent insurer posts).
- Identifiers on card: workshop claim on card **not** replaced by mailbox-only VISOF IDs (alt-id path uses `refresh_match_keys_for_card` where applicable).

## Historical matching & sync (batched)

Checkpointed runs (`DBL_0218_refresh_checkpoint.json`):

| Phase | Keys refreshed | Notes |
|-------|----------------|-------|
| Invoice-identity cohort | **239** | `insurance_recon_refresh_identity_invoice_keys_batch` |
| NO_CARD backfill batch | **750** | **13** new card links restored |
| NO_CARD eligible classify | **327** | `linkable_*` / `has_effective_main_*` |
| Deferred ledger drain | **4** cycles | **163 → 0** pending queue at validation snapshot |

**Cron:** `insurance_recon_drain_deferred_card_sync` schedule **`*/3 * * * *`** (unchanged). Ingest still uses `skip_auto_sync` + queue; Dot retry rules unchanged.

## Performance

| Symptom | Cause | Fix (DBL-0218) |
|---------|--------|----------------|
| 600s timeout on bulk refresh | `insurance_recon_extract_invoice_from_payload` evaluated in `WHERE` over all active events | `insurance_recon_payload_has_invoice_candidate` + PL/pgSQL short-circuit extract |
| Slow VRN mailbox probe | Sequential scan per VRN | Index `idx_insurance_recon_events_reg_norm_active`; mailbox loop capped **120** rows |
| Monolithic reprocess timeout | Full `refresh_insurance_recon_match_card_link_backfill` in one transaction | Bounded RPCs + `run-dbl-0218-historical-refresh.mjs` |

**Post-fix:** sql_check mailbox probe for TP VRN **< 15s** (limit 15s); single-key `refresh_insurance_recon_match('Tata AIG|TP20043762')` **~27s** with ledger enqueue/drain.

**Ongoing ops:** Re-run `node scripts/run-dbl-0218-historical-refresh.mjs --resume` after large Dot backfills; use `--only-eligible` or `--only-drain` for narrow passes. Per-key timeout **120s** in script (0192 pattern **90s** still valid for manual keys).

## Genuine unresolved exceptions (not fixed by SQL alone)

| Category | Count (prod 2026-12-14) | Action |
|----------|-------------------------|--------|
| `NO_CARD` claim status | **740** | Many lack billable settlement + card evidence; classify before manual matcher |
| Active events with VRN + **null** `match_key` | **~1,734** | Need Dot identity on ingest or invoice+VRN unique bridge (bridge exhausts when settlement/card ambiguous) |
| `POST_MISSING` / ledger gap | Per-key (incl. TP20043762) | Deferred sync **flagged/processed**; **Dot** posts ledger lines per §6 operating doc |
| 13 “settlement complete” zero-MAIN w/ **exception** + **insurance_do** only | Audit cohort | Not mailbox MAIN gaps — document-only / exception workflow |
| 6 `both_in_recon` mismatches | Audit | Manual/Dot verification |
| 48 TDS-only partial capture (DBL-0202 cohort) | Audit | Dot `extracted_payment` enrich for `net_inr` |
| VISOF `recon_import_only` alt-id (**17** cards) | Audit | Preserved; match via invoice path preferred |

## Validation commands

```bash
node scripts/apply-sql-files.mjs supabase/sql_checks/20261214150000_DBL_0218_invoice_perf_checks.sql
node scripts/apply-sql-files.mjs supabase/sql_checks/20261214140000_DBL_0217_identity_capture_checks.sql
node scripts/run-dbl-0218-historical-refresh.mjs --only-drain
```

## Publication

- **Git:** `main` includes migrations, checks, ops script, this report, ledger **DBL-0217** / **DBL-0218**.
- **Production:** Both migrations applied via `apply-sql-files.mjs`; historical batch pass executed 2026-12-14.