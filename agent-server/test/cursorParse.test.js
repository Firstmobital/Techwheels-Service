import test from "node:test";
import assert from "node:assert/strict";
import { PROFILES } from "../src/runtimes/profiles.js";

test("cursor parseTurn: stream-json result line", () => {
  const out = [
    '{"type":"system","subtype":"init"}',
    '{"type":"result","subtype":"success","is_error":false,"result":"RESULT: HOLD\\nJC:\\n"}',
  ].join("\n");
  const p = PROFILES.cursor.parseTurn(out, { mcpCalls: 2 });
  assert.match(p.text, /RESULT: HOLD/);
});

test("cursor parseTurn: MCP calls without result line still succeed", () => {
  const p = PROFILES.cursor.parseTurn("", { mcpCalls: 1 });
  assert.equal(p.text, "");
  assert.equal(p.mcpCalls, 1);
});

test("cursor turn: prompt last; stream-json when MCP", () => {
  const dir = "/tmp/ws";
  const mcp = { name: "techwheels", command: "node", args: ["mcp.js"], env: {}, dir };
  const t = PROFILES.cursor.turn({ prompt: "go", system: "sys", workspace: dir, mcp });
  assert.equal(t.args[0], "-p");
  assert.equal(t.args.at(-1), "sys\n\n---\n\ngo");
  assert.ok(t.args.includes("stream-json"));
  assert.ok(!t.args.includes("--mode"), "plan and ask are read-only modes: a task runs in neither");
});