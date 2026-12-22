/**
 * My Trips — driver home (DRIVER-001 Phase 3).
 * Reads driver_trips through list_my_driver_trips: the database returns only the
 * trips assigned to the signed-in driver's employee code.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Platform,
  RefreshControl,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native'
import { router, useFocusEffect } from 'expo-router'
import { StaffScreenShell } from '../../components/staff/StaffScreenShell'
import { StaffRefreshButton } from '../../components/staff/StaffRefreshButton'
import { useAuth } from '../../context/AuthContext'
import { useOffline } from '../../context/OfflineContext'
import { supabase } from '../../lib/supabase'
import {
  getMyOpenDuty,
  getMyTripSummary,
  listMyDriverTrips,
  toggleMyDuty,
  type DriverDutyLog,
  type DriverTrip,
} from '../../lib/api/driverTrips'
import { claimDriverTrip, getMyDriverPay, listOpenDriverTrips, type DriverMyPay, type OpenDriverTrip } from '../../lib/api/driverPay'
import { flushOutbox, getQuickGps, subscribeOutbox, subscribeOutboxEvents } from '../../lib/driverTripOutbox'
import { readTripList, writeTripList } from '../../lib/driverTripCache'
import { optimisticStatus, type OutboxItem } from '../../lib/driverTripOutboxCore'
import {
  dropWaitingLabel,
  driverNextStep,
  isTripClosed,
  istDateOf,
  transitionActionLabel,
  tripStatusLabel,
  type DriverTripStatus,
} from '../../lib/driverTripStatus'
import {
  callCustomer,
  displayAddress,
  formatTripTime,
  openTripNavigation,
  whatsAppCustomer,
} from '../../lib/driverTripContact'
import { formatMinutes, formatPct, istMonthRange, onTimePct, type DriverReportSummary } from '../../lib/driverTripReport'

type TabKey = 'today' | 'free' | 'upcoming' | 'done'

function istToday(offsetDays = 0): string {
  return istDateOf(new Date(Date.now() + offsetDays * 86_400_000).toISOString())!
}

function sortBySchedule(a: DriverTrip, b: DriverTrip): number {
  const ta = a.scheduled_at ? Date.parse(a.scheduled_at) : Number.MAX_SAFE_INTEGER
  const tb = b.scheduled_at ? Date.parse(b.scheduled_at) : Number.MAX_SAFE_INTEGER
  return ta - tb || a.id - b.id
}

function cardAction(trip: DriverTrip, status: DriverTripStatus): string {
  if (isTripClosed(status)) return 'View details'
  if (status === 'pending') return trip.trip_type === 'drop' ? dropWaitingLabel(trip.ready_for_drop_at, true) : 'Waiting'
  const next = driverNextStep(trip.trip_type, status)
  return next ? transitionActionLabel(trip.trip_type, next) : 'Open'
}

export default function DriverTasksScreen() {
  const { user } = useAuth()
  const { isOnline } = useOffline()
  const [identity, setIdentity] = useState<{ name: string; code: string } | null | undefined>(undefined)
  const [openTrips, setOpenTrips] = useState<DriverTrip[]>([])
  const [recentTrips, setRecentTrips] = useState<DriverTrip[]>([])
  const [duty, setDuty] = useState<DriverDutyLog | null>(null)
  const [outbox, setOutbox] = useState<OutboxItem[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [tab, setTab] = useState<TabKey>('today')
  const [kmInput, setKmInput] = useState('')
  const [dutyBusy, setDutyBusy] = useState(false)
  const [monthSummary, setMonthSummary] = useState<DriverReportSummary | null>(null)
  const [monthPay, setMonthPay] = useState<DriverMyPay | null>(null)
  const [freeTrips, setFreeTrips] = useState<OpenDriverTrip[]>([])
  const [claiming, setClaiming] = useState<number | null>(null)

  // Who am I (employee link) — trips are matched on employee code, not name.
  useEffect(() => {
    let mounted = true
    async function resolve() {
      if (!user) return
      const { data } = await supabase
        .from('user_employee_links')
        .select('employee_code, employee_master(employee_name)')
        .eq('user_id', user.id)
        .eq('is_active', true)
        .order('is_primary', { ascending: false })
        .limit(1)
      if (!mounted) return
      const row = data?.[0] as { employee_code?: string; employee_master?: unknown } | undefined
      const em = Array.isArray(row?.employee_master) ? row?.employee_master[0] : row?.employee_master
      const code = String(row?.employee_code ?? '').trim()
      setIdentity(code ? { code, name: String((em as { employee_name?: string } | null)?.employee_name ?? '').trim() } : null)
    }
    void resolve()
    return () => {
      mounted = false
    }
  }, [user])

  useEffect(() => subscribeOutbox(setOutbox), [])

  // A step reached the server: show it at once.
  useEffect(
    () =>
      subscribeOutboxEvents((e) => {
        if (e.type !== 'sent' || !e.trip) return
        const updated = e.trip
        const put = (list: DriverTrip[]) => list.map((t) => (t.id === updated.id ? updated : t))
        setOpenTrips(put)
        setRecentTrips(put)
      }),
    [],
  )

  // Trips saved on the phone show at once, also without signal.
  const userId = user?.id ?? null
  useEffect(() => {
    if (!userId) return
    void readTripList(userId).then((saved) => {
      if (!saved) return
      setOpenTrips((t) => (t.length > 0 ? t : saved.open))
      setRecentTrips((t) => (t.length > 0 ? t : saved.recent))
      setLoading(false)
    })
  }, [userId])

  const load = useCallback(async () => {
    const month = istMonthRange(new Date())
    const [openRes, recentRes, dutyRes, summaryRes, payRes, freeRes] = await Promise.all([
      listMyDriverTrips({ includeClosed: false }),
      listMyDriverTrips({ from: istToday(-7), includeClosed: true }),
      getMyOpenDuty(),
      getMyTripSummary(month.from, month.to),
      getMyDriverPay(month.from, month.to),
      listOpenDriverTrips(),
    ])
    // Summary is a nice-to-have: a failure here never blocks the trip list.
    setMonthSummary(summaryRes.data?.summary ?? null)
    setMonthPay(payRes.data)
    // Taking a trip needs signal, so an old list is not kept.
    setFreeTrips(freeRes.data ?? [])
    if (openRes.data) setOpenTrips(openRes.data)
    if (recentRes.data) setRecentTrips(recentRes.data)
    if (userId && openRes.data && recentRes.data) void writeTripList(userId, { open: openRes.data, recent: recentRes.data })
    if (dutyRes.data !== null || !dutyRes.error) setDuty(dutyRes.data ?? null)
    setLoadError(openRes.error ?? recentRes.error ?? null)
    setLoading(false)
    setRefreshing(false)
  }, [userId])

  /** Send what is queued without waiting for it (DriverOutboxSync reports refusals), then reload. */
  const syncAndLoad = useCallback(async () => {
    void flushOutbox()
      .then((run) => (run.sent.length + run.rejected.length > 0 ? load() : undefined))
      .catch(() => undefined)
    await load()
  }, [load])

  useFocusEffect(
    useCallback(() => {
      void syncAndLoad()
    }, [syncAndLoad]),
  )

  // Coming back online: send the queue.
  const wasOnline = useRef(isOnline)
  useEffect(() => {
    if (isOnline && wasOnline.current === false) void syncAndLoad()
    wasOnline.current = isOnline
  }, [isOnline, syncAndLoad])

  // While the free trips are on screen, a trip taken by another driver goes away by itself.
  useEffect(() => {
    if (tab !== 'free') return
    const timer = setInterval(() => {
      void listOpenDriverTrips().then((res) => { if (res.data) setFreeTrips(res.data) })
    }, 20_000)
    return () => clearInterval(timer)
  }, [tab])

  const takeTrip = useCallback(async (trip: OpenDriverTrip) => {
    setClaiming(trip.id)
    const res = await claimDriverTrip(trip.id)
    setClaiming(null)
    const taken = res.data
    if (taken) {
      setFreeTrips((list) => list.filter((t) => t.id !== taken.id))
      setOpenTrips((list) => [...list.filter((t) => t.id !== taken.id), taken])
      router.push(`/driver-trips/${taken.id}`)
    } else {
      Alert.alert('Trip not taken', res.error ?? 'Please try again.')
      void load()
    }
  }, [load])

  const onRefresh = useCallback(() => {
    setRefreshing(true)
    void syncAndLoad()
  }, [syncAndLoad])

  const today = istToday()
  const lists = useMemo(() => {
    const todayList: DriverTrip[] = []
    const upcoming: DriverTrip[] = []
    for (const t of openTrips) {
      const d = istDateOf(t.scheduled_at)
      if (d && d > today) upcoming.push(t)
      else todayList.push(t)
    }
    const done = recentTrips
      .filter((t) => isTripClosed(optimisticStatus(outbox, t.id, t.status)))
      .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))
    // Trips finished offline still sit in openTrips until the server confirms.
    const doneIds = new Set(done.map((t) => t.id))
    const offlineDone = openTrips.filter((t) => !doneIds.has(t.id) && isTripClosed(optimisticStatus(outbox, t.id, t.status)))
    return {
      today: todayList.filter((t) => !isTripClosed(optimisticStatus(outbox, t.id, t.status))).sort(sortBySchedule),
      upcoming: upcoming.sort(sortBySchedule),
      done: [...offlineDone, ...done],
    }
  }, [openTrips, recentTrips, outbox, today])

  async function onToggleDuty() {
    const goingOn = !duty
    const km = kmInput.trim() === '' ? null : Number(kmInput.replace(/[^\d]/g, ''))
    if (km === null) {
      Alert.alert(goingOn ? 'Start KM needed' : 'End KM needed', 'Enter the vehicle/bike meter reading first.')
      return
    }
    setDutyBusy(true)
    try {
      const gps = await getQuickGps()
      const res = await toggleMyDuty(goingOn, km, gps)
      if (res.error) {
        Alert.alert('Could not update duty', res.error)
        return
      }
      setDuty(goingOn ? res.data : null)
      setKmInput('')
    } finally {
      setDutyBusy(false)
    }
  }

  const renderCard = useCallback(
    ({ item: trip }: { item: DriverTrip }) => {
      const status = optimisticStatus(outbox, trip.id, trip.status)
      const queued = outbox.some((o) => o.tripId === trip.id)
      const isPickup = trip.trip_type === 'pickup'
      const slot = formatTripTime(trip.scheduled_at)
      const address = displayAddress(trip.address)
      const closed = isTripClosed(status)
      const overdue = !closed && !!trip.scheduled_at && Date.parse(trip.scheduled_at) < Date.now() && (status === 'assigned' || status === 'accepted')
      return (
        <View className="bg-white rounded-2xl border border-slate-200 p-4 mb-3">
          <View className="flex-row items-center justify-between">
            <View className="flex-row items-center gap-1.5">
              <View className={`px-2 py-0.5 rounded border ${isPickup ? 'bg-emerald-50 border-emerald-200' : 'bg-purple-50 border-purple-200'}`}>
                <Text className={`text-[10px] font-bold ${isPickup ? 'text-emerald-800' : 'text-purple-800'}`}>
                  {isPickup ? '🚐 PICKUP' : '🏠 DROP'}
                </Text>
              </View>
              {overdue ? (
                <View className="px-2 py-0.5 rounded border bg-rose-50 border-rose-200">
                  <Text className="text-[10px] font-bold text-rose-700">LATE</Text>
                </View>
              ) : null}
              {queued ? (
                <View className="px-2 py-0.5 rounded border bg-amber-50 border-amber-200">
                  <Text className="text-[10px] font-bold text-amber-800">⏳ SYNC</Text>
                </View>
              ) : null}
            </View>
            <Text className="text-blue-700 text-[11px] font-black uppercase">{tripStatusLabel(trip.trip_type, status)}</Text>
          </View>

          <View className="flex-row justify-between mt-2.5">
            <View className="flex-1 pr-2">
              <Text className="text-slate-900 text-base font-bold" numberOfLines={1}>{trip.customer_name || 'Customer'}</Text>
              {slot ? <Text className="text-slate-600 text-xs font-semibold mt-0.5">⏰ {slot}</Text> : <Text className="text-slate-400 text-xs mt-0.5">No time set</Text>}
            </View>
            <View className="items-end">
              <Text className="text-slate-900 text-sm font-black">{trip.reg_number}</Text>
              <Text className="text-slate-500 text-xs">{trip.model || 'Vehicle'}</Text>
            </View>
          </View>
          {address ? <Text className="text-slate-600 text-xs mt-2" numberOfLines={2}>📍 {address}</Text> : null}
          {trip.service_type || trip.complaint_description ? (
            <Text className="text-slate-600 text-xs mt-1" numberOfLines={2}>
              🔧 {[trip.service_type, trip.complaint_description].filter(Boolean).join(' — ')}
            </Text>
          ) : null}

          <TouchableOpacity
            onPress={() => router.push(`/driver-trips/${trip.id}`)}
            activeOpacity={0.85}
            className={`mt-3 py-3 rounded-xl items-center ${closed ? 'bg-slate-100' : status === 'pending' ? 'bg-slate-200' : 'bg-blue-600'}`}
          >
            <Text className={`text-sm font-bold ${closed || status === 'pending' ? 'text-slate-700' : 'text-white'}`}>
              {cardAction(trip, status)} ›
            </Text>
          </TouchableOpacity>

          {!closed ? (
            <View className="flex-row gap-2 mt-2">
              <TouchableOpacity onPress={() => openTripNavigation(trip)} className="flex-1 py-2 rounded-xl bg-blue-50 border border-blue-200 items-center">
                <Text className="text-blue-800 text-xs font-bold">📍 Maps</Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={() => callCustomer(trip.customer_phone)} className="flex-1 py-2 rounded-xl bg-emerald-50 border border-emerald-200 items-center">
                <Text className="text-emerald-800 text-xs font-bold">📞 Call</Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={() => whatsAppCustomer(trip, identity?.name)} className="flex-1 py-2 rounded-xl bg-green-50 border border-green-200 items-center">
                <Text className="text-green-800 text-xs font-bold">💬 WhatsApp</Text>
              </TouchableOpacity>
            </View>
          ) : null}
        </View>
      )
    },
    [outbox, identity],
  )

  const data = tab === 'free' ? [] : lists[tab]
  const tabs: { key: TabKey; label: string }[] = [
    { key: 'today', label: `Today (${lists.today.length})` },
    { key: 'free', label: `Free (${freeTrips.length})` },
    { key: 'upcoming', label: `Upcoming (${lists.upcoming.length})` },
    { key: 'done', label: `Done (${lists.done.length})` },
  ]

  return (
    <StaffScreenShell
      title="My Trips"
      subtitle={identity?.name || 'Pickup & drop'}
      rightAction={<StaffRefreshButton onPress={onRefresh} />}
    >
      <View className="flex-1 bg-slate-50">
        {identity === null ? (
          <View className="mx-4 mt-3 bg-rose-50 border border-rose-200 rounded-xl p-3">
            <Text className="text-rose-800 text-xs font-bold">Your login is not linked to a driver employee record.</Text>
            <Text className="text-rose-700 text-[11px] mt-0.5">Ask an admin to link your account in Employee Master. Until then no trips can be shown.</Text>
          </View>
        ) : null}

        {/* Duty card */}
        {identity ? (
          <View className={`mx-4 mt-3 rounded-2xl border p-3 ${duty ? 'bg-emerald-50 border-emerald-200' : 'bg-white border-slate-200'}`}>
            <View className="flex-row items-center justify-between">
              <View className="flex-1 pr-2">
                <Text className={`text-sm font-bold ${duty ? 'text-emerald-800' : 'text-slate-800'}`}>
                  {duty ? '🟢 On duty' : '⚪ Off duty'}
                </Text>
                <Text className="text-slate-500 text-[11px] mt-0.5">
                  {duty
                    ? `Since ${formatTripTime(duty.on_duty_at)}${duty.start_km !== null ? ` · start ${duty.start_km} km` : ''}`
                    : 'Go on duty when you start your shift'}
                </Text>
              </View>
            </View>
            <View className="flex-row gap-2 mt-2">
              <TextInput
                value={kmInput}
                onChangeText={setKmInput}
                keyboardType="number-pad"
                placeholder={duty ? 'End KM' : 'Start KM'}
                className="flex-1 bg-white border border-slate-200 rounded-xl px-3 py-2 text-slate-900"
              />
              <TouchableOpacity
                onPress={() => void onToggleDuty()}
                disabled={dutyBusy}
                className={`px-4 rounded-xl items-center justify-center ${duty ? 'bg-slate-700' : 'bg-emerald-600'}`}
              >
                {dutyBusy ? <ActivityIndicator color="#fff" /> : (
                  <Text className="text-white text-xs font-bold">{duty ? 'Go off duty' : 'Go on duty'}</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        ) : null}

        {outbox.length > 0 ? (
          <TouchableOpacity onPress={onRefresh} className="mx-4 mt-3 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
            <Text className="text-amber-900 text-xs font-bold">
              ⏳ {outbox.length} saved on this phone{isOnline === false ? ' (no signal)' : ''}, sending by itself
            </Text>
          </TouchableOpacity>
        ) : null}

        {loadError ? (
          <View className="mx-4 mt-3 bg-rose-50 border border-rose-200 rounded-xl px-3 py-2">
            <Text className="text-rose-800 text-xs">{loadError}</Text>
          </View>
        ) : null}

        <View className="flex-row gap-2 mx-4 mt-3">
          {tabs.map((t) => (
            <TouchableOpacity
              key={t.key}
              onPress={() => setTab(t.key)}
              className={`flex-1 py-2 rounded-xl border items-center ${tab === t.key ? 'bg-blue-600 border-blue-600' : 'bg-white border-slate-200'}`}
            >
              <Text className={`text-xs font-bold ${tab === t.key ? 'text-white' : 'text-slate-700'}`}>{t.label}</Text>
            </TouchableOpacity>
          ))}
        </View>

        {loading ? (
          <View className="flex-1 items-center justify-center">
            <ActivityIndicator size="large" color="#2563eb" />
            <Text className="text-slate-500 text-xs font-semibold mt-2">Loading your trips…</Text>
          </View>
        ) : tab === 'free' ? (
          <FlatList
            data={freeTrips}
            keyExtractor={(item) => String(item.id)}
            renderItem={({ item }) => <FreeTripCard trip={item} busy={claiming === item.id} disabled={claiming !== null} onTake={() => void takeTrip(item)} />}
            contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: 110 }}
            refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
            ListEmptyComponent={
              <Text className="text-slate-500 text-sm text-center py-16">
                {isOnline === false ? 'No signal. Free trips show when you are online.' : 'No free trips now.'}
              </Text>
            }
          />
        ) : (
          <FlatList
            data={data}
            keyExtractor={(item) => String(item.id)}
            renderItem={renderCard}
            contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: 110, flexGrow: data.length === 0 ? 1 : undefined }}
            refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
            removeClippedSubviews={Platform.OS === 'android'}
            ListHeaderComponent={tab === 'done' && monthSummary ? <MonthSummaryCard summary={monthSummary} pay={monthPay} /> : null}
            ListEmptyComponent={
              <View className="flex-1 items-center justify-center py-16">
                <Text className="text-3xl mb-2">🚗</Text>
                <Text className="text-slate-900 text-base font-bold">
                  {tab === 'today' ? 'No trips for today' : tab === 'upcoming' ? 'No upcoming trips' : 'No trips finished in the last 7 days'}
                </Text>
                <Text className="text-slate-500 text-xs text-center mt-1">Trips you take under Free, or the coordinator gives you, appear here.</Text>
              </View>
            }
          />
        )}
      </View>
    </StaffScreenShell>
  )
}

/** A trip nobody has yet. The first driver to tap gets it. */
function FreeTripCard({ trip, busy, disabled, onTake }: { trip: OpenDriverTrip; busy: boolean; disabled: boolean; onTake: () => void }) {
  const address = displayAddress(trip.address)
  return (
    <View className="bg-white rounded-2xl border border-slate-200 p-4 mb-3">
      <View className="flex-row justify-between">
        <Text className={`text-xs font-bold ${trip.trip_type === 'pickup' ? 'text-emerald-800' : 'text-purple-800'}`}>
          {trip.trip_type === 'pickup' ? 'Pickup' : 'Drop'}{trip.branch ? ` · ${trip.branch}` : ''}
        </Text>
        <Text className="text-slate-600 text-xs font-semibold">{formatTripTime(trip.scheduled_at) || 'No time set'}</Text>
      </View>
      <View className="flex-row justify-between mt-2">
        <Text className="text-slate-900 text-base font-bold flex-1 pr-2" numberOfLines={1}>{trip.customer_name || 'Customer'}</Text>
        <View className="items-end">
          <Text className="text-slate-900 text-sm font-black">{trip.reg_number}</Text>
          <Text className="text-slate-500 text-xs">{trip.model || 'Vehicle'}</Text>
        </View>
      </View>
      {address ? <Text className="text-slate-600 text-xs mt-2" numberOfLines={2}>📍 {address}</Text> : null}
      <TouchableOpacity onPress={onTake} disabled={disabled} className={`mt-3 py-3 rounded-xl items-center bg-blue-600 ${disabled && !busy ? 'opacity-50' : ''}`}>
        {busy ? <ActivityIndicator color="#fff" /> : <Text className="text-white text-sm font-bold">Take this trip</Text>}
      </TouchableOpacity>
    </View>
  )
}

/** This month's numbers, from driver_my_trip_summary (same calculation as web Reports > Drivers). */
function MonthSummaryCard({ summary, pay }: { summary: DriverReportSummary; pay: DriverMyPay | null }) {
  const rupees = (n: number) => `₹${Number(n).toLocaleString('en-IN')}`
  const items: Array<{ label: string; value: string }> = [
    { label: 'Trips done', value: String(summary.completed) },
    { label: 'On time', value: formatPct(onTimePct(summary.on_time, summary.on_time_eligible)) },
    { label: 'Avg pickup', value: formatMinutes(summary.avg_pickup_tat_min) },
    { label: 'Avg drop', value: formatMinutes(summary.avg_drop_tat_min) },
    { label: 'Duty KM', value: String(summary.duty_km) },
    { label: 'Cancelled', value: String(summary.cancelled) },
    ...(pay
      ? [
          { label: 'Road KM', value: Number(pay.km).toFixed(1) },
          { label: 'To be paid', value: rupees(Number(pay.due) + Number(pay.sent) + Number(pay.approved)) },
          { label: 'Paid', value: rupees(pay.paid) },
        ]
      : []),
  ]
  return (
    <View className="bg-white border border-slate-200 rounded-2xl p-3 mb-3">
      <Text className="text-slate-800 text-sm font-bold">📊 This month</Text>
      <View className="flex-row flex-wrap mt-2">
        {items.map((it) => (
          <View key={it.label} className="w-1/3 py-1.5">
            <Text className="text-slate-900 text-base font-extrabold">{it.value}</Text>
            <Text className="text-slate-500 text-[11px]">{it.label}</Text>
          </View>
        ))}
      </View>
      {summary.missing_proof > 0 ? (
        <Text className="text-amber-700 text-[11px] mt-1">
          {summary.missing_proof} finished trip{summary.missing_proof > 1 ? 's' : ''} missing photos or signature
        </Text>
      ) : null}
    </View>
  )
}
