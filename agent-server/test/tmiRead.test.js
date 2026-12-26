import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildToolset } from "../src/tools/index.js";
import { READING_SCHEMA, tmiReadTools } from "../src/tools/tmiRead.js";
import { handle, relay } from "../src/runtimes/mcpStdio.js";
import { openToolBridge } from "../src/runtimes/toolBridge.js";
import { createMemoryStore, makeAgent } from "./memoryStore.js";
import { runTask } from "../src/harness.js";

const agent = { id: "a1", access: { tmi_claims: true, operations: ["read"] }, tools: ["browser"] };
const task = { id: "t1", input: { tmi_read_card_id: 7 } };
const PAPERS = [{ path: "tmi/7/0.jpg", label: "Claim form", part: "form" }, { path: "tmi/7/2.jpg", label: "Car photo 1", part: "car" }];
function fakeStore(papers = { papers: PAPERS, received: "2026-12-13" }) {
  const calls = [];
  return { calls, client: {
    rpc: async (fn, args) => { calls.push([fn, args]); return { data: fn.endsWith("_papers") ? papers : true, error: null }; },
    storage: { from: (b) => ({ download: async (p) => { calls.push([b, p]); return { data: new Blob([`jpg:${p}`]), error: null }; } }) },
  } };
}

test("a reading task gets only the two reading tools, and only with the permission", async () => {
  const names = async (a, t) => (await buildToolset({ agent: a, task: t, store: fakeStore(), cfg: { env: {} }, settings: {}, connectors: [], agents: [] })).map((x) => x.name);
  assert.deepEqual(await names(agent, task), ["see_claim_papers", "save_claim_reading"]);
  assert.deepEqual(tmiReadTools({ agent: { ...agent, access: {} }, store: fakeStore(), task }), []);
  assert.deepEqual(tmiReadTools({ agent, store: fakeStore(), task: { id: "t", input: { tmi_read_card_id: "7 or 1=1" } } }), []);
});

test("shows the pictures of the asked part, and saves once both parts were seen", async () => {
  const store = fakeStore();
  const [see, save] = tmiReadTools({ agent, store, task });
  assert.equal((await save.execute({})).is_error, true, "nothing seen yet");
  const form = await see.execute({ part: "form" });
  assert.match(form.content, /1\. Claim form[\s\S]*2026-12-13/);
  assert.deepEqual(form.images, [{ mimeType: "image/jpeg", data: Buffer.from("jpg:tmi/7/0.jpg").toString("base64") }]);
  assert.equal((await save.execute({})).is_error, true, "the car was not seen yet");
  await see.execute({ part: "car" });
  assert.equal((await save.execute({ vehicle_no: "X", other: "dropped" })).content, "Saved.");
  const [fn, args] = store.calls.at(-1);
  assert.equal(fn, "bodyshop_tmi_intimation_save_reading");
  assert.deepEqual([args.p_card_id, args.p_task, args.p_reading.vehicle_no, Object.keys(args.p_reading)], [7, "t1", "X", READING_SCHEMA.required.filter((k) => k !== "digits")]);
  const gone = tmiReadTools({ agent, store: fakeStore(null), task });
  assert.equal((await gone[0].execute({ part: "form" })).is_error, true, "not this task's car any more");
});

test("the claim form is also shown in enlarged strips, the other papers are not", async () => {
  const { default: jpeg } = await import("jpeg-js");
  const [width, height] = [300, 500];
  const data = Buffer.alloc(width * height * 4, 255);
  data.fill(0, 0, width * 100 * 4); // the top fifth is black
  const page = jpeg.encode({ data, width, height }, 90).data;
  const store = fakeStore({ received: "2026-12-13", papers: [PAPERS[0], { path: "tmi/7/1.jpg", label: "Driving licence", part: "form" }] });
  store.client.storage.from = () => ({ download: async () => ({ data: new Blob([page]), error: null }) });
  const out = await tmiReadTools({ agent, store, task })[0].execute({ part: "form" });
  assert.equal(out.images.length, 7);
  assert.match(out.content, /2\. Claim form, enlarged strip 1 of 5[\s\S]*7\. Driving licence/);
  const strips = out.images.slice(1, 6).map((i) => jpeg.decode(Buffer.from(i.data, "base64")));
  assert.ok(strips.every((x) => x.width === 1500 && x.height >= 500));
  assert.ok(strips[0].data[0] < 20 && strips[4].data[0] > 235, "top to bottom");
});

test("pictures reach the CLI as MCP images and never the saved transcript", async () => {
  const images = [{ mimeType: "image/jpeg", data: "QUJD" }];
  const bridge = await openToolBridge({ baseDir: fs.mkdtempSync(path.join(os.tmpdir(), "aios-img-")), tools: [{ name: "see" }], callTool: async () => ({ content: "1 picture", images }) });
  try {
    const out = await handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "see", arguments: {} } }, { relayImpl: (r) => relay(bridge.socketPath, bridge.token, r) });
    assert.deepEqual(out.result.content, [{ type: "text", text: "1 picture" }, { type: "image", mimeType: "image/jpeg", data: "QUJD" }]);
  } finally { await bridge.close(); }

  const a = makeAgent({ access: { operations: [] } });
  const store = createMemoryStore({ agents: [a] });
  let got;
  const adapter = { liveTools: true, async complete(req) { got = await req.callTool("see", {}); return { text: "done", toolCalls: [], stop: "end", model: "cli", usage: { input_tokens: 1, output_tokens: 1 } }; } };
  await store.insertTask({ title: "x", instruction: "x", agent_id: a.id });
  const [t] = await store.claimTasks("test-runner", ["techwheels_runner", "crm_native", "switch", "agent_host"], 1);
  await runTask(t, { store, cfg: { env: {} }, adapters: { claude: adapter, openai: adapter, gemini: adapter }, engine: () => adapter,
    buildTools: async () => [{ name: "see", description: "", input_schema: { type: "object", properties: {} }, operation: null, execute: async () => ({ content: "1 picture", images }) }] });
  const done = await store.getTask(t.id);
  assert.equal(done.status, "completed");
  assert.deepEqual(got.images, images);
  assert.doesNotMatch(JSON.stringify(done), /QUJD/);
});
