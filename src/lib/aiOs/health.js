// Turns the ai_os_system_health() snapshot into per-area verdicts for the
// System Health page. Pure functions so they can be unit tested.

const MIN = 60_000;

export function ageMs(ts, now = Date.now()) {
  if (!ts) return Infinity;
  const t = new Date(ts).getTime();
  return Number.isFinite(t) ? Math.max(0, now - t) : Infinity;
}

// "ok" | "warn" | "down" | "off" with a human reason.
export function dispatchVerdict(h, now = Date.now()) {
  const d = h?.dispatch || {};
  if (!h?.execution_enabled) return { state: "off", reason: "Execution is switched off in Settings." };
  if (!d.pg_net || !d.runner_key || !d.runner_url_set) {
    const missing = [!d.pg_net && "pg_net", !d.runner_key && "runner key", !d.runner_url_set && "runner URL"].filter(Boolean).join(", ");
    return { state: "down", reason: `Dispatch is not configured (missing: ${missing}).` };
  }
  if (!d.cron_job) return { state: "warn", reason: "The every-minute cron tick is missing; work only starts when something is queued." };
  const calls = d.recent_calls || [];
  const last = calls[0];
  if (last && (last.timed_out || last.error || !(last.status_code >= 200 && last.status_code < 300))) {
    return { state: "down", reason: `Last call to the execution server failed (${last.status_code || (last.timed_out ? "timeout" : "error")}${last.error ? `: ${last.error}` : ""}).` };
  }
  const failedCron = (d.cron_runs || []).find((r) => r.status === "failed");
  if (failedCron && ageMs(failedCron.start, now) < 10 * MIN) return { state: "warn", reason: `A recent cron tick failed: ${failedCron.message || "unknown error"}` };
  if (ageMs(d.last_kick_at, now) > 5 * MIN) return { state: "warn", reason: "The execution server has not been started in the last 5 minutes." };
  return { state: "ok", reason: last ? `Execution server answered ${last.status_code}.` : "Dispatch configured." };
}

export function workerVerdict(h, now = Date.now()) {
  const workers = h?.workers || [];
  const healthy = workers.filter((w) => w.status === "online" && ageMs(w.last_heartbeat_at, now) < 3 * MIN);
  if (!h?.execution_enabled) return { state: "off", reason: "Execution is switched off.", healthy: healthy.length, total: workers.length };
  if (!workers.length) return { state: "down", reason: "No execution worker has ever reported in.", healthy: 0, total: 0 };
  if (!healthy.length) return { state: "down", reason: "No worker has sent a heartbeat in the last 3 minutes.", healthy: 0, total: workers.length };
  return { state: "ok", reason: `${healthy.length} of ${workers.length} worker(s) reporting.`, healthy: healthy.length, total: workers.length };
}

const USABLE = new Set(["signed_in", "unconfirmed"]);
const PENDING = new Set(["pending", "signing_in"]);

// Provider status from the AI OS provider accounts (AI Providers section), one
// entry per runtime that has at least one account. A runtime is "ok" when some
// account is signed in and its last test (if any) passed, "warn" while signing
// in or unconfirmed, "down" when every account has failed or expired.
export function providerStatus(accounts = [], runtimes = {}) {
  const by = new Map();
  for (const a of accounts || []) {
    if (!by.has(a.runtime)) by.set(a.runtime, []);
    by.get(a.runtime).push(a);
  }
  return [...by.entries()].map(([key, list]) => {
    const live = list.filter((a) => a.status !== "signed_out");
    const good = live.filter((a) => a.status === "signed_in" && a.last_test_ok !== false);
    const usable = live.filter((a) => USABLE.has(a.status));
    const state = !live.length ? "off" : good.length ? "ok" : usable.length || live.some((a) => PENDING.has(a.status)) ? "warn" : "down";
    const tested = live.filter((a) => a.last_test_at).sort((x, y) => Date.parse(y.last_test_at) - Date.parse(x.last_test_at))[0] || null;
    return { key, label: runtimes[key]?.label || key, accounts: live.length, signedIn: usable.length, state, lastTest: tested };
  });
}

export function failureVerdict(h) {
  const failed = Number(h?.last_24h?.failed) || 0;
  const completed = Number(h?.last_24h?.completed) || 0;
  if (!failed) return { state: "ok", reason: "No failed tasks in the last 24 hours." };
  const rate = failed / Math.max(1, failed + completed);
  return { state: rate > 0.25 ? "down" : "warn", reason: `${failed} failed task(s) in the last 24 hours (${Math.round(rate * 100)}% of finished).` };
}

export function queueVerdict(h, now = Date.now()) {
  const q = h?.queue || {};
  const oldest = ageMs(q.oldest_queued_at, now);
  if (oldest !== Infinity && oldest > 15 * MIN && h?.execution_enabled) return { state: "warn", reason: `A task has been waiting in the queue for ${Math.round(oldest / MIN)} minutes.` };
  const backlog = Number(q.events_backlog) || 0;
  if (backlog > 100) return { state: "warn", reason: `${backlog} events not yet processed.` };
  return { state: "ok", reason: "Queue is moving." };
}

export function integrationsVerdict(h) {
  const enabled = (h?.connectors || []).filter((c) => c.enabled);
  const broken = enabled.filter((c) => c.status === "error");
  if (broken.length) return { state: "down", reason: `${broken.map((c) => c.name).join(", ")} reporting errors.` };
  return { state: "ok", reason: `${enabled.length} enabled integration(s), none reporting errors.` };
}

export function overallVerdict(parts) {
  const states = parts.map((p) => p.state);
  if (states.includes("down")) return "down";
  if (states.includes("warn")) return "warn";
  if (states.every((s) => s === "off")) return "off";
  return "ok";
}
