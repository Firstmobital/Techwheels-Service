# Techwheels AI OS — Deployment

Copied from the sales CRM (`TECHWHEELS-WEB`) and adapted to the service CRM: same
engine and screens, separate database, separate AI employees, nothing seeded.

**What differs from the sales CRM**

- Rights come from the module `ai_control_centre` (View / Modify / Delete per user). Approvals
  and security settings are for admins only (`public.ai_os_allowed`).
- Branches are names (`service_branches.name`). Granting `Sitapura` also covers the
  `Sitapura EV` / `Sitapura PV` rows of the imported job-card sheets. Rows without a branch are
  visible only to all-branch agents.
- What agents may read is listed in `agent-server/src/tools/crmCatalog.js`.
- No audits, CRM actions or scoped queues exist yet. The sales CRM's booking-run engine is
  included but dormant: no table is on its allow-lists.

## 1. Database

Apply every `supabase/migrations/*_ai_os_*_DBL_0250.sql` file in name order (20 files), then run
`supabase/sql_checks/20261222041000_ai_os_platform_DBL_0250_checks.sql`.

Test locally first: `npm run ai-os:migration:test` (needs a local PostgreSQL; set `PGHOST`/`PGPORT`).

## 2. Edge functions

Three functions, all deployed with `--no-verify-jwt` (each checks its caller itself; see
`supabase/config.toml`): `ai-os-runner`, `ai-os-inbound`, `ai-os-instructions-assist`.
Deployment is manual. After changing `agent-server/src`, run `npm run ai-os:runner:bundle` first.

Then point the database at the runner (once, as an admin on the database):
`update public.ai_os_dispatch set runner_url = 'https://<project>.supabase.co/functions/v1/ai-os-runner';`

For each channel connector, set an Edge Function secret named
`<connector secret_env>_INBOUND` holding the verification secret:

| Channel | Secret value | Webhook URL |
|---|---|---|
| Slack | App signing secret | `https://<project>.supabase.co/functions/v1/ai-os-inbound?connector=<key>` (Event Subscriptions) |
| Telegram | `secret_token` passed to `setWebhook` | same, via `setWebhook` |
| Teams | Outgoing-webhook security token (base64) | same |
| WhatsApp | HMAC secret of your gateway (`x-techwheels-signature: sha256=<hex>`) | same |

## 3. Execution server (`agent-server/`)

On the Oracle VM: see `deploy/oracle-host/RUNBOOK.md`. Or run one or more anywhere with outbound HTTPS (VM, container, on-prem box):

```bash
docker build -f agent-server/Dockerfile -t techwheels-agent-server .
```

```bash
docker run --env-file agent.env techwheels-agent-server
```

| Variable | Required | Meaning |
|---|---|---|
| `SUPABASE_URL` | yes | Project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | yes | Service role key (keep on the server only) |
| `AI_OS_RUNNER_ID` | no | Runner name. Leave unset on long-running servers: each process then gets a unique `tw-<hostname>-<random>` id so stale recovery works across restarts. The Edge runner sets `supabase-edge`. |
| `AI_OS_RUNNER_KIND` | no | `techwheels_runner` \| `self_hosted` \| `switch` |
| `AI_OS_ENVIRONMENTS` | no | Agent environments served (default `techwheels_runner,crm_native`; add `switch` and/or `self_hosted`) |
| `AI_OS_CONCURRENCY` | no | Parallel tasks (default 4) |
| `AI_OS_POLL_MS`, `AI_OS_HEARTBEAT_MS`, `AI_OS_STALE_SECONDS`, `AI_OS_SCHEDULER_MS` | no | Loop timings while awake. New work is polled at `AI_OS_POLL_MS` only with `AI_OS_WAKE=0` |
| `AI_OS_WAKE` | no | `0` = constant polling. Default: sleep until the database signals work (DBL-0289, `agent-server/src/wake.js`) |
| `AI_OS_IDLE_AFTER_MS`, `AI_OS_IDLE_SWEEP_MS`, `AI_OS_IDLE_FALLBACK_MS`, `AI_OS_IDLE_HEARTBEAT_MS` | no | Sleep after 60 s idle; safety check every 5 min; every 15 s if signals do not arrive; heartbeat every 45 s while asleep |
| `ANTHROPIC_API_KEY` | for Claude agents | |
| `OPENAI_API_KEY` | for Codex agents | |
| `GEMINI_API_KEY` | for Gemini agents | |
| `AI_OS_SWITCH_URL`, `AI_OS_SWITCH_TOKEN` | for the Switch environment | Engine endpoint implementing the engine contract |
| `AI_OS_GITHUB_TOKEN` | optional | Fallback GitHub token |
| `AI_OS_SECRET_*` | per connector / engine | Values referenced by connectors' "secret variable name" |
| `AI_OS_SECRET_HOSTS` | for MCP / webhook / engine / custom channel secrets | JSON `{"AI_OS_SECRET_NAME": ["host", "*.example.com"]}`: the only hosts each secret may be sent to. Slack, Telegram, Graph, Teams webhook and GitHub APIs are implicit for their connector kinds. |
| `AI_OS_TRUST_URL`, `AI_OS_SECRET_TRUST` | optional | Remote guardrail service (`POST {url}/guardrails/check`) and its bearer token |

Only one scheduler tick wins per schedule (optimistic update), and tasks are
claimed with `SKIP LOCKED`, so several servers can run side by side.

## 4. Turn it on

Settings → **Start agents** (execution is off after migration). Watch
Overview → Execution servers for the runner heartbeat.

## Tests

```bash
npm run ai-os:agent-server:test
```

```bash
npm run ai-os:lib:test
```
