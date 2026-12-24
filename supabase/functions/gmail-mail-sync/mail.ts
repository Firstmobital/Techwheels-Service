/** Turns what postal-mime read into the values we store. */
export type Address = { name: string; address: string }
export type File = { name: string; type: string; cid: string | null; bytes: Uint8Array }
export type Head = {
  rfc_message_id: string | null
  from_name: string | null
  from_address: string | null
  to_addresses: Address[]
  cc_addresses: Address[]
  subject: string | null
  sent_at: string | null
}
export type Parsed = Head & { text: string | null; html: string | null; files: File[] }

type RawAddress = { name?: string; address?: string; group?: RawAddress[] }
export type RawMail = {
  messageId?: string
  subject?: string
  date?: string
  from?: RawAddress
  to?: RawAddress[]
  cc?: RawAddress[]
  text?: string
  html?: string
  attachments: { filename?: string | null; mimeType?: string; contentId?: string; content: ArrayBuffer | Uint8Array | string }[]
}

/** Postgres refuses NUL characters and half emoji. */
export const clean = (s: string) => s.replaceAll('\u0000', '').replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD')
const orNull = (s: string | undefined | null) => (s ? clean(s) : null)

const addresses = (list: RawAddress[] | undefined): Address[] =>
  (list ?? []).flatMap((a) => (a.group ? addresses(a.group) : [{ name: clean(a.name ?? ''), address: clean(a.address ?? '').toLowerCase() }]))

function isoDate(s: string | undefined): string | null {
  const d = new Date(s ?? '')
  const y = d.getUTCFullYear()
  return y >= 1990 && y <= 2100 ? d.toISOString() : null
}

export function toParsed(m: RawMail): Parsed {
  const from = addresses(m.from ? [m.from] : [])[0]
  return {
    rfc_message_id: orNull(m.messageId),
    from_name: from?.name || null,
    from_address: from?.address || null,
    to_addresses: addresses(m.to),
    cc_addresses: addresses(m.cc),
    subject: orNull(m.subject),
    sent_at: isoDate(m.date),
    text: orNull(m.text),
    html: orNull(m.html),
    files: m.attachments.map((a) => ({
      name: clean(a.filename || 'attachment'),
      type: clean(a.mimeType || 'application/octet-stream').toLowerCase(),
      cid: orNull(a.contentId?.replace(/^<|>$/g, '')),
      bytes: typeof a.content === 'string' ? new TextEncoder().encode(a.content) : new Uint8Array(a.content as ArrayBuffer),
    })),
  }
}
