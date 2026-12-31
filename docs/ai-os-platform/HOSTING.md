# Hosting the AI OS execution servers

AI OS has two execution servers. They run the same agent runtime (`agent-server/`).

| Server | Where it runs | What it does | Status |
|---|---|---|---|
| **Edge runner** (`supabase/functions/ai-os-runner`) | Supabase Edge Functions, started by `pg_cron` every 5 minutes (backup) and by a debounced `pg_net` call whenever work is queued | Runs chat, tasks, delegation, workflows, schedules, events and CRM-native audits. Long tasks save their progress and continue on the next call. | **Production default.** It runs entirely inside Supabase, so agents keep working when every user's computer and browser is closed. |
| **Daemon** (`agent-server/Dockerfile`) | Any container host that keeps a process running | Everything the edge runner does, plus anything that needs a connection held open: the **Switch Mode A bridge** (agent WebSocket), and optionally lower latency and higher concurrency. | Image built and smoke-tested. **Not deployed:** no container host account is connected, and no Switch server exists yet. |

## Why the Switch bridge needs the daemon
A Switch agent receives work over a WebSocket (`/agents/{id}/connection/ws`). The connection must stay open, answer pings every 10 seconds, and is evicted after 30 seconds of silence.

None of the platforms this project already uses can hold that open:
- Supabase Edge Functions are capped at a few minutes per call.
- Vercel functions are capped at 300 seconds (`vercel.json`).
- GitHub Actions jobs are capped at 6 hours and are not a service host.

Switch itself also has to be hosted. It is a Python/FastAPI process with its own PostgreSQL 16 database; it refuses to run on Supabase, because its runtime role must not be able to bypass RLS.

## Chosen layout: one GCP VM

The ready-to-activate configuration (bootstrap script, compose files, Caddy, gcloud commands, cost and resource comparison with Cloud Run and Fly.io) is in [`deploy/switch-vm/README.md`](../../deploy/switch-vm/README.md). Recommendation: one e2-medium VM in asia-south1, about $32-38/month.

## Options evaluated for the daemon (and Switch)
| Option | Fit | Notes |
|---|---|---|
| **Google Cloud Run**: `--min-instances=1 --no-cpu-throttling`, plus Cloud SQL for Switch | Good | Managed. Secrets go in Secret Manager. Billed for an always-on instance. Needs a GCP project and billing; `gcloud` is installed here but has no credentials. |
| **Fly.io** (machines with `auto_stop_machines = false`), plus Fly Postgres for Switch | Good | Simple `fly deploy` using the existing Dockerfile. Needs a Fly account and token. |
| **Railway / Render** (background worker), plus managed Postgres | Good | Deploys from Git, with a worker service type that has no HTTP port. Needs an account. |
| A small VPS (Lightsail, DigitalOcean, Hetzner), with `docker run --restart=always` and a Postgres container for Switch | Adequate | Cheapest. You patch the OS yourself. |
| Supabase Edge / Vercel / GitHub Actions | Not suitable | Time limits (see above). |

**Recommendation:** use Google Cloud Run for both containers if the group already has Google Workspace/GCP billing; otherwise use Fly.io. Both use the existing Dockerfile unchanged.

## Deploying the daemon (once a host is chosen)
```bash
docker build -f agent-server/Dockerfile -t techwheels-ai-os-agent .
```
Required environment:
- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`: use a **newly rotated** key. The one in the formerly tracked `.env` is compromised.
- `AI_OS_ENVIRONMENTS=switch` (so it serves only Switch-bound agents and leaves the rest to the edge runner), or `techwheels_runner,crm_native,switch` to share the load.
- Provider keys as needed: `GEMINI_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`.
- For Switch:
  - `AI_OS_SWITCH_ENABLED=1`
  - an `AI_OS_SECRET_SWITCH_*` variable holding the agent API key
  - `AI_OS_SECRET_HOSTS={"AI_OS_SECRET_SWITCH_…":["switch.example.com"]}`

  The bridge refuses to start without the host binding.

Then enable the `switch` connector in **AI Control Centre → Connectors** and pick the answering AI Employee. The **System Health** page shows the daemon as a second worker with its own heartbeat and provider checks.

## Verification done in this environment
- **Image:** `docker build` with a Node 22 base image, plus a container start: modules load, and the server stops at once with a clear error when `SUPABASE_URL`/`SUPABASE_SERVICE_ROLE_KEY` are missing.
  - The sandbox's network proxy blocks `npm ci` inside the build container. The smoke test therefore copied the lockfile-identical `node_modules`.
  - A normal host runs the Dockerfile unchanged.
- **Switch bridge:** verified live against a locally run Switch core 0.33.3. See `SWITCH_INTEGRATION.md`.
