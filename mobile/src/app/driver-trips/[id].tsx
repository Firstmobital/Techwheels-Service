/**
 * Driver trip wizard (DRIVER-001 Phase 3).
 * One screen walks the driver through the leg step by step. Every step and photo
 * goes through the offline outbox, so weak signal never blocks the driver; the
 * server still checks the step order and the proof (photos, odometer, signature).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  Image,
  KeyboardAvoidingView,
  Platform,
  RefreshControl,
  ScrollView,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native'
import { Stack, router, useLocalSearchParams } from 'expo-router'
import * as ImagePicker from 'expo-image-picker'
import { PrimaryButton } from '../../components/ui'
import { VoiceNoteList, VoiceNoteRecorder } from '../../components/driver/VoiceNotes'
import { useAuth } from '../../context/AuthContext'
import { HandoverPicker, type HandoverChoice } from '../../components/driver/HandoverPicker'
import { WorkshopPicker } from '../../components/driver/WorkshopPicker'
import { SignaturePad } from '../../components/driver/SignaturePad'
import {
  getMyDriverTripDetail,
  retryDriverTripVoiceNote,
  type DriverTrip,
  type DriverTripEvent,
  type DriverTripPhoto,
  type DriverTripVoiceNote,
} from '../../lib/api/driverTrips'
import {
  enqueuePhoto,
  enqueueTransition,
  enqueueVoiceNote,
  flushOutbox,
  getQuickGps,
  outboxFileUri,
  subscribeOutbox,
  subscribeOutboxEvents,
} from '../../lib/driverTripOutbox'
import {
  describeOutboxItem,
  isNetworkError,
  optimisticStatus,
  outboxItemsForTrip,
  queuedPhotoTypes,
  type OutboxItem,
  type OutboxVoiceItem,
} from '../../lib/driverTripOutboxCore'
import {
  dropWaitingLabel,
  driverNextStep,
  isTripClosed,
  missingProof,
  REQUIRED_INSPECTION_PHOTOS,
  transitionActionLabel,
  tripProgress,
  tripStatusLabel,
  type DriverTripPhotoType,
  type DriverTripStatus,
} from '../../lib/driverTripStatus'
import {
  callCustomer,
  displayAddress,
  formatTripTime,
  openTripNavigation,
  whatsAppCustomer,
} from '../../lib/driverTripContact'
import { readTripDetail, writeTripDetail } from '../../lib/driverTripCache'

/** Send in the background: the driver never waits for the upload. */
const sendQueue = () => void flushOutbox().catch(() => undefined)

const OPTIONAL_PHOTOS: DriverTripPhotoType[] = ['odometer', 'fuel', 'damage', 'other']
const FUEL_LEVELS = [0, 25, 50, 75, 100]
const PHOTO_LABEL: Record<DriverTripPhotoType, string> = {
  front: 'Front',
  rear: 'Rear',
  left: 'Left side',
  right: 'Right side',
  odometer: 'Odometer',
  fuel: 'Fuel gauge',
  damage: 'Damage',
  signature: 'Signature',
  other: 'Other',
}

type Step =
  | { kind: 'waiting'; message: string }
  | { kind: 'accept' }
  | { kind: 'simple'; to: DriverTripStatus; hint: string }
  | { kind: 'inspection'; to: DriverTripStatus }
  | { kind: 'signature'; to: DriverTripStatus }
  | { kind: 'handover'; to: DriverTripStatus }
  | { kind: 'closed' }

/** Which card to show for the (optimistic) status of the leg. */
function stepFor(trip: DriverTrip, status: DriverTripStatus): Step {
  if (isTripClosed(status)) return { kind: 'closed' }
  if (status === 'pending') {
    return { kind: 'waiting', message: trip.trip_type === 'drop'
      ? dropWaitingLabel(trip.ready_for_drop_at, true)
      : 'Waiting for the coordinator to assign this trip.' }
  }
  if (status === 'assigned') return { kind: 'accept' }
  const next = driverNextStep(trip.trip_type, status)
  if (!next) return { kind: 'closed' }
  if (next === 'inspected') return { kind: 'inspection', to: next }
  if ((trip.trip_type === 'pickup' && next === 'in_transit') || (trip.trip_type === 'drop' && next === 'completed')) {
    return { kind: 'signature', to: next }
  }
  if (next === 'completed') return { kind: 'handover', to: next }
  const hints: Partial<Record<DriverTripStatus, string>> = {
    en_route: 'Tap when you leave for the customer. Your location is recorded with each step.',
    reached: trip.trip_type === 'pickup' ? 'Tap when you reach the customer.' : 'Tap when you reach the customer with the vehicle.',
    in_transit: 'Tap when you drive out of the workshop with the vehicle.',
  }
  return { kind: 'simple', to: next, hint: hints[next] ?? '' }
}

export default function DriverTripScreen() {
  const params = useLocalSearchParams<{ id: string }>()
  const tripId = Number(params.id)
  const { user } = useAuth()
  const userId = user?.id ?? null

  const [trip, setTrip] = useState<DriverTrip | null>(null)
  const [photos, setPhotos] = useState<DriverTripPhoto[]>([])
  const [events, setEvents] = useState<DriverTripEvent[]>([])
  const [voiceNotes, setVoiceNotes] = useState<DriverTripVoiceNote[]>([])
  const [recording, setRecording] = useState(false)
  const [outbox, setOutbox] = useState<OutboxItem[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  const [odometer, setOdometer] = useState('')
  const [fuel, setFuel] = useState<number | null>(null)
  const [remarks, setRemarks] = useState('')
  const [signedName, setSignedName] = useState('')
  const [workshopId, setWorkshopId] = useState<number | null>(null)
  const [endKm, setEndKm] = useState('')
  const [handover, setHandover] = useState<HandoverChoice>({ code: null, name: '' })

  // Bumped on every change from the queue, so a slow reload never puts older data back.
  const version = useRef(0)
  const reloadTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const load = useCallback(async () => {
    if (!Number.isFinite(tripId)) {
      setLoadError('Invalid trip')
      setLoading(false)
      return
    }
    for (let i = 0; i < 3; i += 1) {
      const started = version.current
      const res = await getMyDriverTripDetail(tripId)
      if (started !== version.current) continue
      if (res.data) {
        setTrip(res.data.trip)
        setPhotos(res.data.photos)
        setEvents(res.data.events)
        setVoiceNotes(res.data.voiceNotes)
        setLoadError(null)
      } else {
        setLoadError(res.error)
      }
      break
    }
    setLoading(false)
    setRefreshing(false)
  }, [tripId])

  // Show the copy on the phone at once, then the server's.
  useEffect(() => {
    let mounted = true
    void (async () => {
      const saved = userId && Number.isFinite(tripId) ? await readTripDetail(userId, tripId) : null
      if (!mounted) return
      if (saved) {
        setTrip((t) => t ?? saved.trip)
        setPhotos((p) => (p.length > 0 ? p : saved.photos))
        setEvents((e) => (e.length > 0 ? e : saved.events))
        setVoiceNotes((v) => (v.length > 0 ? v : saved.voiceNotes))
        setLoading(false)
      }
      await load()
    })()
    return () => {
      mounted = false
    }
  }, [load, tripId, userId])

  useEffect(() => {
    if (userId && trip) void writeTripDetail(userId, { trip, photos, events, voiceNotes })
  }, [userId, trip, photos, events, voiceNotes])

  useEffect(() => subscribeOutbox(setOutbox), [])

  // The queue is sent in the background; take over what the server saved.
  useEffect(() => {
    const unsubscribe = subscribeOutboxEvents((e) => {
      if (e.item.tripId !== tripId) return
      version.current += 1
      if (e.type === 'sent') {
        const { photo, voiceNote, trip: updated } = e
        if (updated) setTrip(updated)
        if (photo) setPhotos((list) => [...list.filter((p) => p.id !== photo.id), photo])
        if (voiceNote) setVoiceNotes((list) => [...list.filter((v) => v.id !== voiceNote.id), voiceNote])
      }
      clearTimeout(reloadTimer.current)
      reloadTimer.current = setTimeout(() => void load(), 1500)
    })
    return () => {
      unsubscribe()
      clearTimeout(reloadTimer.current)
    }
  }, [load, tripId])

  // Ready the GPS so photos and steps do not wait for it.
  useEffect(() => {
    void getQuickGps()
  }, [])

  // The text of a recording arrives a few seconds after it is sent.
  const waitingForText = voiceNotes.some((v) => v.transcript_status === 'queued' || v.transcript_status === 'processing')
  useEffect(() => {
    if (!waitingForText) return
    let tries = 0
    const timer = setInterval(() => {
      tries += 1
      if (tries >= 24) clearInterval(timer)
      void load()
    }, 5000)
    return () => clearInterval(timer)
  }, [waitingForText, load])

  /** Pull to refresh / tap to retry. Refusals are reported by DriverOutboxSync. */
  const sync = useCallback(async () => {
    await flushOutbox()
    await load()
  }, [load])

  const tripOutbox = useMemo(() => outboxItemsForTrip(outbox, tripId), [outbox, tripId])
  const status: DriverTripStatus | null = trip ? optimisticStatus(outbox, trip.id, trip.status) : null
  const step = trip && status ? stepFor(trip, status) : null

  const stagePhotos = useMemo(
    () => (trip ? photos.filter((p) => p.stage === trip.trip_type) : []),
    [photos, trip],
  )
  const capturedTypes = useMemo<DriverTripPhotoType[]>(
    () => [...stagePhotos.map((p) => p.photo_type), ...queuedPhotoTypes(outbox, tripId)],
    [stagePhotos, outbox, tripId],
  )
  const odometerValue = odometer.trim() === '' ? null : Number(odometer.replace(/[^\d.]/g, ''))

  async function capturePhoto(photoType: DriverTripPhotoType) {
    if (!trip || busy) return
    const perm = await ImagePicker.requestCameraPermissionsAsync()
    if (!perm.granted) {
      Alert.alert('Camera needed', 'Allow camera access to take trip photos.')
      return
    }
    const shot = await ImagePicker.launchCameraAsync({
      mediaTypes: ImagePicker.MediaTypeOptions.Images,
      quality: 0.6,
    })
    if (shot.canceled || !shot.assets?.[0]) return
    const asset = shot.assets[0]
    setBusy(`photo:${photoType}`)
    try {
      const gps = await getQuickGps(1000)
      await enqueuePhoto({
        tripId: trip.id,
        tripType: trip.trip_type,
        photoType,
        uri: asset.uri,
        mimeType: asset.mimeType || 'image/jpeg',
        gps,
      })
      sendQueue()
    } catch (e) {
      Alert.alert('Photo was not saved', e instanceof Error ? e.message : 'Please take it again.')
    } finally {
      setBusy(null)
    }
  }

  async function saveSignature(fileUri: string) {
    if (!trip) return
    setBusy('photo:signature')
    try {
      const gps = await getQuickGps(1000)
      await enqueuePhoto({
        tripId: trip.id,
        tripType: trip.trip_type,
        photoType: 'signature',
        uri: fileUri,
        mimeType: 'image/svg+xml',
        gps,
      })
      sendQueue()
    } finally {
      setBusy(null)
    }
  }

  async function saveVoiceNote(uri: string, durationSeconds: number) {
    if (!trip) return
    const mimeType = uri.endsWith('.mp4') ? 'video/mp4' : 'audio/mp4'
    await enqueueVoiceNote({ tripId: trip.id, tripType: trip.trip_type, uri, mimeType, durationSeconds })
    sendQueue()
  }

  async function retryVoiceNote(noteId: number) {
    const res = await retryDriverTripVoiceNote(noteId)
    if (res.error) Alert.alert('Could not try again', res.error)
    await load()
  }

  async function runStep(to: DriverTripStatus, metadata: Record<string, unknown> = {}) {
    if (!trip || busy) return
    setBusy(`step:${to}`)
    try {
      const gps = await getQuickGps(2500)
      await enqueueTransition({ tripId: trip.id, tripType: trip.trip_type, toStatus: to, gps, metadata })
      sendQueue()
      if (to === 'pending') router.back()
    } finally {
      setBusy(null)
    }
  }

  function confirmDecline() {
    Alert.alert('Decline this trip?', 'The coordinator will be asked to assign another driver.', [
      { text: 'Keep it', style: 'cancel' },
      { text: 'Decline', style: 'destructive', onPress: () => void runStep('pending', { remarks: 'Declined by driver' }) },
    ])
  }

  if (loading) {
    return (
      <View className="flex-1 items-center justify-center bg-slate-50">
        <Stack.Screen options={{ title: 'Trip' }} />
        <ActivityIndicator size="large" color="#2563eb" />
      </View>
    )
  }

  if (!trip || !status || !step) {
    return (
      <View className="flex-1 items-center justify-center bg-slate-50 px-6">
        <Stack.Screen options={{ title: 'Trip' }} />
        <Text className="text-slate-900 font-bold text-base text-center">Could not open this trip</Text>
        <Text className="text-slate-500 text-xs text-center mt-1">{loadError ?? 'It may have been reassigned to another driver.'}</Text>
        <TouchableOpacity onPress={() => void load()} className="mt-4 px-4 py-2 rounded-xl bg-blue-600">
          <Text className="text-white font-bold text-xs">Try again</Text>
        </TouchableOpacity>
      </View>
    )
  }

  const isPickup = trip.trip_type === 'pickup'
  const progress = tripProgress(trip.trip_type, status)
  const address = displayAddress(trip.address)
  const slot = formatTripTime(trip.scheduled_at)
  const vehicle = [trip.model, trip.variant, trip.fuel_type].filter(Boolean).join(' · ')
  const serviceRows = [
    { label: 'Service type', value: trip.service_type },
    { label: 'Customer complaint', value: trip.complaint_description },
    { label: 'Special request', value: trip.special_requests },
    { label: 'Service advisor', value: trip.sa_name },
    { label: 'Booked by (CRE)', value: trip.cre_name },
    { label: 'Workshop', value: trip.branch },
  ].filter((r) => !!r.value?.trim())

  const photoSlot = (type: DriverTripPhotoType, required: boolean) => {
    const server = stagePhotos.filter((p) => p.photo_type === type)
    const queuedItems = tripOutbox.filter((i) => i.kind === 'photo' && i.photoType === type)
    const queued = queuedItems.length
    const queuedPhoto = queuedItems[queued - 1]
    const queuedUri = queuedPhoto?.kind === 'photo' ? outboxFileUri(queuedPhoto.uri) : null
    const latest = server[server.length - 1]
    const has = server.length > 0 || queued > 0
    const working = busy === `photo:${type}`
    return (
      <TouchableOpacity
        key={type}
        onPress={() => void capturePhoto(type)}
        disabled={!!busy}
        className={`w-[48%] mb-2 rounded-xl border overflow-hidden ${has ? 'border-emerald-300 bg-emerald-50' : required ? 'border-amber-300 bg-amber-50' : 'border-slate-200 bg-white'}`}
      >
        <View className="h-20 items-center justify-center bg-slate-100">
          {working ? (
            <ActivityIndicator color="#2563eb" />
          ) : queuedUri ?? latest?.url ? (
            <Image source={{ uri: (queuedUri ?? latest?.url)! }} style={{ width: '100%', height: '100%' }} resizeMode="cover" />
          ) : (
            <Text className="text-2xl">{has ? '✅' : '📷'}</Text>
          )}
        </View>
        <View className="px-2 py-1.5 flex-row items-center justify-between">
          <Text className="text-slate-800 text-[11px] font-bold">
            {PHOTO_LABEL[type]}{required ? ' *' : ''}
          </Text>
          <Text className={`text-[10px] font-bold ${has ? 'text-emerald-700' : 'text-slate-400'}`}>
            {queued > 0 ? 'Saved ⏳' : server.length > 1 ? `${server.length} ✓` : has ? '✓' : 'Tap'}
          </Text>
        </View>
      </TouchableOpacity>
    )
  }

  const queuedVoice = tripOutbox.filter((i): i is OutboxVoiceItem => i.kind === 'voice')
  const hasVoice = voiceNotes.length > 0 || queuedVoice.length > 0
  const voiceNoteList = <VoiceNoteList notes={voiceNotes} queued={queuedVoice} onRetry={(id) => void retryVoiceNote(id)} />
  // Shown at once, before the queued step reaches the server.
  const queuedDone = tripOutbox.find((i) => i.kind === 'transition' && i.toStatus === 'completed')
  const handedTo = trip.handed_over_to_name
    ?? (queuedDone?.kind === 'transition' ? (queuedDone.metadata.handed_over_to_name as string | undefined) : undefined)
  const waitingError = tripOutbox.find((i) => i.lastError && !isNetworkError(i.lastError))?.lastError

  const renderStep = () => {
    switch (step.kind) {
      case 'waiting':
        return <Text className="text-slate-600 text-sm">{step.message}</Text>
      case 'closed':
        return (
          <View>
            <Text className="text-slate-900 font-bold text-base">
              {status === 'cancelled' ? 'Trip cancelled' : isPickup ? 'Vehicle handed over at workshop ✓' : 'Vehicle delivered ✓'}
            </Text>
            {handedTo ? <Text className="text-slate-700 text-sm mt-1">Given to {handedTo}</Text> : null}
            {trip.completed_at ? <Text className="text-slate-500 text-xs mt-1">at {formatTripTime(trip.completed_at)}</Text> : null}
            {trip.road_km ? <Text className="text-slate-700 text-sm mt-1">Road distance {trip.road_km} km</Text> : null}
            {trip.customer_signed_name ? <Text className="text-slate-500 text-xs mt-1">Signed by {trip.customer_signed_name}</Text> : null}
          </View>
        )
      case 'accept':
        return (
          <View className="gap-2">
            <Text className="text-slate-600 text-sm">You have been assigned this {isPickup ? 'pickup' : 'drop'}.</Text>
            <PrimaryButton title={transitionActionLabel(trip.trip_type, 'accepted')} loading={busy === 'step:accepted'} disabled={!!busy} onPress={() => void runStep('accepted')} />
            <TouchableOpacity onPress={confirmDecline} disabled={!!busy} className="py-3 items-center rounded-xl border border-rose-200 bg-rose-50">
              <Text className="text-rose-700 font-bold text-xs">Decline</Text>
            </TouchableOpacity>
          </View>
        )
      case 'simple':
        return (
          <View className="gap-2">
            {step.hint ? <Text className="text-slate-600 text-sm">{step.hint}</Text> : null}
            <PrimaryButton title={transitionActionLabel(trip.trip_type, step.to)} loading={busy === `step:${step.to}`} disabled={!!busy} onPress={() => void runStep(step.to)} />
          </View>
        )
      case 'handover':
        return (
          <View>
            <HandoverPicker branch={trip.branch} value={handover} onChange={setHandover} disabled={!!busy} />
            <Text className="text-slate-700 text-xs font-bold mt-3 mb-1">Odometer now (KM)</Text>
            <TextInput
              value={endKm}
              onChangeText={(v) => setEndKm(v.replace(/\D/g, '').slice(0, 7))}
              keyboardType="number-pad"
              placeholder="Optional"
              className="bg-white border border-slate-200 rounded-xl px-3 py-2.5 text-slate-900"
            />
            <View className="mt-3">
              <PrimaryButton
                title={transitionActionLabel(trip.trip_type, step.to)}
                loading={busy === `step:${step.to}`}
                disabled={!!busy || !handover.name.trim()}
                onPress={() => void runStep(step.to, {
                  handed_over_to_name: handover.name.trim(),
                  ...(handover.code ? { handed_over_to_code: handover.code } : {}),
                  ...(endKm ? { odometer: Number(endKm) } : {}),
                })}
              />
            </View>
          </View>
        )
      case 'inspection': {
        const missing = missingProof(trip.trip_type, step.to, { photoTypes: capturedTypes, odometer: odometerValue })
        return (
          <View>
            <Text className="text-slate-600 text-sm mb-2">
              {isPickup ? 'Check the vehicle in front of the customer.' : 'Check the vehicle before leaving the workshop.'} Photos marked * are required.
            </Text>
            <View className="flex-row flex-wrap justify-between">
              {REQUIRED_INSPECTION_PHOTOS.map((t) => photoSlot(t, true))}
              {OPTIONAL_PHOTOS.map((t) => photoSlot(t, false))}
            </View>
            <Text className="text-slate-700 text-xs font-bold mt-2 mb-1">Odometer (KM) *</Text>
            <TextInput
              value={odometer}
              onChangeText={setOdometer}
              keyboardType="number-pad"
              placeholder="e.g. 45210"
              className="bg-white border border-slate-200 rounded-xl px-3 py-2.5 text-slate-900"
            />
            <Text className="text-slate-700 text-xs font-bold mt-3 mb-1">Fuel level</Text>
            <View className="flex-row gap-1.5">
              {FUEL_LEVELS.map((f) => (
                <TouchableOpacity
                  key={f}
                  onPress={() => setFuel(fuel === f ? null : f)}
                  className={`flex-1 py-2 rounded-lg border items-center ${fuel === f ? 'bg-blue-600 border-blue-600' : 'bg-white border-slate-200'}`}
                >
                  <Text className={`text-[11px] font-bold ${fuel === f ? 'text-white' : 'text-slate-700'}`}>
                    {f === 0 ? 'E' : f === 100 ? 'F' : `${f}%`}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
            <Text className="text-slate-700 text-xs font-bold mt-3 mb-1">Remarks (scratches, items in car…)</Text>
            <TextInput
              value={remarks}
              onChangeText={setRemarks}
              multiline
              placeholder="Optional"
              className="bg-white border border-slate-200 rounded-xl px-3 py-2.5 text-slate-900 min-h-[60px]"
            />
            <View className="mt-2">
              <VoiceNoteRecorder disabled={!!busy} onRecordingChange={setRecording} onRecorded={saveVoiceNote} />
              {voiceNoteList}
            </View>
            {missing.length > 0 ? (
              <Text className="text-amber-700 text-xs mt-3">Still needed: {missing.join(', ')}</Text>
            ) : null}
            <View className="mt-3">
              <PrimaryButton
                title={transitionActionLabel(trip.trip_type, step.to)}
                loading={busy === `step:${step.to}`}
                disabled={!!busy || recording || missing.length > 0}
                onPress={() =>
                  void runStep(step.to, {
                    odometer: odometerValue,
                    ...(fuel !== null ? { fuel_level: fuel } : {}),
                    ...(remarks.trim() ? { remarks: remarks.trim() } : {}),
                  })
                }
              />
            </View>
          </View>
        )
      }
      case 'signature': {
        const missing = missingProof(trip.trip_type, step.to, { photoTypes: capturedTypes, signedName })
        const hasSignature = capturedTypes.includes('signature')
        return (
          <View>
            <Text className="text-slate-600 text-sm mb-2">
              {isPickup
                ? 'Ask the customer to sign that the vehicle was handed to you in the condition recorded.'
                : 'Ask the customer to sign that the vehicle was delivered.'}
            </Text>
            {isPickup ? <WorkshopPicker branch={trip.branch} value={workshopId} onChange={setWorkshopId} disabled={!!busy} /> : null}
            <Text className="text-slate-700 text-xs font-bold mb-1">Name of person signing *</Text>
            <TextInput
              value={signedName}
              onChangeText={setSignedName}
              placeholder={trip.customer_name ?? 'Full name'}
              className="bg-white border border-slate-200 rounded-xl px-3 py-2.5 text-slate-900 mb-3"
            />
            {hasSignature ? (
              <View className="flex-row items-center justify-between bg-emerald-50 border border-emerald-200 rounded-xl px-3 py-3 mb-2">
                <Text className="text-emerald-800 font-bold text-xs">Signature captured ✓</Text>
                <Text className="text-emerald-700 text-[11px]">Sign again below to replace</Text>
              </View>
            ) : null}
            <SignaturePad
              disabled={!!busy}
              caption={`${trip.reg_number} · ${signedName.trim() || 'customer'} · ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}`}
              onSave={saveSignature}
            />
            {missing.length > 0 ? (
              <Text className="text-amber-700 text-xs mt-3">Still needed: {missing.join(', ')}</Text>
            ) : null}
            <View className="mt-3">
              <PrimaryButton
                title={transitionActionLabel(trip.trip_type, step.to)}
                loading={busy === `step:${step.to}`}
                disabled={!!busy || missing.length > 0}
                onPress={() => void runStep(step.to, {
                  customer_signed_name: signedName.trim(),
                  ...(isPickup && workshopId !== null ? { workshop_id: workshopId } : {}),
                })}
              />
            </View>
          </View>
        )
      }
    }
  }

  return (
    <KeyboardAvoidingView className="flex-1" behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <Stack.Screen options={{ title: `${isPickup ? 'Pickup' : 'Drop'} · ${trip.reg_number}` }} />
      <ScrollView
        className="flex-1 bg-slate-50"
        contentContainerStyle={{ padding: 16, paddingBottom: 48 }}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void sync() }} />}
      >
        {/* Trip header */}
        <View className="bg-white rounded-2xl border border-slate-200 p-4">
          <View className="flex-row items-center justify-between">
            <View className={`px-2 py-0.5 rounded border ${isPickup ? 'bg-emerald-50 border-emerald-200' : 'bg-purple-50 border-purple-200'}`}>
              <Text className={`text-[11px] font-bold ${isPickup ? 'text-emerald-800' : 'text-purple-800'}`}>
                {isPickup ? '🚐 Pickup to workshop' : '🏠 Drop to customer'}
              </Text>
            </View>
            <Text className="text-blue-700 text-xs font-black uppercase">{tripStatusLabel(trip.trip_type, status)}</Text>
          </View>
          <View className="h-1.5 bg-slate-100 rounded-full mt-3 overflow-hidden">
            <View className="h-1.5 bg-blue-600 rounded-full" style={{ width: `${Math.round(progress * 100)}%` }} />
          </View>
          <View className="flex-row justify-between mt-3">
            <View className="flex-1 pr-2">
              <Text className="text-slate-900 text-base font-bold">{trip.customer_name || 'Customer'}</Text>
              {trip.customer_phone ? <Text className="text-slate-500 text-xs mt-0.5">📞 {trip.customer_phone}</Text> : null}
              {trip.alt_phone?.trim() ? (
                <TouchableOpacity onPress={() => callCustomer(trip.alt_phone)} hitSlop={8}>
                  <Text className="text-blue-700 text-xs font-semibold mt-1">📞 Alternate: {trip.alt_phone} (tap to call)</Text>
                </TouchableOpacity>
              ) : null}
            </View>
            <View className="items-end">
              <Text className="text-slate-900 text-sm font-black">{trip.reg_number}</Text>
              <Text className="text-slate-500 text-xs">{vehicle || 'Vehicle'}</Text>
            </View>
          </View>
          {slot ? <Text className="text-slate-700 text-xs font-semibold mt-2">⏰ {slot}</Text> : null}
          {address ? <Text className="text-slate-700 text-xs mt-2" numberOfLines={3}>📍 {address}</Text> : null}
          {trip.remarks ? <Text className="text-slate-500 text-xs mt-2">📝 {trip.remarks}</Text> : null}
          <View className="flex-row gap-2 mt-3">
            <TouchableOpacity onPress={() => openTripNavigation(trip)} className="flex-1 py-2.5 rounded-xl bg-blue-600 items-center">
              <Text className="text-white text-xs font-bold">📍 Navigate</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={() => callCustomer(trip.customer_phone)} className="flex-1 py-2.5 rounded-xl bg-emerald-50 border border-emerald-200 items-center">
              <Text className="text-emerald-800 text-xs font-bold">📞 Call</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={() => whatsAppCustomer(trip, trip.driver_name)} className="flex-1 py-2.5 rounded-xl bg-green-50 border border-green-200 items-center">
              <Text className="text-green-800 text-xs font-bold">💬 WhatsApp</Text>
            </TouchableOpacity>
          </View>
        </View>

        {serviceRows.length > 0 ? (
          <View className="bg-white rounded-2xl border border-slate-200 p-4 mt-3">
            <Text className="text-slate-900 font-bold text-sm">🔧 Service details</Text>
            {serviceRows.map((r) => (
              <View key={r.label} className="mt-2">
                <Text className="text-slate-500 text-[11px]">{r.label}</Text>
                <Text className="text-slate-900 text-sm">{r.value}</Text>
              </View>
            ))}
          </View>
        ) : null}

        {tripOutbox.length > 0 ? (
          <TouchableOpacity onPress={() => void sync()} className="mt-3 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2.5">
            <Text className="text-amber-900 text-xs font-bold">
              ⏳ {tripOutbox.length} saved on this phone, sending by itself — you can continue
            </Text>
            <Text className="text-amber-800 text-[11px] mt-0.5">{tripOutbox.map(describeOutboxItem).join(', ')}</Text>
            {waitingError ? <Text className="text-rose-700 text-[11px] mt-0.5">Last try: {waitingError}</Text> : null}
          </TouchableOpacity>
        ) : null}

        {/* Current step */}
        <View className="bg-white rounded-2xl border border-slate-200 p-4 mt-3">{renderStep()}</View>

        {hasVoice && step.kind !== 'inspection' ? (
          <View className="bg-white rounded-2xl border border-slate-200 p-4 mt-3">
            <Text className="text-slate-900 font-bold text-sm">🎤 Spoken remarks</Text>
            {voiceNoteList}
          </View>
        ) : null}

        {/* Timeline */}
        {events.length > 0 ? (
          <View className="bg-white rounded-2xl border border-slate-200 p-4 mt-3">
            <Text className="text-slate-900 font-bold text-sm mb-2">Timeline</Text>
            {events.map((e) => (
              <View key={e.id} className="flex-row justify-between py-1.5 border-b border-slate-100">
                <Text className="text-slate-700 text-xs flex-1 pr-2">
                  {e.metadata?.voice_note_id
                    ? 'Spoken remark'
                    : e.event_type === 'photo_added'
                    ? `Photo${e.metadata?.photo_type ? ` (${String(e.metadata.photo_type)})` : ''}`
                    : e.event_type === 'ready_for_drop'
                      ? 'Vehicle ready for drop'
                      : e.metadata?.inward
                        ? 'Reception entry done'
                      : e.to_status
                        ? tripStatusLabel(trip.trip_type, e.to_status as DriverTripStatus)
                        : e.event_type.replace(/_/g, ' ')}
                  {e.actor_name ? ` · ${e.actor_name}` : ''}
                </Text>
                <Text className="text-slate-500 text-[11px]">{formatTripTime(e.created_at)}</Text>
              </View>
            ))}
          </View>
        ) : null}
      </ScrollView>
    </KeyboardAvoidingView>
  )
}
