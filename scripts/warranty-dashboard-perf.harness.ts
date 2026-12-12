/**
 * Warranty dashboard load benchmark (production Supabase when .env.local is sourced).
 * Run: set -a && source .env.local && set +a && npx tsx scripts/warranty-dashboard-perf.harness.ts
 */
async function main() {
  if (process.env.VITE_SUPABASE_SERVICE_KEY) {
    process.env.VITE_SUPABASE_ANON_KEY = process.env.VITE_SUPABASE_SERVICE_KEY
  }
  if (!process.env.VITE_SUPABASE_URL) {
    console.error('Missing VITE_SUPABASE_URL — source .env.local before running')
    process.exit(1)
  }

  const { invalidateWarrantyDashboardCache, loadWarrantyDashboardPayload } = await import(
    '../src/lib/warranty/dashboardModel.ts'
  )

  invalidateWarrantyDashboardCache()
  const coldStart = performance.now()
  const cold = await loadWarrantyDashboardPayload(new Date(), { bypassCache: true })
  const coldMs = performance.now() - coldStart

  const warmStart = performance.now()
  const warm = await loadWarrantyDashboardPayload(new Date())
  const warmMs = performance.now() - warmStart

  const rowEstimate =
    cold.coverage.reduce((s, r) => s + r.rowCount, 0) + cold.pdiOpenJobCards.length

  console.log(
    JSON.stringify(
      {
        coldLoadMs: Math.round(coldMs),
        warmCacheMs: Math.round(warmMs),
        claims: cold.claims.length,
        settlements: cold.settlements.length,
        pdiOpenJobCards: cold.pdiOpenJobCards.length,
        coverageRowsEstimate: rowEstimate,
        samePayload: warm.claims.length === cold.claims.length,
      },
      null,
      2,
    ),
  )
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})