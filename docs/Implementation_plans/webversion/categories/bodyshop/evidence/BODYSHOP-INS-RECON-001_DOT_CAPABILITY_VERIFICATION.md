# BODYSHOP-INS-RECON-001 — Dot vs Custom GPT vs MCP (capability verification)

**Date:** 2026-12-02  
**Status:** **G1 resolved — Dot uses MCP plugin.** Plugin **Techwheels Insurance Recon** connected (OAuth, Dec 2026). **G2 open:** Dot chat calls `dotIngestHealth`.

---

## Question

Does **Dot** support importing **OpenAPI Custom GPT Actions** with **OAuth `client_credentials`** (as built in W3: `insurance-recon-dot-oauth` + gateway + `BODYSHOP-INS-RECON-001_dot_action.openapi.yaml`)?

## Answer (from public OpenAI documentation)

**We cannot confirm yes.** Public docs describe **three different integration surfaces**. They are not interchangeable.

| Surface | How you connect | OpenAPI Action schema? | OAuth `client_credentials` in docs? |
|--------|------------------|-------------------------|--------------------------------------|
| **Dot** | Uses **plugins** already connected in ChatGPT **Plugins** tab; permissions shared with Dot, ChatGPT, Codex ([Dot FAQs](https://help.openai.com/en/articles/20001529-dots-privacy-security-and-safety-faqs)) | **Not described** | **Not described** |
| **Custom GPT → Actions** | GPT builder → paste/import OpenAPI ([Configuring actions in GPTs](https://help.openai.com/en/articles/9442513-configuring-actions-in-gpts)) | **Yes** | **Not described** — OAuth doc shows **`authorization_code`** + ChatGPT callback URLs ([GPT Action authentication](https://developers.openai.com/api/docs/actions/authentication)) |
| **ChatGPT plugin (MCP)** | Plugins → Add **custom MCP server** URL; tool discovery via MCP ([Custom MCP server](https://developers.openai.com/api/docs/guides/custom-mcp-server)) | **No** (MCP tools, not OpenAPI Actions) | Plugin OAuth is **user-oriented** (CIMD/DCR/user flow in MCP guides) |

Dot-specific notes from [Dot FAQs](https://help.openai.com/en/articles/20001529-dots-privacy-security-and-safety-faqs):

- New connections: **ChatGPT Plugins tab**, not a Dot-only OpenAPI import.
- Dot **private sign-in vault** = **website logins** (supported sign-in flows), **not** generic API key storage for custom backends.

Custom GPT Actions auth (same doc family):

- **API key** (Bearer) — stored encrypted **on OpenAI** for that GPT; documented for server-style access **in the GPT editor**, not Dot.
- **OAuth** — documented as per-user **`authorization_code`** with `redirect_uri` to `chatgpt.com/aip/{gpt-id}/oauth/callback`, not machine-only client credentials.

---

## What our W3 smoke actually proved

`scripts/insurance-recon-dot-connectivity.sh` demonstrates:

1. Techwheels token endpoint accepts `grant_type=client_credentials`.
2. Gateway validates JWT and proxies to `insurance-recon-ingest`.

That is a **compatible OAuth-style HTTP client** (curl, scripts, a future MCP server). It does **not** prove that **Dot** can:

- Import our OpenAPI file, or
- Obtain tokens via `client_credentials` through ChatGPT’s UI.

---

## Likely Dot-aligned path (hypothesis — needs pilot)

Per OpenAI’s current plugin/MCP documentation, a Dot that “pushes rows to Techwheels” would more plausibly use:

1. **Custom MCP server** (HTTPS `/mcp`) exposing a write tool e.g. `ingest_insurance_recon_event`.
2. Install plugin in **ChatGPT Plugins**; Dot inherits it ([Dot FAQs](https://help.openai.com/en/articles/20001529-dots-privacy-security-and-safety-faqs)).
3. MCP auth: **OAuth with user sign-in** or **no auth** on list/initialize + OAuth on tools ([Custom MCP server](https://developers.openai.com/api/docs/guides/custom-mcp-server)) — align with product, not assume `client_credentials`.
4. Dot **custom instructions** tell the agent when to call `@plugin` tool after parsing mail (Dot instructions ≠ ChatGPT global custom instructions).

**W3 OpenAPI + client_credentials remains valid backend** as an internal/gateway layer; an **MCP adapter** could call the same ingest RPC or gateway server-side without exposing `DOT_INGEST_SECRET` to Dot.

---

## Decision gates (no further backend until)

| Gate | Owner | Criterion |
|------|-------|-----------|
| G1 Product | Accounts + Platform | Confirm workspace: **Dot only**, or Dot + **Custom GPT**, or Dot + **MCP plugin** |
| G2 Pilot | Operator | One real Dot run: invoke plugin/tool → row in `insurance_recon_events` with `source_system='chatgpt_dot'` |
| G3 Auth fit | Platform | If MCP: implement OAuth **authorization_code** (+ ChatGPT callback) or documented static OAuth on plugin; if Custom GPT only: extend token URL for **authorization_code**, do not assume `client_credentials` in GPT editor |

Until G1–G2 pass: **do not** extend W3 backend; keep Path A (Excel), operator script ingest, and documented custom instructions without API secrets.

---

## References

- [Dots privacy, security, and safety FAQs](https://help.openai.com/en/articles/20001529-dots-privacy-security-and-safety-faqs)
- [Configuring actions in GPTs](https://help.openai.com/en/articles/9442513-configuring-actions-in-gpts)
- [GPT Action authentication](https://developers.openai.com/api/docs/actions/authentication)
- [Add custom MCP server](https://developers.openai.com/api/docs/guides/custom-mcp-server)
- [Connect and test your plugin](https://developers.openai.com/plugins/deploy/connect-chatgpt)
- [Building MCP servers for plugins](https://developers.openai.com/api/docs/mcp)

---

## Revision history

| Date | Change |
|------|--------|
| 2026-12-02 | Initial verification memo; mark Dot OpenAPI/client_credentials as unconfirmed |