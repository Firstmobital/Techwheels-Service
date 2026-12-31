# Self-hosted AI servers

Our own inference servers (Ollama, vLLM and compatible) as an AI OS provider:
**Self-Hosted AI / Ollama**. First server: **Techwheels Local AI Server 01**
(Windows PC, RTX 3070 8 GB).

```
Sales agent-server, agent-host ───┐ own token ┌────────────┐ WireGuard ┌──────────────────┐
                                  ├─────────► │ AI gateway │ ────────► │ 10.77.0.2:11434  │
Service agent-server, agent-host ─┘           │ one queue  │ UDP 51820 │ Ollama (Windows) │
        (Oracle VM)                           └────────────┘           └──────────────────┘
```

Both CRMs share one PC, one gateway and one set of rules. A person's browser and the serverless runner never contact a server.

**One policy, one place.** `agent-server/src/selfHostedPolicy.js`, `agent-server/src/adapters/selfHosted.js` and their test are the same file in TECHWHEELS-WEB and Techwheels-Service. `test/selfHostedShared.test.js` fails when one of them changes. To change the policy: edit it in one repository, run the tests, copy the three files to the other, and put the new values (`node test/selfHostedShared.test.js --print`) in both.

## What protects it

| Layer | Rule |
|---|---|
| Ollama | Listens on 127.0.0.1 only. A Windows port forward opens it on the tunnel address, for the gateway only |
| WireGuard | Only registered public keys. The PC dials out, so the office needs no open port |
| VM firewall (`tw-wg-firewall`) | Only the gateway container may start a connection into the tunnel. A server may start nothing towards the VM |
| Gateway (`ai-gateway/`, only in TECHWHEELS-WEB) | One token per CRM. Only addresses in 10.77.0.0/24. Only chat, embeddings and read-only calls: no pull, create or delete |
| Database | Private IPv4 address and port only; changes need the approve right; keys are sealed |
| AI OS | The general private-address block (`agent-server/src/tools/net.js`) is unchanged. The adapter knows only the gateway's address |

## Behaviour

| Topic | Rule |
|---|---|
| Where it runs | Default environment `self_hosted` on Oracle **agent-server** (no browser). Employees with DMS browser access stay on **`agent_host`** when you choose this provider (Service DBL-0341, Sales `20270205100000_ai_os_self_hosted_one_policy`): same browser host and tools as Claude Code, inference via the gateway on **agent-host** |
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

Browser and other tools on **agent_host** use the harness tool loop (not the CLI MCP bridge). The agent hosts read the gateway address and token from `/etc/techwheels/inference-service.env` and `/etc/techwheels/inference-sales.env`; `connect.sh` writes both.

## No artificial limits

For every employee of this provider in both CRMs. Other providers are not affected.

| Topic | Rule |
|---|---|
| Instructions, room rules, knowledge, chat, tool answers | Sent in full. Pages come in full too (`snapshot?full=1` on the browser host) |
| Turns, tool calls, task time, answer time, answer length | No limit. `max_turns`, `timeout_seconds` of the employee and `request_timeout_seconds` of the server do not end a task or an answer |
| Gateway | The adapter sends `x-tw-timeout-ms: none` and `x-tw-queue-timeout-ms: none`: the gateway then sets no timer, for the answer or for the queue. The answer is passed on piece by piece while it is written. No fixed request size and no fixed queue length; only when waiting requests would take more than 40% of the gateway's memory is a new one asked to come back (`queue_full`) |
| Context | `context_auto` (on): the task gets 8,192 tokens or the next doubling that holds it, up to what the model can hold. It never shrinks during a task, because each change reloads the model. Off: always `context_tokens` |
| Memory | Ollama divides the model between graphics memory, RAM and CPU by itself. If even that is not enough it says so; the runner then uses half the size and tries the larger one again after an hour |
| The model itself is full | The saved task stays whole. What is sent gets shorter: page views that a newer view replaced become a short list of their values, marked as shortened. Instructions, the task, every action and the newest pages always go in full. If that is still too much, the task fails and gives the token numbers |
| Going round in circles | A step counts when the same call gave the same result as before; any new result sets the count to 0. After 6 the employee is told, after 24 the task stops and names the step |
| Endless text | A model that writes the same words again and again is stopped, asked again, and after the third time in a row reported |
| Several calls in one answer | All run, except a second browser action: it is sent back until the model has seen the new page |

What people see (employee status and activity log, `detail.kind`):

| State | How it is known |
|---|---|
| In the queue | The gateway says so (`x-tw-request-state: queued`), also when the other CRM has the server |
| Working or writing | The server answers the check every 30 seconds. Every 30 minutes on one answer a line is logged; nothing is stopped |
| No connection (`network`) | 4 checks in a row fail and nothing is written. The turn is asked again, then the task waits |
| Gateway limit (`gateway_limit`) | Only with a gateway from before this change, which ends answers by its own clock. Tried 3 times, then reported as that. `/healthz` of the current gateway says `no_limit: true` |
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
| PC lost during an answer | Noticed after 4 missed checks, about 2 minutes; the turn is asked again. Tools already run are not repeated |
| Ollama hangs | The Windows health check restarts it after 3 misses (about 6 minutes), but never while Ollama is working (its processor time grows) |
| VM restarts | Tunnel, firewall and gateway start by themselves |

## Update both CRMs together

The order matters. An old gateway does not know `none` and would use its default of 5 minutes, so the gateway is first; the new Sales runner reads `context_auto`, so the database comes before it. Do each step when no Ollama task is running, and go on only when its check is right.

| # | Step | Check | Back |
|---|---|---|---|
| 1 | Gateway: `deploy/ai-gateway/install-oracle.sh <git-ref>`. Works with the old runners too | `/healthz` says `no_limit: true, streams: true`; "Test connection" is fine in both CRMs | Install the previous ref |
| 2 | Windows PC: run `setup-local-ai-server.ps1` again (it restarts Ollama once) | `check-local-ai-server.ps1`; `busy=` in `health.log` | Run the previous script |
| 3 | Databases: Service DBL-0393, Sales `20270205100000_ai_os_self_hosted_one_policy` | `context_auto` is there; no employee changed | The rollback file of each, after step 4 and 5 are back |
| 4 | Service: browser host, agent-server, agent-host, edge function | Runner online; an employee of another provider finishes a task; "Test connection" | Previous image tag |
| 5 | Sales: `connect.sh CRM=sales` (writes the file for the agent host), then the same as step 4 | As step 4, and an Ollama employee reads one page through the browser host | Previous image tag |
| 6 | Web pages of both CRMs | The Ollama form shows no time and turn fields | Previous deployment |
| 7 | One read-only task per CRM at the same time, then one supervised task | One runs, one says "in the queue"; both finish | Switch the server off in AI Providers |

Employees change provider only after this, one at a time, by a person's decision.

## Rollback

1. AI Providers → **Switch off** the server: employees on it stop, everything else is untouched.
2. Remove the two `AI_OS_INFERENCE_GATEWAY_*` lines (Sales `/opt/techwheels/ai-os/techwheels.env`, Service `/etc/techwheels/inference-service.env`; agent host of Sales `/etc/techwheels/inference-sales.env`) and restart that agent-server and agent-host.
3. Database: the migration's rollback file. It archives employees of this provider and never moves them to a paid AI.
4. Oracle: `deploy/oracle-host/run-script.sh 120 deploy/ai-gateway/oracle/uninstall.sh`, then `deploy/ai-gateway/cloud-firewall.sh close`. First remove the `inference` network from `deploy/agent-host/docker-compose.yml` in both repositories.
5. Windows: `remove-local-ai-server.ps1`.
