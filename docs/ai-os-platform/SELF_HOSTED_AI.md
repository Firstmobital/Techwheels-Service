# Self-hosted AI servers

Our own inference servers (Ollama, vLLM and compatible) as an AI OS provider:
**Self-Hosted AI / Ollama**. First server: **Techwheels Local AI Server 01**
(Windows PC, RTX 3070 8 GB).

```
Sales agent-server ─┐  own token   ┌────────────┐  WireGuard   ┌──────────────────┐
                    ├────────────► │ AI gateway │ ───────────► │ 10.77.0.2:11434  │
Service agent-server┘              │ one queue  │  UDP 51820   │ Ollama (Windows) │
        (Oracle VM)                └────────────┘              └──────────────────┘
```

The browser, the serverless runner and the agent hosts never contact a server.

## What protects it

| Layer | Rule |
|---|---|
| Ollama | Listens on 127.0.0.1 only. A Windows port forward opens it on the tunnel address, for the gateway only |
| WireGuard | Only registered public keys. The PC dials out, so the office needs no open port |
| VM firewall (`tw-wg-firewall`) | Only the gateway container may start a connection into the tunnel. A server may start nothing towards the VM |
| Gateway (`ai-gateway/`) | One token per CRM. Only addresses in 10.77.0.0/24. Only chat, embeddings and read-only calls: no pull, create or delete |
| Database | Private IPv4 address and port only; changes need the approve right; keys are sealed |
| AI OS | The general private-address block (`agent-server/src/tools/net.js`) is unchanged. The adapter knows only the gateway's address |

## Behaviour

| Topic | Rule |
|---|---|
| Where it runs | Default environment `self_hosted` on Oracle **agent-server** (no browser). Employees with DMS browser access stay on **`agent_host`** when you choose this provider (DBL-0341): same browser host and tools as Claude Code, inference via the gateway on **agent-host** |
| Requests at a time | Per server, shared by both CRMs. The lower of the two settings applies. CRMs take turns |
| Local only (default) | The task keeps its place, waits and looks again every minute until the server is back. An end to the waiting only if the employee has `engine_config.max_wait_hours`, counted from when the server went away. No cloud |
| Cloud fallback | Chosen per employee, with an OpenAI API account and model. Used only before the task has done anything, never in the middle. Billed at the real price and logged |
| Retry | A lost connection: once more, then wait. A slow answer is waited for |
| Models | Read from the server every minute, with their abilities (text, vision, tools, thinking). Ollama cloud models are left out |
| Models on one small GPU | An 8 GB card holds one of our models at a time. Employees that use different models make it reload (about 5 seconds) at every turn, so give employees that work at the same time the same model |
| Structured output | `engine_config.response_schema`. The answer is checked in code, asked for once more, then refused |
| Pictures | `input.image_files` of a task: files in the employee's own storage folder. Vision models only |
| Limits | None by count, clock or size: see "No artificial limits" |
| Cost | $0 per token. Time, waiting and tokens per second are stored in `ai_os_usage` and shown on the server's card |

Browser and estimate tools on **agent_host** use the harness tool loop (not the CLI MCP bridge). Point **`/etc/techwheels/inference-service.env`** at the gateway on **agent-host** as well as agent-server; redeploy the Service stack after DBL-0341.

## No artificial limits

One policy for every employee of this provider, in `agent-server/src/selfHostedPolicy.js`. Other providers are not affected.

| Topic | Rule |
|---|---|
| Instructions, room rules, knowledge, chat, tool answers | Sent in full. Pages come in full too (`snapshot?full=1` on the browser host) |
| Turns, tool calls, task time, answer time, answer length | No limit. `max_turns`, `timeout_seconds` of the employee and `request_timeout_seconds` of the server do not end a task or an answer |
| Context | `context_auto` (on): the task gets 8,192 tokens or the next doubling that holds it, up to what the model can hold. It never shrinks during a task, because each change reloads the model. Off: always `context_tokens` |
| Memory | Ollama divides the model between graphics memory, RAM and CPU by itself. If even that is not enough it says so; the runner then uses half the size and tries the larger one again after an hour |
| The model itself is full | The saved task stays whole. What is sent gets shorter: page views that a newer view replaced become a short list of their values, marked as shortened. Instructions, the task, every action and the newest pages always go in full. If that is still too much, the task fails and gives the token numbers |
| Going round in circles | A step counts when the same call gave the same result as before; any new result sets the count to 0. After 6 the employee is told, after 24 the task stops and names the step |
| Endless text | A model that writes the same words again and again is stopped, asked again, and after the third time in a row reported |
| Several calls in one answer | All run, except a second browser action: it is sent back until the model has seen the new page |

What people see (employee status and activity log, `detail.kind`):

| State | How it is known |
|---|---|
| In the queue | Another answer of this runner has the server |
| Working or writing | The server answers the check every 30 seconds. Every 30 minutes on one answer a line is logged; nothing is stopped |
| No connection (`network`) | 4 checks in a row fail and nothing is written. The turn is asked again, then the task waits |
| Gateway limit (`gateway_limit`) | The gateway ended the answer by its own time limit. Tried 3 times, then reported as that |
| Model fault (`model`), full (`context_full`), no memory (`memory`) | From the server's own answer |

## Add another server

1. On a Windows PC with Ollama: run `setup-local-ai-server.ps1 -Address 10.77.0.3`. On Linux: any WireGuard client with the same peer settings.
2. Register its public key once on Oracle:
   `echo 'sudo tw-wg-peer add <name> <public-key> 10.77.0.3' | deploy/oracle-host/rc.sh 60`
3. AI Control Centre → AI Providers → Self-Hosted AI / Ollama → **Add server**, in each CRM that should use it.

No code or deployment is needed. For vLLM choose that type and say whether its models support tools and vision.

## Operate (scripts are in TECHWHEELS-WEB, `deploy/ai-gateway/`)

| Task | How |
|---|---|
| Install or update the gateway | `deploy/ai-gateway/install-oracle.sh <git-ref>` |
| Give the CRMs their tokens | `deploy/oracle-host/run-script.sh 60 deploy/ai-gateway/oracle/connect.sh CRM=both` |
| Peers and last contact | `echo 'sudo tw-wg-peer list' \| deploy/oracle-host/rc.sh 60` |
| Cloud firewall | `deploy/ai-gateway/cloud-firewall.sh show`, `open` or `close` |
| Windows state | `check-local-ai-server.ps1`; log in `C:\ProgramData\Techwheels\LocalAI\health.log` |

## When something fails

| Event | What happens |
|---|---|
| PC restarts or power returns | Tunnel and Ollama start before sign-in. Set the BIOS to power on after a power cut |
| Internet drops | WireGuard reconnects by itself. Tasks wait |
| PC lost during an answer | Noticed within about 30 seconds; the turn is asked again. Tools already run are not repeated |
| Ollama hangs | The Windows health check restarts it after 3 misses (about 6 minutes) |
| VM restarts | Tunnel, firewall and gateway start by themselves |

## Rollback

1. AI Providers → **Switch off** the server: employees on it stop, everything else is untouched.
2. Remove the two `AI_OS_INFERENCE_GATEWAY_*` lines (Sales `/opt/techwheels/ai-os/techwheels.env`, Service `/etc/techwheels/inference-service.env`) and restart that agent-server.
3. Database: the migration's rollback file. It archives employees of this provider and never moves them to a paid AI.
4. Oracle: `deploy/oracle-host/run-script.sh 120 deploy/ai-gateway/oracle/uninstall.sh`, then `deploy/ai-gateway/cloud-firewall.sh close`. First remove the `inference` network from Service's `deploy/agent-host/docker-compose.yml`.
5. Windows: `remove-local-ai-server.ps1`.
