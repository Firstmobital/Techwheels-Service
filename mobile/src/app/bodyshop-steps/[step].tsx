/**
 * One home-page module per Repair Tracker step (1 Receive, 2 Estimate, 3 Tell the insurer,
 * 4 Survey & approval). Lists the cars waiting at that step and opens that step's screen.
 * Same cards and steps as the web tracker; when a step is finished the car moves to the next list.
 */
import { useCallback, useMemo, useState } from 'react'
import { ActivityIndicator, FlatList, RefreshControl, Text, TextInput, TouchableOpacity, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router'
import { getMyEmployeeCodes, isStepsNotInstalled, listTrackerCards } from '../../lib/api/bodyshopTracker'
import { clockText, formatRegNumber, nextLine, shortJobCard, trackerChip, type TrackerCard } from '../../lib/bodyshopSteps/trackerApp'
import { STEP_MODULES, carsAtStep, countAtStep, parseStepModuleStep, type StepModule } from '../../lib/bodyshopSteps/stepModules'
import { Button, C, Chip, Pill, TopBar, U } from '../../components/bodyshopTracker/ui'

export default function StepModuleList() {
  const params = useLocalSearchParams<{ step?: string }>()
  const step = parseStepModuleStep(params.step)
  const mod = step ? STEP_MODULES[step] : null
  const [cards, setCards] = useState<TrackerCard[]>([])
  const [myCodes, setMyCodes] = useState<Set<string>>(new Set())
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [mineOnly, setMineOnly] = useState<boolean | null>(null)
  const [query, setQuery] = useState('')

  const load = useCallback(async () => {
    try {
      const [list, codes] = await Promise.all([listTrackerCards(), getMyEmployeeCodes()])
      setCards(list)
      setMyCodes(codes)
      setError(null)
    } catch (e) {
      setError(isStepsNotInstalled(e) ? 'The 9-step tracker is not switched on in the database yet.' : e instanceof Error ? e.message : 'Could not load cars')
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [])

  // Reload when coming back from a car, so a car that moved on leaves this list.
  useFocusEffect(useCallback(() => { void load() }, [load]))

  const counts = useMemo(() => (step ? countAtStep(cards, step, myCodes) : { all: 0, mine: 0 }), [cards, step, myCodes])
  // Start on "Mine" when the user has cars of their own at this step.
  const mine = mineOnly ?? counts.mine > 0
  const shown = useMemo(
    () => (step ? carsAtStep(cards, step, { mineOnly: mine, query, myCodes }) : []),
    [cards, step, mine, query, myCodes],
  )

  if (!mod) {
    return (
      <SafeAreaView style={U.screen} edges={['top']}>
        <TopBar title="Repair steps" />
        <View style={U.center}><Text style={U.body}>Open this from the home page.</Text></View>
      </SafeAreaView>
    )
  }
  const title = `${mod.step}. ${mod.title}`

  if (loading) {
    return (
      <SafeAreaView style={U.screen} edges={['top']}>
        <TopBar title={title} />
        <View style={U.center}><ActivityIndicator size="large" color={C.primary} /></View>
      </SafeAreaView>
    )
  }

  return (
    <SafeAreaView style={U.screen} edges={['top']}>
      <TopBar title={title} right={<Text style={U.hint}>{counts.all === 1 ? '1 car' : `${counts.all} cars`}</Text>} />
      <FlatList
        data={shown}
        keyExtractor={(c) => String(c.id)}
        contentContainerStyle={{ padding: 16, gap: 10, paddingBottom: 32 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load() }} />}
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={
          <View style={{ gap: 10, marginBottom: 4 }}>
            <Text style={U.hint}>{mod.doing}</Text>
            {mod.step === 1 && (
              <TouchableOpacity
                onPress={() => router.push('/(tabs)/reception')}
                style={[U.card, { flexDirection: 'row', alignItems: 'center', gap: 12, borderColor: C.primary }]}
                accessibilityRole="button"
              >
                <Text style={{ fontSize: 26, color: C.primary, fontWeight: '700' }}>+</Text>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 16, fontWeight: '700', color: C.ink }}>New car not in the list?</Text>
                  <Text style={U.hint}>Add it in Reception with service type Accident. It shows here straight away.</Text>
                </View>
              </TouchableOpacity>
            )}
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
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <Chip label={`Mine ${counts.mine}`} selected={mine} onPress={() => setMineOnly(true)} />
              <Chip label={`All ${counts.all}`} selected={!mine} onPress={() => setMineOnly(false)} />
            </View>
            {error ? (
              <View style={{ gap: 8 }}>
                <Text style={[U.hint, { color: C.late }]}>{error}</Text>
                <Button label="Try again" onPress={() => { setLoading(true); void load() }} />
              </View>
            ) : null}
          </View>
        }
        ListEmptyComponent={
          error ? null : (
            <View style={[U.card, { alignItems: 'center' }]}>
              <Text style={U.body}>{mine && counts.all > 0 ? 'None of these cars are yours. Tap "All" to see every car.' : mod.empty}</Text>
            </View>
          )
        }
        renderItem={({ item }) => <CarRow card={item} mod={mod} />}
      />
    </SafeAreaView>
  )
}

function CarRow({ card, mod }: { card: TrackerCard; mod: StepModule }) {
  const chip = trackerChip(card)
  const jc = shortJobCard(card.jobCardNo, card.regNumber)
  const clock = card.holdCode ? 'Clock paused' : clockText(card.usedMinutes, card.limitMinutes)
  const late = chip.tone === 'late'
  const pay = card.paymentType === 'foc' ? 'FOC' : card.paymentType === 'cash' ? 'Cash' : card.paymentType === 'insurance' ? 'Insurance' : 'Payment type not set'
  return (
    <TouchableOpacity
      onPress={() => router.push({ pathname: mod.pathname, params: { id: String(card.id) } })}
      style={[U.card, { gap: 6 }, late && { borderLeftWidth: 4, borderLeftColor: C.late }]}
      accessibilityRole="button"
      accessibilityLabel={`${formatRegNumber(card.regNumber)}, ${chip.label}`}
    >
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <Text style={{ fontSize: 18, fontWeight: '800', color: C.ink, letterSpacing: 0.3 }}>{formatRegNumber(card.regNumber)}</Text>
        <Pill label={chip.label} tone={chip.tone} />
      </View>
      <Text style={U.hint} numberOfLines={1}>{[card.customerName, jc, card.saName].filter(Boolean).join(' · ')}</Text>
      <Text style={{ fontSize: 14, fontWeight: '600', color: C.text2 }}>{pay}</Text>
      {nextLine(card) ? <Text style={U.body} numberOfLines={2}>{nextLine(card)}</Text> : null}
      {clock ? <Text style={[U.hint, late && { color: C.late, fontWeight: '700' }]}>{clock}</Text> : null}
    </TouchableOpacity>
  )
}
