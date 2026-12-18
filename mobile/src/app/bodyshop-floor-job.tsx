/**
 * Floor job screen: one car, one job for the signed-in worker (denter, painter, rubbing, technician
 * and helpers). Start ▶, add work photos, note for QC, Done ✓ (needs a work photo), Problem….
 * Opened by the "My jobs today" screen with ?jc=<job card>&role=<floor role> (&extra=1 for an extra worker, who
 * adds photos only; the main worker starts the job and marks it Done). The database checks every action.
 */
import { useCallback, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  Image,
  KeyboardAvoidingView,
  Modal,
  Platform,
  RefreshControl,
  ScrollView,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useFocusEffect, useLocalSearchParams } from 'expo-router'
import { addJobPhotos, finishJob, loadFloorJob, saveJobNote, type FloorJobDetail } from '../lib/api/bodyshopFloorJob'
import { isStepsNotInstalled, reportFloorProblem, startFloorJob } from '../lib/api/bodyshopSteps'
import {
  FLOOR_PROBLEMS,
  floorJobChip,
  floorJobLine,
  floorJobTitle,
  istDate,
  istTime,
  waitingForJob,
} from '../lib/bodyshopSteps/appSteps'
import { cleanNote, doneLabel, isFloorRole, jobAction } from '../lib/bodyshopSteps/floorJobApp'
import { formatRegNumber, holdText } from '../lib/bodyshopSteps/trackerApp'
import { captureMultipleWorkPhotosFromCamera, pickMultipleWorkPhotosFromGallery, type PickedWorkPhoto } from '../lib/workPhotoCapture'
import { Button, C, Pill, Section, TopBar, U } from '../components/bodyshopTracker/ui'

export default function FloorJobScreen() {
  const params = useLocalSearchParams<{ jc?: string; role?: string; extra?: string }>()
  const extraParam = String(params.extra ?? '') === '1'
  const jc = String(params.jc ?? '').trim()
  const roleParam = String(params.role ?? '').trim().toUpperCase()
  const role = isFloorRole(roleParam) ? roleParam : null

  const [detail, setDetail] = useState<FloorJobDetail | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [busy, setBusy] = useState<'start' | 'photos' | 'note' | 'done' | 'problem' | null>(null)
  const [note, setNote] = useState('')
  const [noteDirty, setNoteDirtyState] = useState(false)
  const noteDirtyRef = useRef(false)
  const setNoteDirty = (v: boolean) => { noteDirtyRef.current = v; setNoteDirtyState(v) }
  const [problemOpen, setProblemOpen] = useState(false)

  const load = useCallback(async () => {
    if (!jc || !role) {
      setError('This job link is not valid.')
      return
    }
    try {
      const d = await loadFloorJob(jc, role, extraParam)
      setDetail(d)
      // Keep what the worker is typing; otherwise show the note saved today.
      if (!noteDirtyRef.current) setNote(d.todayNote)
      setError(null)
    } catch (e) {
      setError(
        isStepsNotInstalled(e)
          ? 'The new floor screen is not installed on the server yet. Use Bodyshop Floor Work for now.'
          : e instanceof Error ? e.message : 'Could not load this job',
      )
    } finally {
      setRefreshing(false)
    }
  }, [jc, role, extraParam])

  useFocusEffect(useCallback(() => { void load() }, [load]))

  if (!detail) {
    return (
      <SafeAreaView style={U.screen} edges={['top']}>
        <TopBar title="My job" />
        <View style={U.center}>
          {error ? (
            <>
              <Text style={[U.body, { textAlign: 'center' }]}>{error}</Text>
              <Button label="Try again" onPress={() => void load()} />
            </>
          ) : (
            <ActivityIndicator size="large" color={C.primary} />
          )}
        </View>
      </SafeAreaView>
    )
  }

  const { job, photos, myPhotoCount } = detail
  const chip = floorJobChip(job)
  const action = jobAction(job, myPhotoCount)
  const canAddPhotos = job.is_extra ? job.state === 'in_progress' : job.state === 'in_progress' || job.state === 'ready'
  const reg = formatRegNumber(job.reg_number)

  async function start() {
    setBusy('start')
    try {
      const r = await startFloorJob(job)
      if (!r.ok) Alert.alert('Cannot start yet', r.error ?? 'Please try again.')
      await load()
    } catch (e) {
      Alert.alert('Could not start', e instanceof Error ? e.message : 'Please try again.')
    } finally {
      setBusy(null)
    }
  }

  async function upload(picked: PickedWorkPhoto[]) {
    if (!picked.length) return
    setBusy('photos')
    try {
      await addJobPhotos(job, picked, note, photos.length)
      setNoteDirty(false)
      await load()
    } catch (e) {
      Alert.alert('Photos not saved', e instanceof Error ? e.message : 'Please try again.')
    } finally {
      setBusy(null)
    }
  }

  async function takePhotos() {
    const picked: PickedWorkPhoto[] = []
    await captureMultipleWorkPhotosFromCamera((p) => { picked.push(p) })
    await upload(picked)
  }

  async function pickPhotos() {
    await pickMultipleWorkPhotosFromGallery((list) => { void upload(list) })
  }

  async function saveNote() {
    setBusy('note')
    try {
      await saveJobNote(job, note)
      setNoteDirty(false)
    } catch (e) {
      Alert.alert('Note not saved', e instanceof Error ? e.message : 'Please try again.')
    } finally {
      setBusy(null)
    }
  }

  async function done() {
    setBusy('done')
    try {
      if (noteDirty && cleanNote(note)) await saveJobNote(job, note)
      const r = await finishJob(job)
      if (!r.ok) {
        Alert.alert('Not finished', r.error ?? 'Please try again.')
        return
      }
      setNoteDirty(false)
      Alert.alert('Job done', `${floorJobTitle(job)} on ${reg} is finished. The next person has been told.`)
      await load().catch(() => undefined)
    } catch (e) {
      Alert.alert('Not finished', e instanceof Error ? e.message : 'Please try again.')
    } finally {
      setBusy(null)
    }
  }

  function confirmDone() {
    Alert.alert(`Finish ${floorJobTitle(job).toLowerCase()}?`, `${reg}. You cannot undo this from the app.`, [
      { text: 'Not yet', style: 'cancel' },
      { text: 'Yes, done', onPress: () => void done() },
    ])
  }

  async function sendProblem(reason: string, problemNote: string) {
    setProblemOpen(false)
    setBusy('problem')
    try {
      const r = await reportFloorProblem(job, reason, problemNote)
      if (!r.ok) {
        Alert.alert('Not sent', r.error ?? 'Please try again.')
        return
      }
      Alert.alert('Sent', 'The car is on hold and the whole team has been told.')
      await load()
    } catch (e) {
      Alert.alert('Not sent', e instanceof Error ? e.message : 'Please try again.')
    } finally {
      setBusy(null)
    }
  }

  return (
    <SafeAreaView style={U.screen} edges={['top']}>
      <TopBar title={`${floorJobTitle(job)} · ${reg}`} />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView
          contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 24 }}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load() }} />}
          keyboardShouldPersistTaps="handled"
        >
          <View style={[U.card, { gap: 6 }]}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <Text style={{ fontSize: 24, fontWeight: '800', color: C.ink, letterSpacing: 0.5 }}>{reg}</Text>
              <Pill label={chip.label} tone={chip.tone} />
            </View>
            <Text style={{ fontSize: 17, fontWeight: '700', color: C.text2 }}>{floorJobTitle(job)}{job.is_extra ? ' · extra worker' : ''}</Text>
            <Text style={U.body}>{floorJobLine(job)}</Text>
            <Text style={U.hint}>
              {[job.customer_name, job.bodyshop_floor, job.promised_delivery_at ? `Promised ${istDate(job.promised_delivery_at)}` : null]
                .filter(Boolean).join(' · ')}
            </Text>
            {job.hold_reason_code ? (
              <Text style={{ fontSize: 15, fontWeight: '600', color: C.warn }}>On hold: {holdText(job.hold_reason_code, job.hold_note)}</Text>
            ) : null}
            {job.state === 'waiting' && !job.is_extra ? (
              <Text style={U.body}>
                Starts after {waitingForJob(job.waiting_for)}{job.waiting_for_name ? ` (${job.waiting_for_name})` : ''} is done.
              </Text>
            ) : null}
          </View>

          <Section title="Work photos" right={myPhotoCount ? `${myPhotoCount} by you since start` : undefined}>
            <Text style={U.hint}>
              {job.is_extra
                ? 'Take a photo of each panel you worked on. The main worker marks the job Done.'
                : job.state === 'ready' ? 'Take a "before" photo, then tap Start.' : 'Take a photo of each panel you worked on. At least one is needed to finish.'}
            </Text>
            {photos.length ? (
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {photos.map((p) => (
                  <View key={p.id} style={{ width: '31%' }}>
                    {p.url ? (
                      <Image source={{ uri: p.url }} style={{ width: '100%', aspectRatio: 1, borderRadius: 8, backgroundColor: C.divider }} accessibilityLabel="Work photo" />
                    ) : (
                      <View style={{ width: '100%', aspectRatio: 1, borderRadius: 8, backgroundColor: C.divider }} />
                    )}
                    <Text style={[U.hint, { fontSize: 12 }]} numberOfLines={1}>
                      {p.mine ? 'You' : p.byName ?? 'Team'} · {istDate(p.takenAt)} {istTime(p.takenAt)}
                    </Text>
                  </View>
                ))}
              </View>
            ) : (
              <Text style={U.hint}>No photos yet.</Text>
            )}
            {canAddPhotos ? (
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <View style={{ flex: 1 }}>
                  <Button label={busy === 'photos' ? 'Saving…' : '📷 Take photo'} disabled={busy !== null} onPress={() => void takePhotos()} />
                </View>
                <View style={{ flex: 1 }}>
                  <Button label="From gallery" disabled={busy !== null} onPress={() => void pickPhotos()} />
                </View>
              </View>
            ) : null}
          </Section>

          {job.state !== 'done' ? (
            <Section title="Note for QC (optional)">
              <TextInput
                value={note}
                onChangeText={(t) => { setNote(t); setNoteDirty(true) }}
                placeholder="e.g. Left fender filler, check after primer"
                placeholderTextColor={C.text3}
                multiline
                maxLength={500}
                style={{ minHeight: 72, borderWidth: 1, borderColor: C.border, borderRadius: 10, padding: 12, fontSize: 16, color: C.ink, textAlignVertical: 'top' }}
                accessibilityLabel="Note for QC"
              />
              {noteDirty ? <Button label={busy === 'note' ? 'Saving…' : 'Save note'} disabled={busy !== null} onPress={() => void saveNote()} /> : null}
            </Section>
          ) : null}
        </ScrollView>

        {action.kind !== 'done' ? (
          <View style={{ backgroundColor: '#fff', borderTopWidth: 1, borderTopColor: C.border, padding: 12, gap: 8 }}>
            {action.kind === 'finish' ? (
              <Text style={[U.hint, action.ready ? { color: C.ok, fontWeight: '600' } : null]}>{action.text}</Text>
            ) : action.kind === 'waiting' || action.kind === 'hold' || action.kind === 'extra' ? (
              <Text style={U.hint}>{action.text}</Text>
            ) : null}
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <View style={{ flex: 1 }}>
                <Button label="Problem…" disabled={busy !== null || !!job.hold_reason_code} onPress={() => setProblemOpen(true)} />
              </View>
              <View style={{ flex: 2 }}>
                {action.kind === 'start' ? (
                  <Button kind="primary" label={busy === 'start' ? 'Starting…' : 'Start ▶'} disabled={busy !== null} onPress={() => void start()} />
                ) : action.kind === 'finish' ? (
                  <Button kind="primary" label={busy === 'done' ? 'Finishing…' : `${doneLabel(job.floor_role)} ✓`} disabled={busy !== null || !action.ready} onPress={confirmDone} />
                ) : job.is_extra ? (
                  <Button kind="primary" label="Main worker marks Done" disabled onPress={() => undefined} />
                ) : (
                  <Button kind="primary" label={action.kind === 'waiting' ? `Start (after ${waitingForJob(job.waiting_for)})` : 'Start ▶'} disabled onPress={() => undefined} />
                )}
              </View>
            </View>
          </View>
        ) : (
          <View style={{ backgroundColor: C.okBg, padding: 14 }}>
            <Text style={{ color: C.ok, fontWeight: '700', textAlign: 'center' }}>
              Finished{job.done_at ? ` at ${istTime(job.done_at)}` : ''}. Nothing more to do on this car.
            </Text>
          </View>
        )}
      </KeyboardAvoidingView>

      <ProblemSheet open={problemOpen} onClose={() => setProblemOpen(false)} onSend={(r, n) => void sendProblem(r, n)} />
    </SafeAreaView>
  )
}

function ProblemSheet({ open, onClose, onSend }: { open: boolean; onClose: () => void; onSend: (reason: string, note: string) => void }) {
  const [reason, setReason] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const noteNeeded = reason === 'other' && note.trim().length < 3
  return (
    <Modal visible={open} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(17,24,39,0.4)' }}>
        <SafeAreaView edges={['bottom']} style={{ backgroundColor: '#fff', borderTopLeftRadius: 16, borderTopRightRadius: 16 }}>
          <ScrollView contentContainerStyle={{ padding: 16, gap: 10 }} keyboardShouldPersistTaps="handled">
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Text style={U.cardTitle}>What is the problem?</Text>
              <TouchableOpacity onPress={onClose} style={{ minWidth: 44, minHeight: 44, alignItems: 'flex-end', justifyContent: 'center' }} accessibilityRole="button">
                <Text style={{ color: C.primary, fontWeight: '600', fontSize: 15 }}>Cancel</Text>
              </TouchableOpacity>
            </View>
            {FLOOR_PROBLEMS.map((p) => (
              <TouchableOpacity
                key={p.value}
                onPress={() => setReason(p.value)}
                style={{ minHeight: 48, borderRadius: 10, borderWidth: reason === p.value ? 2 : 1, borderColor: reason === p.value ? C.primary : C.border, paddingHorizontal: 14, justifyContent: 'center' }}
                accessibilityRole="radio"
                accessibilityState={{ selected: reason === p.value }}
              >
                <Text style={[U.body, { color: C.ink, fontWeight: reason === p.value ? '700' : '500' }]}>{p.label}</Text>
              </TouchableOpacity>
            ))}
            <TextInput
              value={note}
              onChangeText={setNote}
              placeholder={reason === 'other' ? 'Write what the problem is' : 'Note (optional), e.g. which part'}
              placeholderTextColor={C.text3}
              style={{ minHeight: 48, borderWidth: 1, borderColor: C.border, borderRadius: 10, paddingHorizontal: 14, fontSize: 16, color: C.ink }}
              accessibilityLabel="Problem note"
            />
            <Text style={U.hint}>The car goes on hold with this reason and the whole team gets an alert.</Text>
            <Button
              kind="danger"
              label="Put on hold"
              disabled={!reason || noteNeeded}
              onPress={() => { if (reason) { onSend(reason, note); setReason(null); setNote('') } }}
            />
          </ScrollView>
        </SafeAreaView>
      </KeyboardAvoidingView>
    </Modal>
  )
}
