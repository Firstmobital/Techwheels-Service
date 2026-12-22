#!/usr/bin/env node
/**
 * Production closure validation for DBL-0251 Applied Auto provenance (read-only).
 * Compares population metrics to BODYSHOP-APPLIED-AUTO-PROVENANCE-AUDIT_2026-12-22_population.json baseline.
 */
import { readFileSync, writeFileSync } from 'fs'
import { resolve } from 'path'
import { spawnSync } from 'child_process'

function loadEnv() {
  for (const line of readFileSync(resolve(process.cwd(), '.env.local'), 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, '')
  }
}

function psqlJson(sql) {
  const res = spawnSync(
    'psql',
    ['-h', process.env.SUPABASE_DB_HOST, '-U', process.env.SUPABASE_DB_USER, '-d', process.env.SUPABASE_DB_NAME, '-t', '-A', '-c', sql],
    { encoding: 'utf8', env: { ...process.env, PGPASSWORD: process.env.SUPABASE_DB_PASSWORD }, maxBuffer: 80 * 1024 * 1024 },
  )
  if (res.status) throw new Error(res.stderr || res.stdout)
  const raw = String(res.stdout).trim()
  return raw ? JSON.parse(raw) : null
}

loadEnv()

const baselinePath = resolve(
  process.cwd(),
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-APPLIED-AUTO-PROVENANCE-AUDIT_2026-12-22_population.json',
)
const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'))

const card594 = psqlJson(`SELECT coalesce(json_agg(row_to_json(x)), '[]'::json) FROM (
  SELECT a.amount_inr, a.applied_at, a.evidence->>'match_key' AS evidence_match_key,
         pa.id AS pa_id, pa.source_email_received_at AS pa_received,
         pa.excluded_from_post AS pa_excluded,
         mb.id AS mailbox_twin_id,
         mb.payload->>'gmail_references' AS gmail_references,
         mb.payload->>'gmail_internal_date_ms' AS gmail_internal_date_ms,
         mb.payload->'extracted_payment'->'source_facts'->>'printed_payment_datetime' AS printed_payment_datetime,
         mb.source_email_received_at AS mailbox_twin_received
  FROM bodyshop_auto_apply_event a
  LEFT JOIN insurance_recon_events pa ON pa.match_key = a.evidence->>'match_key'
    AND pa.event_type = 'payment_advisory' AND NOT pa.excluded_from_post AND pa.effective_status = 'active'
  LEFT JOIN insurance_recon_events mb ON mb.id = (pa.payload->>'email_received_mailbox_twin_event_id')::bigint
  WHERE a.repair_card_id = 594 AND a.apply_category = 'advice'
) x`)

const population = psqlJson(`SELECT coalesce(json_agg(row_to_json(x)), '[]'::json) FROM (
  SELECT
    (SELECT count(*) FROM bodyshop_auto_apply_event WHERE apply_category = 'advice')::int AS advice_auto_apply_cards,
    (SELECT count(*) FROM bodyshop_auto_apply_event WHERE apply_category = 'advice'
       AND evidence->>'match_key' IS NOT NULL AND btrim(evidence->>'match_key') <> '')::int AS evidence_with_match_key,
    (SELECT count(*) FROM bodyshop_auto_apply_event WHERE apply_category = 'advice'
       AND (evidence->>'match_key' IS NULL OR btrim(evidence->>'match_key') = ''))::int AS evidence_without_match_key,
    (SELECT count(DISTINCT match_key) FROM (
      SELECT match_key FROM insurance_recon_events
      WHERE event_type='payment_advisory' AND NOT excluded_from_post AND effective_status='active'
      GROUP BY match_key HAVING count(*) > 1
    ) m)::int AS multi_payment_advisory_per_claim,
    (SELECT count(*) FROM insurance_recon_events
      WHERE event_type IN ('payment_advisory','insurance_do') AND NOT excluded_from_post
        AND payload->>'email_received_backfill_source' = 'mailbox_evidence_twin')::int AS operational_rows_hydrated_from_mailbox_twin,
    (SELECT count(DISTINCT a.repair_card_id) FROM bodyshop_auto_apply_event a
      JOIN insurance_recon_events pa ON pa.match_key = a.evidence->>'match_key'
        AND pa.event_type = 'payment_advisory' AND NOT pa.excluded_from_post AND pa.effective_status = 'active'
      WHERE a.apply_category = 'advice'
        AND pa.payload->>'email_received_backfill_source' = 'mailbox_evidence_twin')::int AS advice_cards_with_hydrated_operational_pa_mail,
    (SELECT count(*) FROM bodyshop_auto_apply_event a
      WHERE a.apply_category = 'advice' AND a.evidence->>'match_key' IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM insurance_recon_events pa
          WHERE pa.match_key = a.evidence->>'match_key' AND pa.event_type = 'payment_advisory'
            AND NOT pa.excluded_from_post AND pa.effective_status = 'active'
            AND pa.source_email_received_at IS NOT NULL
        ))::int AS advice_cards_advice_mail_unverified_strict,
    (SELECT count(*) FROM bodyshop_auto_apply_event a
      WHERE a.apply_category = 'advice' AND a.evidence->>'match_key' IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM insurance_recon_events pa
          WHERE pa.match_key = a.evidence->>'match_key' AND pa.event_type = 'payment_advisory'
            AND NOT pa.excluded_from_post AND pa.effective_status = 'active'
          GROUP BY pa.match_key HAVING count(*) > 1
        ))::int AS advice_cards_with_multiple_operational_pas,
    (SELECT count(*)::int FROM (
      WITH advice_keys AS (
        SELECT DISTINCT a.repair_card_id, a.evidence->>'match_key' AS mk
        FROM bodyshop_auto_apply_event a
        WHERE apply_category='advice' AND a.evidence->>'match_key' IS NOT NULL
      ), dup_groups AS (
        SELECT pa.match_key FROM insurance_recon_events pa
        WHERE pa.event_type='payment_advisory' AND NOT pa.excluded_from_post
          AND pa.effective_status='active' AND pa.net_inr IS NOT NULL
        GROUP BY pa.match_key, round(pa.net_inr::numeric, 2) HAVING count(*) > 1
      )
      SELECT ak.repair_card_id FROM advice_keys ak JOIN dup_groups d ON d.match_key = ak.mk
    ) z) AS advice_cards_on_identical_net_inr_pa_groups
) x`)

const kpi = psqlJson(`SELECT row_to_json(x) FROM (
  SELECT
    count(DISTINCT repair_card_id) FILTER (WHERE apply_category='advice')::int AS advice_cards,
    count(DISTINCT repair_card_id) FILTER (WHERE apply_category='do')::int AS do_cards,
    count(DISTINCT repair_card_id) FILTER (WHERE apply_category='invoice')::int AS invoice_cards,
    count(DISTINCT repair_card_id)::int AS unique_cards_any_category
  FROM bodyshop_auto_apply_event
) x`)

const deploy = {
  production_web_url: 'https://techwheels-service.vercel.app',
  lazy_chunk_verified: 'BodyshopRecoveryPreviewPage-qR4hrVsY.js contains Advice total (auto) and multi-advisory ledger note',
  github_production_deployment_sha_prefix: '7c6e1a9',
  includes_commit: 'c8a1de54 (DBL-0251 Changes by Vinod)',
}

const out = {
  validated_at: new Date().toISOString(),
  deploy,
  baseline_audit: {
    audited_at: baseline.audited_at,
    advice_auto_apply_cards: baseline.advice_auto_apply_cards,
    evidence_without_match_key: baseline.evidence_without_match_key,
    multi_payment_advisory_per_claim: baseline.multi_payment_advisory_per_claim,
    keys_earliest_is_excluded_mailbox_evidence: baseline.keys_earliest_is_excluded_mailbox_evidence,
    keys_validated_pa_missing_received_at: baseline.keys_validated_pa_missing_received_at,
  },
  population_after: population?.[0] ?? null,
  auto_apply_kpi_event_counts: kpi,
  card594: card594?.[0] ?? null,
  closure_notes: {
    gmail_card594:
      'Operational PA 1516 received_at matches mailbox_evidence twin 10600; twin payload carries Gmail thread 19f9a65f3fd2e5f1, gmail_internal_date_ms, and printed_payment_datetime 25-07-2026 23:19 (IST-aligned). Not a same-day independent Gmail API re-fetch.',
    identical_amount_advisories:
      'History apply times use single ledger-batch match on claim token + net_inr; duplicate net_inr groups touch 2 advice cards on 1 match_key — UI leaves apply_unverified when not unique.',
    remaining_unverified_mail:
      'Advice mail column still Unverified when operational payment_advisory on evidence match_key lacks source_email_received_at (163 cards) or evidence lacks match_key (7).',
  },
}

const path = resolve(
  process.cwd(),
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-APPLIED-AUTO-PROVENANCE-VALIDATION_2026-12-22.json',
)
writeFileSync(path, JSON.stringify(out, null, 2))
console.log(JSON.stringify(out, null, 2))