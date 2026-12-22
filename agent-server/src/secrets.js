// Secret-to-host binding. A connector or engine names a secret by environment
// variable (AI_OS_SECRET_*); the value may only ever be sent to the hosts that
// the server operator allows for it in AI_OS_SECRET_HOSTS, e.g.
//   AI_OS_SECRET_HOSTS='{"AI_OS_SECRET_DOCS_MCP":["mcp.example.com"],"AI_OS_SECRET_HOOK":["*.hooks.example.com"]}'
// Fixed platform APIs used for messaging channels are allowed implicitly for
// channel secrets. Anything else is refused, so editing a connector or agent in
// the CRM can never redirect a credential to another host.
import { readSecret } from "./config.js";

// Hosts each channel kind talks to by design.
export const CHANNEL_HOSTS = {
  slack: ["slack.com"],
  telegram: ["api.telegram.org"],
  whatsapp: ["graph.facebook.com"],
  teams: ["*.webhook.office.com", "*.logic.azure.com", "*.environment.api.powerplatform.com"],
  github: ["api.github.com"],
};

export function parseSecretHosts(env = {}) {
  const raw = env.AI_OS_SECRET_HOSTS;
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out = {};
    for (const [k, v] of Object.entries(parsed)) if (Array.isArray(v)) out[k] = v.map((h) => String(h).trim().toLowerCase()).filter(Boolean);
    return out;
  } catch {
    console.warn("[secrets] AI_OS_SECRET_HOSTS is not valid JSON; no secret may be sent anywhere except fixed channel APIs");
    return {};
  }
}

export function hostMatches(host, pattern) {
  const h = String(host || "").toLowerCase().replace(/\.$/, "");
  const p = String(pattern || "").toLowerCase();
  if (!h || !p) return false;
  if (p.startsWith("*.")) return h.endsWith(p.slice(1)) && h.length > p.length - 1;
  return h === p;
}

export function hostOf(url) {
  try { return new URL(url).hostname.replace(/^\[|\]$/g, "").toLowerCase(); } catch { return ""; }
}

// Returns the secret value for `name` if it may be sent to `url`'s host.
// Throws a clear error otherwise. No name → undefined (no credential).
export function secretForHost(env, name, url, { implicitHosts = [] } = {}) {
  if (!name) return undefined;
  const value = readSecret(env, name); // validates the AI_OS_SECRET_ prefix
  const host = hostOf(url);
  const allowed = [...(parseSecretHosts(env)[name] || []), ...implicitHosts];
  if (!host || !allowed.some((p) => hostMatches(host, p))) {
    throw new Error(`Secret ${name} may not be sent to ${host || "that address"}. Add the host to AI_OS_SECRET_HOSTS on the execution server if this is intended.`);
  }
  return value;
}
