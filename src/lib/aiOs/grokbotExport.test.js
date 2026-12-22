// Runs under both `node --test` and `vitest run`.
// The GrokBot bridge export script (tools/grokbot-export) must stay read-only and
// produce bundles the Import Agent planner accepts.
const { test } = globalThis.process?.env?.VITEST ? await import("vitest") : await import("node:test");
import assert from "node:assert/strict";
import { bridge, buildBundle } from "../../../tools/grokbot-export/export-bot.mjs";
import { EXPORT_PROMPT } from "./exportPrompt.js";
import { BEGIN_MARKER, END_MARKER, EXPORT_FORMAT, extractBundleJson, parseExports, planImport } from "./agentImport.js";

test("bridge refuses every command that could change GrokBot", () => {
  const calls = [];
  const run = (cmd, args) => { calls.push(args); return { status: 0, stdout: "[]" }; };
  for (const args of [["send", "Bot", "hi"], ["ask", "Bot", "hi"], ["create", "X"], ["update", "Bot"], ["delete", "Bot", "--yes"],
    ["routines", "add", "Bot"], ["routines", "remove", "Bot", "r"], ["routines", "run", "Bot", "r"], ["routines", "enable", "Bot", "r"], ["stop", "Bot"], ["mcp"]]) {
    assert.throws(() => bridge(args, { run }), /Refusing/, args.join(" "));
  }
  assert.equal(calls.length, 0);
  assert.deepEqual(bridge(["bots"], { run }), []);
  assert.match(calls[0].join(" "), /grokbot-bridge#[0-9a-f]{40} bots --json$/, "pinned commit, JSON output");
});

test("bridge output becomes a bundle the planner imports", () => {
  const bundle = buildBundle({
    bot: { id: "bot_1", name: "Lead Chaser", description: "Chases leads" },
    read: { bot: "Lead Chaser", messages: [
      { key: "k1", role: "user", text: "Check today's follow-ups", at: "2026-12-10T04:00:00Z" },
      { key: "k2", role: "assistant", text: "12 due today", at: "2026-12-10T04:00:10Z" },
      { key: "k3", role: "card", text: "" },
    ] },
    routines: { routines: [{ id: "r1", name: "Morning", prompt: "Sweep", trigger: "cron 0 9 * * 1-5", enabled: true, lastRun: null }] },
    files: [{ name: "notes.md", bytes: 7, text: "# notes" }],
    exportedAt: "2026-12-16T00:00:00Z",
  });
  assert.equal(bundle.format, EXPORT_FORMAT);
  assert.equal(bundle.conversations[0].messages.length, 2);
  const { bundle: merged, errors } = parseExports([JSON.stringify(bundle), JSON.stringify({ agent: { name: "Lead Chaser", instructions: "Chase leads politely." } })]);
  assert.deepEqual(errors, []);
  const { payload } = planImport(merged, { provider: "Claude Code" });
  assert.equal(payload.schedules[0].cron, "0 9 * * 1-5");
  assert.equal(payload.conversations[0].messages.length, 2);
  assert.equal(payload.source.bot_id, "bot_1");
});

test("the export prompt carries the markers and format and forbids secrets and changes", () => {
  assert.ok(EXPORT_PROMPT.includes(BEGIN_MARKER) && EXPORT_PROMPT.includes(END_MARKER));
  assert.match(EXPORT_PROMPT, /Do NOT change, run, create or delete anything/);
  assert.match(EXPORT_PROMPT, /Do NOT include passwords, API keys, tokens/);
  // The template between the markers is valid JSON once placeholders stand as strings.
  const template = JSON.parse(extractBundleJson(EXPORT_PROMPT));
  assert.equal(template.format, EXPORT_FORMAT);
});
