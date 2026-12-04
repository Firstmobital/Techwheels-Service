# BODYSHOP-INS-RECON-001 — E1 technical contracts (draft)

**Branch:** `main` only.  
**Scope:** Design + local development. **No production apply.**

## 1. Field semantics

| Field | Meaning | Source of truth |
|-------|---------|-----------------|
| `liability_amount_inr` / `do_amount_inr` | Insurer-authorised liability (pre-TDS gross liability line) | Liability / DO mail + assessment |
| `gross_advised_inr` | Stated gross before deductions when disclosed | Payment advice |
| `net_advised_inr` | Stated net remittance to garage | Payment advice / bank advice |
| `net_inr` | **Legacy** mapped column; may hold MAIN base, liability, or GST-only duplicate per event type | Dot ingest (preserved) |
| `gst_inr` | GST component disclosed on that evidence row | Mail / attachment |
| `tds_inr` | TDS on that evidence row | Mail / attachment |
| `payment_component` | `MAIN` \| `GST_ONLY` \| `TDS_ONLY` \| `LIABILITY` \| `OTHER` | Dot explicit or `insurance_recon_infer_payment_component` |

**Rule:** Matcher v3 uses `payment_component` + `effective_status`; v2 unchanged until flag flip.

## 2. OAuth scopes (production unchanged until deploy)

| Scope | Purpose | MCP / RPC |
|-------|---------|-----------|
| `insurance_recon:ingest` | Dot realtime + backfill (existing) | `dotIngestEvent`, health |
| `insurance_recon:read` | Closed-loop read-back | `dotGetClaimReconState`, audit lists |
| `insurance_recon:correct` | Corrections with idempotency | `dotApplyCorrection` (new), `apply_insurance_recon_correction` |
| `offline_access` | Refresh (W3c Phase B) | OAuth token endpoint |

**Invariant:** Bearer with **ingest only** MUST NOT call correction tools or `apply_insurance_recon_correction`.

**Metadata change (deploy-time):** extend `scopes_supported` in `dotReconOAuth.ts` `oauthAuthorizationServerMetadata()` and protected-resource metadata — **not edited on prod in this branch**.

## 3. Ingest contract (`dotIngestEvent` v2 additive)

Optional JSON keys (omitted → current behavior):

- `email_date_ist` / `source_email_date` — validated `YYYY-MM-DD`, not future vs ingest clock  
- `payment_component`  
- `liability_amount_inr`, `gross_advised_inr`, `net_advised_inr`  
- `idempotency_key` (defaults to `source_event_id`)

**Validation:** reject if `source_email_date` > `current_date` + 1 day slack for IST boundary.

## 4. Correction contract

`apply_insurance_recon_correction(p jsonb)`:

| Key | Required | Notes |
|-----|----------|-------|
| `idempotency_key` | yes | Unique per intended correction |
| `target_event_id` | yes | Original event id |
| `correction_kind` | yes | See DBL-0121 enum |
| `payload_after` | yes | Proposed field deltas (classification, not silent overwrite) |
| `reason` | yes | Operator / Dot narrative |
| `evidence_ref` | no | Gmail id, attachment, UTR |

**Supersession:** `correction_kind = supersede_liability` sets `target_event_id` active row `effective_status = superseded` via separate guarded trigger (E1.1) — **not** auto-run in draft migration.

## 5. Effective liability

Effective liability for claim `match_key`:

1. Latest active `insurance_do` / `LIABILITY` row by `source_email_date` desc, else `ingested_at`  
2. Minus active supersession corrections pointing at older liability events  
3. Exception rows (e.g. event 765) promote revised liability only after **verified** correction or ingest of `liability_revision` record

## 6. Idempotency and concurrency

- Ingest: unique `source_event_id` (existing) + optional `idempotency_key`  
- Corrections: unique `idempotency_key` on `insurance_recon_corrections`  
- Matcher refresh: advisory lock per `match_key` (`pg_advisory_xact_lock(hashtext(match_key))`) in v3 refresh (E1.1)

## 7. Closed-loop verification contract

Dot verifier after ingest/correct:

1. `dotGetClaimReconState(claim)` → returns `effective_main`, `effective_gst`, `effective_tds`, `effective_liability`, `event_ids[]`  
2. Compare to extraction transcript; if mismatch, open `exception` or human correction — **no auto-rewrite of production rows in E1 branch**

## 8. MCP tools (additive)

| Tool | Scope | Behavior |
|------|-------|----------|
| `dotGetClaimReconState` | read | JSON effective totals + flags |
| `dotApplyCorrection` | correct | Wraps RPC; dry_run param |
| `dotCompareMatcherShadow` | read | Wraps `compare_insurance_recon_matcher_v2_v3` |

Existing `dotIngestEvent` / `dotIngestHealth` unchanged.

## 9. Backward compatibility checklist

- [ ] Nullable columns; no NOT NULL on new semantics  
- [ ] v2 matcher functions untouched in DBL-0120–0122  
- [ ] Dot without new fields → same rows as today  
- [ ] UI reads `claim_status` until feature flag enables v3 display column  
- [ ] Historical rows never deleted; corrections append-only