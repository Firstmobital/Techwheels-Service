#!/usr/bin/env node
// Test double for agent CLIs (claude, codex): just enough of each one's
// documented sign-in, status and headless output for the agent host tests.
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";

const name = path.basename(process.argv[1]);
const args = process.argv.slice(2);
const env = process.env;
const has = (...a) => a.every((x) => args.includes(x));
// Each run records its environment so tests can prove isolation.
if (env.HOME) fs.appendFileSync(path.join(env.HOME, `.${name}-env.jsonl`), JSON.stringify(Object.keys(env).sort()) + "\n");

function readLine() {
  return new Promise((resolve) => { const rl = readline.createInterface({ input: process.stdin }); rl.once("line", (l) => { rl.close(); resolve(l.trim()); }); });
}

if (name === "claude") {
  if (has("--version")) { console.log("9.9.9 (Claude Code)"); process.exit(0); }
  if (args[0] === "setup-token") {
    console.log("\x1b[1mBrowser didn't open? Use the url below to sign in:\x1b[0m");
    console.log("https://claude.ai/oauth/authorize?code=true&client_id=test&state=s1");
    process.stdout.write("Paste code here if prompted > ");
    const code = await readLine();
    if (code !== "GOOD-CODE#state") { console.log("OAuth error: Invalid code"); process.exit(1); }
    console.log("✓ Long-lived authentication token created successfully!");
    console.log("Your OAuth token (valid for 1 year):");
    console.log("sk-ant-oat01-" + "A".repeat(40));
    setTimeout(() => process.exit(0), 200);
  } else if (args[0] === "auth" && args[1] === "status") {
    const ok = Boolean(env.CLAUDE_CODE_OAUTH_TOKEN || env.ANTHROPIC_API_KEY);
    console.log(JSON.stringify({ loggedIn: ok, authMethod: ok ? "oauth_token" : "none" }));
    process.exit(ok ? 0 : 1);
  } else if (args[0] === "-p" && args.includes("--mcp-config")) {
    // Start the configured MCP server like Claude Code does, list its tools and
    // call the one the prompt names ("CALL <tool> <json>").
    const { spawn } = await import("node:child_process");
    const cfg = JSON.parse(fs.readFileSync(args[args.indexOf("--mcp-config") + 1], "utf8"));
    const [srvName, srv] = Object.entries(cfg.mcpServers)[0];
    const allowed = args[args.indexOf("--allowedTools") + 1];
    const child = spawn(srv.command, srv.args, { env: srv.env, stdio: ["pipe", "pipe", "inherit"] });
    const rl = readline.createInterface({ input: child.stdout });
    const waiting = new Map();
    rl.on("line", (l) => { const m = JSON.parse(l); waiting.get(m.id)?.(m); });
    let id = 0;
    const rpc = (method, params) => new Promise((resolve) => { const i = ++id; waiting.set(i, resolve); child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: i, method, params }) + "\n"); });
    const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fake", version: "1" } });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    const list = await rpc("tools/list", {});
    const prompt = args[1];
    const results = [];
    for (const m of prompt.matchAll(/CALL (\S+) (\{[^\n]*\})/g)) {
      const r = await rpc("tools/call", { name: m[1], arguments: JSON.parse(m[2]) });
      results.push(`${m[1]}${r.result.isError ? "!" : ""}=${r.result.content[0].text.split("\n")[0]}`);
    }
    child.stdin.end();
    const text = `server=${srvName} proto=${init.result.protocolVersion} allowed=${allowed} tools=${list.result.tools.map((t) => t.name).join(",")} ${results.join(" | ")}`;
    console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: text, usage: { input_tokens: 5, output_tokens: 5 }, modelUsage: { "claude-test": {} } }));
    process.exit(0);
  } else if (args[0] === "-p") {
    const ok = Boolean(env.CLAUDE_CODE_OAUTH_TOKEN || env.ANTHROPIC_API_KEY);
    console.log(JSON.stringify(ok
      ? { type: "result", subtype: "success", is_error: false, result: `OK (${args.includes("--tools") ? "no tools" : "tools"}) cwd=${path.basename(process.cwd())}`, usage: { input_tokens: 12, output_tokens: 2 }, total_cost_usd: 0.0123, modelUsage: { "claude-test": {} } }
      : { type: "result", subtype: "error", is_error: true, result: "Invalid API key · Please run /login" }));
    process.exit(ok ? 0 : 1);
  }
} else if (name === "codex") {
  const home = env.CODEX_HOME;
  const auth = path.join(home || ".", "auth.json");
  if (has("--version")) { console.log("codex-cli 0.0.1"); process.exit(0); }
  if (args[0] === "login" && args.includes("--device-auth")) {
    console.log("Follow these steps to sign in with ChatGPT using device code authorization:");
    console.log("1. Open this link in your browser and sign in to your account\n   https://auth.openai.com/codex/device");
    console.log("2. Enter this one-time code (expires in 15 minutes)\n   ABCD-12345");
    setTimeout(() => { fs.writeFileSync(auth, JSON.stringify({ tokens: { access_token: "x", refresh_token: "y" } })); console.log("Successfully logged in"); process.exit(0); }, 1500);
  } else if (args[0] === "login" && args.includes("--with-api-key")) {
    const key = await readLine();
    if (!key.startsWith("sk-")) { console.error("Invalid API key"); process.exit(1); }
    fs.writeFileSync(auth, JSON.stringify({ OPENAI_API_KEY: key }));
    console.log("Successfully logged in");
  } else if (args[0] === "login" && args[1] === "status") {
    if (!fs.existsSync(auth)) { console.error("Not logged in"); process.exit(1); }
    const j = JSON.parse(fs.readFileSync(auth, "utf8"));
    console.log(j.OPENAI_API_KEY ? "Logged in using an API key - sk-***" : "Logged in using ChatGPT");
  } else if (args[0] === "logout") {
    fs.rmSync(auth, { force: true }); console.log("Successfully logged out");
  } else if (args[0] === "exec") {
    if (!fs.existsSync(auth)) { console.log(JSON.stringify({ type: "turn.failed", error: { message: "401 Unauthorized: not logged in" } })); process.exit(1); }
    console.log(JSON.stringify({ type: "thread.started", thread_id: "t" }));
    console.log(JSON.stringify({ type: "item.completed", item: { id: "i", type: "agent_message", text: `OK sandbox=${args[args.indexOf("-s") + 1]}` } }));
    console.log(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 30, cached_input_tokens: 10, output_tokens: 3 } }));
  }
}
