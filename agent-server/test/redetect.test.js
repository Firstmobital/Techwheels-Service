// A CLI missed when the agent host starts (slow during a machine boot) is found
// again without a restart; one that is really absent stays away quietly.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { createAgentHost } from "../src/runtimes/host.js";
import { PROFILES } from "../src/runtimes/profiles.js";
import { createMemoryStore } from "./memoryStore.js";

const CURSOR_ACCT = "aaaaaaaa-0000-4000-8000-000000000011";
const CLAUDE_ACCT = "aaaaaaaa-0000-4000-8000-000000000012";

// `behaviour[bin]`: "hang" never answers, "absent" is ENOENT, a number is an
// exit code, anything else answers. No pid, so nothing real is ever signalled.
function setup(behaviour) {
  const calls = [];
  const lines = [];
  const spawnImpl = (file, args) => {
    calls.push(`${file} ${args.join(" ")}`);
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() });
    const how = behaviour[file];
    if (how === "hang") return child;
    setImmediate(() => {
      if (how === "absent") return child.emit("error", Object.assign(new Error(`spawn ${file} ENOENT`), { code: "ENOENT" }));
      if (typeof how === "number") return child.emit("close", how);
      child.stdout.emit("data", args[0] === "--version" ? "9.9.9\n" : "Logged in as staff@example.com\n");
      child.emit("close", 0);
    });
    return child;
  };
  const store = createMemoryStore({});
  const host = createAgentHost({
    cfg: {}, store, spawnImpl, versionTimeoutMs: 50,
    profiles: { claude_code: PROFILES.claude_code, cursor: PROFILES.cursor },
    dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "aios-redetect-")),
    env: { PATH: "/usr/bin:/bin", AI_OS_HOST_ID: "host-test" },
    log: { log: (m) => lines.push(m), warn: (m) => lines.push(m) },
  });
  const account = (a) => store._s.accounts.push({ host_id: "host-test", auth_method: "browser", label: a.runtime, ...a });
  return { host, store, calls, lines, account, row: () => store._s.hosts.find((h) => h.id === "host-test") };
}
const about = (lines, re) => lines.filter((l) => re.test(l));

test("a CLI that timed out at startup is found later, published, and its accounts re-checked", async () => {
  const behaviour = { "cursor-agent": "hang" };
  const { host, store, calls, lines, account, row } = setup(behaviour);
  account({ id: CURSOR_ACCT, runtime: "cursor", status: "signed_in" });
  account({ id: CLAUDE_ACCT, runtime: "claude_code", status: "signed_in" });
  await host.init();
  assert.deepEqual(row().runtimes.cursor, { installed: false });
  assert.equal(about(lines, /cursor .*timed out/).length, 1);
  assert.equal(about(lines, /binary not found/).length, 0, "a timeout is not reported as a missing binary");

  await host.recheckAll();
  const cursor = () => store._s.accounts.find((a) => a.id === CURSOR_ACCT);
  assert.equal(cursor().status, "failed");
  assert.match(cursor().status_detail, /not installed/);

  await host.redetectMissing(); // still slow
  assert.equal(row().runtimes.cursor.installed, false);
  assert.equal(about(lines, /timed out/).length, 1, "the same reason is logged once");

  behaviour["cursor-agent"] = "ok";
  calls.length = 0;
  const claudeBefore = structuredClone(store._s.accounts.find((a) => a.id === CLAUDE_ACCT));
  await host.redetectMissing();
  assert.deepEqual(row().runtimes.cursor, { installed: true, version: "9.9.9" });
  assert.equal(host.runtimes.cursor.installed, true);
  assert.deepEqual([cursor().status, cursor().status_detail, cursor().identity], ["signed_in", null, "staff@example.com"]);
  assert.deepEqual(calls, ["cursor-agent --version", "cursor-agent status"], "the CLI found at startup is not run");
  assert.deepEqual(store._s.accounts.find((a) => a.id === CLAUDE_ACCT), claudeBefore);

  calls.length = 0;
  await host.redetectMissing();
  assert.deepEqual(calls, [], "nothing is missing any more");
});

test("a CLI that is really absent stays not installed, logged once, without database writes", async () => {
  const { host, store, calls, lines, account, row } = setup({ "cursor-agent": "absent" });
  account({ id: CURSOR_ACCT, runtime: "cursor", status: "failed" });
  await host.init();
  const logged = lines.length;
  const before = structuredClone([row(), store._s.accounts]);
  calls.length = 0;
  for (let i = 0; i < 5; i++) await host.redetectMissing();
  assert.deepEqual(calls, Array(5).fill("cursor-agent --version"));
  assert.equal(host.runtimes.cursor.installed, false);
  assert.equal(about(lines, /cursor .*binary not found/).length, 1);
  assert.equal(about(lines, /timed out/).length, 0);
  assert.equal(lines.length, logged, "the retries log nothing");
  assert.deepEqual([row(), store._s.accounts], before);
});

test("a changed reason is logged; a failed publish is tried again on the next pass", async () => {
  const behaviour = { "cursor-agent": "hang" };
  const { host, store, lines, account } = setup(behaviour);
  account({ id: CURSOR_ACCT, runtime: "cursor", status: "failed" });
  await host.init();
  behaviour["cursor-agent"] = 127;
  await host.redetectMissing();
  assert.equal(about(lines, /version check failed: exit code 127/).length, 1);

  behaviour["cursor-agent"] = "ok";
  const upsert = store.upsertHost;
  store.upsertHost = async () => { throw new Error("database down"); };
  await assert.rejects(host.redetectMissing(), /database down/);
  store.upsertHost = upsert;
  await host.redetectMissing();
  assert.equal(store._s.hosts[0].runtimes.cursor.installed, true);
  assert.equal(store._s.accounts[0].status, "signed_in");
});

test("a CLI found while the host stops does not put the host back online", async () => {
  const behaviour = { "cursor-agent": "hang" };
  const { host, row } = setup(behaviour);
  await host.init();
  behaviour["cursor-agent"] = "ok";
  const pass = host.redetectMissing();
  host.cancelAll();
  await host.publish("offline");
  await pass;
  assert.equal(row().status, "offline");
});
