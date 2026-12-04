# BODYSHOP-INS-RECON-001 — Connect Dot via MCP plugin

**For Dot / Accounts operator.** Share this doc with Dot — **no secrets in chat**.

---

## Plugin identity (for Dot)

| Field | Value |
|-------|--------|
| **Display name** | `Techwheels Insurance Recon` |
| **MCP server URL** | `https://jmdndcphkmaljhwgzqxq.supabase.co/functions/v1/insurance-recon-mcp` |
| **Tools** | `dotIngestHealth` (read-only), `dotIngestEvent` (write, OAuth) |

Dot uses plugins from the ChatGPT **Plugins** tab ([Dot FAQs](https://help.openai.com/en/articles/20001529-dots-privacy-security-and-safety-faqs)). OpenAPI Custom GPT Actions are **not** used.

---

## One-time: add plugin (ChatGPT Plugins)

1. ChatGPT → **Plugins** → **+** → **Add custom MCP server**
2. **Name:** Techwheels Insurance Recon  
3. **Server URL (exact, do not truncate):**  
   `https://jmdndcphkmaljhwgzqxq.supabase.co/functions/v1/insurance-recon-mcp`  
   (`insurance-recon` alone is **wrong** — must end with `-mcp`.)
4. **Authentication:** **OAuth** → **User-Defined OAuth Client**
5. **Client ID:** `techwheels-dot-ingest`  
6. **Client secret:** `DOT_OAUTH_CLIENT_SECRET` from `.env.local` (plugin form only).
7. **Callback URL:** copy from ChatGPT (e.g. `https://chatgpt.com/connector/oauth/...`) — Platform allows this pattern.
8. Click **Retry discovery** after Platform deploy. If discovery still fails, open **Advanced OAuth settings** and set:

| Field | Value |
|-------|--------|
| Auth URL | `https://jmdndcphkmaljhwgzqxq.supabase.co/functions/v1/insurance-recon-dot-oauth` (ChatGPT adds `response_type`, `client_id`, etc.; **no** `action=authorize` required) |
| Token URL | `https://jmdndcphkmaljhwgzqxq.supabase.co/functions/v1/insurance-recon-dot-oauth` |
| Resource | `https://jmdndcphkmaljhwgzqxq.supabase.co/functions/v1/insurance-recon-mcp` |
| Scope | `insurance_recon:ingest offline_access` |
| **PKCE (S256)** | **Required** (W3c) |

**After W3c deploy (DBL-0114):** Disconnect the plugin, then reconnect once so ChatGPT stores a **refresh token**. Routine reconnect should not be needed.

Discovery URLs (for support):  
`.../insurance-recon-mcp?well_known=oauth-protected-resource`  
`.../insurance-recon-dot-oauth?well_known=oauth-authorization-server`

9. Complete OAuth sign-in when prompted.  
10. **Install** for the workspace Dot uses.

**Do not** paste `DOT_INGEST_SECRET` or ingest URLs into Dot custom instructions.

---

## W3c — Reconnect **existing** plugin (one-time, same MCP entry)

Use this when **Techwheels Insurance Recon** is already installed but was authorized **before** W3c (`offline_access` + refresh tokens). **Do not** delete the Dot, its **15-minute** scheduled task, or Gmail connections. **Do not** put client secret or tokens in Dot instructions.

1. Open [chatgpt.com/plugins](https://chatgpt.com/plugins) (same account/workspace the Dot uses).
2. Find **Techwheels Insurance Recon** → open connection / settings.
3. **Retry discovery** once (confirms `refresh_token` grant and `offline_access` in metadata).
4. **Disconnect** or **Revoke** the OAuth connection for this plugin (not delete the MCP server unless broken).
5. Confirm **Advanced OAuth** matches the table in §8 above (`offline_access`, Resource = `.../insurance-recon-mcp`, PKCE **S256**).
6. Click **Connect** / **Authorize** → complete browser sign-in once.  
   - Client ID / secret: enter only in this **Plugins** form (`techwheels-dot-ingest` + secret from secure store). **Dot never sees these.**
7. **Install** / enable the plugin for the workspace if prompted.
8. Open **Filter Insurance Emails** Dot → run verification prompt below (authenticated `dotIngestEvent`).
9. Confirm the Dot’s saved **15-minute** schedule is still active; re-paste §3.3c from `BODYSHOP-INS-RECON-001_DOT_INTEGRATION.md` only if the Dot lost checkpoint wording.

**Re-create the MCP server** only if the URL was wrong or discovery is permanently broken; otherwise reconnect is enough.

Architecture: [BODYSHOP-INS-RECON-001_W3C_MCP_ARCHITECTURE.md](BODYSHOP-INS-RECON-001_W3C_MCP_ARCHITECTURE.md).

---

## Dot verification prompt (after install)

```text
Using the Techwheels Insurance Recon plugin only:
1. Call dotIngestHealth and paste the JSON result.
2. After W3c reconnect: run one authenticated dotIngestEvent smoke, then resume the 15-minute schedule (realtime + historical backfill per operator policy).
```

Expected: `production_ingest_configured: true` in health JSON.

---

## Dot ingest prompt (after operator approval)

```text
For each new insurance row you parsed from Gmail, call dotIngestEvent on Techwheels Insurance Recon with stable source_event_id (thread:message:row). On duplicate status, skip retries. Summarize created vs duplicate counts.
```

---

## Platform smoke (not Dot UI)

```bash
# From repo with .env.local loaded
bash scripts/insurance-recon-mcp-smoke.sh
```

---

## Revision history

| Date | Change |
|------|--------|
| 2026-12-02 | MCP plugin W3b for Dot; OAuth authorization_code + tools |