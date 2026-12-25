/**
 * DBL-0307: re-inspection photos the floor incharge adds in the app (step 6). Read only on the web:
 * thumbnails that open the full photo, with who added each one and when.
 */
import { useEffect, useState } from 'react'
import { supabase } from '../../lib/supabase'
import { AUTODOC_BUCKET } from '../../lib/autodocStorage'
import { fmtDateTime } from './carFormat'

type RiPhoto = { id: number; storage_path: string; source: string | null; uploaded_by_name: string | null; created_at: string; url: string | null }

async function listReinspectionPhotos(cardId: number): Promise<RiPhoto[]> {
  const { data, error } = await supabase.from('bodyshop_reinspection_photos')
    .select('id, storage_path, source, uploaded_by_name, created_at')
    .eq('repair_card_id', cardId).eq('is_active', true).order('created_at').order('id')
  if (error) return [] // database update not applied yet, or no access: show nothing
  const rows = (data ?? []) as Omit<RiPhoto, 'url'>[]
  if (!rows.length) return []
  const { data: urls } = await supabase.storage.from(AUTODOC_BUCKET).createSignedUrls(rows.map((r) => r.storage_path), 3600)
  const byPath = new Map((urls ?? []).map((u) => [u.path, u.signedUrl]))
  return rows.map((r) => ({ ...r, url: byPath.get(r.storage_path) ?? null }))
}

export function ReinspectionPhotos({ cardId }: { cardId: number }) {
  const [photos, setPhotos] = useState<RiPhoto[] | null>(null)
  useEffect(() => {
    let live = true
    void listReinspectionPhotos(cardId).then((p) => { if (live) setPhotos(p) }, () => { if (live) setPhotos([]) })
    return () => { live = false }
  }, [cardId])
  if (!photos?.length) return null
  return (
    <>
      <b>Re-inspection photos ({photos.length})</b>
      <div className="rtc-photos">
        {photos.map((p, i) => (
          <a
            key={p.id}
            className="rtc-photo"
            href={p.url ?? undefined}
            target="_blank"
            rel="noreferrer"
            title={`${p.uploaded_by_name ?? 'Unknown'} · ${fmtDateTime(p.created_at)}`}
            aria-label={`Re-inspection photo ${i + 1}, open full size`}
          >
            {p.url ? <img src={p.url} alt={`Re-inspection photo ${i + 1}`} loading="lazy" /> : 'Not available'}
            <span className="rtc-photo__cap">{p.source === 'camera' ? 'Camera' : 'Gallery'}</span>
          </a>
        ))}
      </div>
      <p className="rtc-muted">
        Added by {[...new Set(photos.map((p) => p.uploaded_by_name ?? 'Unknown'))].join(', ')} ·{' '}
        {fmtDateTime(photos[0].created_at)}{photos.length > 1 ? ` to ${fmtDateTime(photos[photos.length - 1].created_at)}` : ''}
      </p>
    </>
  )
}
