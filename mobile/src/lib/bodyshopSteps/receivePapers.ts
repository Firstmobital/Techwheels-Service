/**
 * Is a paper of the car there? The card only says whether a paper is checked. A file the customer sent from the
 * customer app is there before that, so the files of the car count too (the web does the same). Pure.
 */
export type PaperFile = { doc_key: string; storage_bucket: string | null; storage_path: string | null; drive_url: string | null; uploaded_by: string | null }
export type PaperStatus = { kind: 'none' | 'checked' | 'waiting' | 'rejected'; text: string; file: PaperFile | null }

const keyOf = (entry: string) => entry.split('::')[0]
const entries = (raw: unknown) => (Array.isArray(raw) ? raw.map(String) : [])

/** The rejected papers of a card ("doc_rc" or "doc_rc::reason") without this one. */
export const withoutRejected = (raw: unknown, key: string): string[] => entries(raw).filter((x) => keyOf(x) !== key)

export function paperStatus(card: object, files: PaperFile[], key: string): PaperStatus {
  const c = card as Record<string, unknown>
  const file = files.find((f) => f.doc_key === key) ?? null
  if (c[key]) return { kind: 'checked', text: '✓ Saved', file }
  if (!file) return { kind: 'none', text: '', file }
  const rejected = entries(c.doc_rejected_keys).find((x) => keyOf(x) === key)
  if (rejected) {
    const reason = rejected.slice(key.length + 2).trim()
    return { kind: 'rejected', text: `Rejected${reason ? `: ${reason}` : ''}. Add a new one.`, file }
  }
  return { kind: 'waiting', text: `${file.uploaded_by?.startsWith('customer') ? 'Received from the customer' : 'Uploaded'}. Please check it.`, file }
}
