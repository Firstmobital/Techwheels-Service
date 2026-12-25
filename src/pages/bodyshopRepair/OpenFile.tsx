/** A link that opens a stored document in a new tab. */

import { useState } from 'react'
import { fileViewUrl } from '../../lib/api/bodyshopCarDetail'

export function OpenFile({ row, children }: { row: { storage_bucket: string | null; storage_path: string | null; drive_url: string | null }; children: React.ReactNode }) {
  const [busy, setBusy] = useState(false)
  return (
    <button
      type="button"
      className="rtc-linklike"
      disabled={busy}
      onClick={async () => {
        setBusy(true)
        const url = await fileViewUrl(row)
        setBusy(false)
        if (url) window.open(url, '_blank', 'noopener,noreferrer')
      }}
    >
      {busy ? 'Opening…' : children}
    </button>
  )
}
