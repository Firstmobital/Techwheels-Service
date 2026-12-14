#!/usr/bin/env node
/** Read-only: auto-apply vs mailbox ingest in rolling windows (production). */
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
    now() AS ts_now,
    now() - interval '48 hours' AS t48,
    now() - interval '7 days' AS t7,
    timestamptz '2026-12-07 00:00:00+05:30' AS tracking_since,
    timestamptz '2026-12-12 14:00:00+05:30' AS insurer_identity_deploy_approx
)
SELECT json_build_object(
  'audited_at', (SELECT ts_now FROM bounds),
  'windows', json_build_object(
    'last_48h', json_build_object(
      'auto_apply_events', (
        SELECT coalesce(json_agg(row_to_json(x) ORDER BY x.last_applied_at DESC NULLS LAST), '[]'::json)
        FROM (
          SELECT apply_category, count(*) AS events, max(applied_at) AS last_applied_at
          FROM bodyshop_auto_apply_event, bounds b
          WHERE applied_at >= b.t48
          GROUP BY 1
        ) x
      ),
      'auto_apply_total', (
        SELECT count(*) FROM bodyshop_auto_apply_event, bounds b WHERE applied_at >= b.t48
      ),
      'recon_events_ingested', (
        SELECT coalesce(json_agg(row_to_json(x) ORDER BY x.n DESC), '[]'::json)
        FROM (
          SELECT event_type, count(*) AS n, max(ingested_at) AS last_ingested_at
          FROM insurance_recon_events, bounds b
          WHERE ingested_at >= b.t48
          GROUP BY 1
        ) x
      ),
      'recon_events_total', (
        SELECT count(*) FROM insurance_recon_events, bounds b WHERE ingested_at >= b.t48
      ),
      'operational_mail_evidence', (
        SELECT count(*)
        FROM insurance_recon_events e, bounds b
        WHERE e.ingested_at >= b.t48
          AND e.event_type = 'mailbox_evidence'
          AND coalesce(e.excluded_from_post, false) = false
      )
    ),
    'last_7d', json_build_object(
      'auto_apply_by_day', (
        SELECT coalesce(json_agg(x ORDER BY day DESC), '[]'::json)
        FROM (
          SELECT date_trunc('day', applied_at AT TIME ZONE 'Asia/Kolkata')::date AS day,
                 count(*) AS n
          FROM bodyshop_auto_apply_event, bounds b
          WHERE applied_at >= b.t7
          GROUP BY 1
        ) x
      ),
      'recon_ingest_by_day', (
        SELECT coalesce(json_agg(x ORDER BY day DESC), '[]'::json)
        FROM (
          SELECT date_trunc('day', ingested_at AT TIME ZONE 'Asia/Kolkata')::date AS day,
                 count(*) AS n
          FROM insurance_recon_events, bounds b
          WHERE ingested_at >= b.t7
          GROUP BY 1
        ) x
      )
    ),
    'since_tracking_dec7', json_build_object(
      'auto_apply_kpi', (
        SELECT json_build_object(
          'do', count(*) FILTER (WHERE apply_category = 'do'),
          'advice', count(*) FILTER (WHERE apply_category = 'advice'),
          'invoice', count(*) FILTER (WHERE apply_category = 'invoice'),
          'unique_cards', count(DISTINCT repair_card_id)
        )
        FROM bodyshop_auto_apply_event, bounds b
        WHERE applied_at >= b.tracking_since
      )
    ),
    'after_insurer_identity_deploy', json_build_object(
      'auto_apply_total', (
        SELECT count(*) FROM bodyshop_auto_apply_event, bounds b WHERE applied_at >= b.insurer_identity_deploy_approx
      ),
      'recon_ingest_total', (
        SELECT count(*) FROM insurance_recon_events, bounds b WHERE ingested_at >= b.insurer_identity_deploy_approx
      )
    )
  ),
  'latest_auto_apply', (
    SELECT coalesce(json_agg(x), '[]'::json)
    FROM (
      SELECT repair_card_id, apply_category, applied_at, source_system, left(coalesce(detail,''), 80) AS detail
      FROM bodyshop_auto_apply_event
      ORDER BY applied_at DESC
      LIMIT 8
    ) x
  ),
  'latest_recon_ingest', (
    SELECT coalesce(json_agg(x), '[]'::json)
    FROM (
      SELECT id, event_type, ingested_at, left(coalesce(insurer,''), 40) AS insurer, left(coalesce(match_key,''), 60) AS match_key
      FROM insurance_recon_events
      ORDER BY ingested_at DESC
      LIMIT 8
    ) x
  ),
  'unmatched_mail_last_48h_sample', (
    SELECT coalesce(json_agg(x), '[]'::json)
    FROM (
      SELECT e.id, e.ingested_at, e.insurer, e.claim_norm, e.event_type, cs.repair_card_id, cs.match_confidence
      FROM insurance_recon_events e
      CROSS JOIN bounds b
      LEFT JOIN insurance_recon_claim_status cs ON cs.match_key = e.match_key AND cs.repair_card_id IS NOT NULL
      WHERE e.ingested_at >= b.t48
        AND e.event_type IN ('mailbox_evidence', 'exception')
      ORDER BY e.ingested_at DESC
      LIMIT 15
    ) x
  )
) AS j;
`)

const out = resolve(
  process.cwd(),
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-RECON-AUTO-APPLY-48H-AUDIT_2026-12-14.json',
)
writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`)
console.log(JSON.stringify(report, null, 2))