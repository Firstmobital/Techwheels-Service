// supabase/functions/ai-os-inbound/index.ts
//
// External messaging → Techwheels AI OS. One URL per channel connector:
//   POST /functions/v1/ai-os-inbound?connector=<connector key>
//
// Each platform's own signature is verified with the connector's inbound
// secret, read from the env var "<connector.secret_env>_INBOUND" (for example
// AI_OS_SECRET_SLACK_OPS_INBOUND). Only AI_OS_SECRET_* names are ever read.
//   slack     X-Slack-Signature (v0 HMAC-SHA256 of "v0:{ts}:{body}", 5-minute window)
//   telegram  X-Telegram-Bot-Api-Secret-Token (set with setWebhook secret_token)
//   teams     Authorization: HMAC <base64 HMAC-SHA256 with the base64 security token>
//   whatsapp  X-Techwheels-Signature: sha256=<hex HMAC-SHA256 of the body>
//
// The message is stored in a channel conversation and every agent configured
// on the connector (config.agent_ids, or the agents of config.room_id) gets a
// chat task (priority 5, input.channel = true, input.message_id). The execution
// server treats the reply as an external send (approval + guardrails).
//
// Safety:
//   * Chats are deny-by-default: config.allowed_refs must list the chat/channel
//     id, unless config.allow_all_chats === true.
//   * Teams: the reply is posted to the channel of the connector's configured
//     incoming webhook, not to the asking conversation. Teams inbound therefore
//     requires allowed_refs to contain the conversation id (allow_all_chats is
//     ignored); list only the conversation id of the webhook's channel.
//   * At most config.max_tasks_per_10min (default 20) tasks per conversation per
//     10 minutes; above that the message is stored but no task is queued.
//   * While ai_os_settings.execution_enabled is false, messages are stored but no
//     tasks are queued.
//   * Frozen or archived conversations accept no inbound messages.
//   * Platform retries (e.g. Slack x-slack-retry-num) are processed normally; the
//     unique (conversation_id, metadata.external_id) index makes them idempotent.
//   * Bodies are read with a bounded reader (64 KiB); rejections are logged to
//     ai_os_activity at most once per connector, action and minute.
//
// Deployed with --no-verify-jwt: the platform signature is the authentication.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.48.0";
import {
  LOG_WINDOW_MS, RATE_WINDOW_MS, buildTasks, chatAllowed, conversationClosed, parse, readBounded, secret, shouldLog, verify, withinRateLimit,
} from "./inbound.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_ROLE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const MAX_BODY = 64 * 1024;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

// One activity row per connector + action per minute (unauthenticated callers must not
// be able to flood the activity feed).
async function logThrottled(db: any, connectorId: string, action: string, summary: string, detail: Record<string, unknown> = {}) {
  const since = new Date(Date.now() - LOG_WINDOW_MS).toISOString();
  const { data } = await db.from("ai_os_activity").select("created_at").eq("entity_type", "connector").eq("entity_id", connectorId)
    .eq("action", action).gte("created_at", since).order("created_at", { ascending: false }).limit(1);
  if (!shouldLog(data?.[0]?.created_at, Date.now())) return;
  await db.from("ai_os_activity").insert({
    actor_type: "system", action, entity_type: "connector", entity_id: connectorId,
    summary: `${summary} (further occurrences within a minute are not logged)`, detail,
  });
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const key = new URL(req.url).searchParams.get("connector") ?? "";
  if (!/^[a-z][a-z0-9_]{1,39}$/.test(key)) return json({ error: "Unknown connector" }, 404);
  const length = Number(req.headers.get("content-length") ?? 0);
  if (length > MAX_BODY) return json({ error: "Payload too large" }, 413);
  const body = await readBounded(req.body, MAX_BODY);
  if (body === null) return json({ error: "Payload too large" }, 413);

  const db = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { persistSession: false } });
  const { data: connector } = await db.from("ai_os_connectors").select("*").eq("key", key).maybeSingle();
  if (!connector || !connector.enabled || !["slack", "telegram", "teams", "whatsapp"].includes(connector.kind) || connector.config?.inbound_enabled === false) {
    return json({ error: "Unknown connector" }, 404);
  }
  const inboundSecret = secret(connector.secret_env, (k) => Deno.env.get(k));
  if (!inboundSecret) return json({ error: "Inbound secret not configured" }, 503);
  if (!(await verify(connector.kind, req, body, inboundSecret))) {
    await logThrottled(db, connector.id, "inbound.rejected", `Bad signature on ${connector.kind} inbound`);
    return json({ error: "Invalid signature" }, 401);
  }

  let payload: any;
  try { payload = JSON.parse(body); } catch { return json({ error: "Invalid JSON" }, 400); }
  if (connector.kind === "slack" && payload?.type === "url_verification") return json({ challenge: payload.challenge });

  const msg = parse(connector.kind, payload);
  if (!msg || !msg.text.trim()) return json({ ok: true, ignored: true });
  if (!chatAllowed(connector.kind, connector.config, msg.ref)) {
    await logThrottled(db, connector.id, "inbound.chat_rejected", `Message from a chat not in allowed_refs on ${connector.kind} inbound`, { last_ref: msg.ref.slice(0, 200) });
    return json({ ok: true, ignored: "chat not allowed" });
  }

  let agentIds: string[] = Array.isArray(connector.config?.agent_ids) ? connector.config.agent_ids : [];
  if (!agentIds.length && connector.config?.room_id) {
    const { data } = await db.from("ai_os_room_agents").select("agent_id").eq("room_id", connector.config.room_id);
    agentIds = (data ?? []).map((r: any) => r.agent_id);
  }
  const { data: agents } = await db.from("ai_control_agent_registry").select("id").in("id", agentIds.length ? agentIds : ["00000000-0000-0000-0000-000000000000"]).eq("archived", false);
  agentIds = (agents ?? []).map((a: any) => a.id);

  const convCols = "id, frozen_at, archived";
  let { data: conv } = await db.from("ai_os_conversations").select(convCols).eq("kind", "channel").eq("channel_connector_id", connector.id).eq("external_ref", msg.ref).maybeSingle();
  if (!conv) {
    const created = await db.from("ai_os_conversations").insert({ kind: "channel", title: msg.title.slice(0, 200), channel_connector_id: connector.id, external_ref: msg.ref, created_by: null }).select(convCols).single();
    if (created.error) {
      // Lost a creation race with a concurrent delivery: read the winner.
      ({ data: conv } = await db.from("ai_os_conversations").select(convCols).eq("kind", "channel").eq("channel_connector_id", connector.id).eq("external_ref", msg.ref).maybeSingle());
      if (!conv) return json({ error: "Could not store message" }, 500);
    } else {
      conv = created.data;
      if (agentIds.length) await db.from("ai_os_conversation_agents").upsert(agentIds.map((a) => ({ conversation_id: conv!.id, agent_id: a })), { ignoreDuplicates: true });
    }
  }
  if (conversationClosed(conv)) return json({ ok: true, ignored: "conversation closed" });

  const inserted = await db.from("ai_os_messages").insert({
    conversation_id: conv!.id, sender_type: "external", sender_label: msg.sender.slice(0, 100), body: msg.text.slice(0, 4000),
    metadata: { external_id: msg.externalId, platform: connector.kind },
  }).select("id").single();
  if (inserted.error) {
    if (inserted.error.code === "23505") return json({ ok: true, duplicate: true });
    return json({ error: "Could not store message" }, 500);
  }
  await db.from("ai_os_conversations").update({ last_message_at: new Date().toISOString() }).eq("id", conv!.id);
  if (!agentIds.length) return json({ ok: true });

  const { data: settings } = await db.from("ai_os_settings").select("execution_enabled").eq("id", 1).maybeSingle();
  if (!settings?.execution_enabled) return json({ ok: true, queued: false, reason: "execution disabled" });

  const since = new Date(Date.now() - RATE_WINDOW_MS).toISOString();
  const { count, error: countError } = await db.from("ai_os_tasks").select("id", { count: "exact", head: true })
    .eq("conversation_id", conv!.id).gte("created_at", since);
  if (countError || !withinRateLimit(count ?? 0, agentIds.length, connector.config)) {
    await logThrottled(db, connector.id, "inbound.rate_limited", `Inbound task rate limit reached on ${connector.kind}`, { conversation_id: conv!.id });
    return json({ ok: true, queued: false, reason: "rate limited" });
  }

  const tasks = await db.from("ai_os_tasks").insert(buildTasks({
    agentIds, connectorName: connector.name, connectorId: connector.id, platform: connector.kind,
    conversationId: conv!.id, messageId: inserted.data.id, text: msg.text,
  }));
  if (tasks.error) return json({ ok: true, queued: false, reason: "could not queue" });
  return json({ ok: true, queued: true });
});
