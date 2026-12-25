/** Same file in web (src/lib) and app (mobile/src/lib). KM rules for the Reception intake form. */

export const ACCIDENT_KM_ERROR = 'Please enter the KM reading. It is required for an Accident car.'

export function isAccidentServiceType(serviceType: string | null | undefined): boolean {
  return String(serviceType ?? '').trim().toLowerCase() === 'accident'
}

/** Whole KM from the form text, or null when blank. */
export function parseKmInput(value: string): number | null {
  const digits = value.replace(/\D/g, '')
  return digits ? Number.parseInt(digits, 10) : null
}

/**
 * KM is required for an Accident car. An old Accident entry that was saved without KM
 * can still be corrected (phone, SA, ...) without it.
 */
export function isAccidentKmRequired(
  serviceType: string | null | undefined,
  editing: { service_type: string | null; km_reading: number | null } | null | undefined,
): boolean {
  if (!isAccidentServiceType(serviceType)) return false
  return !(editing && isAccidentServiceType(editing.service_type) && !editing.km_reading)
}
