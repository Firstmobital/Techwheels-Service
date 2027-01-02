/** Step 2: Aadhaar, PAN and the other papers (DBL-0395). Nothing here stops the estimate. */
import { useCallback, useEffect, useState } from 'react'
import { Alert, Text } from 'react-native'
import { getReceive, readPaper, saveReceive } from '../../../lib/api/bodyshopReceive'
import { approvePaper, listPaperFiles, loadReceiveCard, uploadReceiveDocument, type ReceiveCard } from '../../../lib/api/bodyshopSteps'
import { isReadPaper, OTHER_DOCS, paperAnswers, shownDocs, type ReceiveDetails } from '../../../lib/bodyshopSteps/receiveCar'
import { paperStatus, type PaperFile } from '../../../lib/bodyshopSteps/receivePapers'
import { chooseFile, takePhoto, type Paper } from '../../../lib/pickPaper'
import { Section, U } from '../ui'
import { PaperRow, type PaperState } from './ReceiveInputs'

const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Please try again.')

export function OtherPapers({ cardId }: { cardId: number }) {
  const [card, setCard] = useState<ReceiveCard | null>(null)
  const [files, setFiles] = useState<PaperFile[]>([])
  const [details, setDetails] = useState<ReceiveDetails>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [read, setRead] = useState<Record<string, PaperState>>({})
  const load = useCallback(async () => {
    const [k, f, r] = await Promise.all([loadReceiveCard(cardId), listPaperFiles(cardId), getReceive(cardId).catch(() => null)])
    setCard(k)
    setFiles(f)
    if (r) setDetails(r.details)
  }, [cardId])
  useEffect(() => { void load().catch(() => undefined) }, [load])
  if (!card) return null
  const insurance = card.payment_type !== 'cash' && card.payment_type !== 'foc'
  const firm = card.customer_group === 'firm'

  /** The PAN number on the photo is saved with the claim details. */
  const readPhoto = async (key: string, use?: ReceiveDetails) => {
    setRead((x) => ({ ...x, [key]: 'reading' }))
    let next: PaperState
    try {
      const now = await getReceive(card.id)
      const got = use ? { fill: use, differ: {}, text: 'Changed to what the photo says.', warn: null } : paperAnswers(key, await readPaper(card.id, key), now.details, String(now.rc.owner_name ?? ''))
      if (Object.keys(got.fill).length) await saveReceive(card.id, { details: got.fill })
      next = got
    } catch (e) {
      next = { error: errorText(e) }
    }
    setRead((x) => ({ ...x, [key]: next }))
  }
  const add = async (key: string, pick: () => Promise<Paper | null>) => {
    try {
      const p = await pick()
      if (!p) return
      setBusy(key)
      await uploadReceiveDocument(card, key, p)
      await load()
      setBusy(null)
      if (isReadPaper(key, insurance, firm)) await readPhoto(key)
    } catch (e) {
      Alert.alert('Not uploaded', errorText(e))
    } finally {
      setBusy(null)
    }
  }
  const approve = async (key: string) => {
    setBusy(key)
    try {
      await approvePaper(card.id, key)
      await load()
    } catch (e) {
      Alert.alert('Not approved', errorText(e))
    } finally {
      setBusy(null)
    }
  }
  return (
    <Section title="Other papers">
      <Text style={U.hint}>Aadhaar and PAN are needed before the car goes to the floor.</Text>
      {shownDocs(OTHER_DOCS, insurance, firm, details).map((d) => (
        <PaperRow key={d.key} doc={d} status={paperStatus(card, files, d.key)} busy={busy === d.key} disabled={busy !== null || card.overall_status !== 'active'}
          onPhoto={() => void add(d.key, takePhoto)} onFile={() => void add(d.key, chooseFile)} onApprove={() => void approve(d.key)}
          read={read[d.key]} onRead={isReadPaper(d.key, insurance, firm) ? () => void readPhoto(d.key) : undefined} onUse={(patch) => void readPhoto(d.key, patch)} />
      ))}
    </Section>
  )
}
