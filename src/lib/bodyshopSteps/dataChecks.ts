/**
 * Data checks used when saving (section 2.7). Pure module; mirrors the SQL functions
 * bodyshop_job_card_no_ok / bodyshop_reg_number_ok / bodyshop_customer_name_check.
 */
import type { CustomerGroup } from './steps'

/** Real format confirmed on production data (1,239 of 1,261 cards, 12 Dec 2026). */
export const JOB_CARD_RE = /^JC-MBTPLT-JP[12]-\d{4}-\d{6}$/

export function isJobCardNoOk(value: string | null | undefined): boolean {
  return JOB_CARD_RE.test(String(value ?? '').trim().toUpperCase())
}

/** Indian registration incl. BH series (26BH7301T). Spaces and dashes are ignored. */
export function isRegNumberOk(value: string | null | undefined): boolean {
  const r = String(value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
  return /^([A-Z]{2}\d{1,2}[A-Z]{0,3}\d{1,4}|\d{2}BH\d{4}[A-Z]{1,2})$/.test(r)
}

export type NameCheck = 'ok' | 'junk' | 'suspect'

/**
 * 'junk' blocks saving (dots/digits only, keyboard mash like "GVHFGJG", test entries);
 * 'suspect' is only listed under Data problems (e.g. "IUGGUIHIH").
 * Individuals: letters, spaces, dot, apostrophe. Firms may also use digits & / , ( ) -.
 */
export function customerNameCheck(name: string | null | undefined, group?: CustomerGroup | null): NameCheck {
  const nm = String(name ?? '').replace(/\s+/g, ' ').trim().toUpperCase()
  const letters = nm.replace(/[^A-Z]/g, '')
  if (letters.length < 3) return 'junk'
  if (group === 'firm') {
    if (/[^A-Z0-9 .'&/,()-]/.test(nm)) return 'junk'
  } else if (/[^A-Z .']/.test(nm)) {
    return 'junk'
  }
  if (/([A-Z])\1\1/.test(nm)) return 'junk'
  if (/(^| )(TEST|ASDF|QWERTY|XYZ|NA|N\/A|NONE|UNKNOWN)( |$)/.test(nm)) return 'junk'
  const words = nm.replace(/[^A-Z]+/g, ' ').split(' ').filter(Boolean)
  if (words.some((w) => w.length >= 5 && !/[AEIOUY]/.test(w))) return 'junk'
  if (words.some((w) => w.length >= 8 && new Set(w).size / w.length < 0.45)) return 'suspect'
  return 'ok'
}

export function customerNameError(name: string | null | undefined, group?: CustomerGroup | null): string | null {
  return customerNameCheck(name, group) === 'junk'
    ? group === 'firm'
      ? 'Enter the real firm name (at least 3 letters).'
      : 'Enter the customer’s real name: letters only, at least 3.'
    : null
}
