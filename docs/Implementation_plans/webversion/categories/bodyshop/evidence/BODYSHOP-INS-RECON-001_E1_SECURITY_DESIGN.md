# BODYSHOP-INS-RECON-001 — E1 security design (draft)

## Principles

1. **Least privilege:** Dot runtime uses ingest (+ optional read for verifier). Corrections use a separate OAuth client or scope with human-in-the-loop policy.
2. **Defense in depth:** Scope check at MCP layer **and** `insurance_recon_can_correct()` on RPC.
3. **Auditability:** Every correction row stores `created_by`, `idempotency_key`, before/after JSON.
4. **No production change in this phase:** Token issuance, plugin URL, and MCP deployment remain as deployed for W3c Phase B.

## OAuth

| Actor | Scopes | Storage |
|-------|--------|---------|
| Dot ChatGPT plugin | `insurance_recon:ingest`, `offline_access` | Refresh token in Supabase `insurance_recon_oauth_refresh_tokens` |
| Recovery admin UI | Supabase session + RLS | `insurance_recon_can_correct()` |
| Dot verifier (optional) | + `insurance_recon:read` | Same refresh row or second registration |

**Scope separation:** Authorization server metadata lists all scopes; Dot registration requests minimal set. Correct scope granted only to Accounts-approved client_id.

## MCP gateway

- Validate JWT `scope` claim contains required scope per tool.  
- Reject correction tools when `dry_run=false` without `correct` scope.  
- Rate-limit correction endpoints (E1.1) per client_id.

## Data

- RLS: `insurance_recon_corrections` SELECT for `insurance_recon_can_view()`, INSERT for `insurance_recon_can_correct()`.  
- Service role used only by edge functions, not Dot directly.  
- `payload` jsonb retained immutable on original events; corrections reference `target_event_id`.

## Threats

| Threat | Mitigation |
|--------|------------|
| Ingest token used to mass-correct | MCP + RPC scope split |
| Replay correction | `idempotency_key` unique |
| Backdated mail dates | `source_email_date` validation on ingest v2 |
| Shadow matcher leak | `compare_insurance_recon_matcher_v2_v3` requires `can_view` |

## W3c Phase B (unchanged)

Existing MCP URL, checkpoints, and 15-minute Dot schedule **must not** be altered by E1 branch work. OAuth reliability test continues on **current** scope set until deploy gate adds read/correct to metadata and Dot re-consents.