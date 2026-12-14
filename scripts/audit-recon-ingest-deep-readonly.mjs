#!/usr/bin/env node
/** Read-only deep recon ingest audit (10 Dec 2026 → now). */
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
    { encoding: 'utf8', env: { ...process.env, PGPASSWORD: process.env.SUPABASE_DB_PASSWORD } },
  )
  if (res.status !== 0) {
    console.error(res.stderr || res.stdout)
    process.exit(1)
  }
  const raw = String(res.stdout ?? '').trim()
  return raw ? JSON.parse(raw) : null
}

loadEnv()

const report = psqlJson(`
WITH bounds AS (
  SELECT
    timestamptz '2026-12-10 00:00:00+05:30' AS t0,
    now() AS t1,
    timestamptz '2026-12-12 17:47:06+05:30' AS last_ingest,
    timestamptz '2026-12-12 14:00:00+05:30' AS insurer_deploy
),
op AS (
  SELECT e.*
  FROM insurance_recon_events e
  WHERE public.insurance_recon_event_is_operational(e.source_event_id)
)
SELECT json_build_object(
  'audited_at', (SELECT t1 FROM bounds),
  'ingest_health', (SELECT get_insurance_recon_ingest_health()),
  'ingest_by_ingested_day', (
    SELECT coalesce(json_agg(row_to_json(x) ORDER BY day), '[]'::json)
    FROM (
      SELECT (ingested_at AT TIME ZONE 'Asia/Kolkata')::date AS day,
             count(*) AS events,
             count(DISTINCT source_event_id) AS distinct_source_ids,
             count(*) FILTER (WHERE event_type = 'mailbox_evidence') AS mailbox,
             count(*) FILTER (WHERE event_type = 'payment_advisory') AS advisory,
             count(*) FILTER (WHERE event_type = 'insurance_do') AS insurance_do,
             count(*) FILTER (WHERE event_type = 'exception') AS exception,
             count(*) FILTER (WHERE payload ? 'extracted_payment') AS with_extracted_payment
      FROM op, bounds b
      WHERE ingested_at >= b.t0
      GROUP BY 1
    ) x
  ),
  'email_received_by_mail_day', (
    SELECT coalesce(json_agg(row_to_json(x) ORDER BY mail_day), '[]'::json)
    FROM (
      SELECT coalesce(email_date_ist, (source_email_received_at AT TIME ZONE 'Asia/Kolkata')::date) AS mail_day,
             count(*) AS events,
             count(DISTINCT source_event_id) AS distinct_source_ids
      FROM op, bounds b
      WHERE ingested_at >= b.t0
      GROUP BY 1
    ) x
    WHERE mail_day IS NOT NULL
  ),
  'dec10_14_unmatched_mail_sample', (
    SELECT coalesce(json_agg(row_to_json(x)), '[]'::json)
    FROM (
      SELECT e.id, e.ingested_at, e.email_date_ist, e.insurer, e.claim_norm, e.match_key,
             left(coalesce(e.email_subject,''), 80) AS subject,
             (e.payload ? 'extracted_payment') AS has_extracted,
             cs.repair_card_id, cs.match_confidence, cs.action_code
      FROM op e
      CROSS JOIN bounds b
      LEFT JOIN insurance_recon_claim_status cs ON cs.match_key = e.match_key AND cs.repair_card_id IS NOT NULL
      WHERE e.ingested_at >= b.t0
        AND e.event_type = 'mailbox_evidence'
        AND cs.repair_card_id IS NULL
      ORDER BY e.ingested_at DESC
      LIMIT 20
    ) x
  ),
  'mailbox_with_extracted_unmatched', (
    SELECT json_build_object(
      'events', count(*),
      'distinct_claims', count(DISTINCT nullif(btrim(claim_norm), '')),
      'sum_main_inr', coalesce(sum((payload->'extracted_payment'->>'main_inr')::numeric), 0)
    )
    FROM op e
    CROSS JOIN bounds b
    LEFT JOIN insurance_recon_claim_status cs ON cs.match_key = e.match_key AND cs.repair_card_id IS NOT NULL
    WHERE e.ingested_at >= b.t0
      AND e.payload ? 'extracted_payment'
      AND cs.repair_card_id IS NULL
  ),
  'pending_auto_apply_eligible', (
    SELECT json_build_object(
      'cards_with_open_insurance_due', (
        SELECT count(DISTINCT s.repair_card_id)
        FROM bodyshop_settlements s
        JOIN bodyshop_repair_cards c ON c.id = s.repair_card_id
        WHERE coalesce(c.overall_status, 'active') <> 'cancelled'
          AND coalesce(s.insurance_due_amount, 0) > 0
      ),
      'open_due_inr', (
        SELECT coalesce(sum(s.insurance_due_amount), 0)
        FROM bodyshop_settlements s
        JOIN bodyshop_repair_cards c ON c.id = s.repair_card_id
        WHERE coalesce(c.overall_status, 'active') <> 'cancelled'
          AND coalesce(s.insurance_due_amount, 0) > 0
      ),
      'claims_needs_action', (
        SELECT count(*) FROM insurance_recon_claim_status WHERE action_code IS NOT NULL AND action_code <> 'OK'
      )
    )
  ),
  'oauth_audit_since_dec10', (
    SELECT coalesce(json_agg(row_to_json(x) ORDER BY created_at DESC), '[]'::json)
    FROM (
      SELECT event, created_at, error_code, left(coalesce(client_id,''), 40) AS client_id,
             left(coalesce(meta::text,''), 120) AS meta_preview
      FROM insurance_recon_oauth_audit, bounds b
      WHERE created_at >= b.t0
      ORDER BY created_at DESC
      LIMIT 30
    ) x
  ),
  'auto_apply_by_day', (
    SELECT coalesce(json_agg(row_to_json(x) ORDER BY day DESC), '[]'::json)
    FROM (
      SELECT (applied_at AT TIME ZONE 'Asia/Kolkata')::date AS day, count(*) AS n
      FROM bodyshop_auto_apply_event, bounds b
      WHERE applied_at >= b.t0
      GROUP BY 1
    ) x
  ),
  'recon_claim_status_updates_after_insurer_deploy', (
    SELECT json_build_object(
      'rows_touched', count(*),
      'distinct_match_keys', count(DISTINCT match_key)
    )
    FROM insurance_recon_claim_status cs, bounds b
    WHERE cs.updated_at >= b.insurer_deploy
  ),
  'financial_totals_snapshot', (
    SELECT json_build_object(
      'invoice_amount', coalesce(sum(s.invoice_amount), 0),
      'insurance_due', coalesce(sum(s.insurance_due_amount), 0)
    )
    FROM bodyshop_settlements s
    JOIN bodyshop_repair_cards c ON c.id = s.repair_card_id
    WHERE s.do_amount IS NOT NULL AND coalesce(c.overall_status, 'active') <> 'cancelled'
  ),
  'last_ingest_events', (
    SELECT coalesce(json_agg(row_to_json(x)), '[]'::json)
    FROM (
      SELECT id, ingested_at, event_type, excluded_from_post, insurer, claim_norm,
             left(source_event_id, 60) AS source_event_id,
             (payload ? 'extracted_payment') AS has_extracted
      FROM op
      ORDER BY ingested_at DESC
      LIMIT 12
    ) x
  )
) AS j;
`)

const out = resolve(
  process.cwd(),
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-RECON-INGEST-DEEP-AUDIT_2026-12-14.json',
)
writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`)
console.log(JSON.stringify(report, null, 2))