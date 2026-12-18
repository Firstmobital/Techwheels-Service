/**
 * Repair Tracker list (9 steps) in the app. Same cards, steps and clocks as the web tracker.
 * Search, Mine / Overdue / On hold / All, step chips with counts; overdue cars come first.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { ActivityIndicator, FlatList, RefreshControl, ScrollView, Text, TextInput, TouchableOpacity, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { router, useFocusEffect } from 'expo-router'
import { getMyEmployeeCodes, isStepsNotInstalled, listTrackerCards } from '../../lib/api/bodyshopTracker'
import {
  STEP_SHORT,
  applyTrackerFilter,
  clockText,
  filterByView,
  formatRegNumber,
  nextLine,
  shortJobCard,
  stepCounts,
  stepPosition,
  trackerChip,
  viewCounts,
  type TrackerCard,
  type TrackerView,
} from '../../lib/bodyshopSteps/trackerApp'
import { Button, C, Chip, Pill, TopBar, U } from '../../components/bodyshopTracker/ui'

const VIEWS: { key: TrackerView; label: string }[] = [
  { key: 'mine', label: 'Mine' },
  { key: 'overdue', label: 'Overdue' },
  { key: 'hold', label: 'On hold' },
  { key: 'all', label: 'All' },
]

export default function RepairTrackerList() {
  const [cards, setCards] = useState<TrackerCard[]>([])
  const [myCodes, setMyCodes] = useState<Set<string>>(new Set())
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [view, setView] = useState<TrackerView | null>(null)
  const [step, setStep] = useState<number | null>(null)
  const [query, setQuery] = useState('')

  const load = useCallback(async () => {
    try {
      const [list, codes] = await Promise.all([listTrackerCards(), getMyEmployeeCodes()])
      setCards(list)
      setMyCodes(codes)
      setError(null)
    } catch (e) {
      setError(
        isStepsNotInstalled(e)
          ? 'The 9-step tracker is not switched on in the database yet.'
          : e instanceof Error ? e.message : 'Could not load cars',
      )
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [])

  // Reload when coming back from a car, so moves and holds show straight away.
  useFocusEffect(useCallback(() => { void load() }, [load]))

  const counts = useMemo(() => viewCounts(cards, myCodes), [cards, myCodes])

  // Start on "Mine" when the user has cars of their own, otherwise "All".
  useEffect(() => {
    if (view === null && !loading) setView(counts.mine > 0 ? 'mine' : 'all')
  }, [view, loading, counts.mine])

  const activeView: TrackerView = view ?? 'all'
  const viewSet = useMemo(() => filterByView(cards, { view: activeView, query, myCodes }), [cards, activeView, query, myCodes])
  const perStep = useMemo(() => stepCounts(viewSet), [viewSet])
  const shown = useMemo(() => applyTrackerFilter(cards, { view: activeView, step, query, myCodes }), [cards, activeView, step, query, myCodes])

  if (loading) {
    return (
      <SafeAreaView style={U.screen} edges={['top']}>
        <TopBar title="Repair Tracker" />
        <View style={U.center}><ActivityIndicator size="large" color={C.primary} /></View>
      </SafeAreaView>
    )
  }

  if (error && !cards.length) {
    return (
      <SafeAreaView style={U.screen} edges={['top']}>
        <TopBar title="Repair Tracker" />
        <View style={U.center}>
          <Text style={[U.body, { textAlign: 'center' }]}>{error}</Text>
          <Button label="Try again" onPress={() => { setLoading(true); void load() }} />
        </View>
      </SafeAreaView>
    )
  }

  return (
    <SafeAreaView style={U.screen} edges={['top']}>
      <TopBar title="Repair Tracker" right={<Text style={U.hint}>{cards.length} cars</Text>} />
      <FlatList
        data={shown}
        keyExtractor={(c) => String(c.id)}
        contentContainerStyle={{ padding: 16, gap: 10, paddingBottom: 32 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load() }} />}
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={
          <View style={{ gap: 10, marginBottom: 4 }}>
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder="Search reg no., job card or customer"
              placeholderTextColor={C.text3}
              autoCapitalize="characters"
              autoCorrect={false}
              clearButtonMode="while-editing"
              style={{ minHeight: 48, borderWidth: 1, borderColor: C.border, borderRadius: 10, backgroundColor: '#fff', paddingHorizontal: 14, fontSize: 16, color: C.ink }}
              accessibilityLabel="Search cars"
            />
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
              {VIEWS.map((v) => (
                <Chip key={v.key} label={`${v.label} ${counts[v.key]}`} selected={activeView === v.key} onPress={() => setView(v.key)} />
              ))}
            </ScrollView>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
              <Chip label={`All steps ${viewSet.length}`} selected={step === null} onPress={() => setStep(null)} />
              {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((s) => (
                <Chip
                  key={s}
                  label={`${s} ${STEP_SHORT[s]} ${perStep[s] ?? 0}`}
                  selected={step === s}
                  onPress={() => setStep(step === s ? null : s)}
                />
              ))}
            </ScrollView>
            {error ? <Text style={[U.hint, { color: C.late }]}>{error}</Text> : null}
          </View>
        }
        ListEmptyComponent={
          <View style={[U.card, { alignItems: 'center' }]}>
            <Text style={U.body}>
              {activeView === 'mine' && counts.mine === 0
                ? 'No cars with you as advisor. Tap "All" to see every car.'
                : 'No cars here.'}
            </Text>
          </View>
        }
        renderItem={({ item }) => <CarRow card={item} />}
      />
    </SafeAreaView>
  )
}

function CarRow({ card }: { card: TrackerCard }) {
  const chip = trackerChip(card)
  const pos = stepPosition(card.step, card.paymentType)
  const jc = shortJobCard(card.jobCardNo, card.regNumber)
  const clock = card.holdCode ? 'Clock paused' : clockText(card.usedMinutes, card.limitMinutes)
  const late = chip.tone === 'late'
  return (
    <TouchableOpacity
      onPress={() => router.push({ pathname: '/bodyshop-tracker/[id]', params: { id: String(card.id) } })}
      style={[U.card, { gap: 6 }, late && { borderLeftWidth: 4, borderLeftColor: C.late }]}
      accessibilityRole="button"
      accessibilityLabel={`${formatRegNumber(card.regNumber)}, step ${card.step}, ${chip.label}`}
    >
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <Text style={{ fontSize: 18, fontWeight: '800', color: C.ink, letterSpacing: 0.3 }}>{formatRegNumber(card.regNumber)}</Text>
        <Pill label={chip.label} tone={chip.tone} />
      </View>
      <Text style={U.hint} numberOfLines={1}>
        {[card.customerName, jc, card.saName].filter(Boolean).join(' · ')}
      </Text>
      <Text style={{ fontSize: 15, fontWeight: '700', color: C.text2 }}>
        Step {card.step} · {STEP_SHORT[card.step] ?? ''}
        <Text style={U.hint}>  ({pos.index} of {pos.total}{card.paymentType ? `, ${card.paymentType === 'foc' ? 'FOC' : card.paymentType}` : ''})</Text>
      </Text>
      {nextLine(card) ? <Text style={U.body} numberOfLines={2}>{nextLine(card)}</Text> : null}
      {clock ? <Text style={[U.hint, late && { color: C.late, fontWeight: '700' }]}>{clock}</Text> : null}
    </TouchableOpacity>
  )
}
