# W3c Phase A — evidence (2026-12-04)

## Database

- Migration: `20261204120000_insurance_recon_oauth_refresh_tokens.sql` (**DBL-0114**)
- Applied: `node scripts/apply-sql-files.mjs` — **PASS**
- Checks: `20261204120000_insurance_recon_oauth_refresh_tokens_checks.sql` — **PASS**

## Edge functions (code in repo)

Updated:

- `supabase/functions/_shared/dotReconOAuth.ts` — refresh issuance, rotation, PKCE required, audit
- `supabase/functions/_shared/dotReconOAuthDb.ts` — service client, SHA-256 hash
- `supabase/functions/insurance-recon-dot-oauth/index.ts` — `refresh_token` grant

**Production deploy:** Attempted `supabase functions deploy` — **403** (account privileges). Deploy via GitHub Actions `deploy-edge-functions` workflow or operator with deploy access.

Verify after deploy:

```bash
curl -sS "$SUPABASE_URL/functions/v1/insurance-recon-dot-oauth?well_known=oauth-authorization-server" | jq .grant_types_supported
# Expect includes "refresh_token"
```

## Web UI (needs Vercel deploy)

- `InsuranceReconIngestHealthPanel` on Bodyshop Recovery → Mailbox recon
- RPC `get_insurance_recon_ingest_health`

## Operator — one-time reconnect (REQUIRED before Phase B)

1. Deploy edge functions (above).
2. ChatGPT → **Plugins** → **Techwheels Insurance Recon** → **Disconnect**.
3. Add plugin again per `BODYSHOP-INS-RECON-001_DOT_PLUGIN_SETUP.md`.
4. Scope: `insurance_recon:ingest offline_access` · PKCE **S256** on.
5. Complete OAuth sign-in once.
6. In Filter Insurance Emails Dot, run a authenticated `dotIngestEvent` smoke (not health-only).

## Phase B

**Not started.** W3c remains **NOT RESOLVED** until 72h unattended Dot evidence.