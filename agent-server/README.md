# Techwheels AI OS — execution server

Runs AI Employees in the background: claims queued tasks from Supabase, runs
the provider-neutral agent loop (Claude, OpenAI, Gemini, engine-contract
engines such as Switch, CRM-native procedures), executes tools under the
agent's access rights, pauses for human approvals, orchestrates delegation and
workflows, fires schedules, continuous duties and event triggers, delivers
channel replies, records usage and heartbeats.

* Node 20+, ESM. Shares `../src/lib/aiOs` (constants, policy, cron, workflow) with the CRM UI.
* `npm install && npm start` (environment variables: see `docs/ai-os-platform/DEPLOYMENT.md`).
* `npm test` — 30 tests with an in-memory store and scripted model adapters.
* Container: `docker build -f agent-server/Dockerfile .` from the repository root.

Layout: `src/index.js` (loops), `src/harness.js` (task runner), `src/adapters/`
(model providers + engine contract), `src/tools/` (CRM, web, MCP, channels,
GitHub, email, delegation), `src/engines/` (scheduler, workflows, events,
CRM-native), `src/store.js` (Supabase data access).

The long-running server sleeps while there is nothing to do: database triggers
(DBL-0289) wake it over a private Realtime channel, with a safety check every
5 minutes (`src/wake.js`). Its log says `[wake] database signals working` once
the path is proven; without it, it checks every 15 seconds.

Execution is off until an administrator presses **Start agents** in
AI OS → Settings.

## Provider accounts (AI Control Centre → AI Providers)

AI OS never uses the CRM's own AI keys. Agents run on **AI OS provider accounts**:

- **Serverless runner** (`supabase-edge`): API keys only (Claude, OpenAI, Gemini),
  sealed in the browser to the runner's key (private half in Supabase Vault).
- **Agent host** (`AI_OS_AGENT_HOST=1`, image `agent-server/Dockerfile.agent-host`,
  setup in `deploy/agent-host`): the official CLIs (Claude Code, Codex, Gemini CLI,
  Cursor, GitHub Copilot, OpenCode) signed in with the person's provider account,
  or a pasted token/key. Many accounts per provider, each in its own home under
  `/data/accounts`. Code is in `src/runtimes/`. A CLI not found at startup is
  looked for again every 5 minutes; when it answers, the host row is published
  and its accounts are re-checked. The log tells "version check timed out" from
  "binary not found", once per reason.
