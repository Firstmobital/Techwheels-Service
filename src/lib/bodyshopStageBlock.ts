// The database still keeps the old 18 operational stages and refuses a save that belongs to a later stage
// ("bodyshop_operational_write_guard: cannot update X while operational stage is N"). The 9-step car screen
// turns that refusal into plain words: what has to be finished first. Pure, so the harness can check it.

type CardLike = { customer_type?: string | null } & Record<string, unknown>

const STAGE5_DOCS: { key: string; label: string; firmOnly?: boolean }[] = [
  { key: 'doc_claim_form', label: 'claim form' },
  { key: 'doc_rc', label: 'RC' },
  { key: 'doc_insurance', label: 'policy' },
  { key: 'doc_dl', label: 'driving licence' },
  { key: 'doc_aadhaar', label: 'Aadhaar' },
  { key: 'doc_pan', label: 'PAN' },
  { key: 'doc_gst', label: 'GST certificate', firmOnly: true },
  { key: 'doc_company_pan', label: 'company PAN', firmOnly: true },
  { key: 'doc_bank_detail', label: 'bank details', firmOnly: true },
]

/** Documents the old stage 5 needs approved before the estimate can be saved (none for cash / FOC). */
export function stage5MissingDocs(card: CardLike): string[] {
  const ct = String(card.customer_type ?? '').trim().toLowerCase()
  if (ct === 'cash' || ct === 'foc') return []
  return STAGE5_DOCS.filter((d) => (!d.firmOnly || ct === 'firm') && !card[d.key]).map((d) => d.label)
}

/** Document keys stage 5 needs for this customer type (to mark them "needed" on the Documents table). */
export function stage5DocKeys(customerType: string | null | undefined): string[] {
  const ct = String(customerType ?? '').trim().toLowerCase()
  if (ct === 'cash' || ct === 'foc') return []
  return STAGE5_DOCS.filter((d) => !d.firmOnly || ct === 'firm').map((d) => d.key)
}

function needsFor(stage: number, card: CardLike): string {
  switch (stage) {
    case 1: return 'the customer type, KM reading and promised delivery date'
    case 2: return 'at least one car photo'
    case 3: return 'the job card number'
    case 4: return 'the customer type, KM reading, promised delivery date, a car photo and the job card number'
    case 5: {
      const miss = stage5MissingDocs(card)
      return miss.length ? `these documents approved: ${miss.join(', ')}` : 'the documents approved'
    }
    case 6: return 'the estimate amount'
    case 7: return 'the estimate approved (press "Approve estimate" under Job card & documents)'
    case 8: return 'the claim intimation number'
    case 9: return 'the survey date and survey status (approved, or hold with a remark)'
    case 10: return 'the car sent to Floor 2 or Floor 3'
    case 11: return 'the floor work finished'
    case 12: return 'the extra approvals decided'
    case 13: return 'the quality check passed'
    case 14: return 'the re-inspection recorded'
    case 15: return 'the invoice'
    case 16: return 'the DO'
    default: return 'the earlier work'
  }
}

/** Plain-language version of a stage-guard refusal, or null when the error is something else. */
export function explainStageBlock(card: CardLike, message: string): string | null {
  const m = /operational stage is (\d+)/i.exec(message)
  if (!m) return null
  return `Not saved yet: first the system needs ${needsFor(Number(m[1]), card)}.`
}
