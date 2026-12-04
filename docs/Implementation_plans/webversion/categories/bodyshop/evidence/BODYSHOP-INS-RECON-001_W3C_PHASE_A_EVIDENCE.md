# W3c Phase A — evidence (2026-12-04)

## Database

- Migration: `20261204120000_insurance_recon_oauth_refresh_tokens.sql` (**DBL-0114**)
- Applied: `node scripts/apply-sql-files.mjs` — **PASS**
- Checks: `20261204120000_insurance_recon_oauth_refresh_tokens_checks.sql` — **PASS**

## Git / Vercel (production frontend)

| Item | Result |
|------|--------|
| Commits | `0b7735b5` (W3c code), `4449521b` (workflow `--yes` fix) on `origin/main` |
| Vercel Production deploy | **PASS** — deployment `0b7735b` (2026-12-04T07:40:02Z) |
| Bundle check | `https://techwheels-service.vercel.app` contains `Ingestion health` + `brx-recov-ingest-health` |
| UI location | Bodyshop Recovery → Mailbox recon (admin) — **Ingestion health** panel |

## Edge functions (production) — BLOCKED

Code is on `main`. Deploy path: GitHub Actions **`Deploy Supabase Edge Functions`** (`deploy-edge-functions.yml`).

| Run | Time | Result |
|-----|------|--------|
| [47290899633](https://github.com/Firstmobital/Techwheels-Service/actions/runs/47290899633) | 2026-12-04 | **FAIL** — Supabase CLI requires `--yes`; no functions changed |
| [47291026883](https://github.com/Firstmobital/Techwheels-Service/actions/runs/47291026883) | 2026-12-04 | **FAIL** — `unexpected list functions status 401: Invalid access token` on `insurance-recon-dot-oauth`, `-dot-gateway`, `-mcp` (and other steps with `continue-on-error`) |

**Root cause:** Repository secret `SUPABASE_ACCESS_TOKEN` last updated **2026-06-12** — token rejected by Supabase API (401).

**Fix (operator):**

1. Create a new personal access token at [Supabase Account → Access Tokens](https://supabase.com/dashboard/account/tokens) (org member with deploy rights on `jmdndcphkmaljhwgzqxq`).
2. GitHub → `Firstmobital/Techwheels-Service` → Settings → Secrets → Actions → update **`SUPABASE_ACCESS_TOKEN`**.
3. Re-run workflow with `confirm_production` = `DEPLOY` (workflow now includes `--yes` on all deploy steps).

Local CLI deploy remains **403** (account privileges) — do not use as bypass.

### Production metadata (pre-edge-deploy snapshot)

```bash
curl -sS "https://jmdndcphkmaljhwgzqxq.supabase.co/functions/v1/insurance-recon-dot-oauth?well_known=oauth-authorization-server"
```

Observed **2026-12-04** after failed GH deploy:

- `grant_types_supported`: `authorization_code`, `client_credentials` only (**no `refresh_token` yet**)
- `scopes_supported`: `insurance_recon:ingest` only (**no `offline_access` yet**)
- Authorize without `code_challenge`: **302** (legacy; W3c expects **400** after deploy)

### Post-deploy verification checklist (run after successful edge deploy)

1. Metadata includes `refresh_token` and `offline_access`.
2. Authorize without PKCE → **400** `PKCE S256 required`.
3. Full PKCE auth-code exchange → `access_token` + `refresh_token`; `expires_in` **900**.
4. `grant_type=refresh_token` → new pair; old refresh invalid; parallel refresh → one winner.
5. `scripts/insurance-recon-mcp-smoke.sh` with `DOT_OAUTH_*` (+ optional `DOT_OAUTH_REFRESH_TOKEN`).
6. `dotIngestEvent` via client_credentials still **201** (regression).
7. `insurance_recon_oauth_audit` rows have no token material (operator SQL).
8. Evidence row counts unchanged except intentional smoke IDs.

### Production regression smoke (current legacy edge, 2026-12-04)

- `client_credentials` token issued — **PASS**
- `insurance-recon-dot-gateway?route=health` — **200**
- `dotIngestEvent` — **201** (`source_event_id` `w3c-deploy-verify-*`, `event_id` 155) — existing ingest path intact

## Operator — one-time reconnect (after edge deploy succeeds)

1. Confirm metadata checklist above.
2. ChatGPT → **Plugins** → **Techwheels Insurance Recon** → **Disconnect**.
3. Re-add per `BODYSHOP-INS-RECON-001_DOT_PLUGIN_SETUP.md`.
4. Scope: `insurance_recon:ingest offline_access` · PKCE **S256** on.
5. Complete OAuth once; run authenticated `dotIngestEvent` from Filter Insurance Emails Dot.

## Phase B

**Not started.** W3c remains **NOT RESOLVED** until edge deploy + reconnect + 72h unattended Dot evidence.