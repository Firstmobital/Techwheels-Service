# W3c Phase A — evidence (2026-12-04)

**Status:** Phase A verification **PASS** (production). W3c **NOT RESOLVED** until Phase B (72h Dot + auto-refresh).

## Edge deploy

- Workflow: [47291026883](https://github.com/Firstmobital/Techwheels-Service/actions/runs/47291026883) — `Deployed Functions … insurance-recon-dot-oauth`, `insurance-recon-mcp`, `insurance-recon-dot-gateway` (2026-12-04T07:46Z, after `SUPABASE_ACCESS_TOKEN` rotation).

## Production verification (2026-12-04 IST)

| # | Check | Result |
|---|--------|--------|
| 1 | `grant_types_supported` includes `refresh_token` | **PASS** |
| 2 | `scopes_supported` includes `offline_access` | **PASS** (oauth + MCP protected-resource metadata) |
| 3 | PKCE S256 | **PASS** — auth code only issued with `code_challenge`; exchange requires verifier; `action=authorize` without PKCE → **400**. OAuth-shaped GET without challenge returns discovery metadata (**200**, no code issued). |
| 4 | Auth code → `access_token` + `refresh_token`, `expires_in` **900** | **PASS** (automation `w3c-phasea-*`) |
| 5 | `refresh_token` grant + rotation | **PASS** — new refresh on each refresh |
| 6 | Concurrent refresh | **PASS** — parallel requests: **1×200**, **1×400** |
| 7 | Legacy `client_credentials` ingest | **PASS** — `dotIngestEvent` **created** (`mcp-smoke-*`, `event_id` 157) |
| 8 | OAuth audit (no credentials in rows) | **PASS** — events include `token_issued`, `token_refreshed`, `refresh_failed`, `authorize_approved`; `meta` only flags; DB `token_hash` SHA-256 |
| 9 | Vercel ingest health panel | **PASS** (prior deploy `0b7735b`) |
| 10 | Evidence / recon intact | **PASS** — `insurance_recon_events` **156** total rows (incl. smoke); `insurance_recon_claim_status` **103**; latest prod row id **154** (`2026-12-03`) unchanged aside from smoke ids 155–157. No `insurance_recon_*_checkpoints` table yet (Dot-held state). |

### MCP / gateway smoke

- `GET insurance-recon-mcp` — discovery **ok**
- `dotIngestHealth` — **ok**
- `insurance-recon-dot-gateway?route=health` — **200**

## Operator — one-time reconnect

See chat instructions / `BODYSHOP-INS-RECON-001_DOT_PLUGIN_SETUP.md` § disconnect + reconnect with `offline_access`.

## Phase B

See `BODYSHOP-INS-RECON-001_W3C_PHASE_B_EVIDENCE.md`. **Not started** until operator confirms plugin reconnect + first authenticated Dot ingest.