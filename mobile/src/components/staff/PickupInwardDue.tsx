/** "Pickup cars · inward due" bar and list for Reception (web twin: src/components/reception). */
import { useCallback, useState } from 'react'
import { FlatList, Modal, Platform, Text, TouchableOpacity, View } from 'react-native'
import { useFocusEffect } from 'expo-router'
import { SafeAreaView } from 'react-native-safe-area-context'
import { listReceptionPickupsDue, type ReceptionPickupDue } from '../../lib/api/receptionPickups'
import { formatTripTime } from '../../lib/driverTripContact'

const REFRESH_MS = 60_000
// Colours are inline: the app theme replaces the amber and slate shades.

export function PickupInwardDue({ refreshKey, onSelect }: {
  refreshKey: number
  onSelect: (trip: ReceptionPickupDue) => void
}) {
  const [trips, setTrips] = useState<ReceptionPickupDue[]>([])
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState(false)

  const load = useCallback(async () => {
    const res = await listReceptionPickupsDue()
    setError(res.error)
    if (res.data) setTrips(res.data)
  }, [])

  useFocusEffect(useCallback(() => {
    void load()
    const timer = setInterval(() => void load(), REFRESH_MS)
    return () => clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refreshKey only asks for a reload
  }, [load, refreshKey]))

  // iOS cannot open the entry form while this sheet is still closing.
  const pick = (trip: ReceptionPickupDue) => {
    setOpen(false)
    setTimeout(() => onSelect(trip), Platform.OS === 'ios' ? 500 : 0)
  }

  const arrived = trips.filter((t) => t.status === 'completed').length
  const onTheWay = trips.length - arrived
  const due = arrived > 0

  return (
    <>
      <TouchableOpacity
        onPress={() => { setOpen(true); void load() }}
        accessibilityRole="button"
        className="mx-3 mt-2 px-3 py-2.5 rounded-xl border flex-row items-center"
        style={{ backgroundColor: due ? '#fffbeb' : '#ffffff', borderColor: due ? '#f59e0b' : '#e2e8f0' }}
      >
        <Text className="text-sm font-bold" style={{ color: due ? '#92400e' : '#64748b' }}>🚗 Pickup cars · inward due</Text>
        <View className="ml-2 px-2 py-0.5 rounded-full" style={{ backgroundColor: due ? '#d97706' : '#e2e8f0' }}>
          <Text className="text-xs font-black" style={{ color: due ? '#ffffff' : '#475569' }}>{error && trips.length === 0 ? '!' : arrived}</Text>
        </View>
        {onTheWay > 0 ? <Text className="ml-2 text-xs text-slate-500">{onTheWay} on the way</Text> : null}
      </TouchableOpacity>

      <Modal visible={open} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setOpen(false)}>
        <SafeAreaView style={{ flex: 1, backgroundColor: '#f8fafc' }}>
          <View className="flex-row items-center justify-between p-4">
            <View className="flex-1 pr-3">
              <Text className="text-slate-900 text-lg font-bold">Pickup cars · inward due</Text>
              <Text className="text-slate-500 text-xs mt-0.5">Choose a car. Then select only Service Type and SA, and save.</Text>
            </View>
            <TouchableOpacity onPress={() => setOpen(false)} hitSlop={12} accessibilityLabel="Close">
              <Text style={{ fontSize: 24, color: '#64748b' }}>✕</Text>
            </TouchableOpacity>
          </View>
          {error ? <Text className="text-rose-700 text-xs px-4 pb-2">{error}</Text> : null}
          <FlatList
            data={trips}
            keyExtractor={(t) => String(t.trip_id)}
            contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 32 }}
            ListEmptyComponent={error ? null : <Text className="text-slate-500 text-sm text-center mt-10">No pickup car is waiting for inward.</Text>}
            renderItem={({ item: t }) => (
              <TouchableOpacity
                onPress={() => pick(t)}
                className="bg-white border border-slate-200 rounded-xl p-3 mb-2"
              >
                <View className="flex-row justify-between">
                  <Text className="text-slate-900 font-black text-base">{t.reg_number}</Text>
                  <Text className={`text-xs font-bold ${t.status === 'completed' ? 'text-emerald-700' : 'text-amber-700'}`}>
                    {t.status === 'completed' ? 'At workshop' : 'On the way'}
                  </Text>
                </View>
                <Text className="text-slate-700 text-xs mt-1">{[t.model, t.customer_name, t.customer_phone].filter(Boolean).join(' · ')}</Text>
                <Text className="text-slate-500 text-[11px] mt-1">
                  {formatTripTime(t.handed_over_at ?? t.picked_at)}
                  {t.driver_name ? ` · Driver ${t.driver_name}` : ''}
                  {t.handed_over_to_name ? ` · To ${t.handed_over_to_name}` : ''}
                </Text>
              </TouchableOpacity>
            )}
          />
        </SafeAreaView>
      </Modal>
    </>
  )
}
