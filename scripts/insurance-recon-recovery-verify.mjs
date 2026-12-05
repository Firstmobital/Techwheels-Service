#!/usr/bin/env node
/**
 * Verify targeted recovery snapshot can regenerate restoration SQL (dry-run; no DB writes).
 * Usage: node scripts/insurance-recon-recovery-verify.mjs <snapshot.json>
 */
import { readFileSync, writeFileSync } from 'fs'
import { resolve } from 'path'

const snapPath = resolve(process.argv[2] || '')
if (!snapPath) {
  console.error('Usage: node insurance-recon-recovery-verify.mjs <snapshot.json>')
  process.exit(1)
}

const snap = JSON.parse(readFileSync(snapPath, 'utf8'))
const lines = [
  '-- GENERATED recovery SQL (review before execution)',
  '-- Restores insurance_recon_claim_status and insurance_recon_events.match_key from snapshot',
  'BEGIN;',
]

for (const cs of snap.claim_status ?? []) {
  lines.push(
    `UPDATE public.insurance_recon_claim_status SET
  repair_card_id = ${cs.repair_card_id ?? 'NULL'},
  match_confidence = ${cs.match_confidence ?? 'NULL'},
  action_code = ${sqlStr(cs.action_code)},
  suggested_main = ${num(cs.suggested_main)},
  suggested_gst = ${num(cs.suggested_gst)},
  suggested_tds = ${num(cs.suggested_tds)},
  effective_main = ${num(cs.effective_main)},
  effective_gst = ${num(cs.effective_gst)},
  effective_tds = ${num(cs.effective_tds)},
  effective_liability_inr = ${num(cs.effective_liability_inr)},
  exception_codes = ${sqlArr(cs.exception_codes)},
  integrity_flags = '${JSON.stringify(cs.integrity_flags ?? {}).replace(/'/g, "''")}'::jsonb,
  matcher_version_used = ${sqlStr(cs.matcher_version_used)}
WHERE match_key = ${sqlStr(cs.match_key)};`,
  )
}

for (const e of snap.events ?? []) {
  if (e.match_key == null) continue
  lines.push(
    `UPDATE public.insurance_recon_events SET match_key = ${sqlStr(e.match_key)} WHERE id = ${e.id};`,
  )
}

lines.push('COMMIT;')

function sqlStr(v) {
  if (v == null) return 'NULL'
  return `'${String(v).replace(/'/g, "''")}'`
}
function num(v) {
  if (v == null || v === '') return 'NULL'
  return String(v)
}
function sqlArr(a) {
  if (!a?.length) return 'ARRAY[]::text[]'
  return `ARRAY[${a.map((x) => sqlStr(x)).join(',')}]`
}

const outSql = resolve(snapPath.replace(/\.json$/, '.recovery.sql'))
writeFileSync(outSql, lines.join('\n\n'))
const ok =
  (snap.claim_status?.length ?? 0) > 0 &&
  (snap.events?.length ?? 0) > 0 &&
  lines.length > 5

console.log(JSON.stringify({ recovery_sql: outSql, claim_status_statements: snap.claim_status?.length, event_match_key_statements: snap.events?.length, demonstrable: ok }, null, 2))
process.exit(ok ? 0 : 1)