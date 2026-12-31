import { useEffect, useState } from 'react'
import { getCardClaims, type CardClaims } from '../../lib/api/bodyshopCardClaims'
import { plain } from '../../lib/paymentDifference'
import { fmtDate } from './carFormat'

/** The second claim numbers of this file, and other claims of the same car (DBL-0386). Hidden when there are none. */
export function CarClaimsFact({ cardId, claimNo }: { cardId: number; claimNo: string | null }) {
  const [claims, setClaims] = useState<CardClaims | null>(null)

  useEffect(() => {
    let live = true
    getCardClaims(cardId)
      .then((r) => live && setClaims(r))
      .catch(() => live && setClaims(null)) // extra information only
    return () => {
      live = false
    }
  }, [cardId, claimNo])

  if (!claims) return null
  const here = new Set([claimNo, ...claims.second].map(plain))
  const others = claims.car.filter((c) => !here.has(plain(c.claim_no)))
  return (
    <>
      {claims.second.length > 0 && (
        <div className="rtc-fact">
          Second claim no.<b>{claims.second.join(', ')}</b>
        </div>
      )}
      {others.length > 0 && (
        <div className="rtc-fact">
          Other claims of this car
          {others.map((c) => {
            const at = c.loss_date ?? c.first_mail
            const jobs = c.files.map((f) => f.job_card_no || 'no JC').join(', ')
            return (
              <b key={c.claim_no}>
                {c.claim_no}
                <span className="rtc-muted">
                  {' '}
                  {[at && fmtDate(at), jobs || 'not on any file'].filter(Boolean).join(' · ')}
                </span>
              </b>
            )
          })}
        </div>
      )}
    </>
  )
}
