/** Gmail received vs Techwheels ingest vs auto-apply — keep separate in UI and TAT. */
export type EmailReceivedPrecision = 'instant' | 'date_only' | 'unknown'

export type MailboxEmailTouch = {
  /** Canonical insurer email received instant (ISO timestamptz). */
  received_at: string | null
  precision: EmailReceivedPrecision
  /** IST calendar day YYYY-MM-DD for period filters when known. */
  received_date_ist: string | null
  /** Operational mailbox ingest when email received unknown (not auto-apply). */
  ingest_at: string | null
}

export function istDayFromIso(iso: string | null | undefined): string | null {
  if (!iso) return null
  return new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
}

function fmtWhenIst(iso: string): string {
  return new Date(iso).toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
    timeZone: 'Asia/Kolkata',
  })
}

/** Mailbox received label — never ingest or auto-apply. */
export function fmtMailboxReceivedLabel(
  touch: Pick<MailboxEmailTouch, 'received_at' | 'precision' | 'received_date_ist'>,
): string {
  if (touch.precision === 'date_only') {
    const day =
      touch.received_date_ist ??
      (touch.received_at ? istDayFromIso(touch.received_at) : null)
    if (day) return `${fmtInsuranceEmailReceivedDateOnly(day)} (date only, IST)`
  }
  if (touch.received_at) {
    return `${fmtWhenIst(touch.received_at)} IST`
  }
  if (touch.received_date_ist && /^\d{4}-\d{2}-\d{2}$/.test(touch.received_date_ist)) {
    return `${fmtInsuranceEmailReceivedDateOnly(touch.received_date_ist)} (date only, IST)`
  }
  return 'Unknown'
}

export function fmtMailboxIngestLabel(ingestAt: string | null | undefined): string | null {
  if (!ingestAt) return null
  return `${fmtWhenIst(ingestAt)} (ingest)`
}

/** @deprecated Prefer fmtMailboxReceivedLabel — does not use ingest for mailbox received. */
export function fmtInsuranceEmailReceivedIst(
  at: string | null | undefined,
  precision: EmailReceivedPrecision | string | null | undefined,
  _ingestAt: string | null | undefined,
): string {
  return fmtMailboxReceivedLabel(
    resolveMailboxEmailTouch({
      received_at: at,
      precision,
      received_date_ist: at ? istDayFromIso(at) : null,
    }),
  )
}

export function fmtInsuranceEmailReceivedDateOnly(day: string | null | undefined): string {
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return '—'
  return new Date(`${day}T12:00:00+05:30`).toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: '2-digit',
    timeZone: 'Asia/Kolkata',
  })
}

export function resolveMailboxEmailTouch(input: {
  received_at?: string | null
  received_date_ist?: string | null
  precision?: EmailReceivedPrecision | string | null
  operational_ingest_at?: string | null
}): MailboxEmailTouch {
  const received_at = input.received_at ? String(input.received_at) : null
  const precision = (input.precision ?? (received_at ? 'instant' : 'unknown')) as EmailReceivedPrecision
  const received_date_ist =
    input.received_date_ist ??
    (received_at ? istDayFromIso(received_at) : null)
  return {
    received_at,
    precision: received_at
      ? precision === 'date_only'
        ? 'date_only'
        : 'instant'
      : 'unknown',
    received_date_ist,
    ingest_at: input.operational_ingest_at ? String(input.operational_ingest_at) : null,
  }
}

/** Milliseconds from anchor for TAT — prefers instant received_at, else start of IST day. */
export function emailReceivedAnchorMs(touch: Pick<MailboxEmailTouch, 'received_at' | 'received_date_ist'>): number | null {
  if (touch.received_at) {
    const t = Date.parse(touch.received_at)
    return Number.isFinite(t) ? t : null
  }
  if (touch.received_date_ist && /^\d{4}-\d{2}-\d{2}$/.test(touch.received_date_ist)) {
    const t = Date.parse(`${touch.received_date_ist}T00:00:00+05:30`)
    return Number.isFinite(t) ? t : null
  }
  return null
}

export function calendarAgeDaysFromEmailTouch(
  touch: Pick<MailboxEmailTouch, 'received_at' | 'received_date_ist'>,
  nowMs: number = Date.now(),
): number | null {
  const anchor = emailReceivedAnchorMs(touch)
  if (anchor == null) return null
  const todayIst = new Date(nowMs).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
  const todayStart = Date.parse(`${todayIst}T00:00:00+05:30`)
  const anchorDay = new Date(anchor).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
  const anchorStart = Date.parse(`${anchorDay}T00:00:00+05:30`)
  if (!Number.isFinite(todayStart) || !Number.isFinite(anchorStart)) return null
  return Math.max(0, Math.floor((todayStart - anchorStart) / 86_400_000))
}

export type AdvisoryAgeingBucket = '0_30' | '31_60' | '61_90' | 'above_90' | 'unknown'

/** Advisory TAT — email received only (never ingest or auto-apply). */
export function advisoryAgeingFromDoMailboxTouch(
  touch: Pick<MailboxEmailTouch, 'received_at' | 'received_date_ist' | 'precision'>,
): { bucket: AdvisoryAgeingBucket; days: number | null } {
  if (!touch.received_at && !touch.received_date_ist) {
    return { bucket: 'unknown', days: null }
  }
  const days = calendarAgeDaysFromEmailTouch(touch)
  if (days == null) return { bucket: 'unknown', days: null }
  let bucket: AdvisoryAgeingBucket
  if (days <= 30) bucket = '0_30'
  else if (days <= 60) bucket = '31_60'
  else if (days <= 90) bucket = '61_90'
  else bucket = 'above_90'
  return { bucket, days }
}