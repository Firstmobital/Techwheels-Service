#!/usr/bin/env node
/**
 * Live Issues KPI snapshot for Recovery Preview (read-only).
 */
import { readFileSync, existsSync } from 'fs'
import { resolve } from 'path'

function loadEnvLocal() {
  const p = resolve(process.cwd(), '.env.local')
  if (!existsSync(p)) return
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, '')
  }
}

loadEnvLocal()

const { loadBodyshopRecoveryPreviewDataset } = await import('../src/lib/bodyshopRecoveryPreview.ts')
const { buildRecoveryPreviewIssuesDashboard } = await import('../src/lib/bodyshopRecoveryPreviewIssues.ts')

const dataset = await loadBodyshopRecoveryPreviewDataset()
const dash = buildRecoveryPreviewIssuesDashboard(dataset)

const out = {
  loaded_at: dash.loaded_at,
  unique_claims_with_issues: dash.unique_claims_with_issues,
  total_issue_tags: dash.total_issue_tags,
  managed_open_loaded: dash.managed_open_loaded,
  kpis: Object.fromEntries(dash.kpis.map((k) => [k.id, { unique: k.unique_claims, tags: k.issue_tags }])),
}

console.log(JSON.stringify(out, null, 2))