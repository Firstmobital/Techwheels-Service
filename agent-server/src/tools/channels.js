// Outbound messages to external channels. Inbound is handled by the
// ai-os-inbound edge function, which creates channel conversations.
// The channel secret is resolved here, bound to the host it is sent to
// (src/secrets.js), and custom endpoints go through the SSRF guard.
import crypto from "node:crypto";
import { readSecret } from "../config.js";
import { CHANNEL_HOSTS, secretForHost } from "../secrets.js";
import { guardedFetch } from "./net.js";

export function hmacHex(secret, body) {
  return crypto.createHmac("sha256", secret).update(body).digest("hex");
}

// Fixed public platform API: no SSRF check needed (host is a constant).
const SLACK_URL = "https://slack.com/api/chat.postMessage";
const TELEGRAM_BASE = "https://api.telegram.org";

// Senders that live in a long-running process (the Switch bridge, see
// src/switch/) register themselves here, so this module never imports them
// and the Edge bundle stays free of them.
const channelSenders = new Map();
export function registerChannelSender(kind, sender) {
  if (sender) channelSenders.set(kind, sender);
  else channelSenders.delete(kind);
}

export async function sendChannelMessage(connector, { to, text, task }, { env = {}, fetchImpl, lookup } = {}) {
  const cfg = connector.config || {};
  const implicitHosts = CHANNEL_HOSTS[connector.kind] || [];
  const post = async (url, body, headers = {}, guarded = false) => {
    const init = { method: "POST", headers: { "content-type": "application/json", ...headers }, body, signal: AbortSignal.timeout(15000) };
    let res;
    try {
      res = guarded ? await guardedFetch(url, init, { fetchImpl, lookup, httpsOnly: true }) : await (fetchImpl || fetch)(url, init);
    } catch (err) {
      // Network errors quote the request URL, which can carry a secret (Telegram bot
      // token, Teams webhook URL). Never pass that message on to the task or logs.
      const msg = String(err?.message || "");
      const reason = err?.name === "TimeoutError" || err?.name === "AbortError" ? "timed out"
        : msg && !/:\/\/|bot\d+:/i.test(msg) ? msg.slice(0, 200) : "network error";
      throw new Error(`${connector.kind} send failed: ${reason}`);
    }
    const out = await res.text();
    if (!res.ok) throw new Error(`${connector.kind} send failed: HTTP ${res.status} ${out.slice(0, 200)}`);
    return out;
  };
  switch (connector.kind) {
    case "slack": {
      const secret = secretForHost(env, connector.secret_env, SLACK_URL, { implicitHosts });
      if (!secret) throw new Error("Slack bot token is not configured");
      const out = JSON.parse(await post(SLACK_URL, JSON.stringify({ channel: to || cfg.default_channel, text, ...(cfg.thread_ts ? { thread_ts: cfg.thread_ts } : {}) }), { authorization: `Bearer ${secret}` }));
      if (!out.ok) throw new Error(`Slack: ${out.error}`);
      return "sent";
    }
    case "telegram": {
      const secret = secretForHost(env, connector.secret_env, TELEGRAM_BASE, { implicitHosts });
      if (!secret) throw new Error("Telegram bot token is not configured");
      const out = JSON.parse(await post(`${TELEGRAM_BASE}/bot${secret}/sendMessage`, JSON.stringify({ chat_id: to || cfg.default_chat_id, text: text.slice(0, 4000) })));
      if (!out.ok) throw new Error(`Telegram: ${out.description}`);
      return "sent";
    }
    case "teams": {
      // Teams incoming webhook URL is itself the secret; it may only point at a
      // Microsoft webhook host (or a host bound to it in AI_OS_SECRET_HOSTS).
      const hook = readSecret(env, connector.secret_env);
      if (!hook || !/^https:\/\//.test(hook)) throw new Error("Teams incoming webhook URL is not configured");
      secretForHost(env, connector.secret_env, hook, { implicitHosts });
      await post(hook, JSON.stringify({ text }), {}, true);
      return "sent";
    }
    case "whatsapp": {
      // Signed hand-off to the WhatsApp sender (e.g. an internal endpoint that
      // calls the existing send-whatsapp function with approved templates).
      if (!connector.endpoint_url) throw new Error("WhatsApp endpoint or signing secret is not configured");
      const secret = secretForHost(env, connector.secret_env, connector.endpoint_url, { implicitHosts });
      if (!secret) throw new Error("WhatsApp endpoint or signing secret is not configured");
      const body = JSON.stringify({ to, text, connector: connector.key, ts: Date.now() });
      await post(connector.endpoint_url, body, { "x-techwheels-signature": `sha256=${hmacHex(secret, body)}` }, true);
      return "sent";
    }
    case "switch": {
      // Mode A: the reply goes back through the agent's live Switch connection
      // (ops/post_message with a reply key). The agent key stays bound to the
      // connector's host, as for every other channel secret.
      if (!connector.endpoint_url || !/^https?:\/\//.test(connector.endpoint_url)) throw new Error("Switch base URL is not configured");
      if (!secretForHost(env, connector.secret_env, connector.endpoint_url, { implicitHosts })) throw new Error("Switch agent key is not configured");
      const sender = channelSenders.get("switch");
      if (!sender) {
        // The reply has passed the guardrail and any approval; the server that
        // runs the Switch bridge delivers it (channelReplier queues it).
        const err = new Error("The Switch bridge is not running on this execution server (AI_OS_SWITCH_ENABLED=1 on a long-running agent server)");
        err.code = "CHANNEL_REMOTE";
        throw err;
      }
      return sender(connector, { to, text, task }, { env, fetchImpl });
    }
    default:
      throw new Error(`${connector.kind} is not a messaging channel`);
  }
}
