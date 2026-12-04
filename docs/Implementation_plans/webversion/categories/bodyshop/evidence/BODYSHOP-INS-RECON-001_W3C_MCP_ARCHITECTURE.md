# W3c — MCP plugin architecture (Dot vs platform OAuth)

**Status:** Phase A backend **live** · Dot unattended refresh **unverified** (Phase B) · W3c **NOT RESOLVED**

## Why we use MCP (not client_credentials on Dot)

ChatGPT Dot cannot hold Techwheels API secrets or run a machine `client_credentials` flow ([Dot FAQs](https://help.openai.com/en/articles/20001529-dots-privacy-security-and-safety-faqs)). The **Techwheels Insurance Recon** plugin (`insurance-recon-mcp`) is the only supported Dot write path.

| Actor | Holds secrets? | Calls token endpoint? |
|-------|----------------|------------------------|
| **Dot agent** | **No** | **No** |
| **ChatGPT connector** (Plugins OAuth) | Encrypted OAuth session (+ refresh after W3c) | **Yes** (automatic, on Dot’s behalf) |
| **Operator** (one-time Plugins UI) | Enters predefined `client_id` / `client_secret` for **ChatGPT only** | Only during browser sign-in |
| **Techwheels edge** | `DOT_OAUTH_*`, `DOT_INGEST_SECRET`, JWT signing | Issues / rotates tokens |
| **Platform scripts / smoke** | May use `client_credentials` | **Not used by Dot** |

`client_credentials` on `insurance-recon-dot-oauth` remains for **regression smoke and internal tooling** only. It is **not** part of the Dot architecture.

## W3c preserves the architecture

W3c hardens the **authorization_code + PKCE + refresh_token** path that ChatGPT’s MCP client already uses for plugins ([MCP auth](https://developers.openai.com/plugins/build/auth)). Dot still only invokes:

- `dotIngestHealth` (read-only, no Bearer)
- `dotIngestEvent` (Bearer attached by ChatGPT)

Dot custom instructions must **not** include ingest URLs, `DOT_INGEST_SECRET`, OAuth client secret, access tokens, or refresh tokens.

## Token renewal (transparent to Dot)

1. User completes OAuth once in **Plugins** (stores refresh token on OpenAI side when `offline_access` is granted).
2. On each MCP tool call, **ChatGPT** sends `Authorization: Bearer <access_token>`.
3. Before expiry, **ChatGPT** calls Techwheels `grant_type=refresh_token` (rotation on Techwheels DB) — **not Dot**.

**Empirical gap:** Public docs do not certify that **scheduled Dot** tasks refresh MCP OAuth for 72h without human approval. Phase B proves this for **Filter Insurance Emails**. If Phase B fails, build **Phase C** Gmail worker ([design](BODYSHOP-INS-RECON-001_W3C_PHASE_C_GMAIL_WORKER_DESIGN.md)).

## Reauthorize vs recreate plugin

| Action | When | Effect |
|--------|------|--------|
| **Retry discovery** | Metadata / tool list changed | Updates endpoints/scopes; **does not** issue a new refresh token |
| **Disconnect + reconnect OAuth** (same MCP server entry) | After W3c deploy, or refresh invalid | New auth code → access + **refresh** token — **required once post-W3c** |
| **Delete and re-add MCP server** | URL wrong or plugin corrupted | Same as reconnect; URL unchanged ⇒ reconnect is enough |

## Checkpoints and schedule

Historical backfill checkpoint and **15-minute** schedule live in **Dot task/memory/instructions**, not in Postgres (no `insurance_recon_*_checkpoints` table yet). Reconnect **must not** delete the Dot, its scheduled task, or Gmail connections. `insurance_recon_events` / claim status are unaffected by OAuth reconnect.

## References

- `BODYSHOP-INS-RECON-001_DOT_PLUGIN_SETUP.md` — operator reconnect steps
- `BODYSHOP-INS-RECON-001_DOT_CAPABILITY_VERIFICATION.md` — G1 MCP path
- `BODYSHOP-INS-RECON-001_W3C_PHASE_B_EVIDENCE.md` — acceptance test