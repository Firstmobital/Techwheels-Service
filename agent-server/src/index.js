// Techwheels AI OS execution server.
//   node src/index.js
// Claims tasks for the configured environments, runs them, keeps schedules,
// workflows, events and continuous agents moving, and reports its health.
import { endDmsSessions } from "./dmsLogin.js";
import { assertConfig, loadConfig } from "./config.js";
import { createSupabaseStore } from "./store.js";
import { channelReplier, runTask } from "./harness.js";
import { createClaudeAdapter } from "./adapters/claude.js";
import { createOpenAIAdapter } from "./adapters/openai.js";
import { createGeminiAdapter } from "./adapters/gemini.js";
import { createEngineAdapter } from "./adapters/engine.js";
import { createEdgeAccounts } from "./runtimes/accounts.js";
import { checkEdgeAccounts, tickEdgeOps } from "./runtimes/edgeOps.js";
import { ProviderError } from "./adapters/transcript.js";
import { tickContinuous, tickSchedules } from "./engines/scheduler.js";
import { advanceRun, tickWorkflows } from "./engines/workflows.js";
import { tickEvents } from "./engines/events.js";

export const VERSION = "1.0.0";

// Tables whose changes the database announces (DBL-0289); any other signal runs every check.
const SIGNAL_TABLES = new Set(["ai_os_tasks", "ai_os_events", "ai_os_workflow_runs", "ai_os_provider_ops", "ai_os_browser_commands", "ai_os_browser_sessions", "ai_os_schedules", "ai_control_agent_registry"]);
const PUMP_BACKUP_MS = 15_000;

export function createServer(cfg, store, overrides = {}) {
  const active = new Set();
  // Tasks this runner is executing: id → { agentId, title, live, progressAt }.
  // A per-task heartbeat tells the database they are alive; the last time each
  // one did something (tool call, model turn) lets it tell a stalled run apart.
  const running = new Map();
  const db = { downSince: null, lastError: null };
  const stats = { started_at: new Date().toISOString(), completed: 0, failed: 0, last_error: null };
  let stopping = false;
  const timers = [];
  let switchRuntime = null;
  let sleeper = null; // wake-on-work (src/wake.js); null = always polling
  let wakeChannel = null;
  const isAwake = () => !sleeper || sleeper.isAwake();
  // The database announces new work, so nothing is polled for it: not while
  // idle and not while a task runs.
  const signalled = () => !!sleeper && !!wakeChannel?.ready;
  let checkWork = () => {}; // looks for the next task now; set by start()

  // API-key accounts (serverless runner identity). Each agent's request is sent
  // with its own account's key, opened only here.
  const edge = overrides.edgeAccounts || createEdgeAccounts({
    store, hostId: cfg.edgeHostId,
    makeAdapter: overrides.makeAdapter || {
      claude_code: (apiKey) => createClaudeAdapter({ apiKey }),
      codex: (apiKey) => createOpenAIAdapter({ apiKey }),
      gemini: (apiKey) => createGeminiAdapter({ apiKey }),
      openai_api: (apiKey) => createOpenAIAdapter({ apiKey }),
    },
  });
  // Each call names the account whose key paid for it (usage per account).
  const viaAccount = (key) => ({
    name: key,
    async complete(req) {
      if (key === "openai_api" && !req.model) throw new ProviderError("Choose a model for this agent (AI OS → AI Employees): OpenAI API agents have no default model.");
      const { adapter, account } = await edge.resolve(req.agent || {}, key);
      const res = await adapter.complete(req);
      return { ...res, provider_account_id: account.id };
    },
  });
  let agentHost = null; // set by start() when AI_OS_AGENT_HOST=1

  const deps = {
    store,
    cfg,
    adapters: overrides.adapters || { claude: viaAccount("claude"), openai: viaAccount("openai"), gemini: viaAccount("gemini"), openai_api: viaAccount("openai_api") },
    cliAdapter: overrides.cliAdapter || null,
    engine: overrides.engine || ((opts) => createEngineAdapter(opts)),
    fetchImpl: overrides.fetchImpl,
    lookup: overrides.lookup,
    onChannelReply: channelReplier(store, cfg, { fetchImpl: overrides.fetchImpl, lookup: overrides.lookup }),
    stopping: () => stopping,
    onProgress: (taskId) => { const r = running.get(taskId); if (r) r.progressAt = new Date().toISOString(); },
    onWorkflowStep: async (runId) => {
      const run = await store.getRun(runId);
      if (run?.status === "running") await advanceRun(run, { store });
    },
  };

  async function pump() {
    if (stopping) return;
    const free = cfg.concurrency - active.size;
    if (free <= 0) return;
    const tasks = await store.claimTasks(cfg.runnerId, cfg.environments, free, agentHost?.hostId);
    if (tasks.length) sleeper?.touch();
    for (const task of tasks) {
      running.set(task.id, { agentId: task.agent_id, title: task.title, live: task.input?.live === true, progressAt: new Date().toISOString() });
      const p = runTask(task, deps)
        .then(async () => {
          const t = await store.getTask(task.id);
          if (t?.status === "completed") stats.completed++;
          else if (t?.status === "failed") stats.failed++;
        })
        .catch((err) => { stats.failed++; stats.last_error = String(err.message).slice(0, 300); console.error("[task]", task.id, err); })
        .finally(() => { active.delete(p); running.delete(task.id); sleeper?.touch(); checkWork(); }); // a free place: take the next task
      active.add(p);
    }
  }

  // API-key accounts: provider work (apply / check / test / log out) and the
  // periodic live check. Results are kept on the accounts; the runner row
  // carries a summary for System Health.
  let providerChecks = {};
  let edgePublished = false;
  async function serveEdgeAccounts() {
    if (!edgePublished) { await edge.publish(); edgePublished = true; }
    const settings = await store.getSettings();
    await tickEdgeOps({ store, edge, hostId: cfg.edgeHostId, settings });
  }
  async function refreshProviderChecks() {
    const settings = await store.getSettings();
    providerChecks = await checkEdgeAccounts({ store, edge, hostId: cfg.edgeHostId, settings });
    return providerChecks;
  }

  async function heartbeat(status = "online") {
    await store.heartbeat({
      id: cfg.runnerId, kind: cfg.runnerKind, environments: cfg.environments, version: VERSION,
      host: cfg.host || null, status, active_tasks: active.size, stats,
      capabilities: {
        api_accounts: Object.keys(providerChecks).length, agent_host: agentHost?.hostId || null,
        cli_runtimes: agentHost ? Object.fromEntries(Object.entries(agentHost.runtimes).filter(([, r]) => r.installed).map(([k, r]) => [k, r.version])) : undefined,
        switch: !!cfg.switchUrl || cfg.env?.AI_OS_SWITCH_ENABLED === "1", github: !!cfg.githubToken, concurrency: cfg.concurrency,
        mode: cfg.mode || "daemon", max_task_seconds: cfg.maxTaskSeconds || null,
        provider_checks: providerChecks,
      },
    });
  }

  // Per-task heartbeat. A failure means Supabase is unreachable: running tasks
  // cannot save their outcome meanwhile. When it is reachable again after a
  // real outage, the owners of the live bookings that were running are told,
  // so nobody assumes a booking finished cleanly.
  async function taskHeartbeat() {
    const beats = [...running].map(([id, r]) => ({ id, progress_at: r.progressAt }));
    try {
      if (beats.length) await store.taskHeartbeat(cfg.runnerId, beats);
      else if (db.downSince) await store.getSettings();
    } catch (err) {
      if (!db.downSince) db.downSince = Date.now();
      db.lastError = String(err.message).slice(0, 200);
      db.liveDuring = new Map([...(db.liveDuring || []), ...[...running].filter(([, r]) => r.live)]);
      throw err;
    }
    if (db.downSince) {
      const secs = Math.round((Date.now() - db.downSince) / 1000);
      const live = [...(db.liveDuring || new Map())];
      db.downSince = null; db.liveDuring = null;
      if (secs < (cfg.dbOutageSeconds ?? 60)) return;
      stats.last_db_outage = { at: new Date().toISOString(), seconds: secs, error: db.lastError };
      await store.log({ action: "runner.db_outage", entity_type: "runner", entity_id: cfg.runnerId, summary: `Supabase was unreachable for ${secs}s (${db.lastError})`.slice(0, 500), detail: { seconds: secs, live_tasks: live.map(([id]) => id) } }).catch(() => {});
      for (const [id, r] of live) {
        await store.notifyAgent?.(r.agentId, `ai_os.db_outage:${id}:${stats.last_db_outage.at.slice(0, 16)}`, `Booking run lost its database connection: ${String(r.title || "").slice(0, 120)}`,
          `Supabase was unreachable for ${secs} seconds while this live booking run was working. ${running.has(id) ? "The run is still going; watch it, and check the booking if it stops." : "The run has ended; check its result and the booking in the DMS before anything is redone."} Nothing is retried automatically.`,
          { kind: "ai_os_db_outage", seconds: secs }, id).catch(() => {});
      }
    }
  }

  // One bounded pass for serverless hosts (Supabase Edge Functions, cron jobs):
  // housekeeping, then run claimed tasks until the time budget is used. Tasks
  // that would outlive the budget save their progress and go back to the queue.
  // Kill switch: nothing is scheduled or executed while execution is disabled.
  let enabledCache = { at: 0, value: false };
  let enabledRead = null;
  async function executionEnabled() {
    if (Date.now() - enabledCache.at < 15_000) return enabledCache.value;
    // The loops of one sweep ask together: one request answers them all.
    enabledRead ||= store.getSettings().finally(() => { enabledRead = null; });
    const settings = await enabledRead;
    enabledCache = { at: Date.now(), value: settings?.execution_enabled === true };
    return enabledCache.value;
  }
  const whenEnabled = (fn) => async () => { if (await executionEnabled()) await fn(); };

  async function runOnce({ budgetMs = 120_000 } = {}) {
    const startedAt = Date.now();
    const yieldAt = startedAt + budgetMs;
    const report = { claimed: 0, completed: 0, failed: 0, yielded: 0, errors: [] };
    const step = async (name, fn) => {
      try { await fn(); } catch (err) { report.errors.push(`${name}: ${String(err.message).slice(0, 200)}`); }
    };
    await step("heartbeat", () => heartbeat());
    await step("recover", () => store.recoverStale(cfg.staleSeconds));
    // Provider account setup is administration, not agent work: it runs even with execution off.
    if (cfg.mode === "edge") await step("provider accounts", () => serveEdgeAccounts());
    enabledCache.at = 0;
    let enabled = false;
    await step("settings", async () => { enabled = await executionEnabled(); });
    if (!enabled) {
      report.disabled = true; report.ms = Date.now() - startedAt;
      stats.last_run = { at: new Date().toISOString(), ...report };
      await step("heartbeat", () => heartbeat());
      return report;
    }
    await step("providers", () => refreshProviderChecks());
    await step("schedules", () => tickSchedules({ store }));
    await step("continuous", () => tickContinuous({ store }));
    await step("events", () => tickEvents({ store, runnerId: cfg.runnerId }));
    await step("workflows", () => tickWorkflows({ store }));
    const runDeps = { ...deps, yieldAt };
    const lanes = Array.from({ length: Math.max(1, cfg.concurrency) }, async () => {
      // Only start a task when there is a realistic chance to make progress.
      while (Date.now() < yieldAt - (cfg.minTurnMs || 45_000)) {
        const [task] = await store.claimTasks(cfg.runnerId, cfg.environments, 1, agentHost?.hostId);
        if (!task) return;
        report.claimed++;
        active.add(task.id);
        try {
          await runTask(task, runDeps);
          const t = await store.getTask(task.id);
          if (t?.status === "completed") { report.completed++; stats.completed++; }
          else if (t?.status === "failed") { report.failed++; stats.failed++; }
          else if (t?.status === "queued") report.yielded++;
        } catch (err) {
          report.failed++; stats.failed++;
          report.errors.push(`task ${task.id}: ${String(err.message).slice(0, 200)}`);
        } finally { active.delete(task.id); }
      }
    });
    await Promise.all(lanes);
    await step("workflows", () => tickWorkflows({ store }));
    report.ms = Date.now() - startedAt;
    stats.last_run = { at: new Date().toISOString(), ...report, errors: report.errors.slice(0, 5) };
    await step("heartbeat", () => heartbeat());
    return report;
  }

  // Checks that look for work. Each runs when the database announces its kind
  // of work (`on`: the tables it reads) and once per sweep; `sweeps` holds them.
  const sweeps = [];
  const sweepOnce = () => Promise.all(sweeps.map((s) => s.run(true)));
  const announce = (reason) => {
    const all = reason === "settings" || !SIGNAL_TABLES.has(reason);
    return Promise.all(sweeps.filter((s) => all || s.on.includes(reason)).map((s) => s.run(true)));
  };

  // on: a check for work, run by these signals. While awake it also runs every
  // backupMs in case a signal was lost, or every idleFallbackMs while signals do
  // not work: a struggling database must not be polled harder. Asleep it does not
  // run. Only AI_OS_WAKE=0 polls every `ms`. idleMs: a slower pace while asleep.
  const drainTimers = []; // keep running tasks alive in the database while the server stops
  const every = (ms, name, fn, { on = null, backupMs = 60_000, idleMs = 0, whileStopping = false } = {}) => {
    let busy = false;
    let again = false; // announced while it was running: that pass may have missed it
    let lastRun = 0;
    const run = async (announced = false) => {
      if (stopping && !whileStopping) return;
      if (busy) { again ||= announced; return; }
      busy = true;
      try {
        do {
          const told = announced || again;
          again = false;
          lastRun = Date.now();
          try { await fn(told); } catch (err) {
            stats.last_error = `${name}: ${String(err.message).slice(0, 300)}`; console.error(`[${name}]`, err.message);
            if (on && told && signalled()) sleeper.touch(); // stay awake to try again
          }
        } while (again && !stopping);
      } finally { busy = false; }
    };
    if (on) sweeps.push({ run, on });
    (whileStopping ? drainTimers : timers).push(setInterval(() => {
      if (!isAwake() && (on || Date.now() - lastRun < idleMs)) return;
      if (on && sleeper && Date.now() - lastRun < (signalled() ? backupMs : Math.min(backupMs, cfg.idleFallbackMs))) return;
      run();
    }, ms));
    return run(true);
  };

  return {
    deps,
    stats,
    taskHeartbeat,
    running,
    runOnce,
    refreshProviderChecks,
    edge,
    get agentHost() { return agentHost; },
    async start() {
      // Something was started: stay awake to carry it through.
      const awakeIf = (n) => { if (n) sleeper?.touch(); };
      if (cfg.wake && (store.client || overrides.wakeChannel)) {
        const spec = overrides.wakeModule || "./wake.js";
        const mod = await import(/* @vite-ignore */ spec);
        const channelOf = overrides.wakeChannel || mod.createWakeChannel;
        sleeper = mod.createSleeper({
          busy: () => active.size > 0 || !!agentHost?.busy,
          sweep: sweepOnce,
          // Look back a little: work that came due between the last poll and
          // falling asleep would otherwise wait for the next sweep.
          nextDueAt: () => store.nextDueAt(new Date(Date.now() - Math.max(2 * PUMP_BACKUP_MS, 3 * cfg.pollMs))),
          signalsReady: () => !!wakeChannel?.ready,
          ping: () => wakeChannel?.ping(),
          idleAfterMs: cfg.idleAfterMs, sweepMs: cfg.idleSweepMs, fallbackMs: cfg.idleFallbackMs,
        });
        wakeChannel = channelOf({
          client: store.client, runnerId: cfg.runnerId,
          onWake: (reason) => {
            if (stopping) return;
            if (reason === "settings") enabledCache.at = 0;
            // Only the checks for this kind of work run; finding some keeps the
            // server awake. Work planned for later changes the next due time.
            announce(reason).then(() => { if (!reason.startsWith("ai_os_browser_")) return sleeper.replan(); });
          },
          // Signals sent while the connection was down are lost: look once.
          onReady: () => { if (!stopping) sweepOnce(); },
        });
      }
      // Agent host: the official agent CLIs, signed in to provider accounts.
      // A non-literal specifier keeps node-only code out of the Edge bundle.
      if (cfg.agentHost) {
        const spec = overrides.agentHostModule || "./runtimes/host.js";
        const mod = await import(/* @vite-ignore */ spec);
        agentHost = mod.createAgentHost({ cfg, store, env: cfg.env, ...(overrides.agentHostOptions || {}) });
        await agentHost.init();
        if (!cfg.environments.includes("agent_host")) cfg.environments.push("agent_host");
        const cliMod = await import(/* @vite-ignore */ overrides.accountsModule || "./runtimes/accounts.js");
        deps.cliAdapter = deps.cliAdapter || cliMod.createCliAdapter({ host: agentHost, store });
        every(2000, "provider ops", () => agentHost.tick(), { on: ["ai_os_provider_ops"] });
        every(60_000, "host publish", () => agentHost.publish(), { idleMs: 110_000 }); // the CRM shows a host offline after 3 minutes
        every(30 * 60_000, "account checks", () => agentHost.recheckAll());
        every(10 * 60_000, "account cleanup", () => agentHost.collectGarbage());
        // Persistent browsers: staff commands, live view and session state.
        const b = cfg.env?.AI_OS_BROWSER_URL && cfg.env?.BROWSER_HOST_TOKEN ? { url: cfg.env.AI_OS_BROWSER_URL.replace(/\/$/, ""), token: cfg.env.BROWSER_HOST_TOKEN } : null;
        if (b && store.client) {
          const supMod = await import(/* @vite-ignore */ overrides.browserSupervisorModule || "./browser/supervisor.js");
          const sup = supMod.createBrowserSupervisor({ db: store.client, conf: b, hostId: agentHost.hostId });
          // Its own pace while someone watches; it reads the database only when told to look.
          every(1500, "browser", async (announced) => awakeIf(await sup.tick({ look: announced || !sleeper || (sup.watched && !signalled()) })), { on: ["ai_os_browser_commands", "ai_os_browser_sessions"], backupMs: 0 });
        }
      }
      // Self-hosted inference servers, through the private AI gateway. Loaded
      // here only: the serverless runner cannot reach the private network.
      if (cfg.env?.AI_OS_INFERENCE_GATEWAY_URL || overrides.inferenceClient) {
        const mod = await import(/* @vite-ignore */ overrides.inferenceModule || "./runtimes/inference.js");
        const inference = mod.createInferenceHost({ cfg, store, edge, client: overrides.inferenceClient });
        deps.adapters.self_hosted = inference.adapter;
        if (!cfg.environments.includes("self_hosted")) cfg.environments.push("self_hosted");
        every(2000, "inference ops", async () => awakeIf(await inference.tick()), { on: ["ai_os_provider_ops"] });
        every(60_000, "inference host", () => inference.publish(), { idleMs: 110_000 });
        every(60_000, "inference health", () => inference.checkAll(), { idleMs: 230_000 }); // the CRM shows "not checked lately" after 5 minutes
      }
      if (cfg.env?.AI_OS_SERVE_API_ACCOUNTS === "1") {
        every(15_000, "api accounts", () => serveEdgeAccounts(), { on: ["ai_os_provider_ops"] });
      }
      await heartbeat();
      // The backup also starts a task that comes due, or whose DMS login gets free, while another one runs.
      const pumping = { on: ["ai_os_tasks", "ai_control_agent_registry"], backupMs: PUMP_BACKUP_MS };
      every(cfg.pollMs, "pump", pump, pumping);
      checkWork = () => sweeps.find((s) => s.on === pumping.on)?.run(true);
      every(cfg.heartbeatMs, "heartbeat", () => heartbeat(stopping ? "draining" : "online"), { idleMs: (cfg.idleHeartbeatMs || 0) - 1000, whileStopping: true });
      every(cfg.taskHeartbeatMs || 30_000, "task heartbeat", () => taskHeartbeat(), { whileStopping: true });
      if (cfg.env?.AI_OS_SERVE_API_ACCOUNTS === "1") {
        every(5 * 60_000, "providers", whenEnabled(() => refreshProviderChecks()));
      }
      every(cfg.schedulerMs, "schedules", whenEnabled(async () => awakeIf((await tickSchedules({ store })).length)), { on: ["ai_os_schedules"], backupMs: 0 });
      every(cfg.schedulerMs, "continuous", whenEnabled(async () => awakeIf((await tickContinuous({ store })).length)), { on: ["ai_control_agent_registry"] });
      every(cfg.pollMs * 2, "workflows", whenEnabled(() => tickWorkflows({ store })), { on: ["ai_os_workflow_runs", "ai_os_tasks"] });
      every(cfg.pollMs, "events", whenEnabled(async () => awakeIf(await tickEvents({ store, runnerId: cfg.runnerId }))), { on: ["ai_os_events"] });
      every(cfg.staleSeconds * 500, "recover", () => store.recoverStale(cfg.staleSeconds), { on: [], backupMs: 0 });
      // Queue watcher: new eligible rows → staff notification + read-only pre-check.
      if (store.client && cfg.env?.AI_OS_QUEUE_WATCH !== "0") {
        const watchMod = await import(/* @vite-ignore */ overrides.watchModule || "./watch.js");
        const watcher = watchMod.createQueueWatcher({ store, env: cfg.env });
        // It reads CRM tables, which send no signal: while an agent has a watch
        // it keeps its own pace even asleep. Without one it only joins the sweeps.
        every(Number(cfg.env?.AI_OS_QUEUE_WATCH_MS) || 60_000, "queue watch", () => (watcher.watching || isAwake() ? watcher.tick() : undefined));
        sweeps.push({ on: [], run: async () => { if (!watcher.watching) await watcher.tick().catch((err) => console.error("[queue watch]", err.message)); } });
      }
      // Switch bridge (Mode A). A non-literal specifier keeps it out of the
      // Edge bundle, which never calls start().
      if (cfg.env?.AI_OS_SWITCH_ENABLED === "1") {
        const spec = overrides.switchModule || "./switch/index.js";
        try {
          const mod = await import(/* @vite-ignore */ spec);
          switchRuntime = await mod.startSwitchBridges({ store, cfg, version: VERSION, ...(overrides.switchOptions || {}) });
        } catch (err) {
          stats.last_error = `switch: ${String(err.message).slice(0, 300)}`;
          console.error("[switch]", err.message);
        }
      }
      if (sleeper) {
        every(1000, "sleep", () => sleeper.tick());
        // Not awaited: without signals the server still sweeps every idleFallbackMs.
        Promise.resolve(wakeChannel.start()).catch((err) => console.warn("[wake]", err.message));
      }
      console.log(`[ai-os] runner ${cfg.runnerId} serving ${cfg.environments.join(", ")} (concurrency ${cfg.concurrency})`);
    },
    async stop() {
      stopping = true;
      timers.forEach(clearInterval);
      await wakeChannel?.stop().catch(() => {});
      await heartbeat("draining").catch(() => {});
      // Running tasks are finished, not cut off: a DMS step stopped half way leaves an unsaved row and an open session.
      // Only after the drain time are they cancelled; their DMS session is then still signed out below.
      const limit = Number(cfg.env?.AI_OS_DRAIN_SECONDS || 0) * 1000;
      let timer;
      if (active.size && limit > 0) await Promise.race([Promise.allSettled([...active]), new Promise((r) => { timer = setTimeout(r, limit); })]);
      clearTimeout(timer);
      agentHost?.cancelAll();
      await agentHost?.publish("offline").catch(() => {});
      await switchRuntime?.stop().catch(() => {});
      await Promise.allSettled([...active]);
      await endDmsSessions();
      drainTimers.forEach(clearInterval);
      await heartbeat("offline").catch(() => {});
    },
  };
}

if (typeof process !== "undefined" && process.argv?.[1] && import.meta.url === `file://${process.argv[1]}`) {
  const cfg = loadConfig();
  assertConfig(cfg);
  const server = createServer(cfg, createSupabaseStore(cfg));
  await server.start();
  for (const sig of ["SIGINT", "SIGTERM"]) {
    process.on(sig, async () => {
      console.log(`[ai-os] ${sig}: finishing ${"active"} tasks…`);
      await server.stop();
      process.exit(0);
    });
  }
}
