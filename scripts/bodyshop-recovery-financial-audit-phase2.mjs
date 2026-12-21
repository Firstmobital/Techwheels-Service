#!/usr/bin/env node
/** Phase-2 read-only audits: NO_CARD impact, unallocated, POST_MISSING, excess, 10d movement, ₹12.08L decomposition. */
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
    { encoding: 'utf8', env: { ...process.env, PGPASSWORD: process.env.SUPABASE_DB_PASSWORD }, maxBuffer: 120 * 1024 * 1024 },
  )
  if (res.status) {
    console.error(res.stderr || res.stdout)
    process.exit(1)
  }
  const raw = String(res.stdout ?? '').trim()
  return raw ? JSON.parse(raw) : null
}

loadEnv()

const report = psqlJson(`
WITH bounds AS (
  SELECT ((now() AT TIME ZONE 'Asia/Kolkata')::date - 9) AS d10_start, now() - interval '10 days' AS t10
),
no_card AS (
  SELECT json_build_object(
    'keys', count(*),
    'mail_main_inr', round(coalesce(sum(public.sum_insurance_recon_effective_component(cs.match_key, 'MAIN')), 0), 2),
    'mail_do_inr', round(coalesce(sum(public._insurance_recon_effective_mail_do(cs.match_key)), 0), 2),
    'fuzzy_claim_intimation_match', (
      SELECT count(DISTINCT cs.match_key)
      FROM insurance_recon_claim_status cs
      JOIN bodyshop_repair_cards rc ON lower(btrim(coalesce(rc.claim_intimation_no, ''))) = lower(split_part(cs.match_key, '|', 2))
      WHERE cs.action_code = 'NO_CARD'
        AND public.sum_insurance_recon_effective_component(cs.match_key, 'MAIN') > 0.01
        AND nullif(btrim(rc.claim_intimation_no), '') IS NOT NULL
    ),
    'top_main', (
      SELECT coalesce(json_agg(row_to_json(t) ORDER BY mail_main DESC), '[]'::json)
      FROM (
        SELECT cs.match_key, split_part(cs.match_key, '|', 1) AS insurer,
          public.sum_insurance_recon_effective_component(cs.match_key, 'MAIN')::float AS mail_main
        FROM insurance_recon_claim_status cs
        WHERE cs.action_code = 'NO_CARD'
          AND public.sum_insurance_recon_effective_component(cs.match_key, 'MAIN') > 0.01
        ORDER BY public.sum_insurance_recon_effective_component(cs.match_key, 'MAIN') DESC
        LIMIT 12
      ) t
    )
  ) AS j
  FROM insurance_recon_claim_status cs
  WHERE cs.action_code = 'NO_CARD'
    AND (public.sum_insurance_recon_effective_component(cs.match_key, 'MAIN') > 0.01
      OR coalesce(public._insurance_recon_effective_mail_do(cs.match_key), 0) > 0.01)
),
unalloc AS (
  SELECT coalesce(json_agg(row_to_json(x) ORDER BY invoice_amount DESC), '[]'::json) AS j
  FROM (
    SELECT s.repair_card_id, rc.job_card_no, rc.reg_number, rc.claim_intimation_no,
      s.invoice_amount::float, s.do_amount::float, s.do_status, s.insurance_due_amount::float,
      s.customer_remaining_amount::float, s.outstanding_amount::float
    FROM bodyshop_settlements s
    JOIN bodyshop_repair_cards rc ON rc.id = s.repair_card_id
    WHERE coalesce(s.invoice_amount, 0) > 0.01
      AND coalesce(s.do_amount, 0) <= 0.01
      AND coalesce(s.do_status, '') <> 'received'
      AND lower(coalesce(rc.overall_status, '')) NOT IN ('cancelled')
      AND lower(coalesce(rc.customer_type, '')) NOT IN ('cash', 'foc')
  ) x
),
post_missing AS (
  SELECT coalesce(json_agg(row_to_json(p) ORDER BY mail_main DESC), '[]'::json) AS j
  FROM (
    SELECT cs.match_key, cs.repair_card_id, rc.job_card_no, rc.reg_number, rc.claim_intimation_no,
      cs.match_confidence,
      public.sum_insurance_recon_effective_component(cs.match_key, 'MAIN')::float AS mail_main,
      (SELECT sum(l.amount) FROM bodyshop_settlement_lines l
        WHERE l.repair_card_id = cs.repair_card_id AND l.party = 'insurance' AND l.component = 'MAIN'
          AND l.line_type = 'do_component' AND NOT l.is_reversed) AS posted_main,
      (SELECT (sync_bodyshop_insurance_recon_for_card(cs.repair_card_id, true, true))->>'reason') AS dry_reason
    FROM insurance_recon_claim_status cs
    JOIN bodyshop_repair_cards rc ON rc.id = cs.repair_card_id
    WHERE cs.action_code = 'POST_MISSING'
      AND public.bodyshop_recon_has_validated_payment_advice(cs.match_key)
  ) p
),
excess AS (
  SELECT json_build_object(
    'note', 'Excess per deriveBodyshopArPosition (recorded insurance minus AR-applied cap); not a settlement column.',
    'cards_insurance_recorded_gt_do_cap', (
      SELECT count(*) FROM bodyshop_settlements s
      JOIN bodyshop_repair_cards rc ON rc.id = s.repair_card_id
      LEFT JOIN LATERAL (
        SELECT coalesce(sum(l.amount) FILTER (WHERE l.component IN ('MAIN','GST','TDS') AND NOT l.is_reversed), 0) AS ins_rec
        FROM bodyshop_settlement_lines l
        WHERE l.repair_card_id = s.repair_card_id AND l.party = 'insurance' AND l.line_type = 'do_component'
      ) li ON true
      WHERE coalesce(s.do_amount, 0) > 0.01 AND coalesce(s.invoice_amount, 0) > 0
        AND li.ins_rec > least(s.do_amount, s.invoice_amount) + 0.5
        AND lower(coalesce(rc.overall_status, '')) NOT IN ('cancelled')
    ),
    'sum_insurance_over_cap_inr', (
      SELECT round(coalesce(sum(greatest(li.ins_rec - least(s.do_amount, s.invoice_amount), 0)), 0), 2)
      FROM bodyshop_settlements s
      JOIN bodyshop_repair_cards rc ON rc.id = s.repair_card_id
      LEFT JOIN LATERAL (
        SELECT coalesce(sum(l.amount) FILTER (WHERE l.component IN ('MAIN','GST','TDS') AND NOT l.is_reversed), 0) AS ins_rec
        FROM bodyshop_settlement_lines l
        WHERE l.repair_card_id = s.repair_card_id AND l.party = 'insurance' AND l.line_type = 'do_component'
      ) li ON true
      WHERE coalesce(s.do_amount, 0) > 0.01 AND coalesce(s.invoice_amount, 0) > 0
        AND lower(coalesce(rc.overall_status, '')) NOT IN ('cancelled')
    )
  ) AS j
),
ten_d AS (
  SELECT json_build_object(
    'new_invoice_inr', (
      SELECT round(coalesce(sum(s.invoice_amount), 0), 2)
      FROM bodyshop_settlements s
      JOIN bodyshop_repair_cards rc ON rc.id = s.repair_card_id
      CROSS JOIN bounds b
      WHERE s.invoice_date >= b.d10_start AND coalesce(s.invoice_amount, 0) > 0
        AND lower(coalesce(rc.overall_status, '')) NOT IN ('cancelled')
        AND lower(coalesce(rc.customer_type, '')) NOT IN ('cash', 'foc')
    ),
    'main_posted_inr', (
      SELECT round(coalesce(sum(l.amount), 0), 2)
      FROM bodyshop_settlement_lines l, bounds b
      WHERE l.created_at >= b.t10 AND l.party = 'insurance' AND l.component = 'MAIN'
        AND l.line_type = 'do_component' AND NOT l.is_reversed
    ),
    'advice_first_kpi_inr', (
      SELECT round(coalesce(sum(a.amount_inr), 0), 2)
      FROM bodyshop_auto_apply_event a, bounds b
      WHERE a.apply_category = 'advice' AND a.first_applied_at >= b.t10
        AND coalesce(a.first_applied_provenance, '') <> 'unverified_estimated'
    ),
    'do_settlement_delta_inr', (
      SELECT round(coalesce(sum(s.do_amount), 0), 2)
      FROM bodyshop_settlements s, bounds b
      WHERE s.updated_at >= b.t10 AND s.updated_by = 'insurance-recon-auto@system'
    )
  ) AS j
),
snap AS (
  SELECT timestamptz '2026-12-19 11:10:00+05:30' AS p_from
),
screenshot_12m AS (
  SELECT json_build_object(
    'rpc_advice_evidence_inr',
      (SELECT (public._bodyshop_applied_auto_ops_lane('advice', p_from)->'evidence_received'->>'amount_inr')::numeric FROM snap),
    'detail_advice_evidence_row_sum',
      (SELECT round(coalesce(sum((d->>'amount_inr')::numeric), 0), 2)
       FROM jsonb_array_elements(public._bodyshop_applied_auto_ops_details((SELECT p_from FROM snap), 6000)::jsonb) d
       WHERE d->>'bucket' = 'evidence_received' AND d->>'lane' = 'advice'),
    'advice_filtered_main_distinct_keys',
      (SELECT round(coalesce(sum(public.sum_insurance_recon_effective_component(k.match_key, 'MAIN')), 0), 2)
       FROM (
         SELECT DISTINCT nullif(btrim(e.match_key), '') AS match_key
         FROM insurance_recon_events e, snap s
         WHERE e.ingested_at >= s.p_from AND e.effective_status = 'active'
           AND public.insurance_recon_event_is_operational(e.source_event_id)
           AND lower(e.event_type) IN ('payment_advisory', 'mailbox_evidence')
           AND (e.evidence_type ILIKE '%payment%' OR e.evidence_type ILIKE '%advice%' OR e.evidence_type ILIKE '%settlement%')
       ) k),
    'sum_rpc_plus_detail_rows', (
      SELECT round(
        (public._bodyshop_applied_auto_ops_lane('advice', p_from)->'evidence_received'->>'amount_inr')::numeric
        + (SELECT coalesce(sum((d->>'amount_inr')::numeric), 0)
           FROM jsonb_array_elements(public._bodyshop_applied_auto_ops_details(p_from, 6000)::jsonb) d
           WHERE d->>'bucket' = 'evidence_received' AND d->>'lane' = 'advice'),
      2) FROM snap
    )
  ) AS j
)
SELECT json_build_object(
  'audited_at_ist', now() AT TIME ZONE 'Asia/Kolkata',
  'ingest_health', get_insurance_recon_ingest_health(),
  'oauth_recent', (
    SELECT coalesce(json_agg(row_to_json(a) ORDER BY created_at DESC), '[]'::json)
    FROM (
      SELECT created_at, event, error_code, grant_type, left(meta::text, 200) AS meta
      FROM insurance_recon_oauth_audit ORDER BY created_at DESC LIMIT 8
    ) a
  ),
  'no_card', (SELECT j FROM no_card),
  'unallocated_cards', (SELECT j FROM unalloc),
  'post_missing', (SELECT j FROM post_missing),
  'excess', (SELECT j FROM excess),
  'ten_day', (SELECT j FROM ten_d),
  'screenshot_12m_analysis', (SELECT j FROM screenshot_12m)
);
`)

const outPath = resolve(
  process.cwd(),
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-RECOVERY-FINANCIAL-AUDIT-PHASE2_2026-12-21.json',
)
writeFileSync(outPath, JSON.stringify(report, null, 2))
console.log('Wrote', outPath)