// CRM-native agents run deterministic procedures inside Techwheels — no data
// leaves the CRM and no AI provider is called.
import { AUDIT_MODULES } from "../../../src/lib/aiOs/crmActions.js";
import { clip } from "../adapters/transcript.js";
import { planCrmAudit, runCrmAudit } from "../tools/crm.js";

const META_KEYS = new Set(["window", "domain", "module", "generated_at", "branch_scope_note"]);
const MAX_LIST = 10;
const MAX_TABLE_ROWS = 10;

const title = (k) => String(k).replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
const isScalar = (v) => v === null || ["string", "number", "boolean"].includes(typeof v);

function fmt(v) {
  if (v === null || v === undefined) return "—";
  if (typeof v === "number") return Number.isInteger(v) ? v.toLocaleString("en-IN") : v.toLocaleString("en-IN", { maximumFractionDigits: 2 });
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (typeof v === "string") return clip(v.replace(/\|/g, "/").replace(/\s+/g, " "), 120);
  return clip(JSON.stringify(v).replace(/\|/g, "/"), 120);
}

function list(arr) {
  const shown = arr.slice(0, MAX_LIST).map(fmt).join(", ");
  return arr.length > MAX_LIST ? `${shown} (+${arr.length - MAX_LIST} more)` : shown || "none";
}

function table(rows) {
  const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))].slice(0, 8);
  const lines = [`| ${cols.map(title).join(" | ")} |`, `|${cols.map(() => "---").join("|")}|`];
  for (const r of rows.slice(0, MAX_TABLE_ROWS)) lines.push(`| ${cols.map((c) => fmt(r[c])).join(" | ")} |`);
  if (rows.length > MAX_TABLE_ROWS) lines.push(`_…and ${rows.length - MAX_TABLE_ROWS} more rows._`);
  return lines;
}

function render(value, depth = 0) {
  const pad = "  ".repeat(depth);
  if (isScalar(value)) return [`${pad}${fmt(value)}`];
  if (Array.isArray(value)) {
    if (!value.length) return [`${pad}none`];
    if (value.every(isScalar)) return [`${pad}${list(value)}`];
    if (value.every((r) => r && typeof r === "object" && !Array.isArray(r))) return depth ? [`${pad}${clip(JSON.stringify(value.slice(0, MAX_LIST)), 400)}`] : table(value);
    return [`${pad}${clip(JSON.stringify(value), 400)}`];
  }
  const out = [];
  for (const [k, v] of Object.entries(value)) {
    if (isScalar(v)) out.push(`${pad}- ${title(k)}: ${fmt(v)}`);
    else if (Array.isArray(v) && (v.every(isScalar) || depth >= 1)) out.push(`${pad}- ${title(k)}: ${v.every(isScalar) ? list(v) : clip(JSON.stringify(v.slice(0, MAX_LIST)), 400)}`);
    else if (Array.isArray(v)) out.push(`${pad}- ${title(k)}:`, "", ...table(v), "");
    else if (depth >= 2) out.push(`${pad}- ${title(k)}: ${clip(JSON.stringify(v), 400)}`);
    else out.push(`${pad}- ${title(k)}:`, ...render(v, depth + 1));
  }
  return out;
}

// Markdown report for one audit result. The audit functions return aggregates
// and record ids only, so the report carries no customer contact data.
export function formatAuditReport(module, data, { today } = {}) {
  const w = data?.window || {};
  const scope = Array.isArray(w.branches) && w.branches.length ? `branches ${w.branches.join(", ")}` : "all branches";
  const lines = [`**${AUDIT_MODULES[module] || module} — ${w.from || "?"} to ${w.to || today || "?"} (${scope})**`];
  if (data?.error) return [...lines, "", `Not run: ${data.error}${data.detail ? ` — ${data.detail}` : ""}`].join("\n");
  for (const [k, v] of Object.entries(data || {})) {
    if (META_KEYS.has(k) || v === null || v === undefined) continue;
    lines.push("", `### ${title(k)}`);
    if (v && typeof v === "object" && !Array.isArray(v) && v.skipped) { lines.push(`Skipped: ${fmt(v.skipped)}`); continue; }
    lines.push(...render(v));
  }
  if (data?.branch_scope_note) lines.push("", `_${fmt(data.branch_scope_note)}_`);
  return clip(lines.join("\n"), 20000);
}

function istToday(now = new Date()) {
  return new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}

function auditProcedure(module) {
  return async (agent, task, { store, now }) => {
    const args = planCrmAudit(agent, { module, date_from: task.input?.date_from, date_to: task.input?.date_to });
    const data = await runCrmAudit(store.client, args);
    return formatAuditReport(module, data, { today: istToday(now ? now() : new Date()) });
  };
}

export const NATIVE_PROCEDURES = {
  ...Object.fromEntries(Object.keys(AUDIT_MODULES).map((m) => [`${m}-audit`, auditProcedure(m)])),
  async "knowledge-digest"(agent, _task, { store }) {
    const items = await store.contextKnowledge(agent, 20);
    if (!items.length) return "No knowledge items yet.";
    return ["**Knowledge digest**", ...items.map((k) => `- ${k.pinned ? "📌 " : ""}${k.title} (${k.kind}, ${k.scope}) — updated ${String(k.updated_at).slice(0, 10)}`)].join("\n");
  },
};

export async function runNativeProcedure(agent, task, deps) {
  const key = task.input?.procedure || agent.model || "knowledge-digest";
  const proc = Object.hasOwn(NATIVE_PROCEDURES, key) ? NATIVE_PROCEDURES[key] : null;
  if (!proc) throw new Error(`Unknown CRM-native procedure "${key}". Available: ${Object.keys(NATIVE_PROCEDURES).join(", ")}`);
  return proc(agent, task, deps);
}
