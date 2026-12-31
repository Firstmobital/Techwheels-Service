/** A car with several losses: every claim no. of the car, and saving the right one on the file (DBL-0386). */
import { useEffect, useState } from 'react'
import { carClaims, saveInboxClaim, type CarClaim, type InboxFile, type SaveClaimMode } from '../../lib/api/paymentInbox'
import { claimOnFile, claimsText, plain } from '../../lib/paymentDifference'
import { inr } from './format'
import { day, errorText } from './inboxFormat'

const CHECK = '#b45309'
const GOOD = '#166534'

/** In a list row: the claim no. on the file when it is not the mail's, and the other files of the car. */
export function RowClaims({ claimNo, file, carFiles }: { claimNo: string | null; file: InboxFile | null; carFiles?: InboxFile[] }) {
  const differs = file != null && Boolean(claimsText(file)) && claimOnFile(claimNo, file) === null
  return (
    <>
      {differs && <div style={{ fontSize: 12, color: CHECK }}>File has claim {claimsText(file)}</div>}
      {file != null && !differs && (file.other_claims?.length ?? 0) > 0 && <div className="adk-muted">Claims {claimsText(file)}</div>}
      {(file == null || differs) &&
        carFiles?.map((f) => (
          <div key={f.id} style={{ fontSize: 12, color: CHECK }}>
            Same car: {f.job_card_no || 'no JC'} · claim {claimsText(f) || 'not written'}
          </div>
        ))}
    </>
  )
}

/** In the DO and payment windows. */
export function CarClaims({
  claimNo,
  vehicle,
  file,
  onSaved,
  onPick,
}: {
  claimNo: string | null
  vehicle: string | null
  file: InboxFile | null
  onSaved: (file: InboxFile, mode: SaveClaimMode) => void
  /** Opens another file of the same car. */
  onPick: (cardId: number) => void
}) {
  const [rows, setRows] = useState<CarClaim[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState<SaveClaimMode | null>(null)
  const [asking, setAsking] = useState(false)
  const [version, setVersion] = useState(0)
  const reg = vehicle || file?.reg_number || null
  const fileId = file?.id ?? null

  useEffect(() => {
    if (!reg) return
    let live = true
    carClaims(reg)
      .then((r) => live && setRows(r))
      .catch((e) => live && setError(errorText(e)))
    return () => {
      live = false
    }
  }, [reg, version])

  useEffect(() => {
    setAsking(false)
    setError(null)
  }, [fileId])

  const on = file ? claimOnFile(claimNo, file) : null
  const sameCar = file != null && (!vehicle || !file.reg_number || plain(vehicle) === plain(file.reg_number))
  const list = rows ?? []
  /** The file that already has the mail's claim no. */
  const home = list.find((c) => plain(c.claim_no) === plain(claimNo))?.files[0] ?? null

  async function save(mode: SaveClaimMode, claim: string) {
    if (!file) return
    setSaving(mode)
    setError(null)
    try {
      const saved = await saveInboxClaim(file.id, claim, mode)
      setAsking(false)
      setVersion((v) => v + 1)
      onSaved(saved, mode)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setSaving(null)
    }
  }

  const wrong = file != null && sameCar && Boolean(claimNo) && on === null
  if (!wrong && list.length < 2 && !error && on !== 'second') return null

  return (
    <section style={{ margin: '10px 0', padding: 12, border: `1px solid ${wrong ? '#f59e0b' : 'var(--border)'}`, borderRadius: 8 }}>
      {wrong && (
        <div style={{ color: CHECK, marginBottom: 8 }}>
          <strong>The claim no. does not match.</strong> The mail is for claim {claimNo}.{' '}
          {file.claim_no ? `This file has claim ${claimsText(file)}. The car may have had more than one loss.` : 'This file has no claim no. yet.'}
        </div>
      )}
      {list.length > 0 && (
        <>
          <h4 style={{ margin: '0 0 4px' }}>Claims of {reg}</h4>
          <div className="acct-table-scroll">
            <table className="brx-settle-table">
              <thead>
                <tr>
                  <th>Claim no.</th>
                  <th>Date</th>
                  <th style={{ textAlign: 'right' }}>DO mail</th>
                  <th style={{ textAlign: 'right' }}>Paid in mails</th>
                  <th>Bodyshop file</th>
                </tr>
              </thead>
              <tbody>
                {list.map((c) => {
                  const mine = plain(c.claim_no) === plain(claimNo)
                  return (
                    <tr key={c.claim_no}>
                      <td>
                        <strong>{c.claim_no}</strong>
                        {mine && <div style={{ fontSize: 12, color: GOOD }}>This mail</div>}
                        <div className="adk-muted">{c.insurer || ''}</div>
                      </td>
                      <td>{c.loss_date ? `Loss ${day(c.loss_date)}` : c.first_mail ? `First mail ${day(c.first_mail)}` : '—'}</td>
                      <td style={{ textAlign: 'right' }}>{c.do_amount != null ? inr(c.do_amount) : '—'}</td>
                      <td style={{ textAlign: 'right' }}>{c.paid != null ? inr(c.paid) : '—'}</td>
                      <td>
                        {c.files.length === 0 && <span style={{ color: CHECK }}>Not on any file</span>}
                        {c.files.map((f) => (
                          <div key={f.id}>
                            {f.job_card_no || 'no JC'} <span className="adk-muted">{day(f.received_at)}</span>
                            {f.second && <span className="adk-muted"> · second claim</span>}{' '}
                            {f.id === fileId ? (
                              <span style={{ color: GOOD, fontSize: 12 }}>this file</span>
                            ) : (
                              <button type="button" className="linkbtn linkbtn--sm" disabled={saving != null} onClick={() => onPick(f.id)}>
                                Open this file
                              </button>
                            )}
                            {f.second && f.id === fileId && (
                              <>
                                {' '}
                                <button type="button" className="linkbtn linkbtn--sm" disabled={saving != null} onClick={() => void save('remove', c.claim_no)}>
                                  Take off
                                </button>
                              </>
                            )}
                          </div>
                        ))}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
      {error && <div style={{ color: '#b91c1c', fontSize: 12.5, marginTop: 6 }}>{error}</div>}
      {wrong && home == null && rows != null && claimNo && (
        <div style={{ marginTop: 10 }}>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn--sm btn--primary" disabled={saving != null} onClick={() => void save('second', claimNo)}>
              {saving === 'second' ? 'Saving…' : file.claim_no ? `Add ${claimNo} as second claim` : `Save claim ${claimNo} on this file`}
            </button>
            {file.claim_no && !asking && (
              <button type="button" className="btn btn--sm" disabled={saving != null} onClick={() => setAsking(true)}>
                Claim no. on the file is wrong
              </button>
            )}
          </div>
          {asking && (
            <div style={{ marginTop: 8 }}>
              Replace claim no. {file.claim_no} on this file with {claimNo}?{' '}
              <button type="button" className="btn btn--sm btn--primary" disabled={saving != null} onClick={() => void save('correct', claimNo)}>
                {saving === 'correct' ? 'Saving…' : 'Replace claim no.'}
              </button>{' '}
              <button type="button" className="btn btn--sm" disabled={saving != null} onClick={() => setAsking(false)}>
                Cancel
              </button>
            </div>
          )}
          <div className="adk-muted" style={{ marginTop: 6 }}>
            If this loss was repaired on another job card, choose that file instead (Other file).
          </div>
        </div>
      )}
    </section>
  )
}
