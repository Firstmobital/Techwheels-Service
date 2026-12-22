// Coarse classification of provider errors and the cadence of live checks of
// AI OS's API-key accounts (src/runtimes/edgeOps.js). Only a coarse error kind
// is stored, never the provider's message.
export function errorKind(err) {
  const status = Number(err?.status);
  if (status === 401 || status === 403) return "auth";
  if (status === 404) return "model_not_found";
  if (status === 429) return "rate_limited";
  if (status === 400) return "bad_request";
  if (status >= 500) return "overloaded";
  if (err?.name === "TimeoutError" || err?.name === "AbortError") return "timeout";
  if (/fetch failed|ENOTFOUND|ECONN|network/i.test(String(err?.message))) return "network";
  return "other";
}

export function checkDue(previous, now, { okEveryMs = 30 * 60_000, failEveryMs = 5 * 60_000 } = {}) {
  if (!previous?.at) return true;
  const age = now - new Date(previous.at).getTime();
  return !Number.isFinite(age) || age >= (previous.ok ? okEveryMs : failEveryMs);
}
