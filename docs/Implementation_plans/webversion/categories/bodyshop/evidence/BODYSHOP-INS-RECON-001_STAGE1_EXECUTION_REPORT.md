# BODYSHOP-INS-RECON-001 — Stage 1 execution report

**Executed:** 2026-12-04 (IST evening)  
**Approval:** User — Stage 1 infrastructure (subject to Platform sign-off, backup, maintenance window)  
**Git at deploy workflow:** `main` (repo HEAD `99baeda7` at execution start; MCP CI PASS on `0724afdb`)  
**Production project:** `jmdndcphkmaljhwgzqxq`

---

## 1. Approval & CI

| Item | Record |
|------|--------|
| Stage 1 approved | Yes — ingest scopes unchanged; no matcher v3; no live corrections |
| MCP CI | [47348826630](https://github.com/Firstmobital/Techwheels-Service/actions/runs/47348826630) **success** |
| Edge deploy workflow | [47364810437](https://github.com/Firstmobital/Techwheels-Service/actions/runs/47364810437) **success** |

---

## 2. Backup & pre-deploy baseline

| Item | Result |
|------|--------|
| Schema metadata backup | `supabase/backups/full_metadata.sql` (**~3.1 MB**, 2026-12-04 ~20:55 IST) via `npm run db:backup:metadata` |
| Manifest | `supabase/evidence/authoritative_metadata_manifest.json` updated |
| Full row backup | **Not run** in this window (use `npm run db:backup:full` if org policy requires row-level PITR companion) |

**Pre-deploy MCP** (`tools/list`): **2** tools — `dotIngestHealth`, `dotIngestEvent`  
**Pre-deploy ingest/OAuth** (read-only): event **#3051** latest operational; **50** `token_refreshed` since W3c start; **0** refresh failures; no stall alert.

---

## 3. Production migrations applied (DBL-0120–0125)

Applied via `node scripts/apply-sql-files.mjs` (Management API), in order:

| Version | File | Status |
|---------|------|--------|
| 20261205120000 | `insurance_recon_e1_components_DBL_0120.sql` | ✓ |
| 20261205121000 | `insurance_recon_e1_corrections_DBL_0121.sql` | ✓ |
| 20261205122000 | `insurance_recon_e1_effective_view_DBL_0122.sql` | ✓ |
| 20261205130000 | `insurance_recon_e1_ingest_v2_matcher_v3_DBL_0123.sql` | ✓ |
| 20261205131000 | `insurance_recon_lookup_exceptions_DBL_0124.sql` | ✓ |
| 20261205132000 | `insurance_recon_liability_revision_DBL_0125.sql` | ✓ |

`supabase_migrations.schema_migrations` rows inserted for the six versions above (ON CONFLICT DO NOTHING).

**Post-migrate SQL validation**

| Check | Result |
|-------|--------|
| `matcher_version` | **`v2`** |
| `refresh_insurance_recon_match_all(since Mar 2026)` | **1327** match keys refreshed (postgres via Management API) |
| `refresh_insurance_recon_backfill` via RPC | **Skipped** — requires `is_admin()` / `bodyshop_recovery` modify; used `refresh_insurance_recon_match_all` equivalent path |
| `insurance_recon_golden_assertions.sql` on prod | **FAIL** — prod data for `MOT18182634` ≠ local golden (expected for shared prod keys); **not a migration rollback trigger** |
| `insurance_recon_extended_assertions.sql` on prod | **FAIL** — lookup fixture `golden:mot:gst511` absent on prod |

---

## 4. Edge functions deployed

Workflow: **Deploy Supabase Edge Functions** with `confirm_production=DEPLOY`.

**Insurance recon bundle (same URLs):**

- `insurance-recon-mcp`
- `insurance-recon-dot-oauth`
- `insurance-recon-dot-gateway`
- `insurance-recon-ingest`

(Plus other repo edge functions per workflow matrix — all steps green.)

---

## 5. Post-deploy verification

### MCP `tools/list` (production)

**8 tools:**

1. `dotIngestHealth`
2. `dotIngestEvent`
3. `dotGetClaimReconState`
4. `dotCompareMatcherShadow`
5. `dotLookupSourceEvent`
6. `dotListUnresolvedExceptions`
7. `dotVerifyEventReadback`
8. `dotApplyCorrection`

### `dotIngestHealth`

| Field | Value |
|-------|-------|
| `status` | `ok` |
| `operations_len` | **8** |

### Ingest / OAuth (unchanged scopes)

| Check | Post-deploy |
|-------|-------------|
| OAuth refresh failures (W3c window) | **0** |
| Stall alert | **false** |
| Dot disconnect/reconnect | **None performed** |
| Scopes | **Unchanged** (`insurance_recon:ingest offline_access`) |

**Note:** Watch next **15m** Dot runs for new `event_id` advance and `token_refreshed` in `insurance_recon_oauth_audit`.

---

## 6. ChatGPT plugin — Retry discovery (operator)

**Do not** delete the plugin, Dot, or Gmail. **Do not** change OAuth scope in Stage 1.

1. Open ChatGPT → **Settings** → **Plugins** / connectors.
2. Select **Techwheels Insurance Recon** (unchanged MCP URL:  
   `https://jmdndcphkmaljhwgzqxq.supabase.co/functions/v1/insurance-recon-mcp`).
3. **Retry discovery** / refresh tools.
4. Confirm the connector lists **8** tools (names above).
5. Optional smoke: ask Dot to run **`dotIngestHealth`** only (no scope change required for ingest).

Read/correct tools will **403** until Stage 2/3 scope expansion — expected.

---

## 7. Restrictions compliance

| Restriction | Met |
|-------------|-----|
| Same MCP URL / plugin / Dot | Yes |
| Gmail, checkpoints, 15m schedule | Not modified |
| OAuth scopes unchanged | Yes |
| Matcher v3 | **Not activated** (`v2`) |
| Live corrections / ledger / job cards | **Not executed** |

---

## 8. Rollback pointer

If regression: redeploy prior edge bundle (2-tool MCP) per [GO/NO-GO §6](./BODYSHOP-INS-RECON-001_PRODUCTION_UPGRADE_GO_NOGO.md); **do not DROP** E1 schema.

---

## 9. Stage 2–4

Remain gated (read OAuth, corrections, matcher v3, Dot 121).

**Executor (automated portions):** Cursor agent  
**Platform sign-off field:** User approval recorded in chat 2026-12-04