/**
 * Detect likely PSF closed-JC vs DMS invoice exports from header row only.
 * Used to steer uploads to the correct Import card (no automatic table routing).
 */

function normalizeHeader(header: string): string {
  return header.toLowerCase().replace(/[^a-z0-9]/g, '')
}

const DMS_SIGNATURE_HEADERS = [
  'Invoice #',
  'Final Consolidated Invoice Amount',
  'Final Labour Invoice Amount',
  'Order #',
  'Invoice Format',
]

const JC_CLOSED_SIGNATURE_HEADERS = [
  'Job Card #',
  'Parent Product Line',
  'Closed Date Time',
  'Vehicle Sale Date (Dealer)',
  'Final Labour Amount',
]

function scoreHeaders(headers: string[], signatures: string[]): number {
  const normalized = new Set(headers.map(normalizeHeader))
  let score = 0
  for (const sig of signatures) {
    if (normalized.has(normalizeHeader(sig))) score += 1
  }
  return score
}

export type PsfImportCardKind = 'job_card_closed' | 'psf_revenue_dms'

export function detectPsfImportCardFromHeaders(headers: string[]): PsfImportCardKind | null {
  if (headers.length === 0) return null

  const dmsScore = scoreHeaders(headers, DMS_SIGNATURE_HEADERS)
  const jcScore = scoreHeaders(headers, JC_CLOSED_SIGNATURE_HEADERS)

  if (dmsScore >= 3 && dmsScore > jcScore + 1) return 'psf_revenue_dms'
  if (jcScore >= 3 && jcScore > dmsScore + 1) return 'job_card_closed'
  return null
}

export function wrongPsfImportCardMessage(
  uploadedOn: PsfImportCardKind,
  detected: PsfImportCardKind,
): string {
  const target =
    detected === 'psf_revenue_dms'
      ? 'PSF Revenue Report (DMS) — use the "PSF Revenue Report (All Branches-DMS)" drop zone.'
      : 'PSF Revenue Report — use the "PSF Revenue Report (All Branches)" drop zone (closed job card export, not DMS invoices).'

  const from =
    uploadedOn === 'psf_revenue_dms'
      ? 'This file looks like a closed job card export, not a DMS invoice export.'
      : 'This file looks like a DMS invoice export, not a closed job card export.'

  return `${from} ${target}`
}