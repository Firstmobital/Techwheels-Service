import type { Dispatch, SetStateAction } from 'react'
import type { EmailPhoto } from '../../lib/api/bodyshopSurveyorEmail'
import { fmtDate } from './carFormat'

/** Photo tiles with a tick, used by the re-inspection mail and the invoice mail. */
export function EmailPhotoPicker({ photos, picked, setPicked }: {
  photos: EmailPhoto[]; picked: Set<string>; setPicked: Dispatch<SetStateAction<Set<string>>>
}) {
  const toggle = (k: string) => setPicked((s) => {
    const n = new Set(s)
    if (n.has(k)) n.delete(k)
    else n.add(k)
    return n
  })
  return (
    <div className="rtc-photos rtc-pick" role="group" aria-label="Photos to attach">
      {photos.map((p) => {
        const on = picked.has(p.key)
        return (
          <label key={p.key} className={`rtc-photo rtc-pick__item${on ? ' rtc-pick__item--on' : ''}`}>
            <input type="checkbox" checked={on} onChange={() => toggle(p.key)} aria-label={`${p.when === 'after' ? 'After repair' : 'At receiving'} photo ${p.label} ${fmtDate(p.takenAt)}`} />
            {p.thumb ? <img src={p.thumb} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <span>Photo</span>}
            <span className="rtc-photo__cap">{p.when === 'after' ? 'After' : 'Before'} {fmtDate(p.takenAt)}</span>
          </label>
        )
      })}
    </div>
  )
}
