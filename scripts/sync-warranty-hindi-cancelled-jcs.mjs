#!/usr/bin/env node
/**
 * Refresh cancelled JC list from Supabase SQL (run via Supabase SQL editor or MCP).
 * Paste the json_agg result into docs/.../warranty-hindi-dashboard-cancelled-jcs.json
 *
 * Or set CANCELLED_JCS_SQL_OUTPUT to raw JSON array string.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const OUT = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '../docs/Implementation_plans/webversion/categories/warranty/evidence/warranty-hindi-dashboard-cancelled-jcs.json',
)

const SQL = `-- Run in Supabase SQL editor; save json_agg result to ${OUT}
SELECT json_agg(DISTINCT jc ORDER BY jc)
FROM (
  SELECT upper(btrim(source_row_data->>'job_card_no')) jc FROM warranty_wc_data
    WHERE source_row_data->>'job_card_no' IS NOT NULL AND source_row_data->>'claim_status' ILIKE '%cancel%'
  UNION
  SELECT upper(btrim(source_row_data->>'job_card_no')) FROM warranty_updation_claim_data
    WHERE source_row_data->>'job_card_no' IS NOT NULL AND source_row_data->>'claim_status' ILIKE '%cancel%'
  UNION
  SELECT upper(btrim(source_row_data->>'job_card_no')) FROM warranty_goodwill_data
    WHERE source_row_data->>'job_card_no' IS NOT NULL AND source_row_data->>'claim_status' ILIKE '%cancel%'
  UNION
  SELECT upper(btrim(source_row_data->>'tmcv_job_card_id')) FROM warranty_amc_data
    WHERE source_row_data->>'tmcv_job_card_id' IS NOT NULL AND source_row_data->>'claim_status' ILIKE '%cancel%'
  UNION
  SELECT upper(btrim(job_card_number)) FROM psf_revenue_dms
    WHERE job_card_number IS NOT NULL AND (
      invoice_status ILIKE '%cancel%'
      OR (invoice_cancellation_date IS NOT NULL AND btrim(invoice_cancellation_date::text) <> '')
    )
) s WHERE jc IS NOT NULL AND jc <> '';
`

if (process.env.CANCELLED_JCS_SQL_OUTPUT) {
  const arr = JSON.parse(process.env.CANCELLED_JCS_SQL_OUTPUT)
  fs.writeFileSync(OUT, JSON.stringify(arr))
  console.log('Wrote', arr.length, 'cancelled JCs to', OUT)
} else {
  console.log(SQL)
}