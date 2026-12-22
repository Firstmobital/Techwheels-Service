// Runs under both `node --test` and `vitest run`.
const { test } = globalThis.process?.env?.VITEST ? await import("vitest") : await import("node:test");
import assert from "node:assert/strict";
import { dispatchVerdict, failureVerdict, overallVerdict, providerStatus, queueVerdict, workerVerdict } from "./health.js";

const now = Date.parse("2026-12-15T12:00:00Z");
const ago = (min) => new Date(now - min * 60_000).toISOString();
const base = () => ({
  execution_enabled: true,
  dispatch: { pg_net: true, runner_key: true, runner_url_set: true, cron_job: true, last_kick_at: ago(1), recent_calls: [{ status_code: 202, at: ago(1) }], cron_runs: [] },
  workers: [{ id: "supabase-edge", status: "online", last_heartbeat_at: ago(1), capabilities: { gemini: true, provider_checks: { gemini: { ok: true, at: ago(10) } } } }],
  queue: { oldest_queued_at: null, events_backlog: 0 },
  last_24h: { failed: 0, completed: 10 },
  connectors: [],
});

test("healthy snapshot is ok everywhere", () => {
  const h = base();
  assert.equal(dispatchVerdict(h, now).state, "ok");
  assert.equal(workerVerdict(h, now).state, "ok");
  assert.equal(queueVerdict(h, now).state, "ok");
  assert.equal(failureVerdict(h).state, "ok");
});

test("a failing runner call marks dispatch down", () => {
  const h = base();
  h.dispatch.recent_calls = [{ status_code: 403, at: ago(1) }];
  assert.equal(dispatchVerdict(h, now).state, "down");
  h.dispatch.recent_calls = [{ status_code: null, timed_out: true, at: ago(1) }];
  assert.match(dispatchVerdict(h, now).reason, /timeout/);
});

test("execution off and missing configuration", () => {
  const h = base();
  h.execution_enabled = false;
  assert.equal(dispatchVerdict(h, now).state, "off");
  assert.equal(workerVerdict(h, now).state, "off");
  const h2 = base();
  h2.dispatch.runner_key = false;
  assert.match(dispatchVerdict(h2, now).reason, /runner key/);
});

test("stale heartbeat, stuck queue and failure rate", () => {
  const h = base();
  h.workers[0].last_heartbeat_at = ago(10);
  assert.equal(workerVerdict(h, now).state, "down");
  h.queue.oldest_queued_at = ago(30);
  assert.equal(queueVerdict(h, now).state, "warn");
  h.last_24h = { failed: 5, completed: 5 };
  assert.equal(failureVerdict(h).state, "down");
  assert.equal(overallVerdict([{ state: "ok" }, { state: "warn" }]), "warn");
  assert.equal(overallVerdict([{ state: "off" }, { state: "off" }]), "off");
});

test("provider status comes from AI OS accounts", () => {
  const accounts = [
    { runtime: "gemini", status: "signed_in", last_test_ok: true, last_test_at: ago(10) },
    { runtime: "codex", status: "expired" },
    { runtime: "codex", status: "signed_out" },
    { runtime: "claude_code", status: "signing_in" },
    { runtime: "cursor", status: "signed_out" },
    { runtime: "copilot", status: "signed_in", last_test_ok: false, last_test_at: ago(2) },
  ];
  const p = Object.fromEntries(providerStatus(accounts, { gemini: { label: "Gemini CLI" } }).map((x) => [x.key, x]));
  assert.equal(p.gemini.state, "ok");
  assert.equal(p.gemini.label, "Gemini CLI");
  assert.equal(p.codex.state, "down");
  assert.equal(p.codex.accounts, 1);
  assert.equal(p.claude_code.state, "warn");
  assert.equal(p.cursor.state, "off");
  assert.equal(p.copilot.state, "warn");
  assert.deepEqual(providerStatus([]), []);
});
