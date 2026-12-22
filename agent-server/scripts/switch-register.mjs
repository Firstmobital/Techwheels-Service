#!/usr/bin/env node
// Registers one Techwheels AI Employee as a Switch agent (Mode A, always_on).
//
//   SWITCH_REGISTRATION_KEY=... node scripts/switch-register.mjs \
//     --base https://switch.example.com --name tw-sales-advisor \
//     --description "Techwheels sales advisor" --crm-agent <uuid> [--display-name "Sales Advisor"] [--overwrite]
//
// The registration key (a user-minted Switch API key, or the deployment's
// AGENT_REGISTRATION_TOKEN) is read from SWITCH_REGISTRATION_KEY only, never
// from the command line. Prints {"id": ...} on stdout. The agent api_key that
// Switch returns is written to stderr once, for the operator to store in an
// AI_OS_SECRET_* environment variable on the agent server; it is never written
// to disk or to the database.
import process from "node:process";

export function registrationBody({ name, description, displayName, crmAgentId, model = "techwheels-agent-server", overwrite = false, currentApiKey }) {
  if (!/^[a-z0-9._-]{1,64}$/.test(name || "")) throw new Error("--name must be lowercase letters, digits, '.', '_' or '-'");
  return {
    name,
    description: String(description || `Techwheels AI Employee ${name}`).slice(0, 500),
    ...(displayName ? { display_name: displayName } : {}),
    connector_type: "techwheels",
    integration_profile: {
      connection_model: "always_on",
      message_exchange: true,
      pre_invocation_mediation: [],
      post_invocation_mediation: [],
      event_reporting: ["tool_call", "llm_call"],
      command_capabilities: { reset: "always", compact: "unsupported", interrupt: "always" },
    },
    tools: [],
    models: [{ name: model, description: "Techwheels agent server (provider-neutral tool loop)" }],
    metadata: crmAgentId ? { crm_employee_id: crmAgentId } : {},
    ...(overwrite ? { overwrite: true } : {}),
    ...(currentApiKey ? { current_api_key: currentApiKey } : {}),
  };
}

export async function registerAgent({ base, registrationKey, body, fetchImpl = fetch }) {
  const url = `${String(base).replace(/\/+$/, "")}/agents`;
  const res = await fetchImpl(url, {
    method: "POST",
    headers: { authorization: `Bearer ${registrationKey}`, "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  if (!res.ok) {
    const why = res.status === 409 ? "an agent with this name already exists (re-run with --overwrite to rotate its key)"
      : res.status === 401 ? "the registration key was rejected" : "registration failed";
    throw new Error(`Switch ${why}: HTTP ${res.status} ${typeof json?.detail === "string" ? json.detail : text.slice(0, 300)}`);
  }
  if (!json?.id || !json?.api_key) throw new Error("Switch returned no id/api_key");
  return json;
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const key = a.slice(2);
    if (key === "overwrite") out.overwrite = true;
    else out[key] = argv[++i];
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const base = args.base || process.env.SWITCH_BASE_URL;
  const registrationKey = process.env.SWITCH_REGISTRATION_KEY;
  if (!base || !args.name || !registrationKey) {
    console.error("usage: SWITCH_REGISTRATION_KEY=... node scripts/switch-register.mjs --base <url> --name <name> [--description ..] [--display-name ..] [--crm-agent <uuid>] [--overwrite]");
    process.exit(2);
  }
  const u = new URL(base);
  if (u.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)) {
    console.error("Refusing to send the registration key over plain http to a non-local host.");
    process.exit(2);
  }
  const body = registrationBody({ name: args.name, description: args.description, displayName: args["display-name"], crmAgentId: args["crm-agent"], overwrite: !!args.overwrite, currentApiKey: process.env.SWITCH_CURRENT_API_KEY });
  const { id, api_key: apiKey } = await registerAgent({ base, registrationKey, body });
  process.stdout.write(`${JSON.stringify({ id })}\n`);
  const envName = `AI_OS_SECRET_SWITCH_${args.name.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`.slice(0, 73);
  console.error([
    "",
    `Switch agent registered: ${id}`,
    "Its API key is shown ONCE below. Store it as an environment variable on the agent server",
    `(e.g. ${envName}), add the Switch host to AI_OS_SECRET_HOSTS for that variable, and set`,
    `the connector's secret_env to that name. Do not put the key in the database, a file, or chat.`,
    "",
    `${envName}=${apiKey}`,
    "",
  ].join("\n"));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => { console.error(err.message); process.exit(1); });
}
