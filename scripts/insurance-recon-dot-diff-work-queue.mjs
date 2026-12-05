#!/usr/bin/env node
/**
 * Build Dot investigation work queue from classified diffs (reads gitignored FULL json).
 */
import { readFileSync, existsSync, writeFileSync } from 'fs'
import { resolve } from 'path'

const FULL = resolve(
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INS-RECON-001_STAGE3_MATCHER_DIFF_FULL.json',
)
const OUT = resolve(
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INS-RECON-001_DOT_436_WORK_QUEUE.json',
)

if (!existsSync(FULL)) {
  console.error('Run insurance-recon-stage3-classify-diffs.mjs first')
  process.exit(1)
}

const full = JSON.parse(readFileSync(FULL, 'utf8'))
const tools = [
  'dotLookupSourceEvent',
  'dotGetClaimReconState',
  'dotCompareMatcherShadow',
  'dotListUnresolvedExceptions',
  'dotVerifyEventReadback',
]

function dotPromptFor(row) {
  const ex = (row.unresolved_exceptions ?? []).join(', ') || 'none'
  return [
    `Investigate match_key=${row.match_key} root_cause=${row.root_cause} v3_trust=${row.v3_trust}.`,
    `Use Gmail + DB evidence. Tools: ${tools.join(', ')}.`,
    `Unresolved exceptions: ${ex}.`,
    `Do not apply live correction; propose dry_run with evidence_ref from Gmail message-id or source_event_id.`,
    `v2 main/gst/tds=${row.v2?.main}/${row.v2?.gst}/${row.v2?.tds}; shadow main/gst/tds/liab=${row.v3_shadow?.main}/${row.v3_shadow?.gst}/${row.v3_shadow?.tds}/${row.v3_shadow?.liability}.`,
  ].join(' ')
}

const exceptionFirst = full.claims
  .filter((c) => c.root_cause === 'EXCEPTION_QUEUE')
  .sort((a, b) => (b.financial_impact_inr ?? 0) - (a.financial_impact_inr ?? 0))

const reviewQueue = full.claims.filter((c) => c.root_cause !== 'EXCEPTION_QUEUE')

const queue = {
  generated_at: new Date().toISOString(),
  total: full.claims.length,
  phase_1_exception_queue: exceptionFirst.map((row, i) => ({
    priority: i + 1,
    match_key: row.match_key,
    root_cause: row.root_cause,
    validation_status: row.validation_status,
    financial_impact_inr: row.financial_impact_inr,
    source_event_ids: row.source_event_ids,
    dot_prompt: dotPromptFor(row),
    proposed_correction: row.expected_correction,
  })),
  phase_2_review: reviewQueue.map((row, i) => ({
    priority: i + 1,
    match_key: row.match_key,
    root_cause: row.root_cause,
    v3_trust: row.v3_trust,
    dot_prompt: dotPromptFor(row),
    proposed_correction: row.expected_correction,
  })),
  heuristic_likely_correct_requires_source_proof: full.claims
    .filter((c) => c.v3_trust === 'likely_correct')
    .map((c) => ({
      match_key: c.match_key,
      note: 'Heuristic only — Dot must verify against Gmail before any proposal.',
    })),
}

writeFileSync(OUT, JSON.stringify(queue, null, 2))
console.log(
  JSON.stringify(
    {
      out: OUT,
      exception: queue.phase_1_exception_queue.length,
      review: queue.phase_2_review.length,
      heuristic: queue.heuristic_likely_correct_requires_source_proof.length,
    },
    null,
    2,
  ),
)