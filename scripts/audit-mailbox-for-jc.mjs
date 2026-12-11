#!/usr/bin/env node
import { spawnSync } from 'child_process'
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

const JC = process.argv[2] ?? 'JC-MBTPLT-JP2-2627-008128'
const VRN = process.argv[3] ?? 'RJ60CJ8385'
const INV = process.argv[4] ?? 'EMBTAI2627009936'

function psqlJson(sql) {
  const res = spawnSync(
    'psql',
    [
      '-h',
      process.env.SUPABASE_DB_HOST,
      '-U',
      process.env.SUPABASE_DB_USER,
      '-d',
      process.env.SUPABASE_DB_NAME,
      '-t',
      '-A',
      '-c',
      sql,
    ],
    { encoding: 'utf8', env: { ...process.env, PGPASSWORD: process.env.SUPABASE_DB_PASSWORD } },
  )
  if (res.status !== 0) {
    console.error(res.stderr || res.stdout)
    return null
  }
  const t = String(res.stdout ?? '').trim()
  if (!t || t === '') return []
  try {
    return JSON.parse(t)
  } catch {
    return t
  }
}

const { loadBodyshopRecoveryPreviewDataset, applyRecoveryPreviewPeriod } = await import(
  '../src/lib/bodyshopRecoveryPreview.ts'
)
const { buildRecoveryPreviewCaseRows } = await import('../src/lib/bodyshopRecoveryPreviewAr.ts')
const {
  insuranceReconFinancialDedupActive,
  insuranceReconHasValidatedPaymentAdvice,
} = await import('../src/lib/insuranceReconAudit.ts')

const dataset = await loadBodyshopRecoveryPreviewDataset({ legacyRecovery: [] })
const row = dataset.rows.find(
  (r) => String(r.job_card_no ?? '').toUpperCase() === JC.toUpperCase() && r.settlement_primary,
)
const cardId = row?.repair_card_id ?? null

const mailboxForCard = dataset.mailbox_recon.filter(
  (m) =>
    m.repair_card_id === cardId ||
    String(m.job_card_no ?? '').toUpperCase() === JC.toUpperCase() ||
    String(m.vehicle ?? '')
      .toUpperCase()
      .replace(/\s/g, '') === VRN.toUpperCase(),
)

const mailboxByInv = dataset.mailbox_recon.filter((m) => {
  const blob = JSON.stringify(m).toUpperCase()
  return blob.includes(INV.toUpperCase()) || blob.includes(JC.slice(-6).toUpperCase())
})

const period = { invoice_date_from: '2026-12-01', invoice_date_to: '2026-12-31' }
const pv = applyRecoveryPreviewPeriod(
  dataset.rows,
  period,
  dataset.legacy_recovery,
  dataset.payment_lines,
)
const prow = pv.rows.find(
  (r) => String(r.job_card_no ?? '').toUpperCase() === JC.toUpperCase() && r.settlement_primary,
)

let caseEmail = null
if (prow?.repair_card_id != null) {
  const cases = buildRecoveryPreviewCaseRows({
    rows: pv.rows,
    period,
    filters: { branch: 'all', insurer: 'all', search: '', showHistorical: false },
    mailboxRows: dataset.mailbox_recon,
  })
  const c = cases.find((x) => x.preview.repair_card_id === prow.repair_card_id)
  caseEmail = c?.email ?? null
}

function brief(m) {
  return {
    match_key: m.match_key,
    repair_card_id: m.repair_card_id,
    job_card_no: m.job_card_no,
    vehicle: m.vehicle,
    insurer: m.insurer,
    claim_raw: m.claim_raw,
    card_claim_raw: m.card_claim_raw,
    action_code: m.action_code,
    evidence_excluded: m.evidence_excluded,
    financial_dedup_active: insuranceReconFinancialDedupActive(m.integrity_flags),
    validated_payment_advice: insuranceReconHasValidatedPaymentAdvice(m),
    suggested_main: m.suggested_main,
    suggested_gst: m.suggested_gst,
    suggested_tds: m.suggested_tds,
    posted_main: m.posted_main,
    email_subject: m.email_subject,
    source_event_id: m.source_event_id,
    last_event_at: m.last_event_at,
  }
}

// Raw DB: insurance recon gap RPC source tables if exist
const cardSql = cardId
  ? `SELECT COALESCE(json_agg(to_jsonb(x)), '[]'::json) FROM (
      SELECT id, job_card_no, reg_number, claim_intimation_no, insurance_company, invoice_number
      FROM bodyshop_repair_cards c
      LEFT JOIN bodyshop_settlements s ON s.repair_card_id = c.id
      WHERE c.id = ${cardId}
    ) x`
  : null

const eventsSql = `SELECT COALESCE(json_agg(to_jsonb(x)), '[]'::json) FROM (
  SELECT e.id, e.source_event_id, e.insurer, e.match_key, e.claim_raw, e.repair_card_id,
         e.ingested_at, left(e.email_subject, 120) AS email_subject, e.evidence_excluded,
         e.action_code
  FROM insurance_recon_events e
  WHERE (
    upper(coalesce(e.claim_raw,'')) LIKE '%${JC.slice(-6).toUpperCase()}%'
    OR e.repair_card_id = ${cardId ?? 'NULL'}
    OR upper(coalesce(e.email_subject,'')) LIKE '%9936%'
    OR upper(coalesce(e.match_key,'')) LIKE '%9936%'
  )
  ORDER BY e.ingested_at DESC NULLS LAST
  LIMIT 30
) x`

const events = psqlJson(eventsSql)
const cardInfo = cardSql ? psqlJson(cardSql) : null

console.log(
  JSON.stringify(
    {
      lookup: { JC, VRN, INV, cardId },
      settlement: row
        ? {
            invoice_date: row.invoice_date,
            invoice_amount: row.invoice_amount,
            insurance_company: row.insurance_company,
            do_amount: row.do_amount,
            main_posted: row.main_posted,
          }
        : null,
      preview_case_email: caseEmail,
      mailbox_recon_rows_matching_card_or_jc_vrn: mailboxForCard.map(brief),
      mailbox_recon_rows_mentioning_inv_or_jc_suffix: mailboxByInv.map(brief),
      insurance_recon_events_db: events,
      repair_card_db: cardInfo,
      conclusion:
        mailboxForCard.length === 0 && (!events || events.length === 0)
          ? 'No mailbox gap row and no insurance_recon_events found for this card/JC/VRN — Email Recon "No mail" is expected.'
          : 'See rows above — may be unlinked NO_CARD or excluded from validated preview population.',
    },
    null,
    2,
  ),
)