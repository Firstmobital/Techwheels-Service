# AI OS agent host

The agent host lets AI OS employees run on **signed-in provider accounts**
through each provider's official CLI, the same way a person would use them:

| Provider | CLI | Account sign-in | Also accepts |
|---|---|---|---|
| Claude Code | `claude` | Claude account: browser page, code pasted back | `claude setup-token` token, Anthropic API key |
| Codex | `codex` | ChatGPT account: device page and code | `auth.json`, OpenAI API key |
| Gemini CLI | `gemini` | Google account: browser page, code pasted back | Gemini API key |
| Cursor | `cursor-agent` | Cursor account: browser page | Cursor API key |
| GitHub Copilot | `copilot` | GitHub account: device page and code | Fine-grained token with "Copilot Requests" |
| OpenCode | `opencode` | ChatGPT through OpenCode: device page and code | OpenCode Zen key, `auth.json` |

Accounts are added, signed in, tested, signed in again and logged out from
**AI Control Centre → AI Providers**. Any number of accounts per provider; each
gets its own private home under `/data/accounts/<id>`, so sign-ins never mix.

## How it is secured

- The host creates a P-256 key pair on first start (`/data/host-key.json`,
  mode 0600) and publishes only the public key.
- Pasted tokens, keys and sign-in codes are sealed **in the browser** to that
  key (ECDH + HKDF + AES-256-GCM, bound to the host and account). The database
  only ever stores ciphertext; only this host can open it.
- Browser sign-ins never leave the host: the CLI stores them in the account's home.
- Each CLI runs with an allow-listed environment (PATH, locale, proxy and CA
  settings only). It never sees the Supabase service-role key, the CRM's AI keys
  or another account's files. Chat agents run with tools off; workspace agents
  may only edit their own folder (`/data/workspaces/<agent>`).
- No inbound ports. The host polls Supabase and connects out to the providers.

## Run it

Any Linux VM with Docker (2 vCPU / 4 GB is enough for a few concurrent agents,
e.g. GCP e2-medium):

```bash
cd deploy/agent-host
cp agent-host.env.example agent-host.env && chmod 600 agent-host.env   # fill in the service-role key
docker compose --env-file agent-host.env up -d --build
docker compose logs -f agent-host
```

Within a minute the host appears in **AI Providers → Where agents run** with
the CLIs it found. Then add accounts, and choose an account for each AI
employee (AI Employees → AI engine → Provider account).

Keep the `agent_host_data` volume and `AI_OS_HOST_ID` across rebuilds: they
hold the host key and the sign-ins. Removing an account in the CRM makes the
host log the CLI out and delete that account's home.
