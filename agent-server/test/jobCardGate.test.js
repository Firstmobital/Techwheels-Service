// What the runner does with the DMS check of a reported job card (jobCardProof.js), for our own servers and for every other provider.
import "./scopedTables.js";
import test from "node:test";
import assert from "node:assert/strict";
import { runTask } from "../src/harness.js";
import { createMemoryStore } from "./memoryStore.js";

const SAID = "RESULT: EXISTS\nREG: RJ1\nCHASSIS: M1\nSR: SR-1\nJC: JC-1\nSIGNED_OUT: yes\nREASON:";
async function run(env, proofs, { mode = "enforce", says = [SAID] } = {}) {
  const agent = { id: "a1", name: "JC", slug: "jc", provider: env === "self_hosted" ? "Self-Hosted AI / Ollama" : "Codex", execution_environment: env, model: "m", status: "idle", instructions: "i", access: {}, engine_config: {}, max_turns: 20, timeout_seconds: 600, monthly_budget_usd: 5, can_message: [], can_delegate_to: [] };
  const store = createMemoryStore({ agents: [agent] }); store._s.settings.job_card_proof = mode; let asked = 0; const seen = [];
  await store.insertTask({ title: "t", instruction: SAID, input: { subject: "pv-jc:1", reg: "RJ1" }, kind: "task", agent_id: "a1", max_attempts: 1, created_at: new Date().toISOString() });
  const [t] = await store.claimTasks("r", [env], 1);
  await runTask(t, { store, cfg: { env: {} }, runnerId: "r", wait: async () => {}, proveJobCard: async () => proofs[Math.min(asked++, proofs.length - 1)],
    adapters: { [env === "self_hosted" ? env : "openai"]: { async complete(r) { seen.push(r.transcript.at(-1)?.text || r.transcript.at(-1)?.content || JSON.stringify(r.transcript.at(-1))); return { text: says[Math.min(seen.length - 1, says.length - 1)], toolCalls: [], model: "m", usage: { input_tokens: 0, output_tokens: 0, cost_usd: 0 } }; } } } });
  const end = await store.getTask(t.id); if (process.env.SHOW) console.log(end.status, end.error);
  return { task: await store.getTask(t.id), log: store._s.activity.map((a) => a.action), seen, asked };
}
for (const env of ["self_hosted", "api"]) {
  test(`${env}: a proven number is completed with the proof; a wrong one goes back with what the DMS shows`, async () => {
    const ok = await run(env, [{ wrong: "the DMS shows no job card for SR-1, not JC-1" }, { ok: { sr: "SR-1", jc: "JC-1" } }]);
    assert.equal(ok.task.status, "completed"); assert.deepEqual(ok.task.result.verified, { sr: "SR-1", jc: "JC-1" });
    assert.match(ok.seen[1], /checked in the DMS and refused: the DMS shows no job card for SR-1/);
    assert.ok(ok.log.includes("job_card.refused") && ok.log.includes("job_card.verified"));
    const bad = await run(env, [{ wrong: "no" }]);
    assert.equal(bad.task.status, "failed"); assert.equal(bad.asked, 3); assert.match(bad.task.error, /not right in the DMS.*Nothing was saved/);
  });
}
test("a check that could not be done never counts as proof", async () => {
  const own = await run("self_hosted", [{ unable: "busy" }]);
  assert.equal(own.task.status, "failed"); assert.match(own.task.error, /could not be checked/);
  assert.equal((await run("api", [{ unable: "busy" }])).task.status, "failed");
  const other = await run("api", [{ unable: "busy" }], { mode: "observe" });
  assert.equal(other.task.status, "completed"); assert.equal(other.task.result.verified, undefined); assert.ok(other.log.includes("job_card.unverified"));
});
test("observe: a successful Cursor run ends as before, whatever the check says or when it breaks", async () => {
  for (const p of [{ wrong: "x" }, { unable: "x" }, { ok: { sr: "SR-1", jc: "JC-1" } }]) {
    const r = await run("api", [p], { mode: "observe" }); assert.deepEqual([r.task.status, r.task.output, r.asked], ["completed", SAID, 1]);
  }
  assert.ok((await run("api", [{ wrong: "x" }], { mode: "observe" })).log.includes("job_card.mismatch"));
});
test("only the same wrong report counts: a changed report or a new reason of the DMS starts fresh", async () => {
  const say = (jc) => SAID.replace("JC-1", jc);
  const fixed = await run("self_hosted", [{ wrong: "a" }, { wrong: "b" }, { wrong: "c" }, { wrong: "d" }, { ok: { sr: "SR-1", jc: "JC-9" } }], { says: [say("JC-2"), say("JC-3"), say("JC-4"), say("JC-5"), say("JC-9")] });
  assert.equal(fixed.task.status, "completed"); assert.equal(fixed.asked, 5);
  const late = await run("self_hosted", [{ wrong: "no job card yet" }, { wrong: "no job card yet" }, { wrong: "now it shows another" }, { ok: { sr: "SR-1", jc: "JC-1" } }]);
  assert.equal(late.task.status, "completed");
  const same = await run("self_hosted", [{ wrong: "a" }]); assert.deepEqual([same.task.status, same.asked], ["failed", 3]);
});
