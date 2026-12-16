/** Service codes 001–003 = FSB, 004 = PDI; repeat imports count once; PDI settlements link to existing claims. */
import {
  applyFsbServiceCodeRule, applyPdiSettlementLines, excludeIndividuallyCancelledClaims, keepLatestImportedClaims,
  normalizeWorkflowRow, parseFsbSettlementRow,
} from '../src/lib/warranty/dashboardModel.ts'
import { applyManagementDrillFilter, computeCategorySummary } from '../src/lib/warranty/managementCategoryDashboard.ts'

function eq(a: unknown, b: unknown, msg: string) {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${msg}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`)
}
const cut = new Date('2026-12-16T12:00:00+05:30')
const row = (table: string, cat: string, id: number, d: object) =>
  normalizeWorkflowRow({ id, branch: 'Sitapura', location: 'Sitapura', portal: 'PV', created_at: '', source_file_name: 'f', ...d } as never, cat, table, cut)
const fsb = (id: number, sr: string, code: string, d: object = {}) =>
  row('warranty_fsb_data', 'FSB', id, { sr, service_type: code, claim_status: 'Accepted', sr_status: 'Closed', service_date: '10/11/2026 10:00:00 AM', ...d })
const pdi = (id: number, sr: string, d: object = {}) =>
  row('warranty_pdi_claim_data', 'PDI Claim', id, { sr, service_type: '4', claim_status: 'Accepted', sr_status: 'Closed', service_date: '10/11/2026 10:00:00 AM', ...d })
const wc = (id: number, jc: string, d: object = {}) =>
  row('warranty_wc_data', 'Warranty Claim', id, { job_card_no: jc, claim_status: 'Submitted', cmpl_report_date: '10/11/2026 10:00:00 AM', claim_category: 'Normal Warranty', complaint_desc: 'noise', ...d })
const amc = (id: number, ref: string, st: string) =>
  row('warranty_amc_data', 'AMC', id, { job_no: 'JC-9', pcr_claim: ref, claim_status: st, pcr_created_date: '10/11/2026 10:00:00 AM' })

const raw = [
  fsb(1, 'SR-1', '1'), fsb(2, 'SR-1', '1'), fsb(3, 'SR-2', '002'), fsb(4, 'SR-3', '3'),
  fsb(5, 'SR-4', '4'), fsb(6, 'SR-5', '004'), fsb(7, 'SR-6', ''),
  fsb(8, 'SR-7', '1'), fsb(9, 'SR-7', '1', { claim_status: 'Under Change', sr_status: 'Cancel' }),
  pdi(1, 'SR-4', { vcm_comments: 'FSB FI Document 1600000001 posted.', chassis_number: 'CH1' }),
  pdi(2, 'SR-8', { chassis_number: 'CH2' }),
  wc(1, 'JC-1', { prowac: 'CW1', total_amount: '500' }), wc(2, 'JC-1', { prowac: 'CW1', claim_status: 'Settled' }),
  wc(3, 'JC-1', { prowac: 'CW2', complaint_desc: 'leak' }),
  wc(4, 'JC-2'), wc(5, 'JC-2', { prowac: 'CW3' }),
  amc(1, 'A1', 'Created'), amc(2, 'A1', 'Approved by L2'), amc(3, 'A2', 'Created'),
]
const line = (id: number, doc: string, ch: string) =>
  parseFsbSettlementRow({ id, branch: 'Sitapura', location: 'Sitapura', portal: 'PV', created_at: '', service_type: '0004', jc_number: `JC-P${id}`, bill_acceptance_document_number: doc, chassis_number: ch, labour_value_excluding_tax: '300', service_date: '2026-11-10', bill_date: '2026-11-30' } as never)

const kept = applyFsbServiceCodeRule(keepLatestImportedClaims(raw), cut)
const settled = applyPdiSettlementLines(kept, [line(1, '1600000001', 'CH1'), line(2, '1600000099', 'CH2'), line(3, '1600000098', 'CH3')])
eq([settled.linkedToExisting, settled.createdFromReport], [2, 1], 'PDI settlement lines link by document, then chassis')
const { claims } = excludeIndividuallyCancelledClaims(settled.claims)
const sum = Object.fromEntries(computeCategorySummary(claims).map((r) => [r.category, r]))

eq(sum.FSB!.totalClaims, 3, 'FSB = codes 1/2/3, one per SR, cancelled SR excluded even when an older copy was active')
eq(sum.PDI!.totalClaims, 4, 'PDI = 2 report claims + 1 code-4 SR missing from PDI data + 1 unlinked settlement')
eq(sum.PDI!.settledCount, 3, 'linked PDI claims are settled')
eq(sum.PDI!.totalSettled, 900, 'PDI settled amount counted once')
eq(sum.Warranty!.totalClaims, 3, 'one per prowac; row without prowac gives way to the newer row with one')
eq(claims.find((c) => c.claimKey === 'warranty_wc_data:2')!.claimedAmount, 500, 'last known amount kept')
eq(sum.AMC!.totalClaims, 2, 'one per PCR claim')
for (const cat of ['FSB', 'PDI', 'Warranty', 'AMC'] as const)
  eq(applyManagementDrillFilter(claims, { managementCategory: cat } as never).length, sum[cat]!.totalClaims, `${cat} drill-down equals summary`)
eq(
  wc(9, 'JC-5', { pcr_raising_date: '04/11/2026 10:02:25 AM', cmpl_report_date: '22/10/2026 05:57:28 PM' }).reportingPeriodYmd,
  '2026-11-04',
  'PCR raising date is used when the export has no PCR creation date',
)
console.log('warranty-claim-counts.harness: OK')
