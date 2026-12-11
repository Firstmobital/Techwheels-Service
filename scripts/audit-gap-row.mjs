#!/usr/bin/env node
import { existsSync, readFileSync } from 'fs'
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
process.env.VITE_SUPABASE_URL = process.env.VITE_SUPABASE_URL
process.env.VITE_SUPABASE_ANON_KEY =
  process.env.VITE_SUPABASE_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY

const mk = process.argv[2] ?? 'Tata AIG|TP20044608'
const cardId = Number(process.argv[3] ?? 1714)

const { loadBodyshopRecoveryPreviewDataset } = await import('../src/lib/bodyshopRecoveryPreview.ts')
const { insuranceReconHasValidatedPaymentAdvice, insuranceReconFinancialDedupActive } = await import(
  '../src/lib/insuranceReconAudit.ts',
)

const dataset = await loadBodyshopRecoveryPreviewDataset({ legacyRecovery: [] })
const rows = dataset.mailbox_recon
const hits = rows.filter((r) => r.match_key === mk || r.repair_card_id === cardId)
console.log(
  JSON.stringify(
    {
      total_gap_rows: rows.length,
      hits: hits.map((r) => ({
        match_key: r.match_key,
        repair_card_id: r.repair_card_id,
        action_code: r.action_code,
        exception_codes: r.exception_codes,
        evidence_excluded: r.evidence_excluded,
        evidence_type: r.evidence_type,
        suggested_main: r.suggested_main,
        suggested_gst: r.suggested_gst,
        suggested_tds: r.suggested_tds,
        posted_main: r.posted_main,
        posted_tds: r.posted_tds,
        effective_liability: r.internal_do_inr,
        validated_payment_advice: insuranceReconHasValidatedPaymentAdvice(r),
        financial_dedup_active: insuranceReconFinancialDedupActive(r.integrity_flags),
        email_subject: r.email_subject?.slice(0, 100),
        excluded_advice_mail_present: r.excluded_advice_mail_present,
        excluded_advice_email_subject: r.excluded_advice_email_subject?.slice(0, 100),
      })),
    },
    null,
    2,
  ),
)