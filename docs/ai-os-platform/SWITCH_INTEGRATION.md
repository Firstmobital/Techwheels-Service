# Switch integration (Mode A)

Switch carries the conversation: rooms, Slack/Teams/Discord bridges, Trust and routing. The Techwheels agent server does the thinking. The CRM tables (conversations, messages, tasks, approvals, usage, activity) remain the system of record, and Switch state is a mirror. If Switch is removed, only this transport goes away.

Switch has no API that takes a prompt and returns an answer. Work reaches an agent only as room messages on the agent's WebSocket, and an agent replies only by calling operations. Each Switch-facing AI Employee is therefore registered as a Switch agent (`connection_model: always_on`), and the agent server holds that agent's connection.

Code:

| File | Purpose |
|---|---|
| `agent-server/src/switch/client.js` | Agent-protocol client: WebSocket over `node:http`/`node:https` (Node's global WebSocket cannot send an `Authorization` header), handshake, `connection_state` checks, ping/pong, position merging and persistence, gap handling, reconnect policy, and REST helpers (ops, placements, runtime-state, typing, events/report). |
| `agent-server/src/switch/bridge.js` | Maps Switch frames to CRM conversations, messages and tasks, and posts CRM replies back through `ops/post_message`. |
| `agent-server/src/switch/index.js` | `startSwitchBridges()` starts one bridge per enabled `switch` connector and registers the `switch` sender with `sendChannelMessage`. |
| `agent-server/scripts/switch-register.mjs` | Operator helper that registers an AI Employee as a Switch agent. |
| `agent-server/test/switch.test.js`, `test/switchFake.js` | Tests against a fake Switch server (node:http upgrade plus REST routes). |

The bridge runs only in the long-running agent server (`node src/index.js` with `AI_OS_SWITCH_ENABLED=1`). `src/index.js` loads it through a non-literal dynamic import, so the Supabase Edge runner bundle (`src/edge.js`, which never calls `start()`) does not contain it. `node scripts/aiOs/bundleRunner.mjs --check` stays green.

## Configuration

1. **Run Switch on its own Postgres.** Switch refuses runtime roles that can bypass RLS, so it cannot share the Supabase database.
2. **Register the agent.** Mint a registration key in Switch (dashboard, Settings, API keys, which is `POST /gateway/api-keys`) or use the deployment's `AGENT_REGISTRATION_TOKEN`. Then run:
   ```bash
   cd agent-server
   SWITCH_REGISTRATION_KEY=<registration key> node scripts/switch-register.mjs \
     --base https://switch.example.com --name tw-sales-advisor \
     --description "Techwheels sales advisor" --display-name "Sales Advisor" --crm-agent <AI Employee uuid>
   ```
   The registration key is read from the environment only. stdout prints `{"id":"<switch agent id>"}`. stderr prints the agent API key **once**, with a suggested variable name such as `AI_OS_SECRET_SWITCH_TW_SALES_ADVISOR`. Store it only in the agent server's environment, never in the database, a file in the repo, or chat. `--overwrite` rotates the key; a 409 means the name is taken. The body is a `RegisterAgentRequest`: `connector_type: "techwheels"`, `integration_profile {connection_model: "always_on", message_exchange: true, event_reporting: ["tool_call","llm_call"], command_capabilities {reset: "always", interrupt: "always", compact: "unsupported"}}`, and `metadata.crm_employee_id`.
3. **Add the AI Employee to the Switch rooms** it should serve, either in the Switch dashboard or with a chat that includes it.
4. **Create the connector** (kind `switch`) and enable it. Use `ai_os_configure_connector` for `enabled`, `endpoint_url` and `secret_env`:
   - `endpoint_url`: the Switch base URL (https).
   - `secret_env`: the `AI_OS_SECRET_*` name that holds the agent key.
   - `config`: `{ "agent_id": "<switch agent id>", "crm_agent_id": "<AI Employee uuid>", "room_ids": ["<switch room id>", ...], "mode": "A" }`. `agent_ids: [uuid]` is accepted in place of `crm_agent_id`. If `room_ids` is empty, every room the agent is in is served. Otherwise messages from other rooms are ignored (and logged), and replies to them are refused.
5. **Set the agent server environment:**
   - `AI_OS_SWITCH_ENABLED=1`
   - `AI_OS_SECRET_SWITCH_...=<agent key>`
   - `AI_OS_SECRET_HOSTS='{"AI_OS_SECRET_SWITCH_...":["switch.example.com"]}'`. The key is sent only to that host (`src/secrets.js`). Without this entry the bridge does not start, and the connector shows `status=error` with the reason.
   - Local development only: `AI_OS_SWITCH_ALLOW_HTTP_LOCAL=1` permits `http://localhost`/`127.0.0.1` base URLs.
6. **Give the AI Employee an `execution_environment` served by that same long-running server** (for example `techwheels_runner` with `AI_OS_ENVIRONMENTS` including it). A Switch reply must be delivered by the process that holds the WebSocket. If an Edge runner finishes the task, `sendChannelMessage` fails with "The Switch bridge is not running on this execution server" and the reply stays internal in the CRM conversation.

The connection position is stored per (connector, AI Employee) in `ai_os_engine_cursors`, which is service-role only. It holds `connection_id` (stable across restarts), `generation`, `position`, `server_version` and `last_pong_at`. The connector row's `status`/`status_detail` shows connected, terminal or configuration errors.

## Protocol as implemented

**Connect.** The client opens `GET {base→ws(s)}/agents/{agent_id}/connection/ws` with these query parameters:

- `connection_id=<stable uuid>`
- `scope=all`
- `filter=addressed`
- `start_at=<JSON position>|head`
- `protocol=9`
- `protocol_accepts=8`
- `client=techwheels-agent-server`
- `client_version=<VERSION>`
- `expected_generation=<last>` (sent once one is known)

It sends `Authorization: Bearer <agent key>` at the upgrade.

**`connection_state`** is the first frame. The client stores `generation`, `server.version` and the position. It refuses to run (a terminal state) if revision 9 is outside the server's `agent-protocol` `accepts..speaks` range.

**Heartbeat.** Each `ping` is answered with `{"type":"pong","cursor":position.s,"position":{...}}`. `last_pong_at` is persisted at most once a minute. If no frame arrives for 75 s, the client reconnects.

**Positions.** A `message`/`command`/`room_*` frame's `position` is merged by per-key maximum only after the bridge has stored the event, and is then persisted. Frames are handled one at a time. If a handler fails, the rest of that connection's frames are skipped and the socket is closed, so the event is redelivered from the stored position after a reconnect. Redelivery is harmless because inbound messages are idempotent (see below).

**Gap.** The position is replaced by `resumed_position`, which is the only backwards move. The bridge then re-reads each affected room with `ops/read_context {room_id, limit: 50}`. Recovered messages are stored as external messages (deduplicated, marked `recovered`) without queuing tasks.

**Reconnect policy:**

| Event | Action |
|---|---|
| Ordinary drop or error | Jittered exponential backoff from 1 s to 30 s; the failure count resets after 30 s of stable connection. |
| Close 1012 (server restart) | Retry after 250–750 ms. |
| `refused` 503 or upgrade 503 | Wait `retry_after_s`. |
| HTTP 401/403 at the upgrade, `refused` 401/403, or close 4401/4403 | Terminal ("credentials rejected"). |
| `evicted.code = taken_over` or `refused` 409 `taken_over` | Terminal. |
| Other `refused` 409 | Reopen without `expected_generation`. |
| `account_suspended` | Terminal. |

In every terminal case the connector is marked `status=error` and a `switch.terminal` activity row is written.

### Inbound mapping (`bridge.js`)

An addressed `message` frame from an allowed room is handled in these steps:

1. Find or create the channel conversation, where `channel_connector_id` is the Switch connector and `external_ref = room_id` or `room_id:thread_id`, with the AI Employee as participant. Frozen or archived conversations are skipped.
2. Insert the message with `sender_type external`, `sender_label` set to the sender name, and `metadata.external_id = message_id`. The `(conversation_id, metadata->>'external_id')` unique index makes this idempotent, so a redelivered frame creates nothing. Attachments are listed as `[attachment: name (mime)]` lines.
3. If `ai_os_settings.execution_enabled` is set, queue a root chat task with `input = {message_id: <CRM message id>, channel: true, platform: 'switch', connector_id, switch: {room_id, thread_id, message_id}}`.
4. Set Switch runtime-state to `working`.

The text is never placed in a prompt raw. `harness.initialPrompt` wraps external messages and the external task instruction with `frameUntrusted()` (nonce markers). A test asserts this for a Switch message.

`command` frames are handled as follows:

- `!interrupt` cancels the AI Employee's open tasks in that conversation.
- `!reset` does the same and adds a system notice. The conversation history is kept: the CRM has no "clear context" for a conversation, so reset only stops open work.

`room_join`/`room_leave` are logged. Other frames (`approval_outcome`, `session_command`, `subscription_changed`, `room_released`) are acknowledged by advancing the position.

### Outbound (`tools/channels.js` → bridge)

The harness treats a Switch conversation like any other channel conversation:

- It runs the outbound guardrail (local rules plus the optional Trust service) on the reply.
- If the agent's `approval_required` contains `external_send`, it creates an `external_send` approval. `external_send` is in `mandatory_approvals` by default, so expect an approval per reply unless an admin removes it.
- Only then does it call `sendChannelMessage`. Its `switch` case checks that the agent key may be sent to the connector's host and hands the reply to the bridge.

The bridge then:

- Resolves the room and thread from `task.input.switch`, a map of refs it has seen, or `room_ids`.
- Derives the reply key from the CRM message the harness just stored: `client_txn_id 'task:<task_id>:<n>'` becomes `X-Switch-Client-Txn-Id: reply:<task_id>:<n>`.
- Places a per-room session on the connection (`POST /connection/placements {connection_id, placements: {tw-<sha256(room)>: room_id}, generation}`), because `post_message` needs exactly one bound room and a `scope=all` connection can cover several.
- Calls `POST /agents/{id}/ops/post_message {body, thread_id?}` with `X-Switch-Connection-Id`, `X-Switch-Session-Id` and the txn id.
- Then sets runtime-state to `idle` and sends a best-effort `events/report` `llm_call` row (task id, turns, cost). Usage itself is recorded in `ai_os_usage` by the harness and is not read back from Switch.

Error handling when posting:

| Response | Action |
|---|---|
| 422 mentioning guardrail, Trust or blocked | `guardrail.blocked` activity row with `source: switch_trust`; not retried. |
| 409 | Close the socket, wait for the reconnect, retry with the same txn id (up to 4 attempts). |
| 429 or 502 | Exponential retry. |
| 503 | Wait `retry_after_s`. |
| 400, 403, 404, other 422 | No retry. |

A `trust` field in the result (redacted or alerted) is logged as `switch.trust`.

A background sweep (every 5 s) clears Switch's working indicator for tasks that ended without a reply, such as failures, cancellations or replies held back. It sets `awaiting-input` while a task waits for approval.

## Security notes

- The agent key is an `AI_OS_SECRET_*` env var bound to the Switch host through `AI_OS_SECRET_HOSTS`. It is never stored in the database or on disk. The registration helper refuses plain http to non-local hosts.
- The base URL must be https (the DB check on `ai_os_connectors.endpoint_url` also requires it).
- Inbound Switch text is untrusted content. The harness frames it before the model sees it.
- Replies pass the CRM guardrail and the `external_send` approval before anything reaches Switch. Switch Trust may block in addition.
- Only the root inbound chat task's final answer is sent (`isRootInboundChat`). Delegated or agent-to-agent tasks never post to Switch.
- Raw Switch ops are not exposed to models.

## Limitations / not implemented

- Mode B (Switch-managed workers as the execution engine) is not implemented. Completion detection and usage attribution are unverified upstream.
- `mid_turn_delivery: steer` is treated like queue: a new task is queued per message.
- Attachments are listed by name and not downloaded (`/rooms/{room}/media` is not used yet).
- `agent-sessions` activity and approvals mirroring are not used. CRM approvals stay in the CRM.
- A Switch reply can only be delivered by the long-running server that holds the connection (see Configuration step 6).
- Replies posted via sendReply's hash-based key (a send with no task) dedupe identical text in the same room.

## Tests

`cd agent-server && npm test` runs 82 tests, including 14 in `test/switch.test.js` against the fake Switch server in `test/switchFake.js`. They cover:

- Handshake headers and query parameters.
- Protocol-range refusal.
- Ping/pong carrying the handled position.
- Reconnect on 1012 with `start_at` position and `expected_generation`.
- Terminal 401 at the upgrade and a terminal `refused` 403.
- `taken_over` eviction.
- 503 `retry_after_s`.
- Message to channel conversation, external message and task, with idempotent redelivery and untrusted framing in the prompt.
- Full harness reply through `ops/post_message` with txn id, session placement and thread, plus runtime-state and events/report.
- Guardrail and approval holding a reply back.
- 409 retry with the same txn id, 422 Trust block and 403 no-retry.
- Gap with `resumed_position` and `read_context`.
- `!interrupt`.
- Config and secret-host enforcement.
- The registration helper.

## Live verification (2026-12-15, Switch core 0.33.3, commit dc64952)

Switch core was run locally from the read-only clone against a separate Postgres 16 cluster. The flow was driven end to end with the real bridge, the real harness and a scripted model (no provider key involved), using an in-memory CRM store (`test/memoryStore.js`).

Setup (all under the session scratchpad; nothing was written to the Switch clone, and `git status` stayed clean):

```bash
# Postgres 16 cluster for Switch only
su postgres -c "/usr/lib/postgresql/16/bin/initdb -D /var/tmp/switchpg/data -A trust -U postgres"
su postgres -c "/usr/lib/postgresql/16/bin/pg_ctl -D /var/tmp/switchpg/data -o '-p 5498 -k /var/tmp/switchpg -c listen_addresses=127.0.0.1' -l /var/tmp/switchpg/log start"
psql -h 127.0.0.1 -p 5498 -U postgres -c "create database switch" \
  -c "CREATE ROLE switch_app LOGIN PASSWORD '…' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS"

# Python 3.13 venv with switch-core's dependencies
uv venv switchvenv --python 3.13
VIRTUAL_ENV=$PWD/switchvenv uv pip install /home/user/sandbox-quantum/switch/core

# env file (values generated with openssl rand): DB_HOST=127.0.0.1 DB_PORT=5498 DB_USER=switch_app DB_PASSWORD
# DB_OWNER_USER=postgres DB_OWNER_PASSWORD DB_NAME=switch ID_SERVER_NAME=localhost AGENT_REGISTRATION_TOKEN
# CONTROLLER_TOKEN_SECRET SECRET_KEYS=local:<hex> JWT_SECRET_KEY GATEWAY_ADMIN_EMAIL=admin@switch.local
# GATEWAY_ADMIN_PASSWORD FRONTEND_BASE_URL=http://localhost:5173 GATEWAY_COOKIE_SECURE=false SERVER_PORT=8765
set -a; . ./switch.env; set +a
PYTHONPATH=/home/user/sandbox-quantum/switch/core PYTHONDONTWRITEBYTECODE=1 switchvenv/bin/python -m switch_core.main
```

A non-editable install fails at boot with `alembic.util.exc.CommandError: No 'script_location' key found`, because switch-core looks for `alembic.ini` next to the package. Running from the source tree with `PYTHONPATH=…/switch/core` works. It migrated on boot and logged `Switch is running on http://0.0.0.0:8765`, and `GET /health` returned `{"status":"ok"}`. No Matrix, Mattermost or other external service is needed for the Switch-native chat.

Steps and observed responses:

1. Admin login: `POST /gateway/auth/login {email,password}` with `Origin: http://localhost:5173` returned 200 with `"role":"admin"` and `server.contracts.gateway-api {speaks:17, accepts:2}`.
2. Registration key: `POST /gateway/api-keys {"label":"techwheels-reg","expires_in_days":1}` returned 200 with `{id, label, key, expires_at}`.
3. Registration with the helper:
   `SWITCH_REGISTRATION_KEY=<key> node agent-server/scripts/switch-register.mjs --base http://localhost:8765 --name tw-sales-advisor --description "Techwheels sales advisor (CRM AI Employee)" --display-name "Sales Advisor" --crm-agent 11111111-…`
   This returned stdout `{"id":"e5a75a53-f238-48be-b343-aad6fb77b240"}`. stderr gave the operator instructions and `AI_OS_SECRET_SWITCH_TW_SALES_ADVISOR=<key>`, which was redirected to a 0600 scratch file and not printed.
4. Room: `POST /gateway/chats {"agentIds":["e5a75a53-…"],"name":"Techwheels test","requestId":"<uuid>"}` returned `roomId 74bc162f-19f0-4794-9ae8-e50ffdbd02e1` (room ids are UUIDs).
5. Bridge connect (`startSwitchBridges` with a `switch` connector pointing at `http://localhost:8765`, `AI_OS_SWITCH_ALLOW_HTTP_LOCAL=1`, `AI_OS_SECRET_HOSTS` binding the key to `localhost`). The client reached `connected` with `{"generation":8589934592,"server_version":"0.33.3"}` and position `{"s":4294967296}`. The Switch log showed `[CONN] opened agent=e5a75a53-… scope=all filter=addressed client=techwheels-agent-server version=1.0.0 protocol=8-9`.
6. Human message: `POST /gateway/chats/{room}/messages {"requestId","body":"Hi, what documents do I need to book a test drive?","mentionAgentId":"e5a75a53-…"}` returned 200 with `messageId sw_d17658da…`. Within about 100 ms the CRM side had:
   - an external message `{"sender_label":"Admin","body":"@tw-sales-advisor Hi, what documents…","external_id":"sw_d17658da…"}`;
   - a queued chat task with `input {"channel":true,"platform":"switch","switch":{"room_id":"74bc162f-…","thread_id":null,"message_id":"sw_d17658da…"}}`;
   - the cursor persisted in the engine-cursor store.
7. Reply: `runTask` with a scripted model answer completed the task. The activity log showed `switch.replied` (`txn_id "reply:26129096-ab8c-4249-91e7-a559a981c559:1"`, `event_id "sw_c7c06a89…"`) and `channel.replied`. `GET /gateway/chats/{room}/messages` showed the reply in the room from sender `{"name":"tw-sales-advisor","kind":"agent"}`.
8. Restart: closing the socket with 1012 gave `backoff {"delay":409}`, then `connected {"generation":8589934593}` resuming from the stored position. There was still 1 task (no redelivery duplicate).
9. Idempotent reply: sending the same reply again with the same txn id returned `sent`, and the room still had **1** copy (Switch deduplicated on `X-Switch-Client-Txn-Id`).
10. `GET /agents/{id}/ops` listed 70 operations (including `connect_to_room`, `read_context`, `post_message`).
11. Bad key: connecting with a wrong agent key made the server accept the upgrade and close with **4401**. The client went terminal with `credentials rejected (close 4401)` and did not retry.

Afterwards the Switch process and the `/var/tmp/switchpg` cluster were stopped.

Not exercised live: `gap` frames (they need retention expiry), Switch Trust blocks (Switch Trust is a separate service), Slack/Teams bridges, and multi-room placement contention. These are covered by the fake-server tests only.
