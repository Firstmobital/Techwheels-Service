/**
 * Verifies Issues chase export counts vs live dashboard builders (read-only).
 * Usage: npx tsx scripts/bodyshop-issues-export.harness.ts
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

function loadEnvLocal() {
  const p = resolve(process.cwd(), '.env.local')
  if (!existsSync(p)) return
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, '')
  }
}

loadEnvLocal()
process.env.VITE_SUPABASE_ANON_KEY =
  process.env.VITE_SUPABASE_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY

const { loadBodyshopRecoveryPreviewDataset, applyRecoveryPreviewPeriod, defaultRecoveryPreviewPeriod } =
  await import('../src/lib/bodyshopRecoveryPreview.ts')
const { buildRecoveryPreviewIssuesDashboard, filterRecoveryPreviewIssueCases } = await import(
  '../src/lib/bodyshopRecoveryPreviewIssues.ts'
)
const {
  buildRecoveryPreviewIssueChaseExportContext,
  dedupeIssueCasesForChaseExport,
  recoveryPreviewIssueChaseExportRows,
} = await import('../src/lib/bodyshopRecoveryPreviewIssuesExport.ts')

const period = defaultRecoveryPreviewPeriod()
const dataset = await loadBodyshopRecoveryPreviewDataset({ legacyRecovery: [] })
const periodView = applyRecoveryPreviewPeriod(
  dataset.rows,
  period,
  dataset.legacy_recovery,
  dataset.payment_lines,
)
const listFilters = { branch: 'all' as const, insurer: 'all', search: '', showHistorical: false }

const dash = buildRecoveryPreviewIssuesDashboard(dataset, {
  invoiceRows: periodView.rows,
  listFilters,
})

const ctx = buildRecoveryPreviewIssueChaseExportContext(dataset, periodView.rows)
const pageFilterCtx = { ctx, invoiceRows: periodView.rows }

const noAdvisoryTable = filterRecoveryPreviewIssueCases(
  dash.cases,
  listFilters,
  'no_advisory',
  pageFilterCtx,
)
const noAdvisoryExport = dedupeIssueCasesForChaseExport(noAdvisoryTable)
const exportRows = recoveryPreviewIssueChaseExportRows({
  cases: noAdvisoryTable,
  ctx,
  allInvoiceRows: periodView.rows,
  kpiLabels: { no_advisory: 'No Advisory' },
  dedupe: true,
})

const kpi = dash.kpis.find((k) => k.id === 'no_advisory')
assert.ok(kpi, 'no_advisory KPI present')

if (dash.follow_up_skipped_mailbox_unavailable) {
  console.log(
    JSON.stringify(
      {
        ok: true,
        skipped: 'follow_up_mailbox_unavailable_in_harness',
        note: 'Run logged-in UI export to verify No Advisory counts against live mailbox.',
        in_period_invoice_rows: periodView.rows.filter((r) => r.in_period).length,
      },
      null,
      2,
    ),
  )
  process.exit(0)
}

assert.equal(
  noAdvisoryTable.length,
  kpi.unique_claims,
  `table filter count ${noAdvisoryTable.length} vs KPI unique ${kpi.unique_claims}`,
)
assert.equal(exportRows.length, noAdvisoryExport.length)
assert.equal(exportRows.length, noAdvisoryTable.length, 'No Advisory should be one row per invoice (no export dedupe loss)')

for (const row of exportRows.slice(0, 5)) {
  assert.ok(row['Registration No'] || row['Invoice No'], 'sample row has identity')
  assert.ok(row['Insurer (standardized)'], 'sample row has standardized insurer')
  assert.ok(row['Invoice Amount (INR)'] !== '', 'sample row has invoice amount')
}

// Sample insurer-wise filter (New India via business or name — first insurer in data)
const sampleInsurer = noAdvisoryTable.find((c) => c.insurer)?.insurer
if (sampleInsurer) {
  const filteredIns = filterRecoveryPreviewIssueCases(
    dash.cases,
    { ...listFilters, insurer: sampleInsurer.split(' ')[0] ?? sampleInsurer },
    'no_advisory',
    pageFilterCtx,
  )
  const exportIns = recoveryPreviewIssueChaseExportRows({
    cases: filteredIns,
    ctx,
    allInvoiceRows: periodView.rows,
    dedupe: true,
  })
  assert.ok(exportIns.length <= exportRows.length)
  assert.ok(exportIns.length > 0 || filteredIns.length === 0)
}

const followUpKinds = dash.cases.filter((c) => c.kinds.some((k) => k.startsWith('follow_up_')))
console.log(
  JSON.stringify(
    {
      ok: true,
      mailbox_status: dash.follow_up_mailbox_status,
      follow_up_skipped: dash.follow_up_skipped_mailbox_unavailable,
      follow_up_cases: followUpKinds.length,
      no_advisory_kpi: kpi.unique_claims,
      no_advisory_table: noAdvisoryTable.length,
      no_advisory_export_rows: exportRows.length,
      in_period_invoice_rows: periodView.rows.filter((r) => r.in_period).length,
      loaded_at: dash.loaded_at,
    },
    null,
    2,
  ),
)