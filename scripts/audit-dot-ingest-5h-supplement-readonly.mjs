#!/usr/bin/env node
/** Read-only supplement: DO/Advice performance, before-after card, null-key scan, ingest vs backlog. */
import { readFileSync, writeFileSync, mkdirSync } from 'fs'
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
  if (res.status !== 0) throw new Error(res.stderr || res.stdout)
  const lines = String(res.stdout ?? '')
    .trim()
    .split('\n')
    .filter(Boolean)
  const jsonLine = [...lines].reverse().find((l) => l.startsWith('{'))
  return jsonLine ? JSON.parse(jsonLine) : null
}

loadEnv()

const sql = `
SELECT set_config('statement_timeout', '600000', false);

WITH win AS (
  SELECT
    (now() AT TIME ZONE 'Asia/Kolkata') AS ist_now,
    ((now() AT TIME ZONE 'Asia/Kolkata') - interval '5 hours') AS ist_from,
    ((now() AT TIME ZONE 'Asia/Kolkata') - interval '5 hours')::timestamp AT TIME ZONE 'Asia/Kolkata' AS ts_from
),
ev AS (
  SELECT e.*,
    e.ingested_at AT TIME ZONE 'Asia/Kolkata' AS ingested_ist,
    e.ingested_at AS ingested_ts,
    public.insurance_recon_event_is_operational(e.source_event_id) AS operational
  FROM insurance_recon_events e, win w
  WHERE e.ingested_at >= w.ts_from AND e.effective_status = 'active'
),
ev_op AS (SELECT * FROM ev WHERE operational),
do_like AS (
  SELECT * FROM ev_op e
  WHERE lower(e.event_type) IN ('insurance_do', 'mailbox_evidence')
    AND (
      e.evidence_type ILIKE '%do%'
      OR e.evidence_type ILIKE '%delivery%'
      OR e.evidence_type ILIKE '%repair order%'
      OR e.evidence_type ILIKE '%liability%'
      OR e.evidence_type ILIKE '%authorization%'
      OR (e.payload->'extracted_payment'->'source_facts' ? 'liability_do_inr_as_printed')
      OR coalesce(e.do_amount_inr, 0) > 0
    )
),
adv_like AS (
  SELECT * FROM ev_op e
  WHERE lower(e.event_type) IN ('payment_advisory', 'mailbox_evidence')
    AND (
      e.evidence_type ILIKE '%payment%'
      OR e.evidence_type ILIKE '%advice%'
      OR e.evidence_type ILIKE '%settlement%'
      OR e.evidence_type ILIKE '%full_and_final%'
      OR (e.payload->'extracted_payment'->'source_facts' ? 'net_paid_inr_as_printed')
      OR (e.payload->'extracted_payment'->'source_facts' ? 'payment_amount_inr_as_printed')
      OR coalesce(e.net_inr, 0) > 0
    )
),
dist_do AS (
  SELECT DISTINCT ON (coalesce(nullif(btrim(e.match_key), ''), 'ev:' || e.id::text))
    e.id AS event_id, e.ingested_ist, e.ingested_ts, e.insurer, e.claim_norm, e.match_key,
    e.vehicle, e.event_type, e.evidence_type, e.do_amount_inr, e.net_inr,
    cs.repair_card_id, cs.action_code,
    public._insurance_recon_effective_mail_do(e.match_key) AS mail_do_inr,
    public.sum_insurance_recon_effective_component(e.match_key, 'MAIN') AS eff_main,
    public.bodyshop_recon_has_validated_payment_advice(e.match_key) AS has_validated_advice
  FROM do_like e
  LEFT JOIN insurance_recon_claim_status cs ON cs.match_key = e.match_key
  ORDER BY coalesce(nullif(btrim(e.match_key), ''), 'ev:' || e.id::text), e.ingested_at DESC
),
dist_adv AS (
  SELECT DISTINCT ON (coalesce(nullif(btrim(e.match_key), ''), 'ev:' || e.id::text))
    e.id AS event_id, e.ingested_ist, e.ingested_ts, e.insurer, e.claim_norm, e.match_key,
    e.vehicle, e.event_type, e.evidence_type, e.do_amount_inr, e.net_inr,
    cs.repair_card_id, cs.action_code,
    public.sum_insurance_recon_effective_component(e.match_key, 'MAIN') AS eff_main,
    public.bodyshop_recon_has_validated_payment_advice(e.match_key) AS has_validated_advice,
    public._insurance_recon_effective_mail_do(e.match_key) AS mail_do_inr
  FROM adv_like e
  LEFT JOIN insurance_recon_claim_status cs ON cs.match_key = e.match_key
  ORDER BY coalesce(nullif(btrim(e.match_key), ''), 'ev:' || e.id::text), e.ingested_at DESC
),
card_metrics AS (
  SELECT
    d.event_id,
    d.repair_card_id,
    d.ingested_ts,
    (SELECT coalesce(s.do_amount, 0) FROM bodyshop_settlements s WHERE s.repair_card_id = d.repair_card_id LIMIT 1) AS card_do_now,
    (SELECT coalesce(sum(l.amount), 0) FROM bodyshop_settlement_lines l
      WHERE l.repair_card_id = d.repair_card_id AND l.party = 'insurance' AND l.component = 'MAIN'
        AND NOT l.is_reversed AND l.line_type = 'do_component'
        AND l.created_at < d.ingested_ts) AS ledger_main_before_ingest,
    (SELECT coalesce(sum(l.amount), 0) FROM bodyshop_settlement_lines l
      WHERE l.repair_card_id = d.repair_card_id AND l.party = 'insurance' AND l.component = 'MAIN'
        AND NOT l.is_reversed AND l.line_type = 'do_component') AS ledger_main_now,
    (SELECT coalesce(sum(l.amount), 0) FROM bodyshop_settlement_lines l, win w
      WHERE l.repair_card_id = d.repair_card_id AND l.party = 'insurance' AND l.component = 'MAIN'
        AND NOT l.is_reversed AND l.line_type = 'do_component'
        AND l.created_at >= d.ingested_ts AND l.created_at >= w.ts_from) AS ledger_main_posted_since_ingest_in_window
  FROM (SELECT event_id, repair_card_id, ingested_ts FROM dist_do
        UNION SELECT event_id, repair_card_id, ingested_ts FROM dist_adv) d
),
do_enriched AS (
  SELECT d.*,
    m.card_do_now, m.ledger_main_before_ingest, m.ledger_main_now, m.ledger_main_posted_since_ingest_in_window,
    ada.amount_inr AS auto_do_amt, ada.applied_at AS auto_do_at,
    adva.amount_inr AS auto_advice_amt, adva.applied_at AS auto_advice_at,
    CASE
      WHEN nullif(btrim(d.match_key), '') IS NULL THEN 'blocked_null_match_key'
      WHEN d.repair_card_id IS NULL OR d.action_code = 'NO_CARD' THEN 'blocked_no_card'
      WHEN coalesce(d.mail_do_inr, d.do_amount_inr, 0) <= 0 THEN 'not_actionable_no_do_amount'
      WHEN ada.applied_at IS NOT NULL AND ada.applied_at >= (SELECT ts_from FROM win)
        AND EXISTS (SELECT 1 FROM ev_op e2 WHERE e2.match_key = d.match_key AND e2.ingested_ts <= ada.applied_at + interval '15 minutes')
      THEN 'do_newly_logged_in_window_ingest_linked'
      WHEN ada.applied_at IS NOT NULL AND ada.applied_at >= (SELECT ts_from FROM win) THEN 'do_newly_logged_in_window_backlog'
      WHEN ada.applied_at IS NOT NULL AND ada.applied_at < (SELECT ts_from FROM win) THEN 'do_previously_applied'
      WHEN coalesce(d.mail_do_inr, 0) > 0.01 AND m.card_do_now >= coalesce(d.mail_do_inr, d.do_amount_inr, 0) - 0.02
        THEN 'do_on_card_already_aligned'
      ELSE 'do_pending_or_not_captured'
    END AS do_disposition,
    CASE
      WHEN coalesce(d.eff_main, 0) > 0.01 AND coalesce(m.ledger_main_now, 0) >= coalesce(d.eff_main, 0) - 0.02
        AND m.ledger_main_posted_since_ingest_in_window > 0.01 THEN 'revised_in_window'
      WHEN coalesce(d.eff_main, 0) > 0.01 AND coalesce(m.ledger_main_now, 0) >= coalesce(d.eff_main, 0) - 0.02 THEN 'previously_applied'
      ELSE NULL
    END AS advice_ledger_disposition
  FROM dist_do d
  LEFT JOIN card_metrics m ON m.event_id = d.event_id
  LEFT JOIN bodyshop_auto_apply_event ada ON ada.repair_card_id = d.repair_card_id AND ada.apply_category = 'do'
  LEFT JOIN bodyshop_auto_apply_event adva ON adva.repair_card_id = d.repair_card_id AND adva.apply_category = 'advice'
),
adv_enriched AS (
  SELECT d.*,
    m.card_do_now, m.ledger_main_before_ingest, m.ledger_main_now, m.ledger_main_posted_since_ingest_in_window,
    ada.amount_inr AS auto_do_amt, ada.applied_at AS auto_do_at,
    adva.amount_inr AS auto_advice_amt, adva.applied_at AS auto_advice_at,
    CASE
      WHEN nullif(btrim(d.match_key), '') IS NULL THEN 'blocked_null_match_key'
      WHEN d.repair_card_id IS NULL OR d.action_code = 'NO_CARD' THEN 'blocked_no_card'
      WHEN NOT coalesce(d.has_validated_advice, false) AND coalesce(d.eff_main, 0) <= 0.01 THEN 'not_actionable_no_validated_main'
      WHEN 'DUPLICATE_FINANCIAL_EVIDENCE' = ANY (coalesce(cs.exception_codes, '{}')) THEN 'blocked_duplicate_financial'
      WHEN adva.applied_at IS NOT NULL AND adva.applied_at >= (SELECT ts_from FROM win)
        AND m.ledger_main_posted_since_ingest_in_window > 0.01
        AND EXISTS (SELECT 1 FROM ev_op e2 WHERE e2.match_key = d.match_key AND e2.ingested_ts <= adva.applied_at + interval '15 minutes')
      THEN 'advice_new_in_window_ingest_linked'
      WHEN adva.applied_at IS NOT NULL AND adva.applied_at >= (SELECT ts_from FROM win)
        AND m.ledger_main_posted_since_ingest_in_window > 0.01 THEN 'advice_new_in_window_backlog'
      WHEN adva.applied_at IS NOT NULL AND adva.applied_at >= (SELECT ts_from FROM win)
        AND coalesce(m.ledger_main_now, 0) >= coalesce(d.eff_main, 0) - 0.02
        THEN 'advice_log_only_realign_no_new_lines'
      WHEN coalesce(m.ledger_main_now, 0) >= coalesce(d.eff_main, 0) - 0.02
        AND m.ledger_main_before_ingest >= coalesce(d.eff_main, 0) - 0.02 THEN 'previously_applied'
      WHEN coalesce(m.ledger_main_now, 0) >= coalesce(d.eff_main, 0) - 0.02
        AND m.ledger_main_posted_since_ingest_in_window > 0.01 THEN 'revised_in_window'
      WHEN coalesce(m.ledger_main_now, 0) >= coalesce(d.eff_main, 0) - 0.02 THEN 'ledger_aligned'
      ELSE 'advice_eligible_unapplied'
    END AS advice_disposition,
    cs.exception_codes,
    CASE WHEN d.repair_card_id IS NOT NULL AND coalesce(d.eff_main, 0) > 0.01
      AND coalesce(m.ledger_main_now, 0) < coalesce(d.eff_main, 0) - 0.02
      THEN public.sync_bodyshop_insurance_recon_for_card(d.repair_card_id, true, false)
      ELSE NULL END AS dry_sync
  FROM dist_adv d
  LEFT JOIN insurance_recon_claim_status cs ON cs.match_key = d.match_key
  LEFT JOIN card_metrics m ON m.event_id = d.event_id
  LEFT JOIN bodyshop_auto_apply_event ada ON ada.repair_card_id = d.repair_card_id AND ada.apply_category = 'do'
  LEFT JOIN bodyshop_auto_apply_event adva ON adva.repair_card_id = d.repair_card_id AND adva.apply_category = 'advice'
),
null_key_events AS (
  SELECT e.id, e.ingested_ist, e.insurer, e.event_type, e.evidence_type,
    left(coalesce(e.email_subject, ''), 100) AS subject,
    e.do_amount_inr, e.net_inr, e.claim_norm, e.vehicle,
    e.payload->'extracted_payment'->'source_facts' AS source_facts,
    e.payload->'extracted_payment'->>'claim_number' AS payload_claim,
    e.payload->'extracted_identity' AS extracted_identity,
    (e.payload->'extracted_payment'->'source_facts' ? 'liability_do_inr_as_printed') AS fact_has_do,
    (e.payload->'extracted_payment'->'source_facts' ? 'net_paid_inr_as_printed') AS fact_has_net,
    (e.payload->'extracted_payment'->'source_facts' ? 'payment_amount_inr_as_printed') AS fact_has_payment,
    (
      coalesce(e.do_amount_inr, 0) > 0
      OR coalesce(e.net_inr, 0) > 0
      OR (e.payload->'extracted_payment'->'source_facts' ? 'liability_do_inr_as_printed')
      OR (e.payload->'extracted_payment'->'source_facts' ? 'net_paid_inr_as_printed')
      OR (e.payload->'extracted_payment'->'source_facts' ? 'payment_amount_inr_as_printed')
      OR nullif(btrim(e.payload->'extracted_payment'->>'claim_number'), '') IS NOT NULL
      OR jsonb_array_length(coalesce(e.payload->'extracted_payment'->'rows', '[]'::jsonb)) > 0
    ) AS has_financial_or_claim_payload,
    CASE
      WHEN coalesce(e.do_amount_inr, 0) > 0 OR (e.payload->'extracted_payment'->'source_facts' ? 'liability_do_inr_as_printed')
        THEN 'do_signal_without_match_key'
      WHEN coalesce(e.net_inr, 0) > 0 OR (e.payload->'extracted_payment'->'source_facts' ? 'net_paid_inr_as_printed')
        THEN 'advice_signal_without_match_key'
      WHEN jsonb_array_length(coalesce(e.payload->'extracted_payment'->'rows', '[]'::jsonb)) > 0 THEN 'tabular_payment_rows_unbound'
      WHEN nullif(btrim(e.claim_norm), '') IS NOT NULL THEN 'claim_norm_present_but_key_null'
      ELSE 'correspondence_no_actionable_financials'
    END AS null_key_review_class
  FROM ev_op e
  WHERE nullif(btrim(e.match_key), '') IS NULL
),
ingest_cards AS (
  SELECT DISTINCT cs.repair_card_id, e.match_key, min(e.ingested_ts) AS first_ingest_ts
  FROM ev_op e
  JOIN insurance_recon_claim_status cs ON cs.match_key = e.match_key
  WHERE cs.repair_card_id IS NOT NULL
  GROUP BY cs.repair_card_id, e.match_key
),
auto_window AS (
  SELECT a.*, w.ts_from
  FROM bodyshop_auto_apply_event a, win w
  WHERE a.applied_at >= w.ts_from
),
backlog_vs_ingest AS (
  SELECT
    a.apply_category,
    a.repair_card_id,
    a.amount_inr,
    a.applied_at AT TIME ZONE 'Asia/Kolkata' AS applied_ist,
    ic.match_key,
    ic.first_ingest_ts,
    CASE
      WHEN ic.repair_card_id IS NOT NULL AND a.applied_at BETWEEN ic.first_ingest_ts AND ic.first_ingest_ts + interval '30 minutes'
        THEN 'ingest_triggered'
      WHEN ic.repair_card_id IS NOT NULL THEN 'ingest_card_late_apply'
      ELSE 'historical_backlog_no_ingest_key_in_window'
    END AS attribution
  FROM auto_window a
  LEFT JOIN ingest_cards ic ON ic.repair_card_id = a.repair_card_id
),
insurer_roll AS (
  SELECT coalesce(nullif(btrim(d.insurer), ''), 'Unknown') AS insurer,
    count(*)::int AS distinct_do_identities,
    count(*) FILTER (WHERE d.do_disposition LIKE 'do_newly%')::int AS do_new_log,
    count(*) FILTER (WHERE d.do_disposition = 'do_previously_applied')::int AS do_prior,
    count(*) FILTER (WHERE d.do_disposition LIKE 'blocked%')::int AS do_blocked
  FROM do_enriched d
  GROUP BY 1
)
SELECT jsonb_build_object(
  'audited_at_ist', (SELECT ist_now FROM win),
  'window_from_ist', (SELECT ist_from FROM win),
  'counts', jsonb_build_object(
    'do_signal_events', (SELECT count(*) FROM do_like),
    'advice_signal_events', (SELECT count(*) FROM adv_like),
    'distinct_actionable_do_identities', (SELECT count(*) FROM dist_do),
    'distinct_actionable_advice_identities', (SELECT count(*) FROM dist_adv),
    'null_match_key_operational_events', (SELECT count(*) FROM null_key_events)
  ),
  'do_disposition_summary', (
    SELECT coalesce(jsonb_object_agg(do_disposition, cnt), '{}'::jsonb)
    FROM (SELECT do_disposition, count(*)::int cnt FROM do_enriched GROUP BY 1) s
  ),
  'advice_disposition_summary', (
    SELECT coalesce(jsonb_object_agg(advice_disposition, cnt), '{}'::jsonb)
    FROM (SELECT advice_disposition, count(*)::int cnt FROM adv_enriched GROUP BY 1) s
  ),
  'eligible_unapplied_do', (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'match_key', match_key, 'repair_card_id', repair_card_id,
      'mail_do_inr', coalesce(mail_do_inr, do_amount_inr),
      'card_do_now', card_do_now, 'do_disposition', do_disposition,
      'reason', do_disposition
    ) ORDER BY match_key), '[]'::jsonb)
    FROM do_enriched
    WHERE nullif(btrim(match_key), '') IS NOT NULL
      AND coalesce(mail_do_inr, do_amount_inr, 0) > 0.01
      AND do_disposition IN ('blocked_no_card', 'do_pending_or_not_captured', 'blocked_null_match_key')
  ),
  'eligible_unapplied_advice', (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'match_key', match_key, 'repair_card_id', repair_card_id,
      'eff_main', eff_main, 'ledger_main_now', ledger_main_now,
      'advice_disposition', advice_disposition,
      'reason', coalesce(dry_sync->>'outcome' || ':' || coalesce(dry_sync->>'reason',''), advice_disposition),
      'exception_codes', exception_codes
    ) ORDER BY match_key), '[]'::jsonb)
    FROM adv_enriched
    WHERE coalesce(eff_main, 0) > 0.01
      AND advice_disposition IN ('blocked_no_card', 'advice_eligible_unapplied', 'blocked_duplicate_financial')
  ),
  'do_only_auto_apply_in_window', (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'repair_card_id', d.repair_card_id, 'match_key', d.match_key,
      'mail_do_inr', coalesce(d.mail_do_inr, d.do_amount_inr),
      'eff_main', d.eff_main, 'has_validated_advice', d.has_validated_advice,
      'auto_do_at', d.auto_do_at AT TIME ZONE 'Asia/Kolkata',
      'auto_do_amt', d.auto_do_amt
    ) ORDER BY d.auto_do_at), '[]'::jsonb)
    FROM do_enriched d, win w
    WHERE d.auto_do_at >= w.ts_from
      AND coalesce(d.eff_main, 0) <= 0.01
  ),
  'auto_apply_attribution', (
    SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY applied_ist, apply_category), '[]'::jsonb)
    FROM backlog_vs_ingest x
  ),
  'auto_apply_attribution_summary', (
    SELECT coalesce(jsonb_object_agg(attribution || '_' || apply_category, cnt), '{}'::jsonb)
    FROM (
      SELECT attribution, apply_category, count(*)::int cnt
      FROM backlog_vs_ingest GROUP BY 1, 2
    ) s
  ),
  'null_key_financial_review', (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'id', id, 'ingested_ist', ingested_ist, 'insurer', insurer,
      'event_type', event_type, 'evidence_type', evidence_type,
      'subject', subject, 'do_amount_inr', do_amount_inr, 'net_inr', net_inr,
      'claim_norm', claim_norm, 'vehicle', vehicle, 'payload_claim', payload_claim,
      'has_financial_or_claim_payload', has_financial_or_claim_payload,
      'null_key_review_class', null_key_review_class
    ) ORDER BY ingested_ist, id), '[]'::jsonb)
    FROM null_key_events
  ),
  'null_key_summary', (
    SELECT coalesce(jsonb_object_agg(null_key_review_class, cnt), '{}'::jsonb)
    FROM (SELECT null_key_review_class, count(*)::int cnt FROM null_key_events GROUP BY 1) s
  ),
  'null_key_overlooked_actionable', (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'id', id, 'ingested_ist', ingested_ist, 'insurer', insurer,
      'subject', subject, 'do_amount_inr', do_amount_inr, 'net_inr', net_inr,
      'claim_norm', claim_norm, 'null_key_review_class', null_key_review_class
    ) ORDER BY ingested_ist), '[]'::jsonb)
    FROM null_key_events
    WHERE has_financial_or_claim_payload AND null_key_review_class <> 'correspondence_no_actionable_financials'
  ),
  'do_identity_table', (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'ingested_ist', ingested_ist, 'insurer', insurer, 'claim_norm', claim_norm, 'match_key', match_key,
      'repair_card_id', repair_card_id, 'mail_do_inr', coalesce(mail_do_inr, do_amount_inr),
      'card_do_before_proxy', card_do_now, 'ledger_main_before', ledger_main_before_ingest,
      'ledger_main_now', ledger_main_now, 'ledger_main_delta_in_window', ledger_main_posted_since_ingest_in_window,
      'auto_do_amt', auto_do_amt, 'auto_do_at', auto_do_at, 'eff_main', eff_main,
      'has_validated_advice', has_validated_advice, 'do_disposition', do_disposition,
      'advice_ledger_disposition', advice_ledger_disposition
    ) ORDER BY ingested_ist, match_key NULLS LAST), '[]'::jsonb)
    FROM do_enriched
  ),
  'advice_identity_table', (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'ingested_ist', ingested_ist, 'insurer', insurer, 'claim_norm', claim_norm, 'match_key', match_key,
      'repair_card_id', repair_card_id, 'eff_main', eff_main, 'mail_do_inr', mail_do_inr,
      'ledger_main_before', ledger_main_before_ingest, 'ledger_main_now', ledger_main_now,
      'ledger_main_delta_in_window', ledger_main_posted_since_ingest_in_window,
      'auto_advice_amt', auto_advice_amt, 'auto_advice_at', auto_advice_at,
      'auto_do_amt', auto_do_amt, 'advice_disposition', advice_disposition,
      'dry_sync_outcome', dry_sync->>'outcome', 'dry_sync_reason', dry_sync->>'reason'
    ) ORDER BY ingested_ist, match_key NULLS LAST), '[]'::jsonb)
    FROM adv_enriched
  ),
  'insurer_do_roll', (SELECT coalesce(jsonb_agg(to_jsonb(insurer_roll) ORDER BY insurer), '[]'::jsonb) FROM insurer_roll),
  'consolidated_performance', (
    SELECT jsonb_build_object(
      'do_signal_events', (SELECT count(*) FROM do_like),
      'advice_signal_events', (SELECT count(*) FROM adv_like),
      'distinct_do_identities', (SELECT count(*) FROM dist_do),
      'distinct_advice_identities', (SELECT count(*) FROM dist_adv),
      'do_new_log_ingest_linked', (SELECT count(*) FROM do_enriched WHERE do_disposition = 'do_newly_logged_in_window_ingest_linked'),
      'do_new_log_backlog', (SELECT count(*) FROM do_enriched WHERE do_disposition = 'do_newly_logged_in_window_backlog'),
      'advice_new_lines_ingest_linked', (SELECT count(*) FROM adv_enriched WHERE advice_disposition = 'advice_new_in_window_ingest_linked'),
      'advice_new_lines_backlog', (SELECT count(*) FROM adv_enriched WHERE advice_disposition = 'advice_new_in_window_backlog'),
      'advice_revised_in_window', (SELECT count(*) FROM adv_enriched WHERE advice_disposition = 'revised_in_window'),
      'advice_log_realign_only', (SELECT count(*) FROM adv_enriched WHERE advice_disposition = 'advice_log_only_realign_no_new_lines'),
      'auto_do_rows_in_window', (SELECT count(*) FROM auto_window WHERE apply_category = 'do'),
      'auto_advice_rows_in_window', (SELECT count(*) FROM auto_window WHERE apply_category = 'advice'),
      'auto_do_inr', (SELECT coalesce(sum(amount_inr),0) FROM auto_window WHERE apply_category = 'do'),
      'auto_advice_inr', (SELECT coalesce(sum(amount_inr),0) FROM auto_window WHERE apply_category = 'advice'),
      'ingest_triggered_do_logs', (SELECT count(*) FROM backlog_vs_ingest WHERE apply_category='do' AND attribution='ingest_triggered'),
      'ingest_triggered_advice_logs', (SELECT count(*) FROM backlog_vs_ingest WHERE apply_category='advice' AND attribution='ingest_triggered'),
      'backlog_do_logs', (SELECT count(*) FROM backlog_vs_ingest WHERE apply_category='do' AND attribution='historical_backlog_no_ingest_key_in_window'),
      'backlog_advice_logs', (SELECT count(*) FROM backlog_vs_ingest WHERE apply_category='advice' AND attribution='historical_backlog_no_ingest_key_in_window')
    )
  )
);
`

const report = psqlJson(sql)
const outPath = resolve(
  process.cwd(),
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-DOT-INGEST-5H-SUPPLEMENT_' +
    new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) +
    '.json',
)
mkdirSync(resolve(outPath, '..'), { recursive: true })
writeFileSync(outPath, JSON.stringify({ output_path: outPath, ...report }, null, 2))
console.log(JSON.stringify({ output_path: outPath, counts: report.counts, consolidated: report.consolidated_performance }, null, 2))