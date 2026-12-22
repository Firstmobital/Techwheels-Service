// deno test supabase/functions/ai-os-inbound/inbound.test.ts
import {
  b64, buildTasks, chatAllowed, conversationClosed, hex, hmac, INBOUND_PRIORITY, maxTasksPer10Min, parse, readBounded, safeEqual, secret,
  shouldLog, verify, withinRateLimit,
} from "./inbound.ts";

const enc = new TextEncoder();
function assert(cond: unknown, msg: string) { if (!cond) throw new Error(msg); }
const req = (headers: Record<string, string>) => new Request("https://x/ai-os-inbound?connector=k", { method: "POST", headers });

Deno.test("secret only reads AI_OS_SECRET_*_INBOUND", () => {
  const env: Record<string, string> = { AI_OS_SECRET_SLACK_INBOUND: "s", SUPABASE_SERVICE_ROLE_KEY_INBOUND: "no" };
  assert(secret("AI_OS_SECRET_SLACK", (k) => env[k]) === "s", "reads inbound secret");
  assert(secret("SUPABASE_SERVICE_ROLE_KEY", (k) => env[k]) === undefined, "refuses other names");
  assert(secret(null, (k) => env[k]) === undefined, "null name");
});

Deno.test("slack signature: valid, tampered, stale", async () => {
  const body = '{"type":"event_callback"}';
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = "v0=" + hex(await hmac(enc.encode("sk"), `v0:${ts}:${body}`));
  assert(await verify("slack", req({ "x-slack-request-timestamp": ts, "x-slack-signature": sig }), body, "sk"), "valid");
  assert(!(await verify("slack", req({ "x-slack-request-timestamp": ts, "x-slack-signature": sig }), body + " ", "sk")), "tampered body");
  const old = String(Math.floor(Date.now() / 1000) - 600);
  const oldSig = "v0=" + hex(await hmac(enc.encode("sk"), `v0:${old}:${body}`));
  assert(!(await verify("slack", req({ "x-slack-request-timestamp": old, "x-slack-signature": oldSig }), body, "sk")), "replay window");
});

Deno.test("telegram, teams and whatsapp signatures", async () => {
  assert(await verify("telegram", req({ "x-telegram-bot-api-secret-token": "tok" }), "{}", "tok"), "telegram ok");
  assert(!(await verify("telegram", req({}), "{}", "tok")), "telegram missing");
  const teamsKey = btoa("teams-secret");
  const body = '{"type":"message"}';
  const auth = `HMAC ${b64(await hmac(enc.encode("teams-secret"), body))}`;
  assert(await verify("teams", req({ authorization: auth }), body, teamsKey), "teams ok");
  assert(!(await verify("teams", req({ authorization: auth }), body, btoa("other"))), "teams wrong key");
  const wa = `sha256=${hex(await hmac(enc.encode("w"), body))}`;
  assert(await verify("whatsapp", req({ "x-techwheels-signature": wa }), body, "w"), "whatsapp ok");
  assert(!(await verify("discord", req({}), body, "w")), "unknown platform rejected");
  assert(safeEqual("abc", "abc") && !safeEqual("abc", "abd") && !safeEqual("abc", "abcd"), "safeEqual");
});

Deno.test("parse keeps human messages and drops bot echoes", () => {
  const s = parse("slack", { type: "event_callback", event_id: "Ev1", event: { type: "message", channel: "C1", user: "U1", text: "hi" } });
  assert(s === null, "slack without ts ignored");
  const m = parse("slack", { type: "event_callback", event_id: "Ev1", event: { type: "message", channel: "C1", user: "U1", text: "hi", ts: "1.2" } });
  assert(m?.ref === "C1" && m.externalId === "C1:1.2" && m.text === "hi", "slack message");
  assert(parse("slack", { type: "event_callback", event: { type: "message", bot_id: "B", text: "echo" } }) === null, "bot echo ignored");
  assert(parse("slack", { type: "event_callback", event: { type: "message", subtype: "message_changed" } }) === null, "edits ignored");
  const t = parse("telegram", { update_id: 9, message: { text: "status?", chat: { id: 42 }, from: { first_name: "Asha" } } });
  assert(t?.ref === "42" && t.sender === "Asha" && t.externalId === "9", "telegram");
  assert(parse("telegram", { message: { text: "x", chat: { id: 1 }, from: { is_bot: true } } }) === null, "telegram bot");
  assert(parse("teams", { type: "message", id: "m", text: "<at>Bot</at> hello", conversation: { id: "T1" } })?.text === "Bot  hello", "teams strips markup");
  assert(parse("whatsapp", { from: "9198", text: "hi", id: "w1" })?.ref === "9198", "whatsapp");
});

Deno.test("slack message + app_mention for one post dedupe to the same external id", () => {
  const e = { channel: "C9", user: "U1", text: "<@B> stock?", ts: "1700000000.0001" };
  const a = parse("slack", { type: "event_callback", event_id: "Ev1", event: { ...e, type: "message" } });
  const b = parse("slack", { type: "event_callback", event_id: "Ev2", event: { ...e, type: "app_mention" } });
  assert(a && b && a.externalId === b.externalId && a.externalId === "C9:1700000000.0001", "same key");
});

Deno.test("allowed_refs is deny-by-default", () => {
  assert(!chatAllowed("telegram", {}, "42"), "no config rejects");
  assert(!chatAllowed("telegram", { allowed_refs: [] }, "42"), "empty list rejects");
  assert(!chatAllowed("telegram", { allowed_refs: ["7"] }, "42"), "unlisted rejects");
  assert(chatAllowed("telegram", { allowed_refs: ["7", "42"] }, "42"), "listed accepts");
  assert(chatAllowed("slack", { allow_all_chats: true }, "C1"), "explicit allow-all");
  assert(!chatAllowed("slack", { allow_all_chats: "true" }, "C1"), "allow-all must be boolean true");
  assert(!chatAllowed("whatsapp", { allowed_refs: "9198" }, "9198"), "non-array ignored");
  assert(!chatAllowed("teams", { allow_all_chats: true }, "T1"), "teams ignores allow-all");
  assert(chatAllowed("teams", { allowed_refs: ["T1"] }, "T1"), "teams listed conversation");
  assert(!chatAllowed("teams", { allowed_refs: ["T1"] }, "T2"), "teams other conversation");
});

Deno.test("per-conversation rate limit", () => {
  assert(maxTasksPer10Min({}) === 20, "default 20");
  assert(maxTasksPer10Min({ max_tasks_per_10min: 5 }) === 5, "configured");
  assert(maxTasksPer10Min({ max_tasks_per_10min: 0 }) === 20 && maxTasksPer10Min({ max_tasks_per_10min: "x" }) === 20, "invalid -> default");
  assert(withinRateLimit(0, 3, {}), "empty window");
  assert(withinRateLimit(17, 3, {}), "exactly at limit");
  assert(!withinRateLimit(18, 3, {}), "over limit");
  assert(!withinRateLimit(5, 1, { max_tasks_per_10min: 5 }), "configured limit");
});

Deno.test("frozen or archived conversations are closed", () => {
  assert(!conversationClosed({ frozen_at: null, archived: false }), "open");
  assert(conversationClosed({ frozen_at: "2026-12-15T00:00:00Z", archived: false }), "frozen");
  assert(conversationClosed({ frozen_at: null, archived: true }), "archived");
});

Deno.test("inbound tasks are root channel chat tasks at default priority", () => {
  const t = buildTasks({ agentIds: ["a1", "a2"], connectorName: "Slack ops", connectorId: "c", platform: "slack", conversationId: "v", messageId: "m", text: "hi" });
  assert(t.length === 2 && INBOUND_PRIORITY === 5, "one per agent");
  assert(t.every((x) => x.priority === 5 && x.kind === "chat" && x.input.channel === true && x.input.message_id === "m" && x.conversation_id === "v"), "shape");
});

Deno.test("bounded body reader stops at the limit", async () => {
  let pulled = 0;
  let cancelled = false;
  const endless = new ReadableStream<Uint8Array>({
    pull(c) { pulled++; c.enqueue(new Uint8Array(1024)); },
    cancel() { cancelled = true; },
  });
  assert((await readBounded(endless, 4096)) === null, "over limit -> null");
  assert(pulled <= 6 && cancelled, "stopped early and cancelled");
  const ok = new Response("héllo").body;
  assert((await readBounded(ok, 4096)) === "héllo", "small body read");
  assert((await readBounded(new Response("x".repeat(10)).body, 10)) === "x".repeat(10), "exactly at limit");
  assert((await readBounded(null, 10)) === "", "no body");
});

Deno.test("rejection logging is aggregated per minute", () => {
  const now = Date.parse("2026-12-15T10:00:00Z");
  assert(shouldLog(null, now), "first rejection logged");
  assert(!shouldLog("2026-12-15T09:59:30Z", now), "within a minute suppressed");
  assert(shouldLog("2026-12-15T09:58:59Z", now), "after a minute logged");
});
