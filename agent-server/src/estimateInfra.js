/** Transient runner / DMS infrastructure failures — auto-retry estimates, do not send to staff. */
export function isEstimateInfraError(error) {
  const e = String(error || "");
  return /execution server stopped|stalled waiting on the ai|returned no result|timed out after \d+s|estimate run stalled/i.test(e);
}