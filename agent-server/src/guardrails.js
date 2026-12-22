// Outbound guardrails: every message that leaves Techwheels (channel replies,
// email, channel send tools, engine/Switch posts) is checked first. Local rules
// block personal contact/identity data and binding price commitments and cap
// the length; an optional remote Trust service can add its own verdict. When
// the Trust service cannot be reached the check fails open, visibly (an
// activity row). Blocked text is never stored — only the reasons.
import { clip } from "./adapters/transcript.js";

export const DEFAULT_GUARDRAILS = { enabled: true, block_contact_details: true, block_price_commitments: true, max_chars: 4000 };

const CONTACT_RULES = [
  ["an Indian mobile number", /(?<![\d+])(?:\+?91[\s-]?|0)?[6-9]\d{4}[\s-]?\d{5}(?!\d)/],
  ["an email address", /[A-Z0-9._%+-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)*\.[A-Z]{2,}/i],
  ["an Aadhaar number", /(?<!\d)[2-9]\d{3}[\s-]?\d{4}[\s-]?\d{4}(?!\d)/],
  ["a PAN number", /\b[A-Z]{5}\d{4}[A-Z]\b/i],
];

const PRICE_RULES = [
  /\bguaranteed?\s+(?:lowest\s+|best\s+|final\s+)?(?:price|discount|rate|offer|deal|cashback)\b/i,
  /\b(?:price|discount|rate|offer|deal)\s+(?:is\s+)?guaranteed\b/i,
  /\bfinal\s+(?:on[-\s]road\s+|ex[-\s]showroom\s+)?price\b/i,
  /\bwe\s+(?:will|'ll|shall|can)\s+(?:definitely\s+|surely\s+)?(?:give|offer|provide|get)\s+you\s+(?:a|an|the)?\s*(?:extra\s+|additional\s+|special\s+|flat\s+)?(?:discount|price|rate|cashback|deal)\b/i,
  /\b(?:lowest|best)\s+price\s+(?:guaranteed|promised?)\b/i,
  /\bprice\s+(?:is\s+)?(?:locked|fixed|confirmed)\b/i,
  /\bwe\s+(?:will|'ll)\s+match\s+any\s+(?:price|offer|quote)\b/i,
  /\b(?:confirmed|committed|assured)\s+(?:discount|price|cashback)\b/i,
];

export function guardrailSettings(settings) {
  const g = settings?.guardrails;
  return { ...DEFAULT_GUARDRAILS, ...(g && typeof g === "object" && !Array.isArray(g) ? g : {}) };
}

// Pure local check. Returns { allowed, reasons }.
export function localCheck(text, guardrails = DEFAULT_GUARDRAILS) {
  const g = { ...DEFAULT_GUARDRAILS, ...guardrails };
  const s = String(text ?? "");
  const reasons = [];
  if (g.enabled === false) return { allowed: true, reasons };
  const max = Number(g.max_chars);
  if (Number.isFinite(max) && max > 0 && s.length > max) reasons.push(`message is longer than ${max} characters`);
  if (g.block_contact_details !== false) {
    for (const [label, re] of CONTACT_RULES) if (re.test(s)) reasons.push(`contains ${label}`);
  }
  if (g.block_price_commitments !== false && PRICE_RULES.some((re) => re.test(s))) {
    reasons.push("makes a binding price or discount commitment");
  }
  return { allowed: reasons.length === 0, reasons };
}

async function remoteCheck(text, channel, { env, fetchImpl }) {
  const base = String(env.AI_OS_TRUST_URL).replace(/\/$/, "");
  const token = env.AI_OS_SECRET_TRUST;
  const res = await (fetchImpl || fetch)(`${base}/guardrails/check`, {
    method: "POST",
    signal: AbortSignal.timeout(5000),
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ text, direction: "outbound", channel }),
  });
  if (!res.ok) throw new Error(`Trust check HTTP ${res.status}`);
  const json = await res.json();
  const verdict = String(json.verdict || json.action || json.outcome || "").toLowerCase();
  const blocked = json.blocked === true || json.allowed === false || ["block", "blocked", "deny", "denied", "redact"].includes(verdict);
  const reasons = [].concat(json.reasons || json.reason || []).map((r) => clip(String(r), 200));
  return { allowed: !blocked, reasons: blocked ? (reasons.length ? reasons.map((r) => `Trust: ${r}`) : ["blocked by the Trust service"]) : [] };
}

// Full check before an external delivery. Logs blocked verdicts (without the
// text) and Trust outages. Returns { allowed, reasons }.
export async function checkOutbound(text, { settings, env = {}, fetchImpl, store, agent, task, channel = "external" } = {}) {
  const g = guardrailSettings(settings);
  const local = localCheck(text, g);
  let verdict = local;
  if (local.allowed && g.enabled !== false && env.AI_OS_TRUST_URL) {
    try {
      verdict = await remoteCheck(String(text ?? ""), channel, { env, fetchImpl });
    } catch (err) {
      await store?.log({ actor_type: "runner", actor_agent: agent?.id || null, action: "guardrail.unavailable", entity_type: "task", entity_id: task?.id || null,
        summary: clip(`Trust guardrail check failed; message allowed by local rules only (${err.message})`, 400), detail: { channel } });
    }
  }
  if (!verdict.allowed) {
    await store?.log({ actor_type: "runner", actor_agent: agent?.id || null, action: "guardrail.blocked", entity_type: "task", entity_id: task?.id || null,
      summary: clip(`Outbound ${channel} message blocked: ${verdict.reasons.join("; ")}`, 400), detail: { channel, reasons: verdict.reasons, length: String(text ?? "").length } });
  }
  return verdict;
}

export function blockedMessage(reasons) {
  return `Blocked by the outbound guardrail: ${reasons.join("; ")}. Nothing was sent. Rewrite the message without this content (do not include personal contact or ID numbers, or binding price/discount promises) or hand it to a human.`;
}
