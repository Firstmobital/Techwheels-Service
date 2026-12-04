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