/** Transient runner / DMS infrastructure failures — auto-retry estimates, do not send to staff. */
export function isEstimateInfraError(error) {
  const e = String(error || "");
  return /execution server stopped|stalled waiting on the ai|returned no result|timed out after \d+s|estimate run stalled|turns without a final answer|without save_estimate_draft/i.test(e);
}

// How long a task waits before it goes on by itself, by how often it already waited. Then a person is asked.
const DEFER_MINUTES = [2, 5, 10, 15, 20, 30, 30, 60, 60, 60];
export const deferMs = (times) => (times < DEFER_MINUTES.length ? DEFER_MINUTES[times] * 60_000 : null);
