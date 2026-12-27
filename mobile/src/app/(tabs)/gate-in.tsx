/**
 * Gate In (DBL-0314). Photo → the AI reads the car number → the guard checks number and EV/PV → saved.
 * Until the Service Buddy part is automatic, saved cars wait in the list and the guard does the gate-in
 * in the right Service Buddy app, then taps "Gate-in done". Nothing is saved without the guard's OK.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Alert, Image, Linking, RefreshControl, ScrollView, Text, TextInput, TouchableOpacity, View } from 'react-native'
import { useFocusEffect } from 'expo-router'
import * as ImagePicker from 'expo-image-picker'
import { StaffScreenShell } from '../../components/staff/StaffScreenShell'
import { StaffRefreshButton } from '../../components/staff/StaffRefreshButton'
import { PrimaryButton } from '../../components/ui/PrimaryButton'
import {
  listGateIns, lookupGateInCar, readPlate, saveGateIn, setGateInStatus,
  type GateInEntry, type GateInLookup, type VehicleType,
} from '../../lib/api/gateIn'
import { normalizeRegNumber } from '../../lib/api/types'

const SERVICE_BUDDY: Record<VehicleType, { name: string; id: string }> = {
  PV: { name: 'Service Buddy Plus', id: 'spin.tmsa.tatalayout' },
  EV: { name: 'EV Service Buddy Plus', id: 'com.tatamotors.ev.servicebuddyplus' },
}
const TYPES: VehicleType[] = ['PV', 'EV']

function timeOf(iso: string): string {
  return new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
}

export default function GateInScreen() {
  const [photo, setPhoto] = useState<string | null>(null)
  const [reading, setReading] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [reg, setReg] = useState('')
  const [aiReg, setAiReg] = useState<string | null>(null)
  const [car, setCar] = useState<GateInLookup | null>(null)
  const [looking, setLooking] = useState(false)
  const [type, setType] = useState<VehicleType | null>(null)
  const [saving, setSaving] = useState(false)
  const [entries, setEntries] = useState<GateInEntry[]>([])
  const [listError, setListError] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [busyId, setBusyId] = useState<number | null>(null)
  const photoRun = useRef(0)

  const load = useCallback(async () => {
    const r = await listGateIns()
    setListError(r.error)
    if (r.data) setEntries(r.data)
  }, [])
  useFocusEffect(useCallback(() => { void load() }, [load]))

  // EV or PV always belongs to the number on screen: a changed number clears it, and a late answer is dropped.
  useEffect(() => {
    setCar(null)
    setType(null)
    setLooking(false)
    if (reg.length < 6) return
    let current = true
    setLooking(true)
    const timer = setTimeout(async () => {
      const r = await lookupGateInCar(reg)
      if (!current) return
      setLooking(false)
      if (r.data) {
        setCar(r.data)
        // A choice the guard made while waiting stays.
        setType((chosen) => chosen ?? r.data!.vehicle_type)
      }
    }, 500)
    return () => { current = false; clearTimeout(timer) }
  }, [reg])

  const reset = () => {
    photoRun.current++
    setPhoto(null); setReading(false); setNote(null); setReg(''); setAiReg(null)
  }

  const takePhoto = async () => {
    try {
      const permission = await ImagePicker.requestCameraPermissionsAsync()
      if (!permission.granted) {
        Alert.alert('Camera', 'Allow camera access to take the car photo.')
        return
      }
      const shot = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.5, base64: true, exif: false })
      const asset = shot.canceled ? null : shot.assets?.[0]
      if (!asset) return
      reset()
      const run = photoRun.current
      setPhoto(asset.uri)
      if (!asset.base64) { setNote('The photo could not be read. Type the number.'); return }
      setReading(true)
      const r = await readPlate(asset.base64, asset.mimeType ?? 'image/jpeg')
      if (run !== photoRun.current) return
      setReading(false)
      if (r.error) { setNote(r.error); return }
      const read = r.data?.reg_number ?? null
      setAiReg(read)
      if (read) setReg(read)
      setNote(!read ? 'No number could be read. Take a closer photo or type the number.'
        : r.data?.clear ? null : 'The number is not fully clear. Check every letter and digit.')
    } catch (e) {
      setReading(false)
      Alert.alert('Camera', e instanceof Error ? e.message : 'Could not open the camera.')
    }
  }

  const save = async () => {
    if (!type) return
    setSaving(true)
    const r = await saveGateIn(reg, type, aiReg)
    setSaving(false)
    if (r.error) { Alert.alert('Not saved', r.error); return }
    if (r.data?.already_waiting) Alert.alert('Already in the list', `${reg} is already waiting for gate-in.`)
    reset()
    void load()
  }

  const mark = async (entry: GateInEntry, status: 'done' | 'cancelled') => {
    setBusyId(entry.id)
    const r = await setGateInStatus(entry.id, status)
    setBusyId(null)
    if (r.error) Alert.alert('Not saved', r.error)
    void load()
  }
  const askRemove = (entry: GateInEntry) =>
    Alert.alert('Remove this car?', `${entry.reg_number} was added by mistake.`, [
      { text: 'Keep', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress: () => void mark(entry, 'cancelled') },
    ])
  const openServiceBuddy = (t: VehicleType) =>
    Linking.openURL(`https://play.google.com/store/apps/details?id=${SERVICE_BUDDY[t].id}`)
      .catch(() => Alert.alert(SERVICE_BUDDY[t].name, 'Open the app from the home screen.'))

  const waiting = entries.filter((e) => e.service_buddy_status === 'pending')
  const done = entries.filter((e) => e.service_buddy_status === 'done')
  const showForm = photo !== null || reg !== ''

  return (
    <StaffScreenShell title="Gate In" subtitle="Photo → check the number → save" rightAction={<StaffRefreshButton onPress={() => void load()} />}>
      <ScrollView
        className="flex-1"
        contentContainerStyle={{ padding: 16, paddingBottom: 32, width: '100%', maxWidth: 720, alignSelf: 'center' }}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false) }} />}
      >
        <PrimaryButton title={photo ? 'Take the photo again' : 'Take a photo of the car'} iconName="camera" onPress={() => void takePhoto()} disabled={reading || saving} />

        <View className="bg-white border border-slate-200 rounded-2xl p-4 mt-4">
          {photo ? <Image source={{ uri: photo }} style={{ width: '100%', height: 200, borderRadius: 12 }} resizeMode="cover" accessibilityLabel="Car photo" /> : null}
          {reading ? (
            <View className="flex-row items-center mt-3">
              <ActivityIndicator color="#2563eb" />
              <Text className="text-slate-600 ml-2">Reading the number…</Text>
            </View>
          ) : null}
          {note ? <Text className="text-amber-700 text-sm mt-3">{note}</Text> : null}

          <Text className={`text-slate-600 text-sm font-semibold ${photo ? 'mt-3' : ''}`}>Car number</Text>
          <TextInput
            value={reg}
            onChangeText={(t) => setReg(normalizeRegNumber(t))}
            editable={!reading && !saving}
            autoCapitalize="characters"
            autoCorrect={false}
            maxLength={16}
            placeholder="RJ14AB1234"
            placeholderTextColor="#94a3b8"
            accessibilityLabel="Car number"
            style={{ borderWidth: 1, borderColor: '#cbd5e1', borderRadius: 12, paddingHorizontal: 14, paddingVertical: 12, marginTop: 6, fontSize: 26, fontWeight: '700', letterSpacing: 2, color: '#0f172a' }}
          />

          {showForm ? (
            <>
              <Text className="text-slate-500 text-sm mt-2">
                {looking ? 'Looking up the car…'
                  : car?.known ? `${car.model ?? 'Model not known'}${car.vehicle_type ? '' : ' · choose EV or PV'}`
                  : car ? 'New car: not in our records. Choose EV or PV.' : 'Choose EV or PV.'}
              </Text>
              <View className="flex-row mt-3" style={{ gap: 10 }}>
                {TYPES.map((t) => (
                  <TouchableOpacity
                    key={t}
                    onPress={() => setType(t)}
                    disabled={saving}
                    accessibilityRole="radio"
                    accessibilityLabel={t}
                    accessibilityState={{ selected: type === t }}
                    className={`flex-1 rounded-xl border py-3 items-center ${type === t ? 'bg-blue-600 border-blue-600' : 'bg-white border-slate-300'}`}
                  >
                    <Text className={`text-lg font-bold ${type === t ? 'text-white' : 'text-slate-700'}`}>{t}</Text>
                  </TouchableOpacity>
                ))}
              </View>
              <View className="mt-4">
                <PrimaryButton title="Number is correct, save" iconName="check" onPress={() => void save()} loading={saving} disabled={reading || reg.length < 4 || !type} />
              </View>
              <TouchableOpacity onPress={reset} disabled={saving} accessibilityRole="button" className="py-3 items-center">
                <Text className="text-slate-500 font-semibold">Clear</Text>
              </TouchableOpacity>
            </>
          ) : null}
        </View>

        {listError ? <Text className="text-red-600 text-sm mt-4">{listError}</Text> : null}

        <Text className="text-slate-900 text-base font-bold mt-6 mb-2">Waiting for Service Buddy ({waiting.length})</Text>
        {waiting.length === 0 ? <Text className="text-slate-500 text-sm">No car is waiting.</Text> : null}
        {waiting.map((e) => (
          <View key={e.id} className="bg-white border border-slate-200 rounded-2xl p-4 mb-3">
            <Text selectable className="text-slate-900 text-xl font-bold">{e.reg_number}</Text>
            <Text className="text-slate-500 text-sm mt-0.5">{[e.vehicle_type, e.model, timeOf(e.created_at)].filter(Boolean).join(' · ')}</Text>
            <TouchableOpacity onPress={() => void openServiceBuddy(e.vehicle_type)} accessibilityRole="link" className="py-3">
              <Text className="text-blue-600 font-semibold">Open {SERVICE_BUDDY[e.vehicle_type].name}</Text>
            </TouchableOpacity>
            <PrimaryButton title="Gate-in done" iconName="check" onPress={() => void mark(e, 'done')} loading={busyId === e.id} disabled={busyId !== null} />
            <TouchableOpacity onPress={() => askRemove(e)} disabled={busyId !== null} accessibilityRole="button" className="pt-3 items-center">
              <Text className="text-slate-500 font-semibold">Remove</Text>
            </TouchableOpacity>
          </View>
        ))}

        {done.length > 0 ? <Text className="text-slate-900 text-base font-bold mt-4 mb-2">Done today ({done.length})</Text> : null}
        {done.map((e) => (
          <View key={e.id} className="flex-row justify-between border-b border-slate-200 py-3">
            <Text className="text-slate-900 font-semibold">{e.reg_number} · {e.vehicle_type}</Text>
            <Text className="text-slate-500 text-sm">{timeOf(e.service_buddy_at ?? e.created_at)}</Text>
          </View>
        ))}
      </ScrollView>
    </StaffScreenShell>
  )
}
