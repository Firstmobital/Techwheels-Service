# Execution engine contract — `techwheels.ai-os.engine/v1`

External engines (Switch, Cursor, a custom agent service) plug into Techwheels
AI OS by implementing **one HTTP endpoint**. The CRM side keeps the agent loop,
tool execution, approvals, budgets and audit trail; the engine only decides the
next turn. Replacing an engine means changing a URL — nothing in the CRM
depends on a particular engine.

## Request

`POST {base_url}/v1/turns` — `Authorization: Bearer <token>` (token from
`AI_OS_SWITCH_TOKEN`, or the agent's `engine_config.secret_env`). `base_url`
must be `https://` on a public address: the execution server applies its SSRF
guard (private, loopback, link-local and metadata addresses refused, including
IPv4-mapped IPv6 forms; the connection is pinned to the vetted address; no
redirects). For agent-configured engines the host must also be listed in
`ai_os_settings.allowed_engine_hosts`, and the `secret_env` token is only sent
to hosts bound to it in the server's `AI_OS_SECRET_HOSTS`.

```json
{
  "contract": "techwheels.ai-os.engine/v1",
  "agent": { "id": "uuid", "name": "Sales Auditor", "provider": "Cursor", "role": "…", "model": "…" },
  "system": "full system prompt (instructions, rules, knowledge)",
  "transcript": [
    { "role": "user", "text": "…" },
    { "role": "assistant", "text": "…", "tool_calls": [{ "id": "c1", "name": "crm_query", "input": {} }] },
    { "role": "tool", "results": [{ "id": "c1", "name": "crm_query", "content": "…", "is_error": false }] }
  ],
  "tools": [{ "name": "crm_query", "description": "…", "input_schema": { "type": "object" } }],
  "max_tokens": 16000
}
```

## Response (`200`)

```json
{
  "contract": "techwheels.ai-os.engine/v1",
  "text": "assistant text for this turn",
  "tool_calls": [{ "id": "c2", "name": "delegate_task", "input": { } }],
  "stop": "end | tool_use | max_tokens | refusal",
  "model": "model actually used",
  "provider": "anthropic | openai | …",
  "usage": { "input_tokens": 0, "output_tokens": 0, "cache_read_tokens": 0, "cost_usd": 0.0 }
}
```

Rules:

* Tool calls MUST only name tools from the request's `tools`; unknown names are
  returned to the model as errors, malformed calls are dropped.
* The engine MUST NOT execute Techwheels tools itself. It may use its own
  internal reasoning, but every side effect in the CRM goes through a tool call
  that the execution server checks, approval-gates and audits.
* `usage.cost_usd` is optional; when absent the server prices tokens from its
  price table.
* Errors: `429` and `5xx` are retried with back-off; other statuses fail the task.
* Responses MUST declare `"contract": "techwheels.ai-os.engine/v1"`; replies
  without it, or with another value, are rejected.
* `"stop": "refusal"` fails the task with the engine's text as the reason
  (never posted as an empty reply).
* Tool-call ids must be unique within a turn; duplicates are renamed by the
  server.
* Text reaching the engine from outside Techwheels (customer messages, web
  pages, MCP/webhook results) is wrapped in `BEGIN/END UNTRUSTED CONTENT <nonce>`
  markers; engines should keep treating it as data.
