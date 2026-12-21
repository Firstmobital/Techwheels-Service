#!/usr/bin/env node
/** Read-only Bodyshop Recovery financial reconciliation audit (production). */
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
  if (res.status !== 0) {
    console.error(res.stderr || res.stdout)
    process.exit(1)
  }
  const raw = String(res.stdout ?? '').trim()
  return raw ? JSON.parse(raw) : null
}

loadEnv()

const auditedAt = new Date().toISOString()
const report = psqlJson(`
WITH bounds AS (
  SELECT
    (now() AT TIME ZONE 'Asia/Kolkata')::date AS today_ist,
    ((now() AT TIME ZONE 'Asia/Kolkata')::date - 9) AS d10_start,
    now() - interval '48 hours' AS h48,
    now() - interval '10 days' AS t10
),
active_cards AS (
  SELECT c.id, c.overall_status, c.customer_type
  FROM bodyshop_repair_cards c
  WHERE lower(coalesce(c.overall_status, '')) NOT IN ('cancelled')
    AND lower(coalesce(c.customer_type, '')) NOT IN ('cash', 'foc')
),
sett AS (
  SELECT s.*
  FROM bodyshop_settlements s
  JOIN active_cards ac ON ac.id = s.repair_card_id
  WHERE coalesce(s.invoice_amount, 0) > 0
),
mgmt_snapshot AS (
  SELECT json_build_object(
    'invoice_cards', count(*),
    'sum_invoice', round(coalesce(sum(invoice_amount), 0), 2),
    'sum_insurance_due', round(coalesce(sum(insurance_due_amount), 0), 2),
    'sum_customer_remaining', round(coalesce(sum(customer_remaining_amount), 0), 2),
    'sum_outstanding_operational', round(coalesce(sum(outstanding_amount), 0), 2),
    'sum_do_amount', round(coalesce(sum(do_amount), 0), 2),
    'sum_do_released', round(coalesce(sum(do_released_amount), 0), 2)
  ) AS j
  FROM sett
),
lines_ins AS (
  SELECT l.repair_card_id,
    sum(CASE WHEN l.component = 'MAIN' AND NOT l.is_reversed THEN l.amount ELSE 0 END) AS main_p,
    sum(CASE WHEN l.component = 'GST' AND NOT l.is_reversed THEN l.amount ELSE 0 END) AS gst_p,
    sum(CASE WHEN l.component = 'TDS' AND NOT l.is_reversed THEN l.amount ELSE 0 END) AS tds_p
  FROM bodyshop_settlement_lines l
  JOIN active_cards ac ON ac.id = l.repair_card_id
  WHERE l.party = 'insurance' AND l.line_type = 'do_component' AND NOT l.is_reversed
  GROUP BY 1
),
unalloc AS (
  SELECT count(*) AS n,
    round(coalesce(sum(s.invoice_amount), 0), 2) AS invoice_at_risk
  FROM sett s
  LEFT JOIN lines_ins li ON li.repair_card_id = s.repair_card_id
  WHERE coalesce(s.do_amount, 0) <= 0.01
    AND coalesce(s.do_status, '') <> 'received'
    AND coalesce(s.invoice_amount, 0) > 0.01
),
ingest_health AS (
  SELECT get_insurance_recon_ingest_health() AS j
),
daily AS (
  SELECT coalesce(json_agg(row_to_json(x) ORDER BY day), '[]'::json) AS j
  FROM (
    SELECT (e.ingested_at AT TIME ZONE 'Asia/Kolkata')::date AS day,
      count(*) FILTER (WHERE public.insurance_recon_event_is_operational(e.source_event_id)) AS operational_events,
      count(DISTINCT e.source_event_id) FILTER (WHERE public.insurance_recon_event_is_operational(e.source_event_id)) AS distinct_emails,
      round(coalesce(sum(
        CASE WHEN lower(e.event_type) IN ('payment_advisory','mailbox_evidence')
          AND (e.evidence_type ILIKE '%payment%' OR e.evidence_type ILIKE '%advice%' OR e.evidence_type ILIKE '%settlement%')
          AND NOT e.excluded_from_post
        THEN coalesce(e.net_advised_inr, e.net_inr, e.gross_inr, 0) ELSE 0 END
      ), 0), 2) AS advice_inr_ingested,
      round(coalesce(sum(
        CASE WHEN lower(e.event_type) IN ('insurance_do','mailbox_evidence')
          AND coalesce(e.do_amount_inr, e.liability_amount_inr, 0) > 0
        THEN coalesce(e.do_amount_inr, e.liability_amount_inr, 0) ELSE 0 END
      ), 0), 2) AS do_inr_ingested
    FROM insurance_recon_events e, bounds b
    WHERE e.ingested_at >= b.t10 AND e.effective_status = 'active'
    GROUP BY 1
  ) x
),
auto_apply_daily AS (
  SELECT coalesce(json_agg(row_to_json(x) ORDER BY day), '[]'::json) AS j
  FROM (
    SELECT (a.first_applied_at AT TIME ZONE 'Asia/Kolkata')::date AS day,
      count(*) FILTER (WHERE a.apply_category = 'do') AS do_events,
      round(coalesce(sum(a.amount_inr) FILTER (WHERE a.apply_category = 'do'), 0), 2) AS do_inr,
      count(*) FILTER (WHERE a.apply_category = 'advice') AS advice_events,
      round(coalesce(sum(a.amount_inr) FILTER (WHERE a.apply_category = 'advice'), 0), 2) AS advice_inr
    FROM bodyshop_auto_apply_event a, bounds b
    WHERE a.first_applied_at >= b.t10
      AND coalesce(a.first_applied_provenance, '') <> 'unverified_estimated'
    GROUP BY 1
  ) x
),
ledger_post_daily AS (
  SELECT coalesce(json_agg(row_to_json(x) ORDER BY day), '[]'::json) AS j
  FROM (
    SELECT (l.created_at AT TIME ZONE 'Asia/Kolkata')::date AS day,
      round(coalesce(sum(l.amount) FILTER (WHERE l.component = 'MAIN'), 0), 2) AS main_posted,
      round(coalesce(sum(l.amount) FILTER (WHERE l.component = 'GST'), 0), 2) AS gst_posted,
      round(coalesce(sum(l.amount) FILTER (WHERE l.component = 'TDS'), 0), 2) AS tds_posted,
      count(DISTINCT l.repair_card_id) AS cards
    FROM bodyshop_settlement_lines l, bounds b
    WHERE l.created_at >= b.t10 AND l.party = 'insurance' AND l.line_type = 'do_component'
      AND NOT l.is_reversed
    GROUP BY 1
  ) x
),
invoice_daily AS (
  SELECT coalesce(json_agg(row_to_json(x) ORDER BY day), '[]'::json) AS j
  FROM (
    SELECT s.invoice_date::date AS day,
      count(*) AS new_invoiced_cards,
      round(coalesce(sum(s.invoice_amount), 0), 2) AS new_invoice_inr
    FROM sett s, bounds b
    WHERE s.invoice_date >= b.d10_start AND s.invoice_date <= b.today_ist
    GROUP BY 1
  ) x
),
ops_48h AS (
  SELECT json_build_object(
    'advice_evidence_received_inr',
      (SELECT coalesce(sum(public.sum_insurance_recon_effective_component(e.match_key, 'MAIN')), 0)
       FROM (SELECT DISTINCT match_key FROM insurance_recon_events e, bounds b
         WHERE e.ingested_at >= b.h48 AND effective_status = 'active'
           AND public.insurance_recon_event_is_operational(source_event_id)
           AND nullif(btrim(match_key), '') IS NOT NULL
           AND lower(event_type) IN ('payment_advisory','mailbox_evidence')
           AND (evidence_type ILIKE '%payment%' OR evidence_type ILIKE '%advice%' OR evidence_type ILIKE '%settlement%')) e),
    'advice_newly_applied_first_kpi_inr',
      (SELECT coalesce(sum(amount_inr), 0) FROM bodyshop_auto_apply_event a, bounds b
       WHERE a.apply_category = 'advice' AND a.first_applied_at >= b.h48
         AND coalesce(first_applied_provenance,'') <> 'unverified_estimated'),
    'advice_ledger_main_posted_48h',
      (SELECT coalesce(sum(amount), 0) FROM bodyshop_settlement_lines l, bounds b
       WHERE l.created_at >= b.h48 AND l.party='insurance' AND l.component='MAIN'
         AND l.line_type='do_component' AND NOT l.is_reversed)
  ) AS j
),
post_missing AS (
  SELECT json_build_object(
    'eligible_rpc_count',
      (SELECT count(*) FROM insurance_recon_claim_status cs
       WHERE cs.action_code = 'POST_MISSING' AND cs.repair_card_id IS NOT NULL
         AND public.bodyshop_recon_has_validated_payment_advice(cs.match_key)),
    'identity_eligible_with_card',
      (SELECT count(*) FROM insurance_recon_claim_status cs
       WHERE cs.action_code = 'POST_MISSING' AND cs.repair_card_id IS NOT NULL
         AND public.bodyshop_recon_auto_sync_identity_eligible(cs.repair_card_id, cs.match_key, cs.match_confidence, cs.exception_codes)
         AND public.sum_insurance_recon_effective_component(cs.match_key, 'MAIN') > 0.01),
    'sum_mail_main',
      (SELECT round(coalesce(sum(public.sum_insurance_recon_effective_component(cs.match_key, 'MAIN')), 0), 2)
       FROM insurance_recon_claim_status cs
       WHERE cs.action_code = 'POST_MISSING' AND cs.repair_card_id IS NOT NULL
         AND public.bodyshop_recon_has_validated_payment_advice(cs.match_key)),
    'dry_sync_sample', (
      SELECT coalesce(json_agg(row_to_json(s)), '[]'::json)
      FROM (
        SELECT cs.repair_card_id, cs.match_key,
          public.sum_insurance_recon_effective_component(cs.match_key, 'MAIN')::float AS mail_main,
          (SELECT (sync_bodyshop_insurance_recon_for_card(cs.repair_card_id, true, true))->>'outcome') AS dry_outcome,
          (SELECT (sync_bodyshop_insurance_recon_for_card(cs.repair_card_id, true, true))->>'reason') AS dry_reason
        FROM insurance_recon_claim_status cs
        WHERE cs.action_code = 'POST_MISSING' AND cs.repair_card_id IS NOT NULL
          AND public.bodyshop_recon_has_validated_payment_advice(cs.match_key)
        ORDER BY public.sum_insurance_recon_effective_component(cs.match_key, 'MAIN') DESC
        LIMIT 8
      ) s
    )
  ) AS j
),
deferred AS (
  SELECT json_build_object(
    'pending', (SELECT count(*) FROM insurance_recon_deferred_card_sync_queue WHERE completed_at IS NULL),
    'cron', (
      SELECT coalesce(json_agg(row_to_json(c)), '[]'::json)
      FROM (
        SELECT jobid, schedule, command, active
        FROM cron.job
        WHERE command ILIKE '%insurance_recon%' OR command ILIKE '%deferred%'
        ORDER BY jobid
      ) c
    )
  ) AS j
),
backlog AS (
  SELECT json_build_object(
    'do_awaiting_reconcile', (
      SELECT json_build_object(
        'count', count(*),
        'mail_do_gap_inr', round(coalesce(sum(
          abs(coalesce(public._insurance_recon_effective_mail_do(cs.match_key),0) - coalesce(cs.internal_do_inr,0))
        ), 0), 2)
      )
      FROM insurance_recon_claim_status cs
      WHERE public.bodyshop_recon_ops_do_awaiting_reconcile(cs.repair_card_id, cs.match_key, cs.match_confidence, cs.exception_codes)
    ),
    'post_missing_main', (
      SELECT round(coalesce(sum(public.sum_insurance_recon_effective_component(cs.match_key, 'MAIN')), 0), 2)
      FROM insurance_recon_claim_status cs
      WHERE cs.repair_card_id IS NOT NULL AND cs.action_code = 'POST_MISSING'
        AND public.bodyshop_recon_auto_sync_identity_eligible(cs.repair_card_id, cs.match_key, cs.match_confidence, cs.exception_codes)
    ),
    'posted_gap_post_missing', (
      SELECT round(coalesce(sum(greatest(
        public.sum_insurance_recon_effective_component(cs.match_key, 'MAIN')
        - coalesce(li.main_p, 0), 0)), 0), 2)
      FROM insurance_recon_claim_status cs
      JOIN lines_ins li ON li.repair_card_id = cs.repair_card_id
      WHERE cs.action_code = 'POST_MISSING' AND cs.repair_card_id IS NOT NULL
        AND public.bodyshop_recon_auto_sync_identity_eligible(cs.repair_card_id, cs.match_key, cs.match_confidence, cs.exception_codes)
    ),
    'no_card_financial', (
      SELECT json_build_object(
        'count', count(*),
        'mail_do_inr', round(coalesce(sum(public._insurance_recon_effective_mail_do(cs.match_key)), 0), 2),
        'mail_main_inr', round(coalesce(sum(public.sum_insurance_recon_effective_component(cs.match_key, 'MAIN')), 0), 2)
      )
      FROM insurance_recon_claim_status cs
      WHERE cs.action_code = 'NO_CARD'
        AND (coalesce(public._insurance_recon_effective_mail_do(cs.match_key), 0) > 0.01
          OR public.sum_insurance_recon_effective_component(cs.match_key, 'MAIN') > 0.01)
    )
  ) AS j
),
dbl0245 AS (
  SELECT json_build_object(
    'revision', insurance_recon_auto_apply_revision(),
    'do_auto_corrected_10d', (
      SELECT coalesce(json_agg(row_to_json(x) ORDER BY day DESC), '[]'::json)
      FROM (
        SELECT (a.last_activity_at AT TIME ZONE 'Asia/Kolkata')::date AS day,
          count(*) AS n,
          round(sum(abs(coalesce(a.amount_inr, 0) - coalesce(a.previous_amount_inr, 0))), 2) AS delta_inr
        FROM bodyshop_auto_apply_event a, bounds b
        WHERE a.apply_category = 'do' AND a.last_activity_at >= b.t10
          AND a.previous_amount_inr IS NOT NULL
          AND abs(coalesce(a.amount_inr, 0) - coalesce(a.previous_amount_inr, 0)) > 0.5
        GROUP BY 1
      ) x
    ),
    'do_corrected_events_10d', (
      SELECT count(*) FROM bodyshop_auto_apply_event a, bounds b
      WHERE a.apply_category = 'do' AND a.last_activity_at >= b.t10
        AND (coalesce(a.detail, '') ILIKE '%capture%' OR a.previous_amount_inr IS NOT NULL)
    )
  ) AS j
)
SELECT json_build_object(
  'audited_at', (SELECT now() FROM bounds),
  'audited_at_ist', (SELECT now() AT TIME ZONE 'Asia/Kolkata' FROM bounds),
  'mgmt_snapshot', (SELECT j FROM mgmt_snapshot),
  'unalloc_no_do', (SELECT row_to_json(unalloc) FROM unalloc),
  'ingest_health', (SELECT j FROM ingest_health),
  'daily_ingest', (SELECT j FROM daily),
  'daily_auto_apply_first_kpi', (SELECT j FROM auto_apply_daily),
  'daily_insurance_ledger_posts', (SELECT j FROM ledger_post_daily),
  'daily_new_invoices', (SELECT j FROM invoice_daily),
  'ops_48h_advice_gap', (SELECT j FROM ops_48h),
  'post_missing', (SELECT j FROM post_missing),
  'deferred_and_cron', (SELECT j FROM deferred),
  'actionable_backlog', (SELECT j FROM backlog),
  'dbl0245', (SELECT j FROM dbl0245)
);
`)

const outPath = resolve(
  process.cwd(),
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-RECOVERY-FINANCIAL-AUDIT_2026-12-21.json',
)
writeFileSync(outPath, JSON.stringify({ audited_at: auditedAt, ...report }, null, 2))
console.log('Wrote', outPath)