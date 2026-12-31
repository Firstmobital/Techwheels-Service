# Techwheels AI OS — Architecture

Techwheels AI OS turns the AI Control Centre (`/admin/ai-control-centre`) into a
multi-agent platform inside the CRM. People create AI Employees, give them
responsibilities and access, talk to them, chain them into workflows, schedule
them and watch their work — all from the CRM. Execution engines (our own
`agent-server`, a private self-hosted runner, or Switch) are **replaceable**:
the CRM database is the system of record, and no engine is required for the
CRM to work.

```
 CRM UI (React)  ──RLS + RBAC RPCs──►  Supabase Postgres  ◄──service role──  Execution server(s)
 13 AI OS sections                     ai_os_* tables                         agent-server (Node)
                                       ai_control_agent_registry               ├─ Claude / OpenAI / Gemini adapters
 Slack/Teams/Telegram/WhatsApp ──►  ai-os-inbound edge function                ├─ Engine contract → Switch / Cursor / custom
                                                                               └─ CRM-native procedures
```

## Building blocks

| Capability | Where it lives |
|---|---|
| AI Employees + 7-part configuration (identity, engine, tools, access, execution, collaboration, controls) | `ai_control_agent_registry`, `EmployeesSection.jsx` |
| Multiple providers (Claude, Codex/OpenAI, Gemini, Cursor, CRM Native, Custom) | `src/lib/aiOs/constants.js` → `agent-server/src/adapters/*` |
| Department rooms | `ai_os_rooms`, `ai_os_room_agents`, room conversations |
| Direct chat, group chat with @mentions | `ai_os_conversations`, `ai_os_messages`, `ai_os_post_message` (one chat task per addressed agent) |
| Agent-to-agent delegation & messaging | `delegate_task` / `message_agent` tools, `ai_os_tasks.parent_task_id`, depth limit |
| Integration Centre (CRM, Gmail, GitHub, browser, MCP, webhooks, channels) | `ai_os_connectors`, `agent-server/src/tools/*` |
| Memory & knowledge | `ai_os_knowledge` (global / department / agent; knowledge / SOP / memory; full-text search) |
| Approval Centre | `ai_os_approvals`, `ai_os_decide_approval` |
| Workflow Builder | `ai_os_workflows`, `ai_os_workflow_runs`, `src/lib/aiOs/workflow.js` |
| Automation Centre (schedules), event triggers, continuous agents | `ai_os_schedules`, `ai_os_events`, `agent-server/src/engines/*` |
| Background execution | `agent-server` — atomic claiming via `ai_os_runner_claim_tasks` (`FOR UPDATE SKIP LOCKED`) |
| Access control | Existing CRM RBAC context `admin.ai-control-centre` (rights view/create/edit/delete/approve) enforced in RLS via `ai_os_allowed()` |
| Usage & cost | `ai_os_usage`, `ai_os_usage_daily`, per-agent and organisation monthly budgets |
| Health | `ai_os_runners` heartbeats, agent `status`, connector `status` |
| Audit | `ai_os_activity` (config-change triggers + runtime actions) |

## Task lifecycle

`queued → running → (awaiting_approval | waiting) → queued → … → completed | failed | cancelled`

* A task's transcript is stored provider-neutrally in `ai_os_tasks.state`, so a
  paused task can resume on any execution server (or a different engine).
* Tool calls that need approval pause the whole tool batch; once every approval
  in the batch is decided the task re-queues and the agent receives approved
  results or "denied by approver".
* `delegate_task` with `wait_for_result` puts the parent in `waiting`; the child's
  completion re-queues it. A child that finished before the parent's pause
  landed is detected right after the pause (and by stale recovery).
* Failures retry with back-off (`not_before`) up to `max_attempts`.
* The system prompt and tool definitions are frozen in `state` on the first
  turn and reused on every resume (so preserved thinking blocks stay valid);
  what changed meanwhile (tools gone, new day) is sent as a runner note with
  the next tool results.
* Every running-task write is guarded by `status = 'running'` and
  `runner_id = <this runner>`; when a persist finds the task cancelled or taken
  over, the loop stops (`task.abandoned`). Long-running servers use a unique
  instance id (`tw-<host>-<random>`) so a restarted process never "owns" the
  previous process's tasks.
* Approved tool calls are marked started and persisted before they run, and
  their results are persisted before the next model call: a provider error,
  retry or crash never runs an approved action twice (an interrupted one is
  reported to the agent instead of being repeated). Approvals are matched to
  the call by id, tool and input.
* Agent messages are posted through `ai_os_runner_post_agent_message` with
  `client_txn_id = task:<task id>:<n>` (idempotent; refused in frozen or
  archived conversations).

## Sleep standard for every AI employee (DBL-0289, DBL-0319, DBL-0321)

1. Work starts from an event (a database trigger queues the task), never from frequent polling.
2. A timer is only a backup: `ai-os-runner-tick` (stuck tasks) every 5 minutes, TMI Intimation every 15.
3. A trigger on staff tables catches its own errors: it must never stop a save.
4. With no work the server sleeps; a planned task (`not_before`) wakes it at that time. A signal runs only the check for its
   own kind of work. While a task runs, new work is not polled for either: the signal starts it, a finished task looks for the next
   one, and a slow backup check (tasks 15 s, the rest 30-60 s) covers a lost signal. About 60 s after the last task it sleeps again.
   While the signals do not work every check runs every 15 s; fast polling (`AI_OS_POLL_MS`) is used only with `AI_OS_WAKE=0`.
5. A blocked task plans its next check with `ai_os_wait_next`; nothing runs in between.
6. The browser is closed about 30 seconds after the last task; profile and sign-in cookies are kept on disk. It stays open while a
   person controls or watches it, while work is running, due within 5 minutes or waiting for approval, and after a failed run
   (then closed after the idle time). An employee whose sign-in needs a person (captcha) sets `access.browser.keep_open` = `true`.

## Security model

* **Kill switch.** `ai_os_settings.execution_enabled` defaults to `false`; the claim
  RPC returns nothing while it is off.
* **No secrets in the database.** Connectors and engines store only the *name*
  of an environment variable on the execution server (`AI_OS_SECRET_*`); the
  server refuses to read any other variable, so a connector cannot exfiltrate
  `SUPABASE_SERVICE_ROLE_KEY`.
* **Least-privilege CRM access.** `crm_query` is read-only, per-module column
  allow-lists, forced branch scope, contact details excluded unless granted,
  100-row limit. No CRM writes exist without an approval-gated tool.
* **Approval gates** default on for `external_send`, `crm_write`, `github_write`.
* **SSRF guard** on `fetch_url`, webhooks, MCP, engine endpoints and custom
  channel endpoints: private / loopback / link-local / metadata / NAT64 /
  site-local addresses blocked (incl. IPv4-mapped IPv6 as URL parsers write
  it), the connection is pinned to the address that was checked (no DNS
  rebinding), redirects re-checked hop by hop, response size capped.
* **Secret-to-host binding.** A secret named by `secret_env` is only sent to
  hosts allowed for it in the server's `AI_OS_SECRET_HOSTS`; fixed platform
  APIs (Slack, Telegram, Graph, Teams webhooks, GitHub) are implicit for their
  connector kind. Anything else is refused.
* **Outbound guardrails** (`agent-server/src/guardrails.js`) before every
  external delivery (channel replies, email and channel send tools): Indian
  mobile numbers, emails, Aadhaar, PAN, binding price/discount promises and
  over-long messages are blocked per `ai_os_settings.guardrails`; an optional
  Trust service (`AI_OS_TRUST_URL`) adds a remote verdict and fails open with a
  `guardrail.unavailable` activity row. Blocks return an error to the agent and
  log `guardrail.blocked` without the text.
* **External channel replies.** Only the task an inbound message created may
  reply to the channel (delegates and agent-to-agent messages stay internal).
  The reply is an `external_send`: it is guardrail-checked and, when the agent
  requires approval for `external_send`, waits for an approval before sending.
* **Untrusted content framing.** Customer messages, web pages, MCP/webhook
  results reach the model inside `BEGIN/END UNTRUSTED CONTENT <nonce>` markers;
  the system prompt tells the agent to treat them as data.
* **Loop guards.** An identical delegation (same target + normalised
  instruction) in one task tree is refused while open or after 3 in an hour;
  agent posts in non-direct conversations stop at
  `ai_os_settings.max_agent_turns_without_human` until a human writes.
* **Pricing** uses the requested model (dated / prefixed names normalised);
  unknown models are charged at the highest known rate, never $0.
* **Inbound channels** are verified (Slack v0 signature with 5-minute window,
  Telegram secret token, Teams HMAC, WhatsApp HMAC) and deduplicated.
* **Budgets** per agent and per organisation; delegation depth limit; per-task
  timeout and max turns.
* **RLS everywhere**; humans write only through column grants and RBAC-checked
  RPCs; runner-owned fields (status, usage, claims) are service-role only.

See [DEPLOYMENT.md](DEPLOYMENT.md) and [EXECUTION_ENGINE_CONTRACT.md](EXECUTION_ENGINE_CONTRACT.md).
