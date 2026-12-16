/**
 * Tata Motors Warranty Claim Dashboard — merge + aggregation engine.
 * Used by build script (Node) and inlined into single-file HTML (browser).
 */

export const DASHBOARD_CATEGORIES = [
  'PDI',
  'FSB',
  'Warranty',
  'Rusting',
  'Updation',
  'Goodwill',
  'AMC',
  'Loaner',
  'Other',
]

const PARTCON_BILLING_TO_CAT = {
  Warranty: 'Warranty',
  Updation: 'Updation',
  Goodwill: 'Goodwill',
  TMPCAMC: 'AMC',
  AMC: 'AMC',
  EXTDWAR: 'Warranty',
  'Part Warranty': 'Warranty',
}

export function normJc(jc) {
  if (!jc) return ''
  return String(jc).trim().toUpperCase().replace(/\s+/g, '')
}

export function toNum(v) {
  if (v == null || v === '') return 0
  const cleaned = String(v).replace(/Rs\.?/gi, '').replace(/,/g, '').trim()
  const n = parseFloat(cleaned)
  return Number.isFinite(n) ? n : 0
}

function normText(s) {
  return String(s ?? '')
    .trim()
    .toLowerCase()
}

export function mapDealerBranch(dealerCode) {
  const d = normText(dealerCode).replace(/^0+/, '')
  if (d.includes('500a840') || d === '500a840') return { branch: 'Sitapura EV', portal: 'EV', code: '500A840' }
  if (d.includes('3000840') || d === '3000840') return { branch: 'Sitapura PV', portal: 'PV', code: '3000840' }
  if (d.includes('3001440') || d.includes('3014440') || d === '3001440')
    return { branch: 'Ajmer Road PV', portal: 'PV', code: '3001440' }
  return { branch: 'Unknown', portal: 'UNKNOWN', code: String(dealerCode || '').trim() }
}

export function jobCodeKey(jobCode) {
  const j = String(jobCode ?? '').replace(/\D/g, '').padStart(6, '0').slice(-6)
  return j
}

/** User rule: 980025 only = Loaner; 980016 Rusting; 980019 → Warranty labour */
export function categoryFromJobCode(jobCode) {
  const j = jobCodeKey(jobCode)
  if (j === '980016') return 'Rusting'
  if (j === '980025') return 'Loaner'
  if (j === '980019') return 'Warranty'
  if (j === '980004' || j === '000004' || j === '0004') return 'PDI'
  if (j === '980001' || j === '980002' || j === '980003' || j === '000001' || j === '000002' || j === '000003' || j === '0001' || j === '0002' || j === '0003')
    return 'FSB'
  return null
}

export function categoryFromSourceRow(sourceTable, row) {
  const jcCat = categoryFromJobCode(row.job_code || row.jobCode || row['Job code'])
  if (jcCat) return jcCat

  const invoiceType = normText(row.invoice_type || row['TMPC Invoice Type'] || '')
  const claimCat = normText(row.claim_category || row['Claim Category'] || '')
  const prowac = String(row.prowac_no || row['Prowac No.'] || '').slice(0, 2).toUpperCase()
  const table = normText(sourceTable)

  if (table.includes('fsb') || invoiceType.includes('fsb')) return 'FSB'
  if (table.includes('pdi') || invoiceType.includes('pdi') || claimCat.includes('pdi') || prowac === 'PD') return 'PDI'
  if (table.includes('updation')) return 'Updation'
  if (table.includes('goodwill')) return 'Goodwill'
  if (table.includes('amc') || invoiceType.includes('amc')) return 'AMC'
  if (table.includes('part_wc')) {
    const blob = normText([row.part_description, row.product_name, claimCat].join(' '))
    if (blob.includes('tyre') || blob.includes('battery')) return 'Other'
    return 'Warranty'
  }
  if (claimCat.includes('goodwill')) return 'Goodwill'
  if (claimCat.includes('updation')) return 'Updation'
  if (claimCat.includes('extended') || prowac === 'EW' || prowac === 'ER') return 'Warranty'
  if (invoiceType.includes('warranty') || table.includes('wc')) return 'Warranty'
  return 'Other'
}

export function isCancelledStatus(status) {
  return normText(status).includes('cancel')
}

export function isRejectedStatus(status) {
  const s = normText(status)
  return s.includes('reject') || s.includes('not validated')
}

export function isSubmittedStatus(status) {
  const s = normText(status)
  if (isRejectedStatus(status) || isCancelledStatus(status)) return false
  return (
    s.includes('submit') ||
    s.includes('sop') ||
    s.includes('under change') ||
    (s.includes('ready') && s.includes('vcm')) ||
    s.includes('re-ready')
  )
}

export function isSettledStatus(status, vcmComment = '') {
  const s = normText(status)
  const c = normText(vcmComment)
  return s.includes('settled') || s.includes('paid') || s.includes('accepted') || c.includes('posted') || c.includes('fi document')
}

export function parseReportingDate(raw) {
  if (!raw) return null
  const s = String(raw).trim()
  const m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/)
  if (m) {
    const dd = m[1].padStart(2, '0')
    const mm = m[2].padStart(2, '0')
    const yyyy = m[3]
    return `${yyyy}-${mm}-${dd}`
  }
  const m2 = s.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (m2) return `${m2[1]}-${m2[2]}-${m2[3]}`
  return null
}

export function readUtf16Buffer(buf) {
  let s
  if (typeof buf === 'string') s = buf
  else if (buf && typeof buf.toString === 'function' && buf.constructor?.name === 'Buffer') s = buf.toString('utf16le')
  else {
    const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf)
    s = new TextDecoder('utf-16le').decode(u8)
  }
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1)
  return s
}

export function parseDmsUtf16Tsv(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim())
  if (!lines.length) return { headers: [], rows: [] }
  const headers = lines[0].split('\t').map((h) => h.replace(/^"|"$/g, '').trim())
  const rows = []
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split('\t').map((c) => c.replace(/^"|"$/g, '').trim())
    const o = {}
    headers.forEach((h, j) => {
      o[h] = cols[j] ?? ''
    })
    rows.push(o)
  }
  return { headers, rows }
}

function claimAmountFromDmsRow(row) {
  return (
    toNum(row['Total Amount']) ||
    toNum(row.total_amount) ||
    toNum(row['Total Amount JC']) ||
    toNum(row.total_amount_jc) ||
    toNum(row['Material Amount']) + toNum(row['Labour Amount']) ||
    toNum(row.material_amount) + toNum(row.labour_amount)
  )
}

function remarkFromRow(row) {
  return (
    row['VCM Comments'] ||
    row.vcm_comments ||
    row['SAP Comments'] ||
    row.sap_comments ||
    row['TML Comments'] ||
    row.tml_comments ||
    ''
  ).trim()
}

function statusFromRow(row) {
  return row['Claim Status'] || row.claim_status || row['SR Status'] || row.sr_status || row.STATUS || ''
}

function jcFromRow(row) {
  return (
    row['Job Card No'] ||
    row.job_card_no ||
    row['Job card Number Number'] ||
    row['Job Card_No'] ||
    row['JC Number'] ||
    row.jc_number ||
    row['tmcv_job_card_id'] ||
    ''
  ).trim()
}

/**
 * @param {object} input
 * @param {string[]} [input.cancelledJcs]
 * @param {Array} [input.dmsRows] raw DMS / supabase-shaped rows
 * @param {Array} [input.settlementRows] GST settlement lines
 * @param {Array} [input.fsbSettlementRows]
 * @param {Array} [input.partConRows]
 * @param {Array} [input.revenueRows]
 * @param {Array} [input.supabaseBundles] { tableName, rows: [{branch, portal, source_row_data}] }
 */
export function buildDashboardModel(input) {
  const cancelled = new Set((input.cancelledJcs || []).map(normJc))
  const claims = []
  const claimDedupe = new Set()
  const srSuffixToJc = new Map()
  const chassisToJc = new Map()

  for (const r of input.fsbSettlementRows || []) {
    const jc = normJc(r['JC Number'] || r.jc_number)
    if (!jc) continue
    const suf = jc.split('-').pop()
    if (suf) srSuffixToJc.set(suf, jc)
    const ch = String(r['Chassis Number'] || r.chassis_number || '').trim().toUpperCase()
    if (ch) chassisToJc.set(ch, jc)
  }

  function addClaim(rec) {
    const jc = normJc(rec.jc)
    if (!jc || cancelled.has(jc)) return
    if (isCancelledStatus(rec.statusRaw)) {
      cancelled.add(jc)
      return
    }
    const key = rec.claimKey || `${rec.source}|${rec.claimId}|${rec.category}|${jc}`
    if (claimDedupe.has(key)) return
    claimDedupe.add(key)
    claims.push(rec)
  }

  function ingestDmsLikeRow(row, meta = {}) {
    const statusRaw = statusFromRow(row)
    let jc = jcFromRow(row)
    const sr = row['SR #'] || row.sr || ''
    if (!jc && sr) {
      const suf = String(sr).split(/[/-]/).pop()
      jc = srSuffixToJc.get(suf) || ''
    }
    if (!jc) {
      const ch = String(row['Chassis Number'] || row.chassis_no || row.chassis_number || '').trim().toUpperCase()
      jc = chassisToJc.get(ch) || ''
    }
    jc = normJc(jc)
    if (!jc || cancelled.has(jc)) return
    if (isCancelledStatus(statusRaw)) {
      cancelled.add(jc)
      return
    }

    const dealer =
      row['Service Dealer Code'] ||
      row['Selling Dealer Code'] ||
      row['Dealer Code'] ||
      row.dealer_code ||
      meta.dealerCode ||
      ''
    const branchInfo = mapDealerBranch(dealer)
    const sourceTable = meta.sourceTable || 'dms'
    const flat = { ...row, ...(row.source_row_data || {}) }
    let category = categoryFromSourceRow(sourceTable, flat)
    const jobCode = flat.job_code || flat['Job code'] || ''
    const jcOverride = categoryFromJobCode(jobCode)
    if (jcOverride) category = jcOverride

    const vcm = remarkFromRow(flat)
    const claimed = claimAmountFromDmsRow(flat)
    let settled = 0
    let partsSettled = toNum(flat.material_amount || flat['Material Amount'])
    let labourSettled = toNum(flat.labour_amount || flat['Labour Amount'])
    if (isSettledStatus(statusRaw, vcm) && !isRejectedStatus(statusRaw)) {
      settled = claimed || partsSettled + labourSettled
    }

    const claimId = flat.prowac_no || flat['Prowac No.'] || sr || flat.sr || `${sourceTable}-${claims.length}`
    const lodged =
      parseReportingDate(flat.pcr_creation_date || flat['PCR Creation Date']) ||
      parseReportingDate(flat.service_date || flat['Service Date']) ||
      parseReportingDate(flat.cmpl_report_date)

    addClaim({
      claimKey: `${sourceTable}:${claimId}:${jc}:${category}`,
      claimId,
      jc,
      category,
      branch: branchInfo.branch,
      portal: branchInfo.portal,
      dealerCode: branchInfo.code || String(dealer).trim(),
      statusRaw,
      remark: vcm,
      jobCode: jobCodeKey(jobCode),
      claimed,
      settled,
      partsSettled,
      labourSettled,
      lodged,
      source: meta.sourceLabel || sourceTable,
      submitted: isSubmittedStatus(statusRaw),
      rejected: isRejectedStatus(statusRaw),
      open:
        !isRejectedStatus(statusRaw) &&
        !isSettledStatus(statusRaw, vcm) &&
        !isSubmittedStatus(statusRaw),
    })
  }

  for (const row of input.dmsRows || []) ingestDmsLikeRow(row)

  for (const bundle of input.supabaseBundles || []) {
    const tableName = bundle.tableName || bundle.table || ''
    for (const raw of bundle.rows || []) {
      const row = raw.source_row_data ? { ...raw.source_row_data, branch: raw.branch, portal: raw.portal } : raw
      ingestDmsLikeRow(row, { sourceTable: tableName, sourceLabel: `supabase:${tableName}` })
    }
  }

  const settlementByJcJob = new Map()
  for (const row of input.settlementRows || []) {
    const jc = normJc(row['Job card Number Number'] || row.job_card_number)
    if (!jc || cancelled.has(jc)) continue
    const jobCode = jobCodeKey(row['Job code'])
    let category = categoryFromJobCode(jobCode) || 'Warranty'
    const ndp = toNum(row.NDP)
    const labour = toNum(row['Labour Chgs'])
    const spl = toNum(row['SPL Labour Chgs'])
    const misc = toNum(row['Misc Chgs'])
    const parts = ndp
    const labourTotal = labour + spl + misc
    const settled = parts + labourTotal

    const sk = `${jc}|${category}|${jobCode}`
    const prev = settlementByJcJob.get(sk) || { parts: 0, labour: 0, settled: 0 }
    prev.parts += parts
    prev.labour += labourTotal
    prev.settled += settled
    settlementByJcJob.set(sk, prev)

    const statusRaw = 'Settled (GST Report)'
    const claimId = row['Sap Claim'] || row['Prowac No.'] || sk
    addClaim({
      claimKey: `gst:${claimId}:${jc}:${category}:${jobCode}`,
      claimId,
      jc,
      category,
      branch: mapDealerBranch(row['Dealer Code']).branch,
      portal: mapDealerBranch(row['Dealer Code']).portal,
      dealerCode: mapDealerBranch(row['Dealer Code']).code,
      statusRaw,
      remark: '',
      jobCode,
      claimed: settled,
      settled,
      partsSettled: parts,
      labourSettled: labourTotal,
      lodged: parseReportingDate(row['Invc Date (YYYY-MM-DD)']),
      source: 'GST Settlement',
      submitted: false,
      rejected: false,
      open: false,
    })
  }

  for (const row of input.fsbSettlementRows || []) {
    const jc = normJc(row['JC Number'])
    if (!jc || cancelled.has(jc)) continue
    const st = String(row['Service Type'] || '').replace(/\D/g, '').padStart(4, '0').slice(-4)
    const category = st === '0004' ? 'PDI' : 'FSB'
    const labour = toNum(row['Labour Value Excluding Tax'])
    addClaim({
      claimKey: `fsb-settle:${row['Bill Acceptance Document Number']}:${jc}`,
      claimId: row['Bill Acceptance Document Number'] || jc,
      jc,
      category,
      branch: mapDealerBranch(row['Service Dealer Code']).branch,
      portal: mapDealerBranch(row['Service Dealer Code']).portal,
      dealerCode: mapDealerBranch(row['Service Dealer Code']).code,
      statusRaw: 'Settled (FSB Settlement)',
      remark: '',
      jobCode: st,
      claimed: labour,
      settled: labour,
      partsSettled: 0,
      labourSettled: labour,
      lodged: parseReportingDate(row['Bill Date'] || row['Service Date']),
      source: 'FSB Settlement',
      submitted: false,
      rejected: false,
      open: false,
    })
  }

  const partConByCat = Object.fromEntries(
    DASHBOARD_CATEGORIES.map((c) => [c, { jcs: new Set(), value: 0, jcValue: new Map() }]),
  )
  const partConByJc = new Map()

  for (const row of input.partConRows || []) {
    const jc = normJc(row['Order Number'])
    if (!jc.startsWith('JC-') || cancelled.has(jc)) continue
    const billing = String(row['Billing Type'] || '').trim()
    const cat = PARTCON_BILLING_TO_CAT[billing]
    if (!cat) continue
    const val = toNum(row.Value) + toNum(row['Tax Amount After Discount'])
    partConByCat[cat].jcs.add(jc)
    partConByCat[cat].value += val
    partConByCat[cat].jcValue.set(jc, (partConByCat[cat].jcValue.get(jc) || 0) + val)
    const pj = partConByJc.get(jc) || { value: 0, cats: new Set() }
    pj.value += val
    pj.cats.add(cat)
    partConByJc.set(jc, pj)
  }

  const activeClaims = claims.filter((c) => !cancelled.has(c.jc))

  const jcClaims = new Map()
  for (const c of activeClaims) {
    if (!jcClaims.has(c.jc)) jcClaims.set(c.jc, [])
    jcClaims.get(c.jc).push(c)
  }

  const rows = DASHBOARD_CATEGORIES.map((category) => {
    const catClaims = activeClaims.filter((c) => c.category === category)
    const claimsPerJc = new Map()
    for (const c of catClaims) {
      if (!claimsPerJc.has(c.jc)) claimsPerJc.set(c.jc, new Set())
      claimsPerJc.get(c.jc).add(c.claimKey)
    }
    const single = new Set()
    const multi = new Set()
    for (const [jc, keys] of claimsPerJc) {
      if (keys.size === 1) single.add(jc)
      if (keys.size > 1) multi.add(jc)
    }
    const submittedClaims = catClaims.filter((c) => c.submitted)
    const openClaims = catClaims.filter((c) => c.open)
    const settledClaims = catClaims.filter((c) => c.settled > 0 && !c.rejected)
    const rejectedClaims = catClaims.filter((c) => c.rejected)
    const sum = (arr, f) => arr.reduce((a, x) => a + (x[f] || 0), 0)
    const pc = partConByCat[category]
    const partConDrill = [...pc.jcValue.entries()].map(([jc, value]) => ({
      jc,
      claimId: 'PART-CON',
      category,
      branch: '',
      statusRaw: 'Part Consumption',
      remark: '',
      jobCode: '',
      claimed: Math.round(value),
      settled: 0,
      source: 'PART CON',
    }))
    return {
      category,
      partConJcs: pc.jcs.size,
      partConValue: Math.round(pc.value),
      partConDrill,
      singleJcs: single.size,
      multiJcs: multi.size,
      totalClaims: catClaims.length,
      submittedCount: submittedClaims.length,
      submittedValue: Math.round(sum(submittedClaims, 'claimed')),
      openCount: openClaims.length,
      openValue: Math.round(sum(openClaims, 'claimed')),
      settledCount: settledClaims.length,
      settledValue: Math.round(sum(settledClaims, 'settled')),
      rejectedCount: rejectedClaims.length,
      rejectedValue: Math.round(sum(rejectedClaims, 'claimed')),
      partsSettled: Math.round(sum(catClaims, 'partsSettled')),
      labourSettled: Math.round(sum(catClaims, 'labourSettled')),
      totalSettled: Math.round(sum(catClaims, 'settled')),
    }
  })

  const pdiOpenOver5 = activeClaims.filter((c) => {
    if (c.category !== 'PDI' || !c.open) return false
    if (!c.lodged) return false
    const d = new Date(c.lodged)
    const now = new Date()
    const days = (now - d) / (86400000)
    return days > 5
  })

  const jcMatrix = [...jcClaims.entries()].map(([jc, list]) => {
    const byCat = {}
    for (const c of list) {
      if (!byCat[c.category]) byCat[c.category] = { count: 0, amount: 0 }
      byCat[c.category].count++
      byCat[c.category].amount += c.claimed
    }
    return { jc, branch: list[0]?.branch, categories: byCat, totalClaims: list.length }
  })

  const partOut = []
  for (const [jc, info] of partConByJc) {
    if (!jcClaims.has(jc)) {
      partOut.push({ jc, partConValue: Math.round(info.value), billingCats: [...info.cats] })
    }
  }

  const months = ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12']
  const monthly = months.map((m) => {
    const bucket = { month: m }
    for (const cat of DASHBOARD_CATEGORIES) bucket[cat] = { count: 0, amount: 0 }
    for (const c of activeClaims) {
      if (!c.lodged || !c.lodged.startsWith(m)) continue
      if (c.category === 'Rusting') {
        bucket.Rusting.count++
        bucket.Rusting.amount += c.claimed
      } else if (bucket[c.category]) {
        bucket[c.category].count++
        bucket[c.category].amount += c.claimed
      }
    }
    return bucket
  })

  const exposure = activeClaims
    .filter((c) => c.open || c.rejected)
    .reduce((a, c) => a + Math.max(0, c.claimed - c.settled), 0)

  return {
    builtAt: new Date().toISOString(),
    cancelledJcCount: cancelled.size,
    claimCount: activeClaims.length,
    uniqueJcCount: jcClaims.size,
    categorySummary: rows,
    claims: activeClaims,
    rejectedWithRemarks: activeClaims.filter((c) => c.rejected || c.remark),
    jcMatrix,
    pdiOpenOver5,
    partOutCoverage: partOut,
    monthly,
    lossExposure: Math.round(exposure),
    sources: input.sourcesMeta || {},
  }
}

export function formatInr(n) {
  if (!Number.isFinite(n)) return '—'
  return `₹${Math.round(n).toLocaleString('en-IN')}`
}