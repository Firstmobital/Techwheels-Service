# Oracle agent host — runbook

How a Claude session (or a person) reaches the Oracle VM that runs the AI OS agent
server, the agent host (CLI agents) and the browser host (DMS sign-ins). The
helpers in this folder hold **no secrets**: they read credentials from the
environment or from `deploy/oracle-host/.local/oci.env`, which git ignores.

## The VM

| | |
|---|---|
| Name | `tw-ai-os-host-1` (OCI Compute, Ampere A1, 4 OCPU / 24 GB, Ubuntu, arm64) |
| Region | `ap-mumbai-1` (Mumbai) |
| Public IP | not needed here: this stack opens no ports (no SSH either) |
| Deploy bucket | `tw-ai-os-deploy` (Object Storage, same region) |
| Host config | `/etc/techwheels/host.conf` (`REGION`, `NAMESPACE`, `BUCKET`; `tw-oci` = OCI CLI with the instance principal) |

The VM is shared with the sales CRM (`TECHWHEELS-WEB`). The two stacks have separate
folders, env files, compose projects, volumes and host ids. **Never touch the
`techwheels-ai-os-*` or `switch-*` containers, or `/opt/techwheels`, from this repository.**

Service CRM containers (compose project `techwheels-service-ai-os`, all from
`/opt/techwheels-service/src/deploy/agent-host/docker-compose.yml`, env file `agent-host.env` next to it):

| Container | Runs |
|---|---|
| `techwheels-service-ai-os-agent-server-1` | runner `service-server-1`: API-key agents |
| `techwheels-service-ai-os-agent-host-1` | runner `service-agent-host-1`: CLI agents on signed-in accounts |
| `techwheels-service-ai-os-browser-host-1` | browser sessions, **holds the sign-ins** |

Each deploy keeps the env file and copies it to `/etc/techwheels/service-agent-host.env.bak`,
which a deploy restores from if the file is missing.

**First deploy:** the owner creates `/etc/techwheels/service-agent-host.env.bak` on the VM
(mode 600, root) from `deploy/agent-host/agent-host.env.example` with the service project's
service-role key, then `deploy.sh` runs. Never pass the key through `run-script.sh`
arguments (they are stored in the bucket object).

## How access works

There is no SSH. A session uses an **OCI API key** (a user API signing key) to:

1. upload a script to the deploy bucket (`ops/run-*.sh`),
2. start an **OCI Run Command** on the VM (`instance-agent command create`),
3. the VM's Oracle Cloud Agent fetches the script with the VM's **instance principal**
   (`tw-oci`, allowed by the dynamic group/policy) and runs it as root,
4. the command output goes back to the bucket through a **write-only
   pre-authenticated request (PAR)**, and the helper reads and deletes it.

```
session --(API key)--> Run Command --> VM agent --(instance principal)--> bucket script
   ^                                              |
   +-------- output object <---(write-only PAR)---+
```

## Credentials

The helpers need these values (names only; never commit the values):

| Variable | Secret? | What |
|---|---|---|
| `OCI_CLI_KEY_CONTENT` (or `OCI_CLI_KEY_FILE`) | **yes** | PEM private key of the OCI API key |
| `OCI_CLI_FINGERPRINT` | no | that key's fingerprint |
| `OCI_CLI_USER` | no | OCID of the OCI user that owns the key |
| `OCI_CLI_TENANCY` | no | tenancy OCID |
| `OCI_CLI_REGION` | no | `ap-mumbai-1` |
| `TW_OCI_NAMESPACE` | no | Object Storage namespace |
| `TW_OCI_COMPARTMENT` | no | compartment OCID of the VM |
| `TW_OCI_INSTANCE` | no | instance OCID of `tw-ai-os-host-1` |
| `TW_OCI_RC_PAR` | **yes** | write-only PAR URL on `tw-ai-os-deploy` for command output |
| `OCI_BIN` | no | path to the `oci` CLI if it is not on `PATH` |

Store them in the claude.ai cloud environment used for this repository (Edit →
Environment variables). Anyone who uses that environment can read them, so keep it personal.

Without cloud-environment variables, put the same `KEY=value` lines in
`deploy/oracle-host/.local/oci.env` (mode 600, git-ignored) on the machine you work from.

Install the CLI once: `pip install oci-cli` (needs `jq` too).

## Commands

```bash
deploy/oracle-host/run-script.sh 200 deploy/oracle-host/remote/health.sh
```

```bash
deploy/oracle-host/deploy.sh origin/main
```

```bash
deploy/oracle-host/run-script.sh 200 deploy/oracle-host/remote/add-scope-table.sh TABLE=my_queue_view
```

```bash
echo 'docker ps' | deploy/oracle-host/rc.sh 120
```

- `rc.sh` runs a short command as the Run Command user (`ocarun`, may `sudo`).
- `run-script.sh` uploads a script and runs it as root; `VAR=value` arguments are
  exported first (they are visible in the bucket object, so never pass secrets).
- `deploy.sh` rebuilds all three images and restarts agent-server, agent-host and browser-host (5–10 min, up to 35 when tasks
  are running). It waits until no AI task runs, lets the agent servers finish, and signs every DMS session out before the browser
  server is replaced. "NOT DEPLOYED" means tasks kept running for 10 minutes: try later. See `docs/ai-os-platform/DMS_SESSION.md`.

Restart only the agent host (keeps the browser sign-ins):

```bash
cd /opt/techwheels-service/src/deploy/agent-host && docker compose --env-file agent-host.env up -d --no-deps --force-recreate agent-host
```

Before any restart, check that no AI OS task is running: `ai_os_runners.active_tasks = 0`
for `service-agent-host-1` and no `ai_os_tasks` with status `running`.

## Health checks

- `remote/health.sh`: containers up, no warnings in the last 10 minutes,
  agent-host → browser-host `/health` ok, data scope tables, disk.
- Database: `ai_os_runners` rows `service-agent-host-1`, `service-server-1` and `supabase-edge`
  are `online` with `last_heartbeat_at` under a minute old.

## PAR expiry

The output PAR expires. Symptom: every
`rc.sh` call ends `[FAILED]` with no output, and the execution message says
`failed to upload part … status 404`. The command itself did run.
Renew it (a PAR on your own bucket is free):

```bash
oci os preauth-request create -ns "$TW_OCI_NAMESPACE" -bn tw-ai-os-deploy --name rc-write-$(date +%s) --access-type AnyObjectWrite --time-expires "$(date -u -d '+30 days' +%Y-%m-%dT%H:%M:%SZ)" --query 'data."access-uri"' --raw-output
```

Set `TW_OCI_RC_PAR` to `https://objectstorage.ap-mumbai-1.oraclecloud.com` followed by
the printed path.

## Never

- Commit keys, PARs, passwords, tokens or env files.
- Touch `browser-host` or its volume unless a full redeploy is intended.
- Click through a DMS Session Warning or close another DMS session from the VM.
