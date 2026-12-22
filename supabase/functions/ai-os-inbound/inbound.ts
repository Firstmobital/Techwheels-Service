// Pure helpers for ai-os-inbound: secret lookup, signature checks, payload parsing.
// Kept free of I/O so they can be unit-tested (inbound.test.ts).

const enc = new TextEncoder();

export type Inbound = { ref: string; title: string; sender: string; text: string; externalId: string };


export function secret(name: string | null, getEnv: (k: string) => string | undefined): string | undefined {
  if (!name || !/^AI_OS_SECRET_[A-Z0-9_]{1,60}$/.test(name)) return undefined;
  return getEnv(`${name}_INBOUND`) ?? undefined;
}

export async function hmac(key: Uint8Array<ArrayBuffer>, data: string): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(data)));
}
export const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
export const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));

export function safeEqual(a: string, b: string): boolean {
  const x = enc.encode(a), y = enc.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

export async function verify(kind: string, req: Request, body: string, key: string): Promise<boolean> {
  switch (kind) {
    case "slack": {
      const ts = req.headers.get("x-slack-request-timestamp") ?? "";
      if (!/^\d+$/.test(ts) || Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
      const sig = "v0=" + hex(await hmac(enc.encode(key), `v0:${ts}:${body}`));
      return safeEqual(sig, req.headers.get("x-slack-signature") ?? "");
    }
    case "telegram":
      return safeEqual(key, req.headers.get("x-telegram-bot-api-secret-token") ?? "");
    case "teams": {
      const raw = Uint8Array.from(atob(key), (c) => c.charCodeAt(0));
      return safeEqual(`HMAC ${b64(await hmac(raw, body))}`, req.headers.get("authorization") ?? "");
    }
    case "whatsapp":
      return safeEqual(`sha256=${hex(await hmac(enc.encode(key), body))}`, req.headers.get("x-techwheels-signature") ?? "");
    default:
      return false;
  }
}

// Returns null for events that are not a human message (bot echoes, edits, joins…).
export function parse(kind: string, p: any): Inbound | null {
  if (kind === "slack") {
    const e = p?.event;
    if (p?.type !== "event_callback" || !e || !["message", "app_mention"].includes(e.type) || e.bot_id || e.subtype) return null;
    if (!e.channel || !e.ts) return null;
    // One user message can arrive as both a 'message' and an 'app_mention' event with
    // different event_ids but the same channel + ts: dedupe on channel:ts.
    return { ref: String(e.channel), title: `Slack ${e.channel}`, sender: `Slack user ${e.user ?? ""}`.trim(), text: String(e.text ?? ""), externalId: `${e.channel}:${e.ts}` };
  }
  if (kind === "telegram") {
    const m = p?.message;
    if (!m?.text || m.from?.is_bot) return null;
    const name = [m.from?.first_name, m.from?.last_name].filter(Boolean).join(" ") || m.from?.username || "Telegram user";
    return { ref: String(m.chat.id), title: m.chat.title || `Telegram ${name}`, sender: name, text: String(m.text), externalId: String(p.update_id) };
  }
  if (kind === "teams") {
    if (p?.type !== "message" || !p.text) return null;
    return { ref: String(p.conversation?.id ?? "teams"), title: p.conversation?.name || "Teams chat", sender: p.from?.name || "Teams user", text: String(p.text).replace(/<[^>]+>/g, " ").trim(), externalId: String(p.id) };
  }
  if (kind === "whatsapp") {
    if (!p?.from || !p?.text || !p?.id) return null;
    return { ref: String(p.from), title: `WhatsApp ${p.profile_name || p.from}`, sender: p.profile_name || p.from, text: String(p.text), externalId: String(p.id) };
  }
  return null;
}

// ── Inbound policy (pure) ────────────────────────────────────────────────────

export const RATE_WINDOW_MS = 10 * 60 * 1000;
export const LOG_WINDOW_MS = 60 * 1000;
export const DEFAULT_MAX_TASKS_PER_10MIN = 20;
export const INBOUND_PRIORITY = 5;

function refList(config: any): string[] {
  const refs = config?.allowed_refs;
  return Array.isArray(refs) ? refs.filter((r: unknown) => typeof r === "string" && r.length > 0) : [];
}

// Deny by default: a chat is accepted only when it is listed in config.allowed_refs,
// or when config.allow_all_chats === true is set explicitly. Teams replies always go to
// the single channel of the configured incoming webhook, so Teams inbound requires the
// conversation id to be listed (allow_all_chats is ignored for Teams).
export function chatAllowed(kind: string, config: any, ref: string): boolean {
  if (refList(config).includes(ref)) return true;
  if (kind === "teams") return false;
  return config?.allow_all_chats === true;
}

export function maxTasksPer10Min(config: any): number {
  const n = Number(config?.max_tasks_per_10min);
  return Number.isInteger(n) && n >= 1 && n <= 1000 ? n : DEFAULT_MAX_TASKS_PER_10MIN;
}

// recent = tasks already created for this conversation in the last 10 minutes.
export function withinRateLimit(recent: number, adding: number, config: any): boolean {
  return recent + adding <= maxTasksPer10Min(config);
}

export function conversationClosed(conv: { frozen_at?: string | null; archived?: boolean | null } | null | undefined): boolean {
  return !!conv && (conv.frozen_at != null || conv.archived === true);
}

// Root inbound chat tasks: input.channel = true and input.message_id tell the runner
// that the reply is an external send on the conversation's channel.
export function buildTasks(opts: { agentIds: string[]; connectorName: string; connectorId: string; platform: string; conversationId: string; messageId: string; text: string }) {
  return opts.agentIds.map((a) => ({
    title: `Reply on ${opts.connectorName}`.slice(0, 200), instruction: opts.text.slice(0, 4000), kind: "chat", agent_id: a,
    conversation_id: opts.conversationId, priority: INBOUND_PRIORITY,
    input: { message_id: opts.messageId, channel: true, platform: opts.platform, connector_id: opts.connectorId },
  }));
}

// Reads at most max bytes; returns null (and cancels the stream) as soon as the limit is
// passed, so an unbounded chunked body is never fully buffered.
export async function readBounded(stream: ReadableStream<Uint8Array> | null, max: number): Promise<string | null> {
  if (!stream) return "";
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    try { reader.releaseLock(); } catch { /* already released */ }
  }
  const all = new Uint8Array(size);
  let off = 0;
  for (const c of chunks) { all.set(c, off); off += c.byteLength; }
  return new TextDecoder().decode(all);
}

// Aggregated logging: at most one activity row per connector and action per window.
export function shouldLog(lastLoggedAt: string | null | undefined, now: number, windowMs = LOG_WINDOW_MS): boolean {
  if (!lastLoggedAt) return true;
  const t = Date.parse(lastLoggedAt);
  return !Number.isFinite(t) || now - t >= windowMs;
}
