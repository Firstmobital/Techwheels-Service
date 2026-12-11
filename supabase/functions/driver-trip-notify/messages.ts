/**
 * driver-trip-notify/messages.ts — pure message rules (DRIVER-001 Phase 5).
 * No Deno / network imports so the harness (scripts/driver-trip-status.harness.ts)
 * can test it with tsx. Template names must match the DBL-0199 seed.
 */

export type DriverTripNotifyKind =
  | 'driver_pickup_assigned_v1'
  | 'driver_pickup_on_the_way_v1'
  | 'driver_pickup_at_workshop_v1'
  | 'driver_drop_out_for_delivery_v1'
  | 'driver_drop_delivered_v1'

export const DRIVER_TRIP_TEMPLATES: readonly { name: DriverTripNotifyKind; label: string; when: string }[] = [
  { name: 'driver_pickup_assigned_v1', label: 'Pickup driver assigned', when: 'Coordinator assigns the pickup driver' },
  { name: 'driver_pickup_on_the_way_v1', label: 'Driver on the way', when: 'Driver taps Start on the pickup' },
  { name: 'driver_pickup_at_workshop_v1', label: 'Reached workshop', when: 'Pickup handed over at the workshop' },
  { name: 'driver_drop_out_for_delivery_v1', label: 'Out for delivery', when: 'Driver leaves the workshop with the vehicle' },
  { name: 'driver_drop_delivered_v1', label: 'Delivered', when: 'Drop completed with customer signature' },
]

export function isDriverTripNotifyKind(v: unknown): v is DriverTripNotifyKind {
  return DRIVER_TRIP_TEMPLATES.some((t) => t.name === v)
}

/** Same mapping as SQL public.driver_trip_notify_kind() (DBL-0199). */
export function notifyKindFor(tripType: string, eventType: string, toStatus: string | null): DriverTripNotifyKind | null {
  if (tripType === 'pickup' && eventType === 'driver_assigned' && toStatus === 'assigned') return 'driver_pickup_assigned_v1'
  if (eventType !== 'status_change') return null
  if (tripType === 'pickup' && toStatus === 'en_route') return 'driver_pickup_on_the_way_v1'
  if (tripType === 'pickup' && toStatus === 'completed') return 'driver_pickup_at_workshop_v1'
  if (tripType === 'drop' && toStatus === 'in_transit') return 'driver_drop_out_for_delivery_v1'
  if (tripType === 'drop' && toStatus === 'completed') return 'driver_drop_delivered_v1'
  return null
}

/** Meta template parameter: single line, trimmed, max 1024, never empty. */
export function metaParam(value: string | number | null | undefined, fallback = '-'): string {
  const cleaned = String(value ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, 1024)
  return cleaned || fallback
}

/** Indian mobile -> '91XXXXXXXXXX' for the Meta API, or null. */
export function toWhatsAppTo(mobile: string | null | undefined): string | null {
  const digits = String(mobile ?? '').replace(/\D/g, '')
  if (!digits) return null
  let local10 = digits
  if (digits.length === 12 && digits.startsWith('91')) local10 = digits.slice(2)
  else if (digits.length === 11 && digits.startsWith('0')) local10 = digits.slice(1)
  if (local10.length !== 10 || !/^[6-9]/.test(local10)) return null
  return `91${local10}`
}

/** Phone shown to the customer: 10 digits when possible. */
export function displayPhone(mobile: string | null | undefined): string | null {
  const to = toWhatsAppTo(mobile)
  return to ? to.slice(2) : null
}

/** "12 Dec, 10:30 am" in IST; "time to be confirmed" when unscheduled. */
export function formatIstSlot(iso: string | null | undefined): string {
  if (!iso) return 'time to be confirmed'
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return 'time to be confirmed'
  return new Date(t).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  })
}

export type NotifyContext = {
  customerName: string | null
  regNumber: string | null
  driverName: string | null
  driverMobile: string | null
  /** Service centre number used when the driver has no valid mobile. */
  fallbackPhone: string | null
  scheduledAt: string | null
  signedName: string | null
}

/** Body parameters {{1}}..{{n}} for a template, in order. */
export function buildTemplateParams(kind: DriverTripNotifyKind, ctx: NotifyContext): string[] {
  const customer = metaParam(ctx.customerName, 'Customer')
  const reg = metaParam(ctx.regNumber, 'aapki gaadi')
  const driver = metaParam(ctx.driverName, 'Techwheels driver')
  const phone = metaParam(displayPhone(ctx.driverMobile) ?? displayPhone(ctx.fallbackPhone) ?? ctx.fallbackPhone, 'service centre')
  switch (kind) {
    case 'driver_pickup_assigned_v1':
      return [customer, reg, driver, phone, metaParam(formatIstSlot(ctx.scheduledAt))]
    case 'driver_pickup_on_the_way_v1':
      return [customer, reg, driver, phone]
    case 'driver_pickup_at_workshop_v1':
      return [customer, reg]
    case 'driver_drop_out_for_delivery_v1':
      return [customer, reg, driver, phone]
    case 'driver_drop_delivered_v1':
      return [customer, reg, metaParam(ctx.signedName, customer)]
  }
}

/** Template body with {{n}} filled in (for the WhatsApp inbox log). */
export function renderTemplateBody(bodyText: string, params: readonly string[]): string {
  return bodyText.replace(/\{\{(\d+)\}\}/g, (m, n: string) => params[Number(n) - 1] ?? m)
}

/** Highest {{n}} in a template body (must equal the parameter count Meta expects). */
export function templateParamCount(bodyText: string): number {
  let max = 0
  for (const m of bodyText.matchAll(/\{\{(\d+)\}\}/g)) max = Math.max(max, Number(m[1]))
  return max
}
