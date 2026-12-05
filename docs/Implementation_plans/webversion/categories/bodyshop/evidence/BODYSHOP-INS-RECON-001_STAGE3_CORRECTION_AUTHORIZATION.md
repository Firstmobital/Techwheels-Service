# Stage 3 — `insurance_recon:correct` authorization (same plugin / MCP / Dot)

**Do not execute until Accounts + Platform approve.**

## Scope string (Advanced OAuth)

```text
insurance_recon:ingest insurance_recon:read insurance_recon:correct offline_access
```

| Field | Value |
|-------|--------|
| Resource | `https://jmdndcphkmaljhwgzqxq.supabase.co/functions/v1/insurance-recon-mcp` |
| PKCE | S256 |
| Server | `insurance-recon-dot-oauth` (unchanged) |

## Steps (operator)

1. **Do not** delete the plugin or change MCP URL.
2. Plugin → **Advanced OAuth** → add scopes above (ingest may remain in token).
3. **Disconnect → Connect** once (same Dot); confirm refresh row shows `insurance_recon:correct`.
4. **Retry discovery** — eight tools; test `dotApplyCorrection` with `dry_run: true` only.
5. Keep **15-minute** schedule, Gmail links, checkpoints **unchanged**.

## Live apply gates (server — DBL-0127)

| Requirement | Purpose |
|-------------|---------|
| `dry_run: true` default | MCP + SQL default safe |
| `evidence_ref` | Gmail message-id / `source_event_id` |
| `reason` | Audit trail |
| `accounts_approved: true` + `approval_reference` | Accounts ticket id |
| `expected_record_version` | Stale rejection |
| **New** `idempotency_key` for live apply | Blocks `dry_run` key + `dry_run: false` replay |
| Optional `promote_from_correction_id` | Links to approved dry-run proposal row |
| `rejected` rows | `finalize` blocked (DBL-0126) |

**Gmail / ingestion:** unchanged; read tools still work on **ingest** token without reconnect.