/**
 * Smoke: issue dashboard builder (no live DB when imported without env).
 */
import assert from 'node:assert/strict'
import {
  buildRecoveryPreviewIssuesDashboard,
  filterRecoveryPreviewIssueCases,
  recoveryPreviewIssueSearchHits,
} from '../src/lib/bodyshopRecoveryPreviewIssues'
import type { BodyshopRecoveryPreviewDataset } from '../src/lib/bodyshopRecoveryPreview'

const empty: BodyshopRecoveryPreviewDataset = {
  managed_exceptions_open: [],
  rows: [],
  reconciliation: {
    invoice_period_rows: 0,
    in_period_invoice_amount: 0,
    legacy_only_count: 0,
    settlement_coverage_from: '2026-09-11',
  },
  loaded_at: new Date().toISOString(),
  payment_lines: [],
  legacy_recovery: [],
  mailbox_recon: [],
  mailbox_load: { status: 'empty', error_message: null, row_count: 0 },
  claim_intimation_by_card_id: {},
  auto_apply_events: [],
  sources: {
    dms_invoices: 0,
    billed_repair_cards: 0,
    settlements: 0,
    legacy_recovery: 0,
    payment_lines: 0,
    mailbox_recon: 0,
    auto_apply_events: 0,
    managed_exceptions_open: 0,
  },
}

const dash = buildRecoveryPreviewIssuesDashboard(empty)
assert.equal(dash.cases.length, 0)
assert.ok(dash.kpis.every((k) => k.unique_claims === 0))

const withNoCard = {
  ...empty,
  mailbox_recon: [
    {
      match_key: 'Go Digit|202600924355',
      action_code: 'NO_CARD',
      repair_card_id: null,
      match_confidence: 0,
      exception_codes: ['NO_CARD'],
      insurer: 'Go Digit',
      claim_raw: '202600924355',
      vehicle: 'RJ14AB1234',
      evidence_excluded: false,
      evidence_label: 'Insurer advice',
      posted_main: 0,
      posted_gst: 0,
      posted_tds: 0,
    },
  ],
  mailbox_load: { status: 'ok', error_message: null, row_count: 1 },
  sources: { ...empty.sources, mailbox_recon: 1 },
} as BodyshopRecoveryPreviewDataset

const dash2 = buildRecoveryPreviewIssuesDashboard(withNoCard)
assert.equal(dash2.kpis.find((k) => k.id === 'no_card')?.unique_claims, 1)
const filtered = filterRecoveryPreviewIssueCases(dash2.cases, { insurer: 'all', search: '' }, 'no_card')
assert.equal(filtered.length, 1)

const hits = recoveryPreviewIssueSearchHits(dash2.cases, { insurer: 'all', search: 'RJ14' })
assert.equal(hits.total_unique_claims, 1)
assert.equal(hits.hits.find((h) => h.id === 'no_card')?.unique_claims, 1)

console.log('bodyshop-recovery-preview-issues.harness: OK')