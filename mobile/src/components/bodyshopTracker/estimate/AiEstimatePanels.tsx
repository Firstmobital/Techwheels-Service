/** The parts of the step 2 screen used when an AI employee drafts the estimate (DBL-0328). */
import { useEffect, useMemo, useState } from 'react'
import { ActivityIndicator, Alert, Image, Linking, Text, TextInput, TouchableOpacity, View } from 'react-native'
import * as ImagePicker from 'expo-image-picker'
import {
  ACTION_LABEL, KIND_LABEL, PHOTO_SLOTS, mediaLeft, photoBySlot, waitText,
  type AiEstimate, type EstimateLine,
} from '../../../lib/bodyshopSteps/aiEstimate'
import { formatRupees } from '../../../lib/bodyshopSteps/estimateApp'
import { istDate, istTime } from '../../../lib/bodyshopSteps/appSteps'
import { signedUrls, uploadEstimateMedia } from '../../../lib/api/bodyshopAiEstimate'
import { Button, C, Section, U } from '../ui'
import { askForCameraAndMic, DamageVideoRecorder } from './DamageVideoRecorder'
import { LineEditor } from './LineEditor'

const failed = (e: unknown) => (e instanceof Error ? e.message : 'Please try again.')

// ── 1. Choose the way ────────────────────────────────────────────────────────
export function ChooseWay({ onAi, onOwn }: { onAi: () => void; onOwn: () => void }) {
  return (
    <>
      <Section title="AI makes the estimate" right="Recommended">
        <Text style={U.body}>Take photos of the car and of each damage, and one video with sound. The AI finds the parts, labour and rates. You check it before anything is saved on the car.</Text>
        <Button kind="primary" label="📷 Start photos and video" onPress={onAi} />
      </Section>
      <Section title="Make it myself">
        <Text style={U.body}>Enter the amount and upload your own estimate, as before.</Text>
        <Button label="Enter my own estimate" onPress={onOwn} />
      </Section>
    </>
  )
}

// ── 2, 3 and part of 8. Photos and video ─────────────────────────────────────
type Pending = { uri: string; state: 'sending' | 'failed'; seconds?: number }

export function CollectMedia({ cardId, reg, ai, canChange, onChanged }: {
  cardId: number; reg: string; ai: AiEstimate; canChange: boolean; onChanged: () => Promise<void>
}) {
  const [pending, setPending] = useState<Record<string, Pending>>({})
  const [links, setLinks] = useState<Record<string, string>>({})
  const [recording, setRecording] = useState(false)
  const bySlot = useMemo(() => photoBySlot(ai.photos), [ai.photos])
  const paths = [...[...bySlot.values()].map((p) => p.storage_path), ...(ai.video ? [ai.video.storage_path] : [])].join('\n')

  useEffect(() => {
    let live = true
    if (paths) void signedUrls(paths.split('\n')).then((r) => { if (live) setLinks(r) }).catch(() => undefined)
    return () => { live = false }
  }, [paths])

  async function send(key: string, uri: string, seconds?: number) {
    setPending((p) => ({ ...p, [key]: { uri, state: 'sending', seconds } }))
    try {
      await uploadEstimateMedia(cardId, key === 'video' ? { kind: 'video', uri, seconds: seconds ?? 0 } : { kind: 'photo', slot: key, uri })
      await onChanged()
      setPending(({ [key]: _done, ...rest }) => rest)
    } catch (e) {
      // The picture stays on the phone: "Send again" does not need a new photo.
      setPending((p) => ({ ...p, [key]: { uri, state: 'failed', seconds } }))
      Alert.alert(key === 'video' ? 'The video was not sent' : 'The photo was not sent', failed(e))
    }
  }

  async function takePhoto(slot: string) {
    const perm = await ImagePicker.requestCameraPermissionsAsync()
    if (!perm.granted) return Alert.alert('Camera', 'Allow camera access to take the photos.')
    const r = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.75, exif: false })
    const uri = r.canceled ? null : r.assets?.[0]?.uri
    if (uri) void send(slot, uri)
  }

  const video = pending.video
  const left = mediaLeft(ai)
  return (
    <>
      <Section title="Photos" right={`${bySlot.size} of ${PHOTO_SLOTS.length}`}>
        <Text style={U.hint}>Take the damage photos close and clear. The AI uses only the photos and video you add here.</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {PHOTO_SLOTS.map((s) => {
            const up = pending[s.id]
            const uri = up?.uri ?? links[bySlot.get(s.id)?.storage_path ?? '']
            const done = bySlot.has(s.id)
            return (
              <TouchableOpacity
                key={s.id}
                disabled={!canChange || up?.state === 'sending'}
                onPress={() => (up?.state === 'failed' ? void send(s.id, up.uri) : void takePhoto(s.id))}
                accessibilityRole="button"
                accessibilityLabel={`${s.label} photo, ${up?.state === 'failed' ? 'not sent, tap to send again' : done ? 'taken' : 'missing'}`}
                style={{ width: '31%', flexGrow: 1, maxWidth: '33%', borderRadius: 10, overflow: 'hidden', borderWidth: 1, borderColor: up?.state === 'failed' ? C.late : done ? C.ok : C.border, backgroundColor: '#fff' }}
              >
                <View style={{ height: 76, backgroundColor: C.mutedBg, alignItems: 'center', justifyContent: 'center' }}>
                  {uri ? <Image source={{ uri }} style={{ width: '100%', height: 76 }} resizeMode="cover" /> : <Text style={{ fontSize: 22 }}>{done ? '🖼' : '📷'}</Text>}
                  {up?.state === 'sending' ? <ActivityIndicator style={{ position: 'absolute' }} color={C.primary} /> : null}
                </View>
                <Text style={{ fontSize: 13, fontWeight: '600', padding: 6, color: up?.state === 'failed' ? C.late : done ? C.ok : C.ink }} numberOfLines={1}>
                  {up?.state === 'failed' ? 'Send again' : `${done ? '✓ ' : ''}${s.label}`}
                </Text>
              </TouchableOpacity>
            )
          })}
        </View>
      </Section>

      <Section title="Video with sound" right={ai.video ? `${Math.round(Number(ai.video.seconds ?? 0))} sec` : undefined}>
        <Text style={U.hint}>60 to 90 seconds. Show each damaged part and say its name and what is wrong. Hindi is fine.</Text>
        {video?.state === 'sending' ? (
          <View style={{ flexDirection: 'row', gap: 10, alignItems: 'center' }}><ActivityIndicator color={C.primary} /><Text style={U.body}>Sending the video… keep the app open.</Text></View>
        ) : video?.state === 'failed' ? (
          <Button kind="primary" label="The video was not sent. Send again" onPress={() => void send('video', video.uri, video.seconds)} />
        ) : ai.video ? (
          <Text style={[U.body, { color: C.ok, fontWeight: '600' }]}>✓ Video saved</Text>
        ) : null}
        {ai.video && links[ai.video.storage_path] ? <Button label="▶ Play the video" onPress={() => void Linking.openURL(links[ai.video!.storage_path])} /> : null}
        {canChange && video?.state !== 'sending' ? (
          <Button kind={ai.video || video ? 'plain' : 'primary'} label={ai.video || video ? 'Record a new video' : '🎥 Record the video'}
            onPress={() => void askForCameraAndMic().then((ok) => { if (ok) setRecording(true) })} />
        ) : null}
      </Section>

      {ai.status !== 'needs_staff' && !left.length ? (
        <Section title="Ready for the AI"><Text style={U.body}>{waitText(ai)}</Text></Section>
      ) : null}
      {recording ? (
        <DamageVideoRecorder reg={reg} onClose={() => setRecording(false)} onRecorded={(uri, s) => { setRecording(false); void send('video', uri, s) }} />
      ) : null}
    </>
  )
}

function Heard({ ai }: { ai: AiEstimate }) {
  const v = ai.video
  if (!v) return null
  return (
    <Section title="What you said">
      <Text style={v.transcript ? U.body : U.hint}>
        {v.transcript || (v.transcript_status === 'done' ? 'No words were heard in the video.' : v.transcript_status === 'failed' ? 'The sound could not be written down.' : 'Writing it down…')}
      </Text>
    </Section>
  )
}

// ── 4. The AI is working ─────────────────────────────────────────────────────
export function WorkingPanel({ ai }: { ai: AiEstimate }) {
  return (
    <>
      <Section title={ai.status === 'queued' ? 'Sent to the AI' : 'The AI is making the estimate'}>
        <View style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
          <ActivityIndicator color={C.primary} />
          <Text style={[U.body, { flex: 1 }]}>{waitText(ai)}</Text>
        </View>
        <Text style={U.hint}>You can close this screen. The person who approves gets an alert when the draft is ready.</Text>
      </Section>
      <Heard ai={ai} />
    </>
  )
}

// ── 8. The AI needs something ────────────────────────────────────────────────
export function StaffPanel({ ai, busy, onSend }: { ai: AiEstimate; busy: boolean; onSend: (note: string) => void }) {
  const [note, setNote] = useState('')
  return (
    <Section title="The AI needs your help">
      <Text style={[U.body, { color: C.warn, fontWeight: '600' }]}>{ai.staff_reason || 'Please check the photos and the video.'}</Text>
      <Text style={U.hint}>Take the photo or video again below if needed, or write a note. Then send it again.</Text>
      <TextInput value={note} onChangeText={setNote} placeholder="Note for the AI (optional)" placeholderTextColor={C.text3} multiline maxLength={500} accessibilityLabel="Note for the AI"
        style={{ minHeight: 64, borderWidth: 1, borderColor: C.border, borderRadius: 10, padding: 12, fontSize: 16, color: C.ink, textAlignVertical: 'top' }} />
      <Button kind="primary" label={busy ? 'Sending…' : 'Send to the AI again'} disabled={busy || !ai.can_edit} onPress={() => onSend(note)} />
    </Section>
  )
}

// ── 5. Lines: the draft, or the approved estimate (read only) ────────────────
function LineRow({ l, onPress }: { l: EstimateLine; onPress?: () => void }) {
  const code = l.part_no || l.labour_code
  const by = l.changed_by ? `Changed by ${l.changed_by}` : l.added_by && l.added_by !== 'ai' ? `Added by ${l.added_by}` : null
  return (
    <TouchableOpacity onPress={onPress} disabled={!onPress} accessibilityRole={onPress ? 'button' : 'text'}
      style={{ flexDirection: 'row', gap: 10, paddingVertical: 10, borderTopWidth: 1, borderTopColor: C.divider }}>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={[U.body, { color: C.ink, fontWeight: '600' }]}>{l.description}</Text>
        <Text style={U.hint}>{[l.action ? ACTION_LABEL[l.action] : KIND_LABEL[l.kind], code, Number(l.qty) !== 1 ? `Qty ${Number(l.qty)}` : null, l.evidence].filter(Boolean).join(' · ')}</Text>
        {l.section === 'possible' ? <Text style={[U.hint, { color: C.warn, fontWeight: '600' }]}>Confirm on dismantling</Text> : null}
        {by ? <Text style={[U.hint, { color: C.primary }]}>{by}</Text> : null}
      </View>
      <View style={{ alignItems: 'flex-end', gap: 2 }}>
        {l.rate == null
          ? <Text style={[U.body, { color: C.late, fontWeight: '700' }]}>No rate</Text>
          : <Text style={[U.body, { color: C.ink, fontWeight: '700' }]}>{formatRupees(l.total)}</Text>}
        {onPress ? <Text style={[U.hint, { color: C.primary, fontWeight: '600' }]}>Edit</Text> : null}
      </View>
    </TouchableOpacity>
  )
}

const Sum = ({ k, v, big }: { k: string; v: number | undefined; big?: boolean }) => (
  <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
    <Text style={big ? { fontSize: 18, fontWeight: '800', color: C.ink } : U.body}>{k}</Text>
    <Text style={big ? { fontSize: 18, fontWeight: '800', color: C.ink } : U.body}>{formatRupees(v ?? 0)}</Text>
  </View>
)

export function LinesPanel({ ai, editable, busy, onSave }: {
  ai: AiEstimate
  editable: boolean
  busy: boolean
  /** saves the whole list; resolves true when it was saved */
  onSave: (lines: EstimateLine[]) => Promise<boolean>
}) {
  const [editing, setEditing] = useState<{ line: EstimateLine | null } | null>(null)
  // seen damage first, then what may be damaged behind it; both are in the total (DBL-0331)
  const all = [...ai.lines.filter((l) => l.section !== 'possible'), ...ai.lines.filter((l) => l.section === 'possible')]
  const parts = all.filter((l) => l.kind === 'part')
  const labour = all.filter((l) => l.kind !== 'part')
  const possible = Number(ai.totals.possible_total ?? 0)
  const rows = (list: EstimateLine[]) => list.map((l) => <LineRow key={l.id} l={l} onPress={editable ? () => setEditing({ line: l }) : undefined} />)

  async function save(l: EstimateLine) {
    const old = editing?.line
    const next = old ? ai.lines.map((x) => (x.id === old.id ? l : x)) : [...ai.lines, l]
    if (await onSave(next)) setEditing(null)
  }
  function remove(old: EstimateLine) {
    Alert.alert('Remove this line?', old.description, [
      { text: 'Keep', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress: () => void onSave(ai.lines.filter((x) => x.id !== old.id)).then((ok) => { if (ok) setEditing(null) }) },
    ])
  }

  return (
    <>
      {ai.ai_note && editable ? <Section title="Note from the AI"><Text style={U.body}>{ai.ai_note}</Text></Section> : null}
      <Section title="Parts" right={`${parts.length}`}>{parts.length ? rows(parts) : <Text style={U.hint}>No parts.</Text>}</Section>
      <Section title="Labour, paint, consumables" right={`${labour.length}`}>{labour.length ? rows(labour) : <Text style={U.hint}>No labour lines.</Text>}</Section>
      {editable ? <Button label="+ Add a missing line" disabled={busy} onPress={() => setEditing({ line: null })} /> : null}
      <Section title="Total">
        <Sum k="Parts" v={ai.totals.parts} />
        <Sum k="Labour, paint, consumables" v={ai.totals.labour} />
        <Sum k="GST" v={ai.totals.gst} />
        <Sum k="Estimate" v={ai.totals.total} big />
        {possible > 0 ? <Text style={U.hint}>Includes {formatRupees(possible)} to confirm when the car is opened.</Text> : null}
        {ai.approved_at && ai.status !== 'draft' ? <Text style={U.hint}>Approved by {ai.approved_by_name || 'staff'}, {istDate(ai.approved_at)}, {istTime(ai.approved_at)} · version {ai.version}</Text> : null}
      </Section>
      {editing ? (
        <LineEditor line={editing.line} saving={busy} onSave={(l) => void save(l)} onDelete={editing.line ? () => remove(editing.line!) : undefined} onClose={() => setEditing(null)} />
      ) : null}
    </>
  )
}
