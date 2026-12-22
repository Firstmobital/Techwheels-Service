// Agent permission and cost policy, shared by the UI (to explain) and the
// execution server (to enforce). The server is the enforcement point.

// USD per million tokens. Claude prices are Anthropic first-party list prices;
// others are list prices at the time of writing — update here when they change.
export const MODEL_PRICES = {
  "claude-fable-5-2": { input: 8, output: 40, cacheRead: 0.2 },
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01 },
  "gpt-5": { input: 1.25, output: 10, cacheRead: 0.125 },
  "gpt-5-codex": { input: 1.25, output: 10, cacheRead: 0.125 },
  "gpt-5-mini": { input: 0.25, output: 2, cacheRead: 0.025 },
  // OpenAI API, Standard tier, short context (≤272K input tokens), USD per 1M
  // tokens. Source: OpenAI's official pricing page
  // (developers.openai.com/api/docs/pricing), read 18 Dec 2026.
  "gpt-6.3-astra": { input: 8, output: 40, cacheRead: 0.4 },
  "gpt-6.2-astra": { input: 8, output: 40, cacheRead: 0.4 },
  "gpt-6-astra": { input: 10, output: 50, cacheRead: 1 },
  "gpt-6.2-sol": { input: 2, output: 10, cacheRead: 0.1 },
  "gpt-6.1-sol": { input: 2, output: 10, cacheRead: 0.1 },
  "gpt-6-sol": { input: 2, output: 10, cacheRead: 0.2 },
  "gpt-6.1-terra": { input: 1, output: 5, cacheRead: 0.05 },
  "gpt-6-luna": { input: 0.1, output: 0.5, cacheRead: 0.01 },
  "gpt-5.6-sol": { input: 5, output: 30, cacheRead: 0.5 },
  "gpt-5.6-terra": { input: 2, output: 12, cacheRead: 0.2 },
  "gpt-5.6-luna": { input: 0.2, output: 1.2, cacheRead: 0.02 },
  "gpt-5.5": { input: 5, output: 30, cacheRead: 0.5 },
  "gpt-5.4": { input: 2.5, output: 15, cacheRead: 0.25 },
  "gpt-5.4-mini": { input: 0.75, output: 4.5, cacheRead: 0.075 },
  "gpt-5.4-nano": { input: 0.2, output: 1.25, cacheRead: 0.02 },
  "gpt-5.2": { input: 1.75, output: 14, cacheRead: 0.175 },
  "gpt-5.1": { input: 1.25, output: 10, cacheRead: 0.125 },
  "gpt-4.1": { input: 2, output: 8, cacheRead: 0.5 },
  "gpt-4.1-mini": { input: 0.4, output: 1.6, cacheRead: 0.1 },
  "gpt-4o": { input: 2.5, output: 10, cacheRead: 1.25 },
  "gpt-4o-mini": { input: 0.15, output: 0.6, cacheRead: 0.075 },
  // Pro models (no cached-input rate). Kept out of the "unknown model" rate.
  "gpt-5.5-pro": { input: 30, output: 180, premium: true },
  "gpt-5.4-pro": { input: 30, output: 180, premium: true },
  "gpt-5.2-pro": { input: 21, output: 168, premium: true },
  "gemini-2.5-pro": { input: 1.25, output: 10, cacheRead: 0.31 },
  "gemini-2.5-flash": { input: 0.3, output: 2.5, cacheRead: 0.075 },
};

export function costUsd(model, usage = {}, prices = MODEL_PRICES) {
  const p = prices[model];
  if (!p) return { cost: 0, priced: false };
  const input = Math.max(0, Number(usage.input_tokens) || 0);
  const output = Math.max(0, Number(usage.output_tokens) || 0);
  const cached = Math.max(0, Number(usage.cache_read_tokens) || 0);
  const cost = (input * p.input + output * p.output + cached * (p.cacheRead ?? p.input)) / 1_000_000;
  return { cost: Math.round(cost * 1e6) / 1e6, priced: true };
}

export function budgetState(spentUsd, budgetUsd) {
  const budget = Number(budgetUsd);
  const spent = Number(spentUsd) || 0;
  if (!Number.isFinite(budget) || budget <= 0) return { state: "exceeded", ratio: 1, pct: 100 };
  const ratio = spent / budget;
  return { state: ratio >= 1 ? "exceeded" : ratio >= 0.8 ? "warning" : "ok", ratio, pct: Math.round(ratio * 100) };
}

export function hasOperation(agent, op) {
  return (agent?.access?.operations || []).includes(op);
}

export function needsApproval(agent, op) {
  return (agent?.approval_required || []).includes(op);
}

// Decide what happens when an agent attempts an operation.
// Returns { allowed: false, reason } | { allowed: true, approval: boolean }
export function checkOperation(agent, op) {
  if (!hasOperation(agent, op)) return { allowed: false, reason: `Operation "${op}" is not granted to ${agent?.name || "this agent"}.` };
  return { allowed: true, approval: needsApproval(agent, op) };
}

export function checkDelegation(agent, targetId, depth, maxDepth) {
  if (!hasOperation(agent, "delegate")) return { allowed: false, reason: "Delegation is not granted to this agent." };
  if (!(agent.can_delegate_to || []).includes(targetId)) return { allowed: false, reason: "This agent may not delegate to the requested agent." };
  if (depth + 1 > maxDepth) return { allowed: false, reason: `Delegation depth limit (${maxDepth}) reached.` };
  return { allowed: true };
}

export function checkMessaging(agent, targetId) {
  if (!hasOperation(agent, "message")) return { allowed: false, reason: "Agent messaging is not granted to this agent." };
  if (!(agent.can_message || []).includes(targetId)) return { allowed: false, reason: "This agent may not message the requested agent." };
  return { allowed: true };
}

// Branch scope: branch names; an empty list means "all branches"; null-safe.
// (The service CRM stores the branch name on each row, not a location id.)
export function branchScope(agent) {
  const b = agent?.access?.branches;
  return Array.isArray(b) && b.length ? b.map((x) => String(x ?? "").trim()).filter(Boolean) : null;
}

export function moduleAllowed(agent, module) {
  return hasOperation(agent, "read") && (agent?.access?.modules || []).includes(module);
}

// Live status shown on the dashboard.
export function runnerHealth(runner, now = Date.now(), staleMs = 60_000) {
  if (!runner) return "offline";
  if (runner.status === "offline") return "offline";
  const age = now - new Date(runner.last_heartbeat_at).getTime();
  if (age > staleMs * 2) return "offline";
  if (age > staleMs) return "degraded";
  return runner.status === "draining" ? "draining" : "online";
}

// Normalises the ai_os_month_spend() RPC result: { month_start, org_usd, agents: { id: usd } }.
export function monthSpend(data) {
  const agents = new Map();
  for (const [id, usd] of Object.entries(data?.agents || {})) agents.set(id, Number(usd) || 0);
  return { monthStart: data?.month_start || null, org: Number(data?.org_usd) || 0, agents, of: (id) => agents.get(id) || 0 };
}
