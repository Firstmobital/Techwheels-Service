// Agent import: turns an exported agent bundle (format "techwheels.agent-export/v1",
// produced by the export prompt run inside the source agent and/or the read-only
// GrokBot bridge script in tools/grokbot-export) into a native AI OS agent plan.
//
// Every item of the source agent gets one status:
//   exact          recreated as is
//   approximated   recreated with a different mechanism (e.g. a skill becomes a searchable SOP)
//   needs_setup    needs a sign-in, a connector or an admin decision before it works
//   not_supported  cannot be recreated; listed so nothing is lost silently
//
// Pure functions only: shared by the wizard UI and its tests. The database
// write is one RPC (ai_os_import_agent) that takes the plan's `payload`.
import { isValidCron } from "./cron.js";
import { DEPARTMENTS, CRM_MODULES } from "./constants.js";

export const EXPORT_FORMAT = "techwheels.agent-export/v1";
export const ITEM_STATUSES = {
  exact: "Exact",
  approximated: "Approximated",
  needs_setup: "Needs sign-in / setup",
  not_supported: "Not supported",
};
export const BEGIN_MARKER = "===TECHWHEELS-AGENT-EXPORT-BEGIN===";
export const END_MARKER = "===TECHWHEELS-AGENT-EXPORT-END===";

const LIMITS = { instructions: 8000, knowledge: 50000, title: 200, message: 20000, schedule: 8000, scheduleName: 120, name: 100 };
const TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|ya?ml|xml|html?|log|ini|toml|sql|js|ts|py|sh)$/i;
export const MAX_FILE_BYTES = 20 * 1024 * 1024;

const str = (v) => (v == null ? "" : typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : "");
const arr = (v) => (Array.isArray(v) ? v : v == null || v === "" ? [] : [v]);
export const clip = (s, n) => (s.length <= n ? s : `${s.slice(0, n - 1)}…`);
const titleOf = (x, fallback) => clip(str(x?.title || x?.name || fallback).trim() || fallback, LIMITS.title);
// Steps may be strings or {step|text|description}.
function stepsText(steps) {
  return arr(steps).map((s, i) => `${i + 1}. ${typeof s === "string" ? s : str(s?.step || s?.text || s?.description || s?.name) || JSON.stringify(s)}`).join("\n");
}
function bodyOf(x) {
  if (typeof x === "string") return x;
  const parts = [];
  for (const k of ["description", "purpose", "content", "text", "details", "rule", "when"]) if (str(x?.[k]).trim()) parts.push(str(x[k]).trim());
  if (arr(x?.steps).length) parts.push(`Steps:\n${stepsText(x.steps)}`);
  for (const k of ["inputs", "outputs", "trigger", "examples", "notes"]) {
    const v = x?.[k];
    if (v != null && v !== "") parts.push(`${k[0].toUpperCase()}${k.slice(1)}: ${typeof v === "string" ? v : JSON.stringify(v)}`);
  }
  return parts.join("\n\n");
}

// ── Parsing ──────────────────────────────────────────────────────────────────

/** Pulls the JSON bundle out of pasted text: between the markers, a ```json fence, or the whole text. */
export function extractBundleJson(text) {
  const t = str(text);
  const b = t.lastIndexOf(BEGIN_MARKER);
  if (b >= 0) {
    const e = t.indexOf(END_MARKER, b);
    return stripFence(t.slice(b + BEGIN_MARKER.length, e >= 0 ? e : undefined));
  }
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence && fence[1].trim().startsWith("{")) return fence[1].trim();
  return t.trim();
}
const stripFence = (s) => s.trim().replace(/^```(?:json)?\s*/, "").replace(/```\s*$/, "").trim();

/** Parses one or more pasted exports and merges them. Returns { bundle, errors }. */
export function parseExports(texts) {
  const errors = [];
  const bundles = [];
  for (const [i, text] of arr(texts).entries()) {
    if (!str(text).trim()) continue;
    try {
      const b = JSON.parse(extractBundleJson(text));
      if (!b || typeof b !== "object" || Array.isArray(b)) throw new Error("not a JSON object");
      bundles.push(b);
    } catch (err) {
      errors.push(`Export ${i + 1}: could not read JSON (${err.message}). Paste the whole reply, including the BEGIN/END markers.`);
    }
  }
  if (!bundles.length) return { bundle: null, errors: errors.length ? errors : ["Paste or upload at least one export."] };
  const bundle = mergeBundles(bundles);
  return { bundle, errors: [...errors, ...validateBundle(bundle)] };
}

/** Operations a read-only pilot keeps: CRM reads and the agent's own AI OS memory. */
export const READ_ONLY_OPERATIONS = ["read", "memory_write"];
const CRM_MODULE_LABELS = CRM_MODULES;

const LIST_KEYS = ["skills", "tools", "mcp_servers", "connected_apps", "workflows", "routines", "memory", "knowledge",
  "business_rules", "procedures", "conversations", "files", "delegation", "gaps", "credentials_needed"];

/** Merges bundles (e.g. the prompt export + the bridge export). Later scalars win only when the earlier is empty. */
export function mergeBundles(bundles) {
  const out = { format: EXPORT_FORMAT, source: {}, agent: {} };
  for (const k of LIST_KEYS) out[k] = [];
  const seen = Object.fromEntries(LIST_KEYS.map((k) => [k, new Set()]));
  for (const b of bundles) {
    for (const [k, v] of Object.entries(b.source || {})) {
      if (k === "via") out.source.via = [...new Set([...arr(out.source.via), ...arr(v)])];
      else if (out.source[k] == null || out.source[k] === "") out.source[k] = v;
    }
    for (const [k, v] of Object.entries(b.agent || {})) if (!str(out.agent[k]).trim() && v != null) out.agent[k] = v;
    for (const k of LIST_KEYS) {
      for (const item of arr(b[k])) {
        const key = typeof item === "string" ? item : JSON.stringify(item);
        if (seen[k].has(key)) continue;
        seen[k].add(key);
        out[k].push(item);
      }
    }
  }
  return out;
}

export function validateBundle(b) {
  const errors = [];
  if (b.format && b.format !== EXPORT_FORMAT) errors.push(`Unknown export format "${b.format}" (expected ${EXPORT_FORMAT}).`);
  if (!str(b.agent?.name).trim()) errors.push("The export has no agent name.");
  if (!str(b.agent?.instructions).trim() && !str(b.agent?.description).trim()) errors.push("The export has no instructions or description.");
  for (const r of arr(b.routines)) if (typeof r !== "object" || !str(r?.prompt || r?.instruction).trim()) { errors.push(`Routine "${str(r?.name) || "?"}" has no prompt.`); break; }
  return errors;
}

// ── Capability mapping ───────────────────────────────────────────────────────

// keyword → how AI OS provides it. connectorKind: an enabled connector of this kind makes it exact.
const CAPABILITIES = [
  { id: "crm", match: /\b(crm|techwheels|dealership|stock|lead|booking)\b/i, label: "Techwheels CRM tools", status: "exact", note: "CRM read tools; choose the modules it may read. CRM changes always go through approval." },
  { id: "email", match: /\b(e-?mail|gmail|outlook|inbox|smtp)\b/i, label: "Email", connectorKind: "gmail", operation: "external_send" },
  { id: "github", match: /\b(github|git|pull request|repo)\b/i, label: "GitHub", connectorKind: "github", operation: "github_write" },
  { id: "slack", match: /\bslack\b/i, label: "Slack", connectorKind: "slack" },
  { id: "teams", match: /\b(microsoft teams|ms teams)\b/i, label: "Microsoft Teams", connectorKind: "teams" },
  { id: "telegram", match: /\btelegram\b/i, label: "Telegram", connectorKind: "telegram" },
  { id: "whatsapp", match: /\bwhats ?app\b/i, label: "WhatsApp", connectorKind: "whatsapp" },
  { id: "x", match: /\b(x\.com|twitter|tweet|grok search|x search)\b/i, label: "X / Grok search", status: "not_supported", note: "X search is a Grok-only tool. Use the web browser or an MCP connector instead." },
  { id: "image", match: /\b(image gen|generate images?|imagine|aurora|video gen)/i, label: "Image / video generation", status: "not_supported", note: "No image generation tool in AI OS yet." },
  { id: "mcp", match: /\b(mcp|calendar|drive|sheets|docs|notion|jira|linear|hubspot|salesforce|zapier|api)\b/i, label: "External app (MCP)", connectorKind: "mcp" },
  { id: "browser", match: /\b(brows|web|internet|search|scrap|chrome|website|url|playwright|puppeteer)/i, label: "Web browser", browser: true },
  { id: "workspace", match: /\b(code|python|terminal|shell|bash|file|computer|spreadsheet|excel|csv|pdf|document|sandbox)/i, label: "Own workspace (files, code)", status: "approximated", note: "Runs in the agent's private workspace on the AI OS agent host through its CLI." },
  { id: "memory", match: /\b(memory|remember|notes?)\b/i, label: "Memory", status: "exact", note: "search_knowledge + remember on its own memory.", operation: "memory_write" },
  { id: "delegate", match: /\b(delegat|hand ?off|other (bots?|agents?))/i, label: "Delegation", status: "exact", note: "delegate_task to the agents you allow." , operation: "delegate" },
  { id: "schedule", match: /\b(schedul|routine|cron|recurring|daily|weekly)/i, label: "Schedules", status: "exact", note: "AI OS Schedules." },
];

/** ctx: { connectors:[{kind,enabled,name}], browser:"fetch"|"live" } */
export function mapCapability(text, ctx = {}) {
  const t = str(text);
  const cap = CAPABILITIES.find((c) => c.match.test(t));
  if (!cap) return { id: null, label: "Unknown", status: "not_supported", note: "No matching AI OS capability. Recreate it as an MCP connector or a webhook tool if needed." };
  if (cap.browser) {
    return ctx.browser === "live"
      ? { id: cap.id, label: cap.label, status: "exact", note: "Persistent browser profile on the agent host, viewable and controllable from the CRM.", operation: "browse" }
      : { id: cap.id, label: cap.label, status: "approximated", note: "Reads public pages with fetch_url (no logged-in browsing yet).", operation: "browse" };
  }
  if (cap.connectorKind) {
    // MCP connectors are per app: match by name. Other kinds: any enabled connector of the kind.
    const c = arr(ctx.connectors).find((x) => x.kind === cap.connectorKind && x.enabled !== false
      && (cap.connectorKind !== "mcp" || [x.name, x.key].some((n) => str(n).trim().length > 2 && t.toLowerCase().includes(str(n).trim().toLowerCase()))));
    return c
      ? { id: cap.id, label: cap.label, status: "exact", note: `Uses connector "${c.name || c.kind}".`, operation: cap.operation, connectorKind: cap.connectorKind }
      : { id: cap.id, label: cap.label, status: "needs_setup", note: `Add and sign in the ${cap.label} connector (AI OS → Connectors).`, operation: cap.operation, connectorKind: cap.connectorKind };
  }
  return { id: cap.id, label: cap.label, status: cap.status, note: cap.note, operation: cap.operation };
}

/** Accepts "cron 0 9 * * 1-5", "0 9 * * 1-5", {type:"cron",schedule}, or "@daily". Returns a 5-field cron or null. */
export function routineCron(trigger) {
  let t = trigger;
  if (t && typeof t === "object") t = t.type === "cron" ? t.schedule || t.cron || t.expr : t.cron || t.schedule || "";
  t = str(t).trim();
  // Group triggers from the bridge: "cron 0 9 * * 1-5 + webhook". Take the first cron part.
  const part = t.split(/\s\+\s/).map((x) => x.trim()).find((x) => /^cron\s/i.test(x) || isValidCron(x)) || t;
  const expr = part.replace(/^cron\s+/i, "").trim();
  return expr && isValidCron(expr) ? expr : null;
}

const MODULE_WORDS = {
  job_cards: /job ?cards?|reception|workshop/i, service_bookings: /service booking|appointment/i,
  bodyshop: /body ?shop|accident|dent(ing|or)|paint(ing|er)/i, parts: /\bparts?\b|spares?/i,
  complaints: /complaint|escalat/i, insurance_renewal: /insurance renewal|policy renewal/i,
  telecalling: /telecall|service reminder/i, feedback: /feedback|\bpsf\b|rating/i,
  accounts: /account|invoice|credit|receipt/i, drivers: /driver|pick-?up|drop/i, staff_tasks: /staff tasks?/i,
};
/** Suggests CRM modules from the agent's text. An approver confirms them in the wizard. */
export function suggestModules(text) {
  return Object.keys(CRM_MODULES).filter((m) => MODULE_WORDS[m]?.test(text));
}

function guessDepartment(text) {
  const t = str(text);
  const rules = [["Service", /service|workshop|job ?card|repair|body ?shop|pdi/i], ["Sales", /sales|lead|follow-?up|customer|booking/i], ["Accounts", /account|finance|payment|invoice|cashbook/i],
    ["Stock", /stock|inventory|yard|vehicle allocation/i], ["HR", /\bhr\b|hiring|payroll|employee/i],
    ["Marketing", /marketing|campaign|social|ads?\b/i], ["Insurance", /insurance|policy renewal/i], ["IT", /\bit\b|software|code|devops|server/i]];
  return rules.find(([, re]) => re.test(t))?.[0] || "Management";
}

// ── Planning ─────────────────────────────────────────────────────────────────

/**
 * Builds the import plan.
 * ctx: { agents:[{id,name,archived}], connectors, browser, provider, providerAccountId, model, department, modules, timezone }
 * Returns { payload, items, counts, warnings } — payload goes to ai_os_import_agent unchanged.
 */
export function planImport(bundle, ctx = {}) {
  const items = [];
  const warnings = [];
  const add = (area, name, status, note = "") => items.push({ area, name: clip(str(name) || area, 160), status, note });
  const knowledge = [];
  const kn = (kind, title, content, tags = []) => {
    const body = str(content).trim();
    if (!body) return false;
    if (body.length > LIMITS.knowledge) {
      // Split long content rather than dropping it.
      for (let i = 0, n = 1; i < body.length; i += LIMITS.knowledge - 100, n++) {
        knowledge.push({ kind, title: clip(`${title} (part ${n})`, LIMITS.title), content: body.slice(i, i + LIMITS.knowledge - 100), tags });
      }
    } else knowledge.push({ kind, title: clip(title, LIMITS.title), content: body, tags });
    return true;
  };

  const a = bundle.agent || {};
  const src = bundle.source || {};
  const sourceTag = `imported:${str(src.system || "grokbot").toLowerCase()}`;
  const allText = JSON.stringify(bundle).slice(0, 200000);
  const name = clip(str(a.name).trim() || "Imported agent", LIMITS.name);

  // Identity and instructions.
  const fullInstructions = [
    str(a.instructions).trim(),
    str(a.personality).trim() && `Tone and personality: ${str(a.personality).trim()}`,
  ].filter(Boolean).join("\n\n");
  const header = `You are ${name}${str(a.role).trim() ? `, ${str(a.role).trim()}` : ""}, an AI employee of Techwheels. You were migrated from ${str(src.system || "GrokBot")}.${str(a.description).trim() ? `\n${str(a.description).trim()}` : ""}`;
  const footer = "Your business rules, procedures, skills, workflows, files and imported memory are in your knowledge base: use search_knowledge before acting and follow them. "
    + (ctx.readOnly
      ? "READ-ONLY PILOT: you can only read CRM data and your own memory. You cannot change CRM records, message or call customers, or take any other external action. Where your instructions say to do one of those, write out what you would do (who, what, why) as a recommendation for a human instead."
      : "Anything that changes CRM data or contacts people outside Techwheels needs human approval.");
  const room = LIMITS.instructions - header.length - footer.length - 8;
  let instructions;
  if (fullInstructions.length <= room) {
    instructions = `${header}\n\n${fullInstructions}\n\n${footer}`.trim();
    add("Identity", "Instructions", "exact", `${fullInstructions.length} characters`);
  } else {
    instructions = `${header}\n\n${clip(fullInstructions, room - 80)}\n\n(Full original instructions: SOP "Original instructions".)\n\n${footer}`;
    kn("sop", "Original instructions", fullInstructions, [sourceTag, "instructions"]);
    add("Identity", "Instructions", "approximated", `Longer than ${LIMITS.instructions} characters: the start is the agent's instructions, the full text is a pinned SOP.`);
  }
  add("Identity", "Name and description", "exact", name);
  if (str(a.model).trim()) add("Identity", `Model: ${a.model}`, "approximated", `Runs on ${ctx.provider || "the chosen provider"}${ctx.model ? ` (${ctx.model})` : ""} with your signed-in account.`);

  // Capabilities from tools, MCP servers and connected apps.
  const operations = new Set(["read", "memory_write"]);
  const tools = new Set();
  const capSeen = new Map();
  const capItem = (area, label, text, extra = "") => {
    const m = mapCapability(text, ctx);
    if (m.operation) operations.add(m.operation);
    if (m.id === "crm") tools.add("crm");
    if (m.connectorKind && m.status === "exact") tools.add(m.connectorKind === "gmail" ? "gmail" : m.connectorKind);
    if (m.id === "browser") tools.add("browser");
    add(area, label, m.status, [m.label !== "Unknown" ? `→ ${m.label}.` : "", m.note, extra].filter(Boolean).join(" "));
    capSeen.set(m.id, m);
    return m;
  };
  for (const t of arr(bundle.tools)) capItem("Tools", typeof t === "string" ? t : t.name, `${typeof t === "string" ? t : `${str(t.name)} ${str(t.kind)} ${str(t.purpose)}`}`);
  for (const s of arr(bundle.mcp_servers)) {
    const label = typeof s === "string" ? s : s.name || s.url;
    const m = capItem("MCP servers", label, `mcp ${typeof s === "string" ? s : `${str(s.name)} ${str(s.purpose)}`}`);
    if (m.status === "needs_setup" && typeof s === "object" && s.url) items[items.length - 1].note += ` Server URL: ${clip(str(s.url), 200)}.`;
  }
  const credentialsNeeded = [];
  for (const app of arr(bundle.connected_apps)) {
    const label = typeof app === "string" ? app : app.app || app.name;
    const perms = typeof app === "object" ? arr(app.permissions).map(str).filter(Boolean) : [];
    const m = capItem("Connected apps", label, typeof app === "string" ? app : `${str(app.app || app.name)} ${str(app.purpose)}`, perms.length ? `Permissions in source: ${perms.join(", ")}.` : "");
    if (m.status === "needs_setup") credentialsNeeded.push({ app: str(label), connector_kind: m.connectorKind || null, permissions: perms });
  }
  for (const c of arr(bundle.credentials_needed)) credentialsNeeded.push(typeof c === "string" ? { app: c } : c);
  if (credentialsNeeded.length) warnings.push(`${credentialsNeeded.length} app sign-in(s) to redo: credentials are never exported; sign in again under AI OS → Connectors.`);

  // Skills, workflows, procedures, business rules → SOPs; memory and knowledge → knowledge.
  for (const s of arr(bundle.skills)) {
    if (kn("sop", `Skill: ${titleOf(s, "Skill")}`, bodyOf(s), [sourceTag, "skill"])) add("Skills", titleOf(s, "Skill"), "approximated", "Stored as an SOP the agent searches and follows.");
  }
  for (const w of arr(bundle.workflows)) {
    if (kn("sop", `Workflow: ${titleOf(w, "Workflow")}`, bodyOf(w), [sourceTag, "workflow"])) {
      add("Workflows", titleOf(w, "Workflow"), "approximated", "Stored as a step-by-step SOP. Build an AI OS workflow from it if several agents take part.");
    }
  }
  for (const p of arr(bundle.procedures)) if (kn("sop", titleOf(p, "Procedure"), bodyOf(p), [sourceTag, "procedure"])) add("Procedures", titleOf(p, "Procedure"), "exact", "SOP");
  const rules = arr(bundle.business_rules).map((r) => (typeof r === "string" ? r : [str(r.title), bodyOf(r)].filter(Boolean).join(": "))).filter((r) => r.trim());
  if (rules.length && kn("sop", "Business rules", rules.map((r) => `- ${r}`).join("\n"), [sourceTag, "rules"])) add("Business rules", `${rules.length} rule(s)`, "exact", "One pinned SOP");
  for (const m of arr(bundle.memory)) if (kn("memory", titleOf(m, "Memory"), bodyOf(m), [sourceTag])) add("Memory", titleOf(m, "Memory"), "exact", "Agent memory");
  for (const k of arr(bundle.knowledge)) if (kn("knowledge", titleOf(k, "Knowledge"), bodyOf(k), [sourceTag, ...arr(k?.tags).map(str).slice(0, 5)])) add("Knowledge", titleOf(k, "Knowledge"), "exact", "Agent knowledge");

  // Schedules: always created disabled; an admin turns them on after the pilot.
  const schedules = [];
  for (const r of arr(bundle.routines)) {
    if (typeof r !== "object") continue;
    const rname = clip(str(r.name).trim() || "Imported routine", LIMITS.scheduleName);
    const prompt = str(r.prompt || r.instruction).trim();
    const cron = routineCron(r.trigger ?? r.schedule ?? r.cron);
    if (!prompt) { add("Schedules", rname, "not_supported", "No prompt in the export."); continue; }
    if (!cron) {
      add("Schedules", rname, "needs_setup", `Trigger "${clip(str(typeof r.trigger === "object" ? JSON.stringify(r.trigger) : r.trigger), 80)}" is not a schedule: recreate it as an event trigger or webhook. Kept as an SOP.`);
      kn("sop", `Routine: ${rname}`, `Trigger: ${str(typeof r.trigger === "object" ? JSON.stringify(r.trigger) : r.trigger)}\n\n${prompt}`, [sourceTag, "routine"]);
      continue;
    }
    schedules.push({ name: rname, cron, timezone: str(r.timezone) || ctx.timezone || "Asia/Kolkata", instruction: clip(prompt, LIMITS.schedule), enabled: false, source_enabled: r.enabled !== false });
    add("Schedules", rname, "exact", `${cron} — created OFF; turn on after the pilot${r.enabled === false ? " (it was off in the source)" : ""}.`);
  }

  // Conversations: an archived, read-only conversation each, plus a searchable transcript.
  const conversations = [];
  for (const [i, c] of arr(bundle.conversations).entries()) {
    const msgs = arr(c?.messages).map((m) => ({ role: ["user", "assistant", "card", "system"].includes(m?.role) ? m.role : "user", text: clip(str(m?.text || m?.content).trim(), LIMITS.message), at: str(m?.at) || null }))
      .filter((m) => m.text);
    if (!msgs.length) continue;
    const title = clip(str(c?.title).trim() || `${str(src.bot_name || name)} history ${i + 1}`, LIMITS.title);
    conversations.push({ title, messages: msgs });
    kn("memory", `Conversation history: ${title}`, msgs.map((m) => `[${m.at ? `${m.at.slice(0, 16)} ` : ""}${m.role === "user" ? "User" : m.role === "assistant" ? name : m.role}] ${m.text}`).join("\n\n"), [sourceTag, "history"]);
    add("Conversation history", `${title} (${msgs.length} messages)`, "exact", "Read-only conversation + searchable transcript in memory");
  }

  // Files: text becomes knowledge; everything else is uploaded to the agent's private file store.
  const files = [];
  for (const f of arr(bundle.files)) {
    if (!f || typeof f !== "object") continue;
    const fname = clip(str(f.name || f.path?.split(/[\\/]/).pop()).trim() || "file", 150);
    if (str(f.text).trim()) {
      kn("knowledge", `File: ${fname}`, f.text, [sourceTag, "file"]);
      add("Files", fname, "exact", "Text stored in knowledge");
    } else if (f.content_base64 || f.upload) {
      files.push({ name: fname, mime: str(f.mime) || null, bytes: Number(f.bytes || f.size) || null });
      add("Files", fname, "exact", "Uploaded to the agent's private file store");
    } else {
      add("Files", fname, "needs_setup", "Listed in the export without content: upload it in the wizard.");
      files.push({ name: fname, mime: str(f.mime) || null, bytes: Number(f.bytes || f.size) || null, missing: true });
    }
  }

  // Delegation: resolve names to existing agents.
  const delegateIds = [];
  for (const d of arr(bundle.delegation)) {
    const to = str(typeof d === "string" ? d : d.to || d.agent || d.name).trim();
    if (!to) continue;
    const target = arr(ctx.agents).find((x) => !x.archived && x.name.toLowerCase() === to.toLowerCase());
    if (target) { delegateIds.push(target.id); operations.add("delegate"); add("Delegation", to, "exact", `→ ${target.name}`); }
    else add("Delegation", to, "needs_setup", "No AI OS agent with this name yet: migrate it first, then allow delegation in Collaboration.");
  }

  for (const g of arr(bundle.gaps)) add("Reported gaps", typeof g === "string" ? g : bodyOf(g), "not_supported", "Reported by the source agent");

  const modules = ctx.modules ?? suggestModules(`${fullInstructions} ${rules.join(" ")}`);
  if (modules.length) tools.add("crm");
  if (!capSeen.has("crm") && modules.length) add("Tools", "CRM access", "exact", `Read: ${modules.join(", ")}`);

  // Read-only pilot: CRM reads and its own memory only. Every tool that can
  // change data or reach outside Techwheels is left off until the pilot passes.
  if (ctx.readOnly) {
    const off = [...tools].filter((t) => t !== "crm");
    const offOps = [...operations].filter((o) => !READ_ONLY_OPERATIONS.includes(o));
    for (const t of off) tools.delete(t);
    for (const o of offOps) operations.delete(o);
    delegateIds.length = 0;
    add("Pilot", "Read-only access", "exact",
      `Reads ${modules.length ? modules.map((m) => CRM_MODULE_LABELS[m] || m).join(", ") : "no CRM modules"} and its own memory. Off for the pilot: ${[...off, ...offOps].join(", ") || "nothing else was requested"}${arr(bundle.delegation).length ? ", delegation" : ""}.`);
  }

  const department = DEPARTMENTS.includes(ctx.department) ? ctx.department : DEPARTMENTS.includes(a.department) ? a.department : guessDepartment(allText);
  const agent = {
    name,
    department,
    role: clip(str(a.role || a.description).trim(), 200) || null,
    instructions,
    provider: ctx.provider || "Claude Code",
    model: ctx.model || null,
    execution_mode: "manual",
    execution_environment: "agent_host",
    provider_account_id: ctx.providerAccountId || null,
    tools: [...tools].sort(),
    access: { branches: [], modules, operations: [...operations].sort(), include_contact_details: false },
    can_delegate_to: delegateIds,
    monthly_budget_usd: Number.isFinite(ctx.monthlyBudget) ? ctx.monthlyBudget : 25,
    timeout_seconds: 600,
    max_turns: 20,
  };

  const counts = Object.fromEntries(Object.keys(ITEM_STATUSES).map((s) => [s, items.filter((i) => i.status === s).length]));
  const payload = {
    source: { system: str(src.system || "grokbot"), bot_id: str(src.bot_id) || null, bot_name: str(src.bot_name || a.name) || null, exported_at: str(src.exported_at) || null, via: arr(src.via) },
    agent,
    knowledge,
    schedules,
    conversations,
    files,
    report: { items, counts, warnings, credentials_needed: credentialsNeeded },
  };
  return { payload, items, counts, warnings, credentialsNeeded };
}

/** True for files whose text can go straight into knowledge. */
export function isTextFile(name, mime) {
  return /^text\//.test(str(mime)) || /json|xml|yaml|csv/.test(str(mime)) || TEXT_EXT.test(str(name));
}

/** Storage path of an agent file: <agent id>/<safe name>. */
export function agentFilePath(agentId, name) {
  const safe = str(name).normalize("NFKD").replace(/[^\w.\- ]+/g, "_").replace(/\s+/g, "_").replace(/^\.+/, "").slice(0, 150) || "file";
  return `${agentId}/${safe}`;
}

// ── Pilot checklist ──────────────────────────────────────────────────────────

export const MIGRATION_CHECKS = [
  { id: "backup", label: "Backup downloaded and stored", manual: true },
  { id: "instructions", label: "Answers from its instructions and knowledge" },
  { id: "conversation", label: "Conversation from the CRM (and Switch, if used)" },
  { id: "tools", label: "Tools and CRM permissions work within scope" },
  { id: "browser", label: "Browser task works on the agent host" },
  { id: "memory", label: "Remembers across tasks; files readable" },
  { id: "schedule", label: "Schedule fires on the server" },
  { id: "approvals", label: "Approval and rejection handled" },
  { id: "restart", label: "Survives a VM restart" },
  { id: "independent", label: "Works with GrokBot closed and the Mac off", manual: true },
];
export const MIGRATION_STATUSES = { imported: "Imported", testing: "Testing", ready: "Ready", safe_to_delete: "Safe to delete original", failed: "Needs attention" };

/** The original may be deleted only when every check passed and a backup exists. */
export function migrationVerdict(checks = {}, { hasBackup } = {}) {
  const failed = MIGRATION_CHECKS.filter((c) => checks[c.id]?.status === "failed");
  const pending = MIGRATION_CHECKS.filter((c) => checks[c.id]?.status !== "passed" && checks[c.id]?.status !== "failed");
  if (!hasBackup) return { status: failed.length ? "failed" : "testing", safeToDelete: false, reason: "No backup of the export is stored." };
  if (failed.length) return { status: "failed", safeToDelete: false, reason: `Failed: ${failed.map((c) => c.label).join("; ")}` };
  if (pending.length) return { status: "testing", safeToDelete: false, reason: `Still to test: ${pending.map((c) => c.label).join("; ")}` };
  return { status: "safe_to_delete", safeToDelete: true, reason: "Every check passed and the backup is stored." };
}
