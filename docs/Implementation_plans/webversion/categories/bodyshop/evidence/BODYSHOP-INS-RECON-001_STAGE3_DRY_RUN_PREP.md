# BODYSHOP-INS-RECON-001 — Stage 3 controlled dry-run prep

**Prepared:** 2026-12-04  
**Updated:** 2026-12-05 — dry-run harness executed; see [STAGE3_EXECUTION_REPORT](./BODYSHOP-INS-RECON-001_STAGE3_EXECUTION_REPORT.md).  
**Status:** Dry-run **PASS**; live corrections still **NO-GO**.

---

## 1. Preconditions (gates)

| Gate | Owner | Status |
|------|-------|--------|
| Stage 2 read-back PASS | Platform | ✓ [STAGE2_FUNCTIONAL_VERIFICATION](./BODYSHOP-INS-RECON-001_STAGE2_FUNCTIONAL_VERIFICATION.md) |
| W3c Phase B PASS or documented waiver | Platform | IN PROGRESS (~2026-12-07) |
| Accounts correction window approval | Accounts | PENDING |
| Full backup if org requires row-level | Platform | Metadata only today |
| Shadow sign-off on v2→v3 diffs | Accounts + Platform | Inventory in [MATCHER_V2_V3_SHADOW_PRODUCTION.json](./BODYSHOP-INS-RECON-001_MATCHER_V2_V3_SHADOW_PRODUCTION.json); **436** claims with material diff — **not** a go-live v3 trigger |

---

## 2. OAuth change (when Accounts approves — not now)

**Same plugin, same MCP URL.** Single reconnect to add **`insurance_recon:correct`** while keeping ingest + offline:

```text
insurance_recon:ingest insurance_recon:read insurance_recon:correct offline_access
```

Resource: `https://jmdndcphkmaljhwgzqxq.supabase.co/functions/v1/insurance-recon-mcp`  
PKCE S256 unchanged.

**Until reconnect:** Dot **cannot** call `dotApplyCorrection` successfully (verified Stage 2).

**Do not** reconnect for Stage 3 prep alone.

---

## 3. Dry-run protocol (`dotApplyCorrection`)

### 3.1 Dot / MCP rules

1. **Always** `dry_run: true` in Dot instructions until Accounts names an idempotency key for apply.
2. Never batch `dry_run: false` across claims.
3. After each dry-run, call `dotGetClaimReconState` and compare `payload_after` to Gmail / insurer PDF evidence.
4. Use stable **`idempotency_key`** per proposed change (claim + kind + evidence hash).

### 3.2 Server behavior (known)

| Step | Behavior |
|------|----------|
| MCP | Requires `insurance_recon:correct` |
| `dry_run: true` | Runs `apply_insurance_recon_correction` → row in `insurance_recon_corrections` with `verification_status` **pending**; **skips** `finalize_insurance_recon_correction` |
| `dry_run: false` | Finalize + supersede / effective recompute (Stage 4 / gated apply) |

**Hygiene:** Pending dry-run rows are auditable; Accounts reviews before any finalize. Stage 2 left one pending probe row (`st2-dry-*` on event **75**) — exclude from production correction KPIs or mark in ledger review.

### 3.3 Sample dry-run set (ordered)

| # | Claim / event | Tool sequence | Intent |
|---|---------------|---------------|--------|
| 1 | **ICICI Lombard\|MOT18182634** | `dotCompareMatcherShadow` → `dotGetClaimReconState` → dry-run **classification** (GST_ONLY on applicable advisories) | Validate MAIN vs GST split without matcher v3 flip |
| 2 | **Tata AIG\|TP20038298** | State → dry-run **supersede** (TP liability revision golden) | Liability revision path |
| 3 | **Tata AIG\|3001672209** | Shadow + state | TDS / net stability |
| 4 | **SBI** — event **#75** + **#2806** | `dotLookupSourceEvent` both → state on each `match_key` | Insurer alias / duplicate-key policy before correction |
| 5 | Random **NO_CARD** from `dotListUnresolvedExceptions` | Lookup + state only (no correct until card linked) | Exception hygiene |

**Forbidden in Stage 3 dry-run window:** `dry_run: false`, settlement line posts, Repair Tracker DO writes (corrections RPC must not touch `bodyshop_settlement_lines` / `bodyshop_repair_cards` — re-verify via [E1 regression plan](./BODYSHOP-INS-RECON-001_E1_REGRESSION_TEST_PLAN.md)).

---

## 4. Matcher v3 shadow programme (parallel, read-only)

| Action | Command / tool |
|--------|----------------|
| Refresh full queue rollup | `node scripts/insurance-recon-prod-shadow-sweep.mjs` |
| Per-claim drill | `dotCompareMatcherShadow` |
| Insurer QA | Sort `insurer_rollup` in shadow JSON; prioritize **ICICI Lombard** (206 diffs / 302 claims) |

**Activation:** `matcher_version` → `v3` is **Stage 4** only, after shadow CSV sign-off — **not** part of Stage 3 dry-run.

---

## 5. Rollback if dry-run exposes defect

1. Stop Dot correction prompts (`dry_run` only off in docs).
2. Redeploy edge only if MCP defect; **no** DB DROP.
3. Redact erroneous pending rows in `insurance_recon_corrections` per Accounts (no silent delete).

---

## 6. Monitoring during Stage 3 (when started)

- `node scripts/w3c-phase-b-monitor.mjs` daily  
- Dashboard **Ingestion health** panel (admin)  
- Alert on `refresh_failed` or `stall_no_operational_ingest_30m`  
- **Do not** change 15-minute Dot schedule or Gmail checkpoints

---

## 7. Sign-off checklist (Stage 3 start — empty until gates close)

- [ ] Accounts ticket: correction window dates + dry-run claim list  
- [ ] OAuth reconnect with `insurance_recon:correct` completed  
- [ ] Dry-run samples reviewed (minimum 5 rows above)  
- [ ] Named idempotency keys approved for first `dry_run: false` (single claim)  
- [ ] Full DB backup (if required) recorded  