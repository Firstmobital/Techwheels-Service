/**
 * Identify (and optionally repair) Sitapura WC rows stored under the wrong portal after the
 * prowac-based portal rule (Jul–Dec 2026). Evidence: JP2 job cards or 500A840 dealer → EV.
 *
 *   npx tsx scripts/warranty-wc-portal-repair.ts          # report only
 *   npx tsx scripts/warranty-wc-portal-repair.ts --apply  # update portal column only
 */
import { createClient } from '@supabase/supabase-js'

const apply = process.argv.includes('--apply')

async function main() {
  const url = process.env.VITE_SUPABASE_URL
  const key = process.env.VITE_SUPABASE_SERVICE_KEY ?? process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) {
    console.error('Set VITE_SUPABASE_URL and VITE_SUPABASE_SERVICE_KEY')
    process.exit(1)
  }
  const supabase = createClient(url, key)

  type Row = { id: number; branch: string; portal: string; source_row_data: Record<string, string> }
  const pvShouldEv: Row[] = []
  const evShouldPv: Row[] = []

  let from = 0
  const page = 2000
  for (;;) {
    const { data, error } = await supabase
      .from('warranty_wc_data')
      .select('id,branch,portal,source_row_data')
      .range(from, from + page - 1)
    if (error) throw error
    if (!data?.length) break

    for (const row of data as Row[]) {
      const jc = String(row.source_row_data?.job_card_no ?? '').toUpperCase()
      const dealer = String(row.source_row_data?.service_dealer_code ?? '').toUpperCase()
      const isEvMarker = jc.includes('JP2') || dealer.includes('500A840')
      const isPvMarker = jc.includes('JP1') || dealer.includes('3000840')
      if (row.branch === 'Sitapura' && row.portal === 'PV' && isEvMarker && !isPvMarker) {
        pvShouldEv.push(row)
      }
      if (row.branch === 'Sitapura' && row.portal === 'EV' && isPvMarker && !isEvMarker) {
        evShouldPv.push(row)
      }
    }
    if (data.length < page) break
    from += page
  }

  console.log('Sitapura PV rows that look EV:', pvShouldEv.length)
  console.log('Sitapura EV rows that look PV:', evShouldPv.length)

  if (!apply) {
    console.log('Dry run only. Pass --apply to set portal on these rows (no deletes).')
    return
  }

  let updated = 0
  for (const row of pvShouldEv) {
    const { error } = await supabase.from('warranty_wc_data').update({ portal: 'EV' }).eq('id', row.id)
    if (error) throw error
    updated += 1
  }
  for (const row of evShouldPv) {
    const { error } = await supabase.from('warranty_wc_data').update({ portal: 'PV' }).eq('id', row.id)
    if (error) throw error
    updated += 1
  }
  console.log('Updated portal on', updated, 'rows.')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})