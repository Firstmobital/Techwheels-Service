// Usage pricing for budgets. Prices come from the shared table; provider model
// names are normalised (dated snapshots, provider prefixes) and anything still
// unknown is charged at the most expensive known rate, never $0.
import { MODEL_PRICES, costUsd } from "../../src/lib/aiOs/policy.js";

export function normaliseModel(name, prices = MODEL_PRICES) {
  if (!name) return null;
  let m = String(name).trim().toLowerCase();
  m = m.replace(/^models\//, "").replace(/^(us|eu|apac|global)\.anthropic\./, "").replace(/^anthropic[./]/, "").replace(/^openai\//, "").replace(/^google\//, "");
  m = m.replace(/\[[^\]]*\]$/, "").replace(/@.*$/, "").replace(/-v\d+(:\d+)?$/, "");
  if (prices[m]) return m;
  const candidates = [
    m.replace(/-latest$/, ""),
    m.replace(/-\d{4}-\d{2}-\d{2}$/, ""),
    m.replace(/-\d{8}$/, ""),
    m.replace(/-(preview|exp)(-[\w-]+)?$/, ""),
  ];
  for (const c of candidates) if (prices[c]) return c;
  return null;
}

export function maxRate(prices = MODEL_PRICES) {
  // Pro-tier models are priced when named, but an unknown model is not
  // assumed to be one.
  const all = Object.values(prices).filter((p) => !p.premium);
  return {
    input: Math.max(...all.map((p) => p.input)),
    output: Math.max(...all.map((p) => p.output)),
    cacheRead: Math.max(...all.map((p) => p.cacheRead ?? p.input)),
  };
}

// Prices one model call. The requested model is authoritative; the returned
// name is also priced and the higher of the two is used (a fallback to a more
// expensive model is not under-charged). Returns { cost, priced, model }.
export function priceUsage(requested, returned, usage = {}, prices = MODEL_PRICES) {
  const keys = [normaliseModel(requested, prices), normaliseModel(returned, prices)].filter(Boolean);
  if (!keys.length) {
    return { ...costUsd("__unknown__", usage, { __unknown__: maxRate(prices) }), priced: false, model: requested || returned || null };
  }
  let best = { cost: -1 };
  for (const k of keys) {
    const c = costUsd(k, usage, prices);
    if (c.cost > best.cost) best = { ...c, model: k };
  }
  return best;
}
