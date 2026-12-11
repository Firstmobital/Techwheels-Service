/**
 * Warranty dashboard reconciliation harness.
 * Run: set -a && source .env.local && set +a && npm run test:warranty-dashboard
 */
import fs from 'node:fs'
import path from 'node:path'

const EVIDENCE_JSON = path.join(
  'docs/Implementation_plans/webversion/categories/warranty/evidence/WARRANTY_DASHBOARD_RECONCILIATION_2026-12-11.json',
)

async function main() {
  if (process.env.VITE_SUPABASE_SERVICE_KEY) {
    process.env.VITE_SUPABASE_ANON_KEY = process.env.VITE_SUPABASE_SERVICE_KEY
  }
  if (!process.env.VITE_SUPABASE_URL) {
    console.error('Missing VITE_SUPABASE_URL — source .env.local before running')
    process.exit(1)
  }

  const {
    buildFullReconciliationReport,
    computeOverviewMetrics,
    computeTypeBreakdown,
    loadWarrantyDashboardPayload,
    reconcileBreakdownToOverview,
    reconcileWorkflowRowCounts,
    rollupClaims,
  } = await import('../src/lib/warranty/dashboardModel.ts')

  const payload = await loadWarrantyDashboardPayload(new Date())
  const overview = computeOverviewMetrics(payload.claims)
  const breakdown = computeTypeBreakdown(payload.claims)
  const recon = reconcileBreakdownToOverview(breakdown, overview)
  const workflow = reconcileWorkflowRowCounts(payload)
  const full = buildFullReconciliationReport(payload)

  fs.mkdirSync(path.dirname(EVIDENCE_JSON), { recursive: true })
  fs.writeFileSync(EVIDENCE_JSON, JSON.stringify(full, null, 2))

  console.log('Warranty dashboard harness')
  console.log('Rollup claims:', rollupClaims(payload.claims).length)
  console.log('Overview total:', overview.totalClaims)
  console.log('Breakdown reconciliation:', recon.ok ? 'OK' : recon.deltas)
  console.log('Workflow row parity:', workflow.ok ? 'OK' : workflow.gaps.slice(0, 5))
  console.log('PDI DMS open JCs:', full.pdiDms.openJobCards, 'not submitted:', full.pdiDms.notSubmitted)
  console.log('Part WC tyre/battery/unmapped:', full.partWcClassification)
  console.log('SPL dedup:', full.splDedup)
  console.log('Evidence:', EVIDENCE_JSON)

  if (!recon.ok || !workflow.ok) process.exit(2)
  console.log('OK')
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})