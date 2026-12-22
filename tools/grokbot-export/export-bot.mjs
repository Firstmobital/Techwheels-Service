#!/usr/bin/env node
// Read-only GrokBot export for the Techwheels AI OS Import Agent wizard.
//
// Runs on the Mac where the Grok Bot desktop app is installed and signed in.
// Uses grokbot-bridge (MIT, https://github.com/TheSethRose/grokbot-bridge),
// pinned to a reviewed commit, ONLY for reading: bots, read, routines, download.
// It never sends messages, never creates/updates/deletes bots or routines.
// The bridge is a migration tool only: AI OS does not depend on it at runtime.
//
// Usage:
//   node export-bot.mjs --list
//   node export-bot.mjs "<bot name or id>" [--out ./grokbot-export] [--limit 2000] [--no-files]
//
// Output: <out>/<bot>/bridge-export.json (format techwheels.agent-export/v1) and
// <out>/<bot>/files/*. Upload bridge-export.json (plus the files) in
// AI OS → AI Employees → Import Agent, together with the prompt export.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const BRIDGE_COMMIT = "b905584ee625d46581cd501845ce2c5dd9ee40b3";
const BRIDGE = `github:TheSethRose/grokbot-bridge#${BRIDGE_COMMIT}`;
const READ_ONLY = new Set(["bots", "read", "routines", "download", "restore"]);
const TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|ya?ml|xml|html?|log|ini|toml|sql|js|ts|py|sh)$/i;
const MAX_TEXT = 200_000;

function parseArgs(argv) {
  const flags = { out: "./grokbot-export", limit: 2000, files: true, list: false };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--out") flags.out = argv[++i];
    else if (a === "--limit") flags.limit = Math.max(10, Number(argv[++i]) || 2000);
    else if (a === "--no-files") flags.files = false;
    else if (a === "--list") flags.list = true;
    else if (a === "-h" || a === "--help") flags.help = true;
    else rest.push(a);
  }
  return { flags, bot: rest.join(" ").trim() };
}

/** Runs one read-only bridge command and parses its --json output. */
export function bridge(args, { run = spawnSync } = {}) {
  if (!READ_ONLY.has(args[0])) throw new Error(`Refusing non-read-only bridge command: ${args[0]}`);
  if (args[0] === "routines" && ["add", "run", "enable", "disable", "remove"].includes(args[1])) throw new Error("Refusing to change routines");
  const r = run("npx", ["-y", BRIDGE, ...args, ...(args[0] === "restore" ? [] : ["--json"])], { encoding: "utf8", maxBuffer: 512 * 1024 * 1024 });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`grokbot ${args[0]} failed (${r.status}): ${(r.stderr || r.stdout || "").trim().slice(0, 500)}`);
  if (args[0] === "restore") return null;
  try { return JSON.parse(r.stdout); } catch { throw new Error(`grokbot ${args[0]}: unexpected output`); }
}

const safeName = (s) => String(s).replace(/[^\w.\- ]+/g, "_").trim().slice(0, 80) || "bot";

/** Builds the bundle from bridge outputs (pure: used by the tests). */
export function buildBundle({ bot, read, routines, files = [], exportedAt = new Date().toISOString() }) {
  const messages = (read?.messages || []).filter((m) => (m.text || "").trim()).map((m) => ({ role: m.role, text: m.text, at: m.at || null, ...(m.file ? { file: m.file.name } : {}) }));
  return {
    format: "techwheels.agent-export/v1",
    source: { system: "grokbot", bot_id: bot.id, bot_name: bot.name, exported_at: exportedAt, via: ["bridge"] },
    agent: { name: bot.name, description: bot.description || "" },
    routines: (routines?.routines || []).map((r) => ({ name: r.name, trigger: r.trigger, prompt: r.prompt, enabled: r.enabled !== false, last_run: r.lastRun || null })),
    conversations: messages.length ? [{ title: `${bot.name} conversation`, messages }] : [],
    files,
    gaps: [
      "The bridge cannot read instructions, skills, memory, connectors or MCP settings: use the export prompt for those.",
    ],
  };
}

function main() {
  const { flags, bot: query } = parseArgs(process.argv.slice(2));
  if (flags.help || (!flags.list && !query)) {
    console.log('Usage: node export-bot.mjs --list | node export-bot.mjs "<bot>" [--out dir] [--limit n] [--no-files]');
    return;
  }
  const [major] = process.versions.node.split(".").map(Number);
  if (major < 22) throw new Error("Node.js 22 or newer is required (grokbot-bridge needs it).");

  try {
    const bots = bridge(["bots"]);
    if (flags.list) {
      for (const b of bots) console.log(`${b.name}  (${b.id})${b.description ? ` — ${b.description}` : ""}`);
      return;
    }
    const bot = bots.find((b) => b.id === query) || bots.find((b) => b.name.toLowerCase() === query.toLowerCase());
    if (!bot) throw new Error(`No bot named "${query}". Run with --list.`);
    const dir = path.resolve(flags.out, safeName(bot.name));
    fs.mkdirSync(path.join(dir, "files"), { recursive: true, mode: 0o700 });

    console.error(`Reading ${bot.name}…`);
    const read = bridge(["read", bot.id, "--limit", String(flags.limit)]);
    let routines = { routines: [] };
    try { routines = bridge(["routines", bot.id]); } catch (err) { console.error(`Routines not read: ${err.message}`); }

    const files = [];
    if (flags.files) {
      const keys = (read.messages || []).filter((m) => m.file).map((m) => m.key);
      if (keys.length) {
        const dl = bridge(["download", bot.id, ...keys, "--out", path.join(dir, "files")]);
        for (const f of dl.files || []) {
          const entry = { name: f.name, bytes: f.bytes, upload: true };
          if (TEXT_EXT.test(f.name) && f.bytes <= MAX_TEXT) { entry.text = fs.readFileSync(f.savedTo, "utf8"); delete entry.upload; }
          files.push(entry);
        }
      }
    }

    const bundle = buildBundle({ bot, read, routines, files });
    const out = path.join(dir, "bridge-export.json");
    fs.writeFileSync(out, `${JSON.stringify(bundle, null, 2)}\n`, { mode: 0o600 });
    console.log(`Saved ${out}`);
    console.log(`  ${bundle.conversations[0]?.messages.length || 0} messages, ${bundle.routines.length} routines, ${files.length} files`);
    console.log("Next: run the export prompt inside the bot, then upload both exports in AI OS → AI Employees → Import Agent.");
  } finally {
    try { bridge(["restore"]); } catch { /* app may not have been launched */ }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try { main(); } catch (err) { console.error(`Error: ${err.message}`); process.exit(1); }
}
