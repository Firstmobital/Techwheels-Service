// Runs under both `node --test` and `vitest run`.
const { test } = globalThis.process?.env?.VITEST ? await import("vitest") : await import("node:test");
import assert from "node:assert/strict";
import {
  BEGIN_MARKER, END_MARKER, EXPORT_FORMAT, MIGRATION_CHECKS, agentFilePath, extractBundleJson, isTextFile, mapCapability,
  mergeBundles, migrationVerdict, parseExports, planImport, routineCron, suggestModules,
} from "./agentImport.js";

const promptExport = {
  format: EXPORT_FORMAT,
  source: { system: "grokbot", bot_name: "Lead Chaser", via: ["prompt"] },
  agent: { name: "Lead Chaser", description: "Chases cold sales leads", role: "Sales follow-up assistant", instructions: "Every morning review job cards and service follow-ups due today and draft reminders." },
  skills: [{ name: "Draft reminder", description: "Write a polite reminder", steps: ["Read the lead", "Draft text"] }],
  tools: ["Web search", { name: "Gmail", purpose: "send reminders" }, "X search", "Python code execution"],
  mcp_servers: [{ name: "Google Calendar", url: "https://mcp.example.com/cal", purpose: "book test drives" }],
  connected_apps: [{ app: "Gmail", permissions: ["read", "send"] }],
  workflows: [{ name: "Morning sweep", trigger: "daily 9am", steps: ["List due follow-ups", "Draft reminders", "Report"] }],
  routines: [{ name: "Morning sweep", trigger: "cron 0 9 * * 1-5", prompt: "Run the morning sweep", enabled: true }, { name: "On email", trigger: "email", prompt: "Triage the email" }],
  memory: [{ title: "Preferred tone", content: "Hinglish, short" }],
  knowledge: [{ title: "Price list notes", content: "Nexon starts at 8L" }],
  business_rules: ["Never promise a discount", { title: "Hours", rule: "Call only 10am-7pm" }],
  procedures: [{ title: "Escalation", steps: ["Tell the team leader"] }],
  delegation: [{ to: "Stock Checker", when: "stock questions" }, { to: "Nobody Yet" }],
  gaps: ["Could not export voice settings"],
};

test("extracts JSON between markers, from a fence, or bare", () => {
  const body = JSON.stringify({ a: 1 });
  assert.equal(extractBundleJson(`blah\n${BEGIN_MARKER}\n\`\`\`json\n${body}\n\`\`\`\n${END_MARKER}\nmore`), body);
  assert.equal(extractBundleJson(`Here:\n\`\`\`json\n${body}\n\`\`\``), body);
  assert.equal(extractBundleJson(` ${body} `), body);
});

test("parseExports merges the prompt and bridge exports and reports bad input", () => {
  const bridge = { format: EXPORT_FORMAT, source: { system: "grokbot", bot_id: "b1", via: ["bridge"] }, agent: { name: "Lead Chaser" },
    routines: [{ name: "Morning sweep", trigger: "cron 0 9 * * 1-5", prompt: "Run the morning sweep", enabled: true }],
    conversations: [{ title: "History", messages: [{ role: "user", text: "hi", at: "2026-12-01T10:00:00Z" }, { role: "assistant", text: "hello" }] }] };
  const { bundle, errors } = parseExports([`${BEGIN_MARKER}${JSON.stringify(promptExport)}${END_MARKER}`, JSON.stringify(bridge), "not json"]);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /Export 3/);
  assert.equal(bundle.source.bot_id, "b1");
  assert.deepEqual(bundle.source.via.sort(), ["bridge", "prompt"]);
  assert.equal(bundle.routines.length, 2, "identical routine deduplicated");
  assert.equal(bundle.conversations.length, 1);
  assert.deepEqual(parseExports([""]).errors, ["Paste or upload at least one export."]);
  assert.match(parseExports([JSON.stringify({ agent: {} })]).errors.join(" "), /no agent name/);
});

test("capabilities map to AI OS with honest statuses", () => {
  assert.equal(mapCapability("Web search").status, "approximated");
  assert.equal(mapCapability("Web search", { browser: "live" }).status, "exact");
  assert.equal(mapCapability("Gmail").status, "needs_setup");
  assert.equal(mapCapability("Gmail", { connectors: [{ kind: "gmail", name: "Sales mail", enabled: true }] }).status, "exact");
  assert.equal(mapCapability("Gmail", { connectors: [{ kind: "gmail", enabled: false }] }).status, "needs_setup");
  assert.equal(mapCapability("X search").status, "not_supported");
  assert.equal(mapCapability("Google Calendar").id, "mcp");
  assert.equal(mapCapability("mcp Google Calendar", { connectors: [{ kind: "mcp", name: "Notion" }] }).status, "needs_setup");
  assert.equal(mapCapability("mcp Google Calendar", { connectors: [{ kind: "mcp", name: "Google Calendar" }] }).status, "exact");
  assert.equal(mapCapability("Teleport widget").status, "not_supported");
  assert.equal(mapCapability("Techwheels CRM").status, "exact");
});

test("routine triggers become cron or are flagged", () => {
  assert.equal(routineCron("cron 0 9 * * 1-5"), "0 9 * * 1-5");
  assert.equal(routineCron("0 9 * * 1-5"), "0 9 * * 1-5");
  assert.equal(routineCron({ type: "cron", schedule: "30 18 * * *" }), "30 18 * * *");
  assert.equal(routineCron("cron 0 8 * * * + webhook"), "0 8 * * *");
  assert.equal(routineCron("@daily"), "@daily");
  assert.equal(routineCron("webhook"), null);
  assert.equal(routineCron("cron 99 9 * * *"), null);
});

test("planImport builds a paused-safe agent_host agent with knowledge, schedules and a report", () => {
  const { payload, items, counts, warnings, credentialsNeeded } = planImport(mergeBundles([promptExport]), {
    agents: [{ id: "a-stock", name: "Stock Checker" }], provider: "Claude Code", providerAccountId: "acct-1",
  });
  const ag = payload.agent;
  assert.equal(ag.execution_environment, "agent_host");
  assert.equal(ag.provider_account_id, "acct-1");
  assert.equal(ag.department, "Service");
  assert.match(ag.instructions, /You are Lead Chaser, Sales follow-up assistant/);
  assert.match(ag.instructions, /search_knowledge/);
  assert.ok(ag.instructions.length <= 8000);
  assert.deepEqual(ag.can_delegate_to, ["a-stock"]);
  assert.ok(ag.access.operations.includes("delegate"));
  assert.ok(ag.access.operations.includes("browse"));
  assert.ok(ag.access.operations.includes("external_send"));
  assert.ok(ag.access.modules.includes("job_cards"));
  assert.equal(ag.access.include_contact_details, false);

  assert.equal(payload.schedules.length, 1);
  assert.deepEqual({ ...payload.schedules[0], instruction: undefined }, { name: "Morning sweep", cron: "0 9 * * 1-5", timezone: "Asia/Kolkata", instruction: undefined, enabled: false, source_enabled: true });
  const titles = payload.knowledge.map((k) => `${k.kind}:${k.title}`);
  for (const t of ["sop:Skill: Draft reminder", "sop:Workflow: Morning sweep", "sop:Escalation", "sop:Business rules", "memory:Preferred tone", "knowledge:Price list notes", "sop:Routine: On email"]) {
    assert.ok(titles.includes(t), `missing ${t}`);
  }
  assert.match(payload.knowledge.find((k) => k.title === "Business rules").content, /Hours: Call only 10am-7pm/);

  const st = (area, name) => items.find((i) => i.area === area && i.name === name)?.status;
  assert.equal(st("Tools", "X search"), "not_supported");
  assert.equal(st("Tools", "Gmail"), "needs_setup");
  assert.equal(st("MCP servers", "Google Calendar"), "needs_setup");
  assert.match(items.find((i) => i.name === "Google Calendar").note, /mcp\.example\.com/);
  assert.equal(st("Skills", "Draft reminder"), "approximated");
  assert.equal(st("Delegation", "Nobody Yet"), "needs_setup");
  assert.equal(st("Schedules", "On email"), "needs_setup");
  assert.equal(st("Reported gaps", "Could not export voice settings"), "not_supported");
  assert.equal(counts.exact + counts.approximated + counts.needs_setup + counts.not_supported, items.length);
  assert.equal(credentialsNeeded.length, 1);
  assert.match(warnings.join(" "), /sign-in/);
});

test("long instructions are kept in full as an SOP", () => {
  const long = "Rule. ".repeat(3000);
  const { payload, items } = planImport({ agent: { name: "Big", instructions: long } });
  assert.ok(payload.agent.instructions.length <= 8000);
  assert.equal(payload.knowledge.find((k) => k.title === "Original instructions").content, long.trim());
  assert.equal(items.find((i) => i.name === "Instructions").status, "approximated");
});

test("conversations, files and huge knowledge are imported without loss", () => {
  const big = "x".repeat(120000);
  const { payload, items } = planImport({
    agent: { name: "Hist", instructions: "Do things" },
    conversations: [{ title: "T", messages: [{ role: "user", text: "hello" }, { role: "assistant", text: "hi there" }, { role: "weird", text: "?" }, { text: "" }] }],
    files: [{ name: "notes.md", text: "# Notes" }, { name: "deck.pdf", content_base64: "AAAA", mime: "application/pdf", bytes: 3 }, { name: "missing.xlsx" }],
    knowledge: [{ title: "Huge", content: big }],
  });
  assert.equal(payload.conversations[0].messages.length, 3);
  assert.equal(payload.conversations[0].messages[2].role, "user");
  assert.ok(payload.knowledge.some((k) => k.title.startsWith("Conversation history: T")));
  assert.ok(payload.knowledge.some((k) => k.title === "File: notes.md"));
  assert.deepEqual(payload.files.map((f) => f.name), ["deck.pdf", "missing.xlsx"]);
  assert.equal(items.find((i) => i.name === "missing.xlsx").status, "needs_setup");
  const parts = payload.knowledge.filter((k) => k.title.startsWith("Huge (part"));
  assert.equal(parts.length, 3);
  assert.equal(parts.map((p) => p.content).join(""), big);
  assert.ok(parts.every((p) => p.content.length <= 50000));
});

test("module suggestions, file helpers", () => {
  assert.deepEqual(suggestModules("check spare parts for bodyshop job cards and open complaints"), ["job_cards", "bodyshop", "parts", "complaints"]);
  assert.equal(isTextFile("a.CSV"), true);
  assert.equal(isTextFile("a.pdf", "application/pdf"), false);
  assert.equal(agentFilePath("ag1", "../../etc/pass wd?.pdf"), "ag1/_.._etc_pass_wd_.pdf");
  assert.equal(agentFilePath("ag1", "..."), "ag1/file");
});

test("safe-to-delete only after every check passed and a backup exists", () => {
  const all = Object.fromEntries(MIGRATION_CHECKS.map((c) => [c.id, { status: "passed" }]));
  assert.equal(migrationVerdict(all, { hasBackup: true }).safeToDelete, true);
  assert.equal(migrationVerdict(all, { hasBackup: false }).safeToDelete, false);
  assert.equal(migrationVerdict({ ...all, restart: { status: "failed" } }, { hasBackup: true }).status, "failed");
  const { status, reason } = migrationVerdict({ ...all, independent: undefined }, { hasBackup: true });
  assert.equal(status, "testing");
  assert.match(reason, /GrokBot closed/);
});

test("read-only pilot keeps only CRM reads and memory", () => {
  const connectors = [{ id: "g1", kind: "gmail", name: "Gmail", enabled: true }];
  const full = planImport({ ...promptExport, delegation: [{ to: "Sales Desk" }] }, { connectors, agents: [{ id: "a9", name: "Sales Desk" }], modules: ["job_cards"] });
  assert.ok(full.payload.agent.tools.length > 1 || full.payload.agent.access.operations.length > 2);
  const ro = planImport({ ...promptExport, delegation: [{ to: "Sales Desk" }] }, { connectors, agents: [{ id: "a9", name: "Sales Desk" }], modules: ["job_cards"], readOnly: true });
  const a = ro.payload.agent;
  assert.deepEqual(a.tools, ["crm"]);
  assert.deepEqual(a.access.operations, ["memory_write", "read"]);
  assert.deepEqual(a.access.modules, ["job_cards"]);
  assert.deepEqual(a.can_delegate_to, []);
  assert.equal(a.access.include_contact_details, false);
  assert.equal(a.execution_mode, "manual");
  assert.match(a.instructions, /READ-ONLY PILOT/);
  assert.ok(ro.payload.schedules.every((s) => s.enabled === false));
  assert.ok(ro.items.some((i) => i.area === "Pilot" && /Job cards/.test(i.note)));
});
