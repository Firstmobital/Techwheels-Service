import { useEffect, useState } from 'react'
import { BODYSHOP_FLOOR_WORK_ROLE_LABELS } from '../lib/bodyshopFloorWork/roles'
import type { FloorWorkPhotoWithLog } from '../lib/api/bodyshopFloorRoleWorkLog'
import { fetchFloorPhotoViewLinks, openRoleDailyLogPhoto } from '../lib/api/bodyshopFloorRoleWorkLog'

function photoRowIndex(index: number): string {
  if (index < 26) return String.fromCharCode(65 + index)
  return `${String.fromCharCode(65 + (index % 26))}${Math.floor(index / 26)}`
}

type Props = {
  photos: FloorWorkPhotoWithLog[]
  title?: string
}

export function BodyshopFloorWorkPhotoGallery({ photos, title = 'All work photos (oldest → newest)' }: Props) {
  const [thumbById, setThumbById] = useState<Record<number, string>>({})
  const [linkError, setLinkError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    if (photos.length === 0) return
    void fetchFloorPhotoViewLinks(photos.map((p) => p.id))
      .then((links) => {
        if (cancelled) return
        const next: Record<number, string> = {}
        for (const [id, l] of Object.entries(links)) next[Number(id)] = l.thumb
        setThumbById(next)
        setLinkError(null)
      })
      .catch((e) => {
        if (!cancelled) setLinkError(e instanceof Error ? e.message : 'Could not load previews')
      })
    return () => {
      cancelled = true
    }
  }, [photos])

  if (photos.length === 0) {
    return <p style={{ color: 'var(--muted)', fontSize: 13 }}>No photos uploaded for this vehicle yet.</p>
  }

  return (
    <div style={{ marginTop: 16 }}>
      <h3 style={{ fontSize: 14, margin: '0 0 10px' }}>{title}</h3>
      {linkError && <p style={{ color: 'var(--muted)', fontSize: 13 }}>Previews could not load: {linkError}</p>}
      <div className="tbl-wrap scroll">
        <table className="tbl" style={{ fontSize: 13 }}>
          <thead>
            <tr>
              <th style={{ width: 48 }}>#</th>
              <th style={{ width: 88 }}>Preview</th>
              <th>Uploaded by</th>
              <th>Role</th>
              <th>Work date (IST)</th>
              <th>File</th>
              <th style={{ width: 72 }}>Open</th>
            </tr>
          </thead>
          <tbody>
            {photos.map((p, idx) => {
              const name =
                String(p.log_employee_name ?? '').trim() ||
                String(p.log_employee_code ?? '').trim() ||
                'Unknown'
              const role = BODYSHOP_FLOOR_WORK_ROLE_LABELS[p.log_floor_role] ?? p.log_floor_role
              const preview = thumbById[p.id] || ''
              return (
                <tr key={p.id}>
                  <td>{photoRowIndex(idx)}</td>
                  <td>
                    {preview ? (
                      <img
                        src={preview}
                        alt={`Photo ${photoRowIndex(idx)}`}
                        loading="lazy"
                        className="bfw-log-card__thumb bfw-log-card__thumb--table"
                      />
                    ) : (
                      <span className="bfw-log-card__thumb-ph bfw-log-card__thumb-ph--table">…</span>
                    )}
                  </td>
                  <td><strong>{name}</strong></td>
                  <td>{role}</td>
                  <td>{p.log_update_date}</td>
                  <td style={{ maxWidth: 160, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {p.file_name ?? `Photo ${p.sort_order + 1}`}
                    {p.drive_url ? ' · Drive' : ''}
                  </td>
                  <td>
                    <button
                      type="button"
                      className="btn btn--quiet btn--sm"
                      onClick={() => {
                        // open the tab inside the click so popup blockers allow it, then point it at the photo
                        const tab = window.open('', '_blank')
                        if (tab) tab.opener = null
                        void openRoleDailyLogPhoto(p).then((res) => {
                          if (res.data && tab) tab.location.href = res.data
                          else tab?.close()
                        })
                      }}
                    >
                      View
                    </button>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}
