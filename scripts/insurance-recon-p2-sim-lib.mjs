/** Shared P2 effective-sum mirror (Node) — matches DBL-0130 fingerprint + operational filter + 0147 P2 paths. */

export function isOperational(sourceEventId) {
  const sid = String(sourceEventId ?? '')
  if (!sid) return false
  if (sid.startsWith('w1-smoke')) return false
  if (sid.startsWith('w2-edge-smoke')) return false
  if (sid.startsWith('mcp-smoke')) return false
  if (sid.startsWith('w3c-')) return false
  return true
}

function round2(n) {
  if (n == null || n === '') return ''
  return String(Math.round(Number(n) * 100) / 100)
}

/** Same as insurance_recon_financial_duplicate_fingerprint (payment_date excluded). */
export function finFp(e) {
  const utr = String(e.utr ?? '').trim()
  if (!utr) return null
  return `${utr.toUpperCase()}|${round2(e.net_inr)}|${round2(e.gst_inr)}|${String(e.payment_component ?? '').trim()}`
}

export function inferComponent(e) {
  if (String(e.payment_component || '').trim() === 'GST_ONLY') return 'GST_ONLY'
  if (/approval-[0-9]+G$/i.test(e.source_event_id || '')) return 'GST_ONLY'
  const refs = `${e.gmail_references || ''} ${e.payment_notes || ''}`.toUpperCase()
  if (refs.includes('GST PAID')) return 'GST_ONLY'
  const gst = Number(e.gst_inr ?? 0)
  const net = Number(e.net_inr ?? 0)
  if (gst > 0 && Math.abs(net - gst) <= 0.02) return 'GST_ONLY'
  return 'MAIN'
}

function mainInr(inferred, e) {
  const gstVal = Number(e.gst_inr ?? 0)
  const net = Number(e.net_inr ?? 0)
  if (inferred === 'GST_ONLY') return 0
  if (gstVal > 0.01 && Math.abs(net - gstVal) > 0.02) return Math.max(net - gstVal, 0)
  return Number(e.net_advised_inr ?? net ?? 0)
}

function gstInr(inferred, e) {
  const gstVal = Number(e.gst_inr ?? 0)
  const net = Number(e.net_inr ?? 0)
  const wbGst = Number(
    e.payload?.source_workbook?.service_tax_gst_inr ?? e.payload?.source_workbook?.gst_inr ?? 0,
  )
  if (inferred === 'GST_ONLY') return gstVal > 0 ? gstVal : net
  if (inferred === 'MAIN' && gstVal > 0.01 && Math.abs(net - gstVal) > 0.02) return gstVal
  if (inferred === 'MAIN' && gstVal === 0 && wbGst > 0) return 0
  return gstVal
}

export function p2MainGstTds(events, dedupOn) {
  let rows = (events || []).filter(
    (e) =>
      e.effective_status === 'active' &&
      isOperational(e.source_event_id) &&
      !(e.event_type === 'exception' || (e.event_type === 'payment_advisory' && e.excluded_from_post)),
  )

  const advisories = rows.filter((e) => e.event_type === 'payment_advisory' && !e.excluded_from_post)

  if (dedupOn) {
    const byFp = new Map()
    const noFp = []
    for (const e of advisories) {
      const fp = finFp(e)
      if (fp == null) {
        noFp.push(e)
        continue
      }
      if (!byFp.has(fp) || e.id < byFp.get(fp).id) byFp.set(fp, e)
    }
    rows = noFp.concat([...byFp.values()])
  } else {
    rows = advisories
  }

  let main = 0
  let gst = 0
  let tds = 0
  for (const e of rows) {
    if (e.event_type !== 'payment_advisory') {
      if (e.event_type !== 'insurance_do') tds += Number(e.tds_inr ?? 0)
      continue
    }
    const inferred = inferComponent(e)
    main += mainInr(inferred, e)
    gst += gstInr(inferred, e)
    tds += Number(e.tds_inr ?? 0)
  }
  return { main, gst, tds }
}

export function close(a, b, tol = 0.03) {
  return Math.abs(Number(a ?? 0) - Number(b ?? 0)) <= tol
}