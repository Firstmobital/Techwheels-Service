/**
 * Claim intimation mail to the insurance company for Non-TMI cars (DBL-0302), in the insurer's prescribed table.
 * Pure module, used by the car screen (form and preview) and by the edge function bodyshop-claim-intimation, which
 * builds the mail again from the saved details: what the person saw is what goes out.
 * The phone has the same file in mobile/src/lib/bodyshopMail (scripts/bodyshop-claim-intimation.harness.ts checks that both are equal).
 */
import { attachmentName, badEmails, dmy } from './reinspectionEmail.ts'

/** Typed or corrected by staff. All text; '' = not filled. Dates yyyy-mm-dd, accident_at yyyy-mm-ddThh:mm (India time). */
export const INTIMATION_KEYS = [
  'insured_name', 'insured_mobile', 'insured_email', 'driver_name', 'dl_no', 'dl_expiry', 'period_from', 'accident_at',
  'make_model', 'idv', 'cause', 'place', 'loss_type', 'police_no', 'injury', 'spot_surveyor', 'intimator_name', 'intimator_mobile',
] as const
export type IntimationKey = (typeof INTIMATION_KEYS)[number]
export type IntimationDetails = Record<IntimationKey, string>

export type IntimationFile = {
  file_name: string | null; content_type: string | null; bytes: number | null
  storage_bucket: string | null; storage_path: string | null; drive_file_id: string | null; drive_url: string | null
}
export type IntimationReading = {
  fields: Partial<Record<IntimationKey, string>>
  /** Which files were read; another value now = a document was replaced since. */
  files: string
  /** Differences with the car, and files that could not be read. */
  notes: string[]
  read_at: string
}
export type IntimationWorkshop = {
  branch: string; workshop_name: string | null; address: string | null; city: string | null; state: string | null; pincode: string | null
  landmark: string | null; contact_name: string | null; contact_mobile: string | null; alternate_mobile: string | null; email: string | null
  intimation_cc: string[]
}
export type IntimationStatus = 'draft' | 'sending' | 'sent' | 'failed' | 'unsure'
/** Answer of bodyshop_claim_intimation_get. */
export type IntimationFacts = {
  card: {
    id: number; reg_number: string | null; job_card_no: string | null; customer_name: string | null; customer_phone: string | null
    insurance_type: string | null; insurance_company: string | null; policy_no: string | null; policy_valid_till: string | null
    estimate_amount: number | null; claim_intimation_no: string | null; claim_intimated_at: string | null
    active: boolean; insurance: boolean; branch: string | null
  }
  suggest: { make_model: string | null; idv: number | null; intimator_name: string | null; intimator_mobile: string | null }
  /** Step of the car, and the answers of "Receive the car" (DBL-0393). */
  step?: number
  receive?: Record<string, unknown> | null
  insurer: { id: number; name: string; email: string | null; claim_email: string | null } | null
  workshop: IntimationWorkshop | null
  documents: Partial<Record<'doc_claim_form' | 'doc_estimate' | 'doc_dl' | 'doc_dl_back', IntimationFile>>
  saved: {
    details: Partial<IntimationDetails>; cc: string[] | null; reading: IntimationReading | null; status: IntimationStatus
    error: string | null; sent_at: string | null; sent_count: number; version: number
  } | null
}

/** Gmail takes 25 MB per mail after encoding, which adds about a third. */
export const INTIMATION_MAX_BYTES = 18 * 1024 * 1024

const t = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').trim()
/** Last 10 digits of an Indian mobile number, or ''. */
export function mobile10(v: string | null | undefined): string {
  const d = String(v ?? '').replace(/\D/g, '').replace(/^(?:0|91)(?=\d{10}$)/, '')
  return /^[6-9]\d{9}$/.test(d) ? d : ''
}
const amount = (v: unknown): number => {
  const s = String(v ?? '').replace(/[,₹\s]/g, '').replace(/\/-$/, '')
  return /^\d+(\.\d+)?$/.test(s) ? Number(s) : NaN
}
const rs = (n: number) => `Rs ${new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(n)}`
const isDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`))
const isDateTime = (v: string) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}:00Z`))

/** "2026-12-25T14:05" in India, whatever the clock of the computer is set to. */
export function nowInIndia(now = new Date()): string {
  return new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 16)
}

export function filesSignature(f: IntimationFacts['documents']): string {
  return (['doc_dl', 'doc_dl_back', 'doc_claim_form'] as const).map((k) => f[k]?.storage_path ?? f[k]?.drive_file_id ?? '').join('|')
}

const LOSS_NAMES: Record<string, string> = {
  own_damage: 'Own Damage', third_party: 'Third Party', body_injury: 'Body Injury', property: 'Property Damage', partial: 'Partial Loss', total: 'Total Loss', theft: 'Theft',
}
const lossTypes = (f: IntimationFacts): string[] => (Array.isArray(f.receive?.loss_types) ? f.receive.loss_types.map(String) : [])

/** What was asked when the car was received (step 1). */
function received(f: IntimationFacts): Partial<IntimationDetails> {
  const r = f.receive
  if (!r) return {}
  const at = `${t(r.accident_date)}T${t(r.accident_time)}`
  const place = [r.accident_place, r.accident_city, r.accident_state, r.accident_pincode].map(t)
    .reduce((all, x) => (!x || all.toLowerCase().includes(x.toLowerCase()) ? all : all ? `${all}, ${x}` : x), '')
  const fir = r.police_case === 'yes' ? [t(r.police_fir_no), isDate(t(r.police_fir_date)) && dmy(t(r.police_fir_date)), t(r.police_station)].filter(Boolean).join(', ') : ''
  return {
    insured_name: t(r.owner_name), insured_mobile: mobile10(t(r.customer_mobile)), insured_email: t(r.customer_email),
    driver_name: t(r.driver_name), dl_no: t(r.dl_no), dl_expiry: isDate(t(r.dl_valid_till)) ? t(r.dl_valid_till) : '',
    accident_at: isDateTime(at) ? at : '', cause: t(r.cause_of_loss), place, police_no: fir,
    loss_type: lossTypes(f).map((x) => LOSS_NAMES[x]).filter(Boolean).join(', '),
  }
}

/** Values the form opens with: saved, else asked at step 1, else what the tracker knows, else read from the documents. */
export function initialDetails(f: IntimationFacts): IntimationDetails {
  const known: Partial<IntimationDetails> = {
    insured_name: t(f.card.customer_name),
    insured_mobile: mobile10(f.card.customer_phone),
    make_model: f.suggest.make_model ? (/^tata\b/i.test(f.suggest.make_model) ? t(f.suggest.make_model) : `TATA ${t(f.suggest.make_model)}`) : '',
    idv: f.suggest.idv ? String(f.suggest.idv) : '',
    loss_type: 'Partial Loss',
    intimator_name: t(f.suggest.intimator_name),
    intimator_mobile: mobile10(f.suggest.intimator_mobile),
  }
  const asked = received(f)
  const saved = f.saved?.details ?? {}
  const read = f.saved?.reading?.fields ?? {}
  return Object.fromEntries(INTIMATION_KEYS.map((k) => [k, saved[k] ?? (asked[k] || known[k] || read[k] || '')])) as IntimationDetails
}

/** After reading the documents: only empty boxes are filled, nothing typed is replaced. */
export function fillBlanks(d: IntimationDetails, read: IntimationReading['fields']): IntimationDetails {
  return Object.fromEntries(INTIMATION_KEYS.map((k) => [k, d[k].trim() ? d[k] : read[k] ?? d[k]])) as IntimationDetails
}

export type IntimationAttachment = { kind: 'claim_form' | 'estimate'; filename: string; bytes: number | null; file: IntimationFile }

/** Claim form and estimate of the car: always attached. */
export function intimationAttachments(f: IntimationFacts): IntimationAttachment[] {
  const reg = (f.card.reg_number ?? '').replace(/\s+/g, '').toUpperCase()
  const one = (kind: IntimationAttachment['kind'], file: IntimationFile | undefined): IntimationAttachment[] =>
    file && (file.storage_path || file.drive_file_id || file.drive_url)
      ? [{ kind, filename: attachmentName(reg, kind === 'claim_form' ? 'claim-form' : 'estimate', null, file.file_name ?? file.storage_path, 'pdf'), bytes: file.bytes, file }]
      : []
  return [...one('claim_form', f.documents.doc_claim_form), ...one('estimate', f.documents.doc_estimate)]
}

/** At step 1 there is no estimate yet: the mail may go without it. */
export const beforeEstimate = (f: IntimationFacts): boolean => f.step === 1

/** What stops the mail. Empty = it may go. */
export function intimationProblems(f: IntimationFacts, d: IntimationDetails, to: string[], cc: string[], now = nowInIndia()): string[] {
  const c = f.card
  const w = f.workshop
  const out: string[] = []
  const need = (ok: unknown, msg: string) => { if (!ok) out.push(msg) }
  need(c.active && c.insurance && c.insurance_type === 'Non-TMI', 'This mail is only for active insurance cars with policy type Non-TMI.')
  need(f.insurer, 'Choose the insurance company from the list on the car.')
  need(to.length, 'Enter the insurance company’s email.')
  const bad = badEmails([...to, ...cc])
  need(!bad.length, `Check these addresses: ${bad.join(', ')}`)

  const missing = [
    !t(c.reg_number) && 'vehicle number', !t(c.policy_no) && 'policy no.', !isDate(t(c.policy_valid_till)) && 'policy valid till',
    !beforeEstimate(f) && !(Number(c.estimate_amount) > 0) && 'estimate amount',
  ].filter(Boolean)
  need(!missing.length, `Fill in on the car first: ${missing.join(', ')}.`)

  const required: [IntimationKey, string][] = [
    ['insured_name', 'insured name'], ['insured_mobile', 'insured mobile no.'], ['driver_name', 'driver name'], ['dl_no', 'DL no.'],
    ['period_from', 'policy start date'], ['accident_at', 'accident date and time'], ['make_model', 'make and model'], ['idv', 'IDV'],
    ['cause', 'cause of loss'], ['place', 'place of accident'], ['loss_type', 'loss type'], ['intimator_name', 'intimator name'],
    ['intimator_mobile', 'intimator mobile no.'],
  ]
  const empty = required.filter(([k]) => !t(d[k])).map(([, l]) => l)
  need(!empty.length, `Fill in: ${empty.join(', ')}.`)

  if (lossTypes(f).includes('body_injury')) need(t(d.injury), 'Type of loss says body injury: write who is hurt.')
  if (t(d.insured_mobile)) need(mobile10(d.insured_mobile), 'The insured’s mobile number must have 10 digits.')
  if (t(d.intimator_mobile)) need(mobile10(d.intimator_mobile), 'The intimator’s mobile number must have 10 digits.')
  if (t(d.insured_email)) need(!badEmails([t(d.insured_email)]).length, 'Check the insured’s email.')
  if (t(d.idv)) need(amount(d.idv) > 0, 'The IDV must be an amount.')
  if (t(d.dl_expiry)) need(isDate(t(d.dl_expiry)), 'Check the DL expiry date.')
  if (t(d.dl_no)) need(/\d/.test(d.dl_no) && t(d.dl_no).length >= 8, 'Check the DL number.')
  if (t(d.period_from)) {
    need(isDate(d.period_from), 'Check the policy start date.')
    if (isDate(d.period_from) && isDate(t(c.policy_valid_till))) need(d.period_from < t(c.policy_valid_till), 'The policy start date must be before "policy valid till".')
  }
  if (t(d.accident_at)) {
    need(isDateTime(d.accident_at), 'Check the accident date and time.')
    need(!isDateTime(d.accident_at) || d.accident_at <= now, 'The accident date and time is in the future.')
  }

  const workshop = w && [
    !t(w.workshop_name) && 'name', !t(w.address) && 'address', !t(w.pincode) && 'pincode', !t(w.contact_name) && 'contact name',
    !t(w.contact_mobile) && 'contact mobile', !t(w.email) && 'email',
  ].filter(Boolean)
  need(w, `Workshop details of branch ${c.branch || '(not set)'} are not saved yet (Repair Tracker, Settings).`)
  if (workshop?.length) out.push(`Workshop details are missing: ${workshop.join(', ')} (Repair Tracker, Settings).`)

  const files = intimationAttachments(f)
  need(files.some((a) => a.kind === 'claim_form'), 'Upload the claim form.')
  need(beforeEstimate(f) || files.some((a) => a.kind === 'estimate'), 'Upload the estimate file.')
  need(files.reduce((n, a) => n + (a.bytes ?? 0), 0) <= INTIMATION_MAX_BYTES, 'The claim form and the estimate are together larger than 18 MB. Upload smaller files.')
  return out
}

/** Worth a second look; the mail may still go. */
export function intimationWarnings(f: IntimationFacts, d: IntimationDetails): string[] {
  const day = d.accident_at.slice(0, 10)
  const out: string[] = []
  if (isDate(day)) {
    const till = t(f.card.policy_valid_till)
    if ((isDate(d.period_from) && day < d.period_from) || (isDate(till) && day > till)) out.push('The accident date is outside the policy period.')
    if (isDate(t(d.dl_expiry)) && d.dl_expiry < day) out.push('The driving licence had expired on the accident date.')
  }
  return [...out, ...(f.saved?.reading?.notes ?? [])]
}

/** Why the person must confirm that a mail may go, or null. */
export function intimationConfirmReason(f: IntimationFacts): string | null {
  const s = f.saved
  if (s?.sent_at) return 'This mail was already sent. Send a corrected mail only if the insurance company needs it.'
  if (s?.status === 'unsure') return 'The last try may have gone out. Look in the Sent folder of the mailbox first.'
  if (f.card.claim_intimation_no?.trim()) return `This car already has claim intimation no. ${f.card.claim_intimation_no.trim()}.`
  if (f.card.claim_intimated_at) return 'This claim is already marked as intimated.'
  return null
}

function esc(v: string): string {
  return v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

export function buildIntimationEmail(f: IntimationFacts, d: IntimationDetails): { subject: string; html: string; text: string } {
  const c = f.card
  const w = f.workshop
  const na = (v: unknown) => t(v) || 'NA'
  const pair = (a: string, b: string) => [t(a), t(b)].filter(Boolean).join(' / ') || 'NA'
  const reg = t(c.reg_number).replace(/\s+/g, '').toUpperCase() || 'NA'
  const idv = amount(d.idv)
  const est = Number(c.estimate_amount)
  const accident = isDateTime(d.accident_at) ? `${dmy(d.accident_at.slice(0, 10))} ${d.accident_at.slice(11)}` : 'NA'
  const date = (v: string) => (isDate(t(v)) ? dmy(t(v)) : 'NA')

  // the insurer's prescribed rows, in their order and wording; the last block keeps what our own mail always had
  type Row = [label: string, value: string, bold?: boolean]
  const claim: Row[] = [
    ['Name of The Insured/Vehicle owner & Mobile No.', pair(d.insured_name, mobile10(d.insured_mobile))],
    ['Insured e-mail ID', na(d.insured_email)],
    ['DRIVER NAME & D.L. NO.', pair(d.driver_name, d.dl_no.toUpperCase())],
    ['Policy Number', na(c.policy_no), true],
    ['Period of Insurance', `${date(d.period_from)} to ${date(t(c.policy_valid_till))}`],
    ['Vehicle Number', reg, true],
    ['Date and time of loss/accident', accident, true],
    ['Make & Model', na(d.make_model)],
    ['IDV( Rs)', idv > 0 ? rs(idv) : 'NA', true],
    ['Cause of loss', na(d.cause)],
    ['Place of ACCIDENT', na(d.place)],
    ['Police ROJNAMCHA/GD No. / FIR No. and date', na(d.police_no)],
    ['Details of Injury to Driver/Vehicle Occupant/Third Party', na(d.injury)],
    ['Spot Surveyor Name & Mobile No.', na(d.spot_surveyor)],
    ['Estimated amount of loss', est > 0 ? rs(est) : beforeEstimate(f) ? 'Will be sent after inspection' : 'NA', true],
  ]
  const shop: Row[] = [
    ['WORKSHOP NAME', na(w?.workshop_name)],
    ['WORKSHOP ADDRESS', [w?.address, w?.city, w?.state].map(t).filter(Boolean).join(', ') || 'NA'],
    ['WORKSHOP PINCODE NO.', na(w?.pincode)],
    ['Contact Name Workshop person', na(w?.contact_name)],
    ['Workshop Mobile Number', na(w?.contact_mobile)],
    ['Workshop Email id', na(w?.email)],
    ['Other Contact No. Workshop person', na(w?.alternate_mobile)],
    ['Landmark', na(w?.landmark)],
  ]
  const other: Row[] = [
    ['Loss Type', na(d.loss_type)],
    ['Driving Licence Expiry Date', date(d.dl_expiry)],
    ['Intimator Name & Mobile No.', pair(d.intimator_name, mobile10(d.intimator_mobile))],
  ]
  const shopTitle = 'WORKSHOP DETAILS - REQUIREMENT FOR AUTOMATION OF SURVEYOR DEPUTATION'
  const files = intimationAttachments(f).map((a) => (a.kind === 'claim_form' ? 'Claim form' : 'Repair estimate'))
  const subject = `CLAIM INTIMATION DETAILS OF ${reg}, POLICY NUMBER - ${na(c.policy_no)}, INSURED NAME - ${na(d.insured_name).toUpperCase()}`
  const sign = [t(d.intimator_name), t(w?.workshop_name)].filter(Boolean)

  const lines = (rows: Row[]) => rows.map(([k, v]) => `${k}: ${v}`)
  const text = [
    "Dear Sir/Ma'am,", '', 'Greetings of the day.', '', 'Kindly depute the surveyor. The claim intimation details are below.', '',
    ...lines(claim), '', shopTitle, ...lines(shop), '', ...lines(other), '',
    ...(files.length ? [`Attached: ${files.join(', ')}`, ''] : []), 'Thanks & Regards,', ...sign,
  ].join('\n')

  const cell = 'padding:5px 8px;border:1px solid #000'
  const tr = ([k, v, bold]: Row) => `<tr><td style="${cell};width:42%${bold ? ';font-weight:700' : ''}">${esc(k)}</td><td style="${cell}${bold ? ';font-weight:700' : ''}">${esc(v)}</td></tr>`
  const p = (s: string) => `<p style="margin:0 0 12px">${esc(s)}</p>`
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"></head>
<body style="margin:0;padding:12px;font-family:Arial,Helvetica,sans-serif;color:#000;font-size:14px;line-height:1.5">
${p("Dear Sir/Ma'am,")}${p('Greetings of the day.')}${p('Kindly depute the surveyor. The claim intimation details are below.')}
<table style="border-collapse:collapse;max-width:760px;width:100%;margin:0 0 14px">
${claim.map(tr).join('\n')}
<tr><td colspan="2" style="${cell};font-weight:700;text-align:center">${esc(shopTitle)}</td></tr>
${shop.map(tr).join('\n')}
${other.map(tr).join('\n')}
</table>
${files.length ? p(`Attached: ${files.join(', ')}`) : ''}<p style="margin:0">Thanks &amp; Regards,<br>${sign.map(esc).join('<br>')}</p>
</body></html>`
  return { subject, html, text }
}
