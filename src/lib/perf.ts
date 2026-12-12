/**
 * Lightweight load-timing marks (web). Every mark is kept in `window.__twPerf`;
 * set `localStorage.tw_perf = '1'` to also print them in the console. Times are
 * milliseconds since navigation start (performance.now()).
 * Safe to import from code that React Native also bundles: every browser API is guarded.
 */
export type PerfEntry = { label: string; at: number; detail?: string }

type PerfWindow = { __twPerf?: PerfEntry[] }

export function perfMark(label: string, detail?: string): void {
  if (typeof window === 'undefined' || typeof performance === 'undefined') return
  const entry: PerfEntry = { label, at: Math.round(performance.now()), detail }
  const w = window as unknown as PerfWindow
  ;(w.__twPerf ??= []).push(entry)
  try {
    if (typeof localStorage !== 'undefined' && localStorage.getItem('tw_perf') === '1') {
      console.info(`[perf] ${label} @ ${entry.at} ms`, detail ?? '')
    }
  } catch {
    // storage unavailable
  }
}
