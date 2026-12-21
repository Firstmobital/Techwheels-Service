# BODYSHOP-INS-RECON-001 — W3c Permanent OAuth & ingestion reliability

**Plan extension:** `BODYSHOP-INS-RECON-001_MAILBOX_INSURANCE_RECONCILIATION_PLAN_2026-12-02.md`  
**Wave:** W3c (blocks historical backfill + unattended realtime)  
**Status:** **Phase A complete** · **Phase B in progress** — **accepted observation window** **2026-12-17 12:52:20 IST** → earliest completion **2026-12-20 12:52:20 IST** (recovery baseline event **7312**; prior 4 Dec window superseded for B4 after manual reconnects).  
**Conclusion:** **NOT RESOLVED** — 72h unattended Dot verification through ~2026-12-07 13:25 IST.

---

## 1. Executive summary

The Insurance Recon MCP plugin forces **manual reconnection** because the Techwheels OAuth server issues **only short-lived access tokens (1 hour)** and **does not issue or support refresh tokens**. When ChatGPT Dot’s access token expires, `dotIngestEvent` returns **401** until the operator repeats the OAuth connector flow.

This is a **server-side OAuth gap**, not primarily an operator mistake. Machine `client_credentials` smoke tests can pass while the **authorization_code + PKCE** path used by Dot still requires periodic human re-auth.

**Permanent fix:** Implement full **authorization-code + PKCE + refresh_token + rotation** with **durable storage**, stable signing configuration, MCP-compliant metadata, and **ingestion health monitoring**. Optionally add a **server-side Gmail worker** (Phase C) if Dot cannot meet 72h unattended criteria after OAuth hardening.

---

## 2. Root cause analysis (evidence)

### RC-1 — No refresh token on initial authorization (PRIMARY)

| Evidence | Location |
|----------|----------|
| Token response fields | `exchangeAuthorizationCode` → returns only `access_token`, `expires_in`, `scope` | `supabase/functions/_shared/dotReconOAuth.ts` ~109–113, 180 |
| Same for `client_credentials` | `issueDotAccessToken` only | same file ~91–106 |
| Token endpoint grants | `grant_types_supported`: `authorization_code`, `client_credentials` only — **no `refresh_token`** | `oauthAuthorizationServerMetadata()` ~59 |

**Impact:** ChatGPT expects to refresh tokens when `offline_access` / refresh_token is available ([OpenAI MCP auth](https://developers.openai.com/apps-sdk/build/auth), community OAuth guides). Without `refresh_token`, **every ~3600s** (or on connector policy) Dot loses write access to `dotIngestEvent`.

### RC-2 — No `offline_access` scope

| Evidence | Location |
|----------|----------|
| Single scope advertised | `scopes_supported: ['insurance_recon:ingest']` only | `dotReconOAuth.ts` ~62–63 |
| Token response | No `refresh_token` field | `insurance-recon-dot-oauth/index.ts` ~109–113 |

### RC-3 — PKCE implemented but optional at authorize time

| Evidence | Notes |
|----------|--------|
| `code_challenge_methods_supported: ['S256']` | Metadata OK |
| `exchangeAuthorizationCode` | Validates PKCE **only if** `code_challenge` present on auth code JWT | ~171–178 |
| Authorize flow | Auto-approves without enforcing PKCE on all ChatGPT requests |

**Risk:** Low for reconnection issue; **medium** for spec compliance if clients omit PKCE.

### RC-4 — Stateless JWT-only codes and tokens (no revocation store)

| Evidence | Notes |
|----------|--------|
| Auth codes | JWT (`grant: 'code'`, 600s TTL) — not one-time server-side consume |
| Access tokens | JWT HS256, 3600s |
| Refresh | **None** — no DB table for tokens / rotation / revocation |

**Impact:** Cannot revoke compromised refresh tokens; cannot audit active Dot sessions; cannot rotate refresh tokens per OAuth best practice.

### RC-5 — Signing key stability depends on deploy discipline

| Evidence | Notes |
|----------|--------|
| `DOT_OAUTH_JWT_SIGNING_SECRET` env | All codes + access tokens signed with HS256 |
| Edge redeploy | If secret changes without migration, **all outstanding access tokens invalidate immediately** |

**Impact:** Spurious mass disconnects after deploy if secret rotated casually.

### RC-6 — MCP / OAuth metadata gaps vs current OpenAI MCP auth guide

| Gap | Current | Expected (MCP OAuth 2.1) |
|-----|---------|---------------------------|
| `refresh_token` grant | Missing | Token endpoint accepts `grant_type=refresh_token` |
| `offline_access` | Missing | Advertised + issued with refresh |
| `resource` parameter | Not validated on token exchange | Echo/bind token to `mcpResourceUrl()` |
| Protected resource metadata | Present on MCP GET | OK |
| Auth failure logging | Generic 401 | Structured logs without secrets |
| `WWW-Authenticate` on MCP | Present for `dotIngestEvent` | OK (`insurance-recon-mcp/index.ts` ~177) |

### RC-7 — Health signal does not prove OAuth continuity

| Evidence | Notes |
|----------|--------|
| `dotIngestHealth` | **No Bearer required** | `insurance-recon-mcp/index.ts` ~151–159 |
| Operator sees `production_ingest_configured: true` | Only proves `DOT_INGEST_SECRET` set on server |
| Does **not** prove Dot connector token valid or refresh working |

This explains **G2 vs 1.5.2e.1** confusion in plan tracker.

### RC-8 — No server-side Gmail path (ingestion single point of failure)

Dot → MCP → `insurance-recon-ingest` (secret) is the only automated path. OAuth failure **stops all ingest**; no queue replays from a worker with independent Gmail OAuth.

### RC-9 — No admin ingestion dashboard

Bodyshop Recovery has mailbox **recon** UI but no **ingest pipeline** health (last sync, token renewal, backfill progress).

---

## 3. Affected components (audit map)

| Component | Role | OAuth / auth today |
|-----------|------|-------------------|
| `insurance-recon-dot-oauth` | Authorization + token endpoint | Auth code + PKCE optional; **no refresh** |
| `insurance-recon-mcp` | MCP tools, protected resource metadata | Verifies Bearer JWT for `dotIngestEvent` |
| `insurance-recon-dot-gateway` | Legacy HTTP gateway | Same Bearer verification |
| `_shared/dotReconOAuth.ts` | Shared JWT + metadata | **Core gap** |
| `insurance-recon-ingest` | Staging RPC | `DOT_INGEST_SECRET` only (not Dot OAuth) |
| Scripts | `insurance-recon-mcp-smoke.sh` | Uses `client_credentials` — **not Dot path** |

---

## 4. Implementation plan — Phase A (OAuth hardening) **REQUIRED**

**Ledger:** propose **DBL-0114** (schema: `insurance_recon_oauth_tokens` + optional `insurance_recon_oauth_audit`).

### A.1 Database (refresh persistence)

Create governed tables (service_role + edge function only):

- `insurance_recon_oauth_refresh_tokens`
  - `id` uuid PK
  - `token_hash` text unique (SHA-256 of refresh token, never store plaintext)
  - `client_id` text
  - `redirect_uri` text
  - `scope` text
  - `resource` text (MCP resource URL)
  - `issued_at`, `expires_at`, `revoked_at`
  - `replaced_by_id` uuid (rotation chain)
  - `last_used_at`
  - `connector_label` text optional (e.g. `chatgpt-dot-production`)

- `insurance_recon_oauth_audit` (append-only)
  - `event` (`authorize`, `token_exchange`, `refresh`, `refresh_failed`, `revoke`)
  - `client_id`, `grant_type`, `error_code` (no secrets)

RLS: deny authenticated/anon; edge functions use service role.

### A.2 `_shared/dotReconOAuth.ts` extensions

1. **Scopes:** `insurance_recon:ingest`, `offline_access` (both in metadata).
2. **`issueDotAccessToken`:** shorten access TTL to **900s** (15m) once refresh works; keep 3600s during migration week if needed.
3. **`exchangeAuthorizationCode`:**
   - Issue `refresh_token` (opaque random 32+ bytes).
   - Persist hash + metadata in DB.
   - Return OAuth token response:
     ```json
     {
       "access_token": "...",
       "token_type": "Bearer",
       "expires_in": 900,
       "refresh_token": "...",
       "scope": "insurance_recon:ingest offline_access"
     }
     ```
4. **New `refreshAccessToken(grant)`:**
   - Validate refresh token hash, expiry, revocation.
   - **Rotate:** issue new refresh token, revoke old (chain `replaced_by_id`).
   - Issue new access JWT.
5. **New `revokeRefreshToken`** (optional admin RPC / logout).
6. **`resource` parameter:** accept on authorize + token requests; store on token row; optional claim in access JWT.
7. **PKCE:** require `code_challenge` + S256 for `authorization_code` from ChatGPT redirect URIs.
8. **Logging:** `console.log` structured JSON events (grant type, client_id, outcome) — never log tokens/secrets.

### A.3 `insurance-recon-dot-oauth/index.ts`

- Handle `grant_type=refresh_token` on POST token endpoint.
- Update `oauthAuthorizationServerMetadata()`:
  - `grant_types_supported`: add `refresh_token`
  - `scopes_supported`: add `offline_access`
- Optional: `revocation_endpoint` if implementing RFC 7009.

### A.4 Signing key stability (A.8 / A.9)

- Document **immutable** `DOT_OAUTH_JWT_SIGNING_SECRET` in Supabase function secrets (no casual rotation).
- Add deploy checklist: rotating secret requires dual-signing window or forced reconnect comms.
- Future: load signing key from DB `insurance_recon_oauth_signing_keys` with `kid` in JWT header (v2).

### A.5 MCP authentication challenges

- Keep / extend `WWW-Authenticate` on MCP 401 (`resource_metadata`, `scope`).
- Ensure `verifyDotBearer` checks `resource` claim when present.

### A.6 Tests (automated)

Extend `scripts/insurance-recon-mcp-smoke.sh`:

1. Auth code exchange mock (JWT code) → assert `refresh_token` present.
2. `grant_type=refresh_token` → new access token.
3. Reuse old refresh → **invalid_grant** (rotation).
4. Expired access → refresh → `dotIngestEvent` succeeds.

**Cannot replace** Dot UI test (Phase B).

### A.7 Deploy order

1. Apply DB migration (DBL-0114).
2. Deploy edge functions (`dot-oauth`, `mcp`, shared).
3. **Operator: Disconnect + reconnect** MCP plugin once (obtain first refresh token).
4. Run smoke + document evidence.

---

## 5. Phase B — Unattended verification (ACCEPTANCE GATE)

**Status:** **IN PROGRESS** — observation window **2026-12-17 12:52:20 IST** through **2026-12-20 12:52:20 IST**; interim NO-GO **17 Dec ~13:51 IST** (window incomplete). Required before declaring W3c resolved.

| Step | Owner | Evidence artifact |
|------|-------|-------------------|
| B.1 | Operator | Reconnect Dot with new OAuth (post A.7) |
| B.2 | Operator | Enable Dot scheduled automation (§3.2 plan) at 15m cadence |
| B.3 | Platform | Temporarily set access TTL **300s** in staging; prod **900s** after pass |
| B.4 | Operator | Confirm **no manual reconnect** across **≥3** access expirations in 24h |
| B.5 | Operator + Platform | **72h** prod log: ingest events continue, `insurance_recon_oauth_audit` shows `refresh` successes |
| B.6 | Operator | Dot chat log snippet: `dotIngestEvent` after overnight idle (not curl) |

**Fail criteria:** Any ingest gap >30m attributable to 401/OAuth while mail pending → escalate to Phase C.

---

## 6. Phase C — Server-side ingestion worker (CONTINGENCY)

Trigger if Phase B fails or OpenAI connector cannot retain refresh (known community issues).

### C.1 Architecture (recommended)

| Piece | Technology |
|-------|------------|
| Scheduler | Supabase `pg_cron` every **10–15m** or dedicated edge cron |
| Worker | New edge function `insurance-recon-gmail-worker` |
| Gmail OAuth | Google OAuth refresh tokens per mailbox (2 accounts) — **separate** from Dot OAuth |
| State | `insurance_recon_ingest_checkpoints` (account, mailbox_cursor, month_backfill, last_message_id) |
| Queue | `insurance_recon_ingest_pending` (payload jsonb, retries, idempotency key) |
| Write path | Existing `ingest_insurance_recon_event` RPC (no ledger post) |

### C.2 Backfill order

Newest-first within month; months: **Dec 2026 → Nov → Oct → … → Mar 2026** (operator-locked sequence in checkpoint table).

### C.3 Dot role after C

Dot = monitoring, exception triage, insurer-format QA — **not** sole ingest transport.

### C.4 Effort estimate

**8–15 dev days** (Gmail MIME parsing, attachment rules, dual-account secrets, checkpoint UI).

---

## 7. Phase D — Bodyshop Recovery ingestion health dashboard

**Ledger:** DBL-0115 or extend DBL-0114 views + RPC `get_insurance_recon_ingest_health`.

### D.1 UI section (admin, Mailbox recon workspace)

| Field | Source |
|-------|--------|
| MCP connection status | Latest `refresh` success vs failure in audit; optional heartbeat from Dot |
| Last successful Gmail sync | Worker checkpoint **or** max(`ingested_at`) from events |
| Last API ingest | max(`ingested_at`) on `insurance_recon_events` (exclude smoke ids) |
| Next scheduled run | cron next run |
| Token renewal status | last refresh_at + expires_at |
| Events received today | count events IST day |
| Pending historical | checkpoint backlog estimate |
| Month-wise backfill | checkpoint per month |
| Failed events | pending queue dead-letter count |
| Latest error | audit / worker last error (redacted) |
| Auto-recovery | flag: refresh succeeded after prior failure |

### D.2 Alerts

- Admin banner / KPI red when: **no ingest 30m** AND pending checkpoint rows exist.
- Do not alert on duplicate-only traffic.

---

## 8. Phase E — Acceptance criteria mapping

| Criterion | Phase | Verification |
|-----------|-------|----------------|
| No routine manual reconnect | A + B | 72h Dot run |
| Auto recovery after token expiry | A + B | OAuth audit `refresh` + ingest continuity |
| No lost records on auth failure | C or A | Pending queue + idempotent `source_event_id` |
| Historical backfill automatic | B (Dot) or C (worker) | Checkpoint progress |
| Realtime ingest active | B/C | Events/min dashboard |
| No duplicate financial evidence | Existing | `ingest` duplicate status |
| No auto ledger post | Existing | Staging-only |

---

## 9. Work breakdown & ownership

| ID | Task | Owner | Depends |
|----|------|-------|---------|
| W3c-A1 | DBL-0114 migration + checks | Platform | — |
| W3c-A2 | Refresh + rotation in `dotReconOAuth.ts` | Platform | A1 |
| W3c-A3 | Token endpoint + metadata | Platform | A2 |
| W3c-A4 | Smoke script refresh tests | Platform | A3 |
| W3c-A5 | Deploy + operator reconnect runbook | Platform + Accounts | A4 |
| W3c-B1 | 72h unattended prod test | Accounts + Platform | A5 |
| W3c-D1 | Ingest health RPC + Recovery UI | Platform | A1 |
| W3c-C1 | Gmail worker (if B fails) | Platform | B1 fail |

Update main plan **Task 1.5.2w** (new) and tracker when A1 starts.

---

## 10. Risks

| Risk | Mitigation |
|------|------------|
| ChatGPT connector ignores refresh_token | Phase B test early; Phase C fallback |
| Connector re-auth on every tool call (OpenAI forum) | Monitor audit frequency; tolerate if ingest works |
| Secret rotation outage | Immutable secret policy + runbook |
| Dual OAuth confusion (Dot vs Gmail worker) | Separate tables and dashboard sections |

---

## 11. Current status statement

- **Root cause identified:** missing refresh-token lifecycle (RC-1, RC-2).
- **Implementation plan:** this document (W3c).
- **Issue resolved:** **NO** — pending A1–A5 and B72h evidence.
- **Do not** disable OAuth or issue non-expiring access tokens.

---

## 12. Revision history

| Date | Change |
|------|--------|
| 2026-12-04 | W3c investigation + plan (Cursor Agent) |