// Runtime configuration from environment variables. Secrets stay in the
// environment; the database only ever stores variable *names*.
import crypto from "node:crypto";

const list = (v, d) => (v ? v.split(",").map((s) => s.trim()).filter(Boolean) : d);
const int = (v, d) => (Number.isFinite(Number(v)) && v !== "" && v != null ? Number(v) : d);

export function loadConfig(env = globalThis.process?.env || {}) {
  const cfg = {
    supabaseUrl: env.SUPABASE_URL,
    serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY,
    // Each long-running process gets its own instance id, so stale recovery can
    // tell a restarted process from the one that claimed a task. Serverless
    // hosts (the Supabase Edge runner) set AI_OS_RUNNER_ID explicitly and rely on
    // max_task_seconds for recovery instead.
    runnerId: (env.AI_OS_RUNNER_ID || `tw-${env.HOSTNAME || "runner"}-${crypto.randomBytes(4).toString("hex")}`).slice(0, 80),
    host: env.HOSTNAME || null,
    mode: env.AI_OS_RUNNER_MODE || "daemon",
    maxTaskSeconds: int(env.AI_OS_MAX_TASK_SECONDS, null),
    minTurnMs: int(env.AI_OS_MIN_TURN_MS, 45000),
    runnerKind: env.AI_OS_RUNNER_KIND || "techwheels_runner",
    // Agent execution environments this server serves.
    environments: list(env.AI_OS_ENVIRONMENTS, ["techwheels_runner", "crm_native"]),
    concurrency: int(env.AI_OS_CONCURRENCY, 4),
    pollMs: int(env.AI_OS_POLL_MS, 3000),
    heartbeatMs: int(env.AI_OS_HEARTBEAT_MS, 15000),
    staleSeconds: int(env.AI_OS_STALE_SECONDS, 120),
    schedulerMs: int(env.AI_OS_SCHEDULER_MS, 30000),
    // Wake-on-work (src/wake.js): no polling while there is nothing to do.
    // AI_OS_WAKE=0 goes back to constant polling.
    wake: env.AI_OS_WAKE !== "0",
    idleAfterMs: int(env.AI_OS_IDLE_AFTER_MS, 60_000),
    idleSweepMs: int(env.AI_OS_IDLE_SWEEP_MS, 5 * 60_000),
    // Used while the database's signals do not arrive.
    idleFallbackMs: int(env.AI_OS_IDLE_FALLBACK_MS, 15_000),
    // Below the 60 s after which the CRM shows a runner as degraded.
    idleHeartbeatMs: int(env.AI_OS_IDLE_HEARTBEAT_MS, 45_000),
    // AI provider credentials are AI OS's own accounts (AI OS → AI Providers),
    // never the CRM's ANTHROPIC_API_KEY / OPENAI_API_KEY / GEMINI_API_KEY.
    // API-key accounts belong to the serverless runner's host identity.
    edgeHostId: env.AI_OS_EDGE_HOST_ID || "supabase-edge",
    // Agent host: runs the official agent CLIs signed in to provider accounts.
    agentHost: env.AI_OS_AGENT_HOST === "1",
    // Switch (or any engine implementing docs/ai-os-platform/EXECUTION_ENGINE_CONTRACT.md).
    switchUrl: env.AI_OS_SWITCH_URL,
    switchToken: env.AI_OS_SWITCH_TOKEN,
    githubToken: env.AI_OS_GITHUB_TOKEN,
    env,
  };
  return cfg;
}

export function assertConfig(cfg) {
  const missing = [];
  if (!cfg.supabaseUrl) missing.push("SUPABASE_URL");
  if (!cfg.serviceRoleKey) missing.push("SUPABASE_SERVICE_ROLE_KEY");
  if (missing.length) throw new Error(`Missing required environment: ${missing.join(", ")}`);
}

// Connector / engine secrets: only AI_OS_SECRET_* variables can ever be read,
// so a misconfigured connector cannot exfiltrate the service-role key.
export function readSecret(env, name) {
  if (!name) return undefined;
  if (!/^AI_OS_SECRET_[A-Z0-9_]{1,60}$/.test(name)) throw new Error(`Refusing to read secret "${name}": must start with AI_OS_SECRET_`);
  return env[name];
}
