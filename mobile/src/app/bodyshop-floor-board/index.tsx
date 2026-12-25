/**
 * Floor board for the floor incharge (Bodyshop Floor v2, step 5), same data as the web floor board.
 * Tiles (need a team, ready for QC, overdue, on hold), search, then the cars grouped by job:
 * waiting for a team → denting → painting → fitting → rubbing → quality check → passed today.
 * An incharge locked to a floor sees only that floor.
 * With a stage (the "Floor tracking for Bodyshop" modules) it lists only the cars at that stage,
 * and a worker on that job opens their own job (photos, Done) instead of the car.
 */
import { useCallback, useMemo, useState } from 'react'
import { ActivityIndicator, RefreshControl, ScrollView, SectionList, Text, TextInput, TouchableOpacity, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { router, useFocusEffect } from 'expo-router'
import { myExtraRoleOnStage, myRoleOnStage, rowsAtStage, type FloorStageModule } from '../../lib/bodyshopFloor/floorStageModules'
import { fetchFloorBoard, fetchMyEmployeeCode, fetchReinspectionQueue } from '../../lib/api/bodyshopFloorBoard'
import {
  carMatchesBodyshopFloorInchargeScope,
  loadBodyshopFloorInchargeScope,
  type BodyshopFloorInchargeScope,
} from '../../lib/bodyshopFloorInchargeScope'
import {
  boardSections,
  boardTiles,
  cardNext,
  cardTimeText,
  cardTiming,
  cardWho,
  holdText,
  reinspectionDone,
  reinspectionRows,
  rowMatches,
  type FloorBoardRow,
  type ReinspectionCar,
  type FloorShow,
} from '../../lib/bodyshopFloor/floorBoardApp'
import { formatRegNumber } from '../../lib/bodyshopSteps/trackerApp'
import { Button, C, Chip, Pill, TopBar, U } from '../../components/bodyshopTracker/ui'
import type { ChipTone } from '../../lib/bodyshopSteps/trackerApp'

const TIMING_PILL: Record<string, { label: string; tone: ChipTone }> = {
  overdue: { label: 'Overdue', tone: 'late' },
  due_soon: { label: 'Due soon', tone: 'warn' },
  on_time: { label: 'On time', tone: 'ok' },
}

export default function FloorBoardScreen() {
  return <FloorBoardView stage={null} />
}

export function FloorBoardView({ stage }: { stage: FloorStageModule | null }) {
  const [rows, setRows] = useState<FloorBoardRow[] | null>([])
  const [scope, setScope] = useState<BodyshopFloorInchargeScope | null>(null)
  const [myEmpCode, setMyEmpCode] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [show, setShow] = useState<FloorShow>('all')
  // "Ready for re-inspection": every car at step 6, so the floor incharge can do the re-inspection and move it to the invoice
  const riList = stage?.key === 'ready_ri'
  const [riCars, setRiCars] = useState<ReinspectionCar[]>([])
  const [query, setQuery] = useState('')

  const load = useCallback(async () => {
    try {
      const [board, sc, me, ri] = await Promise.all([
        fetchFloorBoard(),
        loadBodyshopFloorInchargeScope(),
        fetchMyEmployeeCode(),
        riList ? fetchReinspectionQueue() : Promise.resolve([] as ReinspectionCar[]),
      ])
      setRows(board)
      setRiCars(ri)
      setScope(sc)
      setMyEmpCode(me)
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load the floor board.')
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [riList])

  useFocusEffect(useCallback(() => { void load() }, [load]))

  const myRows = useMemo(() => {
    const all = rows ?? []
    const onFloor = scope ? all.filter((r) => carMatchesBodyshopFloorInchargeScope(r.bodyshop_floor, r.status.incharge?.code, scope)) : all
    return stage ? rowsAtStage(onFloor, stage.key) : onFloor
  }, [rows, scope, stage])
  const tiles = useMemo(() => boardTiles(myRows), [myRows])
  const myCode = scope?.employeeCode ?? null
  const shown = useMemo(() => myRows.filter((r) => rowMatches(r, show, query, myCode)), [myRows, show, query, myCode])
  const sections = useMemo(() => boardSections(shown).map((s) => ({ ...s, data: s.rows })), [shown])
  const floorName = scope?.lockedBodyshopFloor && !scope.isAdmin ? ` · ${scope.lockedBodyshopFloor}` : ''
  const riShown = useMemo(
    () => (riList ? reinspectionRows(riCars, query, scope && !scope.isAdmin ? scope.lockedBodyshopFloor ?? null : null) : []),
    [riList, riCars, query, scope],
  )
  const title = stage ? stage.title : 'Floor board'
  // a stage list counts its own cars; the whole board counts cars still on the floor
  const carCount = stage ? myRows.length : tiles.total

  if (loading) {
    return (
      <SafeAreaView style={U.screen} edges={['top']}>
        <TopBar title={title} />
        <View style={U.center}><ActivityIndicator size="large" color={C.primary} /></View>
      </SafeAreaView>
    )
  }

  if (rows === null) {
    return (
      <SafeAreaView style={U.screen} edges={['top']}>
        <TopBar title={title} />
        <View style={U.center}>
          <Text style={[U.body, { textAlign: 'center' }]}>The floor board works once the new floor update is installed on the server.</Text>
        </View>
      </SafeAreaView>
    )
  }

  return (
    <SafeAreaView style={U.screen} edges={['top']}>
      <TopBar title={`${title}${floorName}`} right={<Text style={U.hint}>{carCount === 1 ? '1 car' : `${carCount} cars`}</Text>} />
      <SectionList
        sections={sections}
        keyExtractor={(r) => String(r.repair_card_id)}
        stickySectionHeadersEnabled={false}
        contentContainerStyle={{ padding: 16, gap: 8, paddingBottom: 32 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load() }} />}
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={
          <View style={{ gap: 10, marginBottom: 4 }}>
            {stage ? <Text style={U.hint}>{stage.doing}</Text> : (
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <Tile n={tiles.waiting} label="Need a team" tone={tiles.waiting ? 'warn' : 'muted'} onPress={() => router.push('/(tabs)/bodyshop-floor-team')} />
              <Tile n={tiles.qc} label="Ready for QC" tone={tiles.qc ? 'info' : 'muted'} />
              <Tile n={tiles.late} label="Overdue" tone={tiles.late ? 'late' : 'muted'} onPress={() => setShow(show === 'late' ? 'all' : 'late')} />
              <Tile n={tiles.hold} label="On hold" tone={tiles.hold ? 'warn' : 'muted'} onPress={() => setShow(show === 'hold' ? 'all' : 'hold')} />
            </View>
            )}
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder="Search reg no., job card or worker"
              placeholderTextColor={C.text3}
              autoCorrect={false}
              clearButtonMode="while-editing"
              style={{ minHeight: 48, borderWidth: 1, borderColor: C.border, borderRadius: 10, backgroundColor: '#fff', paddingHorizontal: 14, fontSize: 16, color: C.ink }}
              accessibilityLabel="Search the floor"
            />
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
              <Chip label="All" selected={show === 'all'} onPress={() => setShow('all')} />
              {myCode ? <Chip label="My cars" selected={show === 'mine'} onPress={() => setShow('mine')} /> : null}
              <Chip label={`Overdue ${tiles.late}`} selected={show === 'late'} onPress={() => setShow('late')} />
              <Chip label={`On hold ${tiles.hold}`} selected={show === 'hold'} onPress={() => setShow('hold')} />
            </ScrollView>
            {error ? <Text style={[U.hint, { color: C.late }]}>{error}</Text> : null}
            {riList ? (
              <View style={{ gap: 8 }}>
                <Text style={{ fontSize: 13, fontWeight: '800', color: C.text3, letterSpacing: 0.6, marginTop: 6, textTransform: 'uppercase' }}>
                  Step 6 · waiting for re-inspection · {riShown.length}
                </Text>
                <Text style={U.hint}>Open a car, record the re-inspection, then move it to step 7 (invoice).</Text>
                {riShown.length ? riShown.map((c) => <ReinspectionRow key={c.id} car={c} />) : (
                  <View style={[U.card, { alignItems: 'center' }]}><Text style={U.body}>No car is waiting for re-inspection.</Text></View>
                )}
                <Text style={{ fontSize: 13, fontWeight: '800', color: C.text3, letterSpacing: 0.6, marginTop: 10, textTransform: 'uppercase' }}>
                  Passed QC today · {shown.length}
                </Text>
              </View>
            ) : null}
          </View>
        }
        renderSectionHeader={({ section }) => stage ? null : (
          <Text style={{ fontSize: 13, fontWeight: '800', color: C.text3, letterSpacing: 0.6, marginTop: 10, textTransform: 'uppercase' }}>
            {section.name} · {section.data.length}
          </Text>
        )}
        ListEmptyComponent={
          <View style={[U.card, { alignItems: 'center' }]}>
            <Text style={U.body}>{myRows.length ? 'No cars match.' : stage ? stage.empty : 'No cars on the floor.'}</Text>
          </View>
        }
        renderItem={({ item }) => {
          const role = stage ? myRoleOnStage(item, stage.key, myEmpCode ?? myCode) : null
          const extraRole = stage && !role ? myExtraRoleOnStage(item, stage.key, myEmpCode ?? myCode) : null
          return <BoardRow row={item} myRole={role ?? extraRole} extra={!!extraRole} />
        }}
      />
    </SafeAreaView>
  )
}

/** A step 6 car: opens the re-inspection screen (record it, then "Move to step 7: Make the invoice"). */
function ReinspectionRow({ car }: { car: ReinspectionCar }) {
  const done = reinspectionDone(car)
  return (
    <TouchableOpacity
      onPress={() => router.push({ pathname: '/bodyshop-finish/[id]', params: { id: String(car.id) } })}
      style={[U.card, { gap: 4 }]}
      accessibilityRole="button"
      accessibilityLabel={`${formatRegNumber(car.reg_number)}, ${done ? 're-inspection done, move to invoice' : 'waiting for re-inspection'}`}
    >
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <Text style={{ fontSize: 17, fontWeight: '800', color: C.ink }}>{formatRegNumber(car.reg_number)}</Text>
        <Pill label={done ? 'Re-inspected' : 'Waiting'} tone={done ? 'ok' : 'warn'} />
      </View>
      <Text style={U.hint}>
        {[car.customer_name, car.bodyshop_floor, done ? `Done by ${car.reinspection_by ?? '—'} · next: move to invoice` : 'Next: re-inspection'].filter(Boolean).join(' · ')}
      </Text>
    </TouchableOpacity>
  )
}

function Tile({ n, label, tone, onPress }: { n: number; label: string; tone: ChipTone; onPress?: () => void }) {
  const fg = tone === 'late' ? C.late : tone === 'warn' ? C.warn : tone === 'info' ? C.primary : C.text3
  return (
    <TouchableOpacity
      onPress={onPress}
      disabled={!onPress}
      style={[U.card, { flex: 1, padding: 10, gap: 2, alignItems: 'flex-start' }]}
      accessibilityRole={onPress ? 'button' : 'text'}
      accessibilityLabel={`${n} ${label}`}
    >
      <Text style={{ fontSize: 22, fontWeight: '800', color: fg }}>{n}</Text>
      <Text style={[U.hint, { fontSize: 12 }]} numberOfLines={2}>{label}</Text>
    </TouchableOpacity>
  )
}

function BoardRow({ row, myRole, extra = false }: { row: FloorBoardRow; myRole: string | null; extra?: boolean }) {
  const st = row.status
  const hold = holdText(st)
  const timing = cardTiming(st)
  const pill = hold ? { label: hold, tone: 'warn' as ChipTone } : st.column === 'ready_ri' ? { label: 'Passed', tone: 'ok' as ChipTone } : timing ? TIMING_PILL[timing] : null
  const time = cardTimeText(st)
  const late = !hold && timing === 'overdue'
  return (
    <TouchableOpacity
      onPress={() => myRole && row.job_card_no
        ? router.push({ pathname: '/bodyshop-floor-job', params: { jc: row.job_card_no, role: myRole, ...(extra ? { extra: '1' } : {}) } })
        : router.push({ pathname: '/bodyshop-floor-board/[id]', params: { id: String(row.repair_card_id) } })}
      style={[U.card, { gap: 4 }, late && { borderLeftWidth: 4, borderLeftColor: C.late }]}
      accessibilityRole="button"
      accessibilityLabel={`${formatRegNumber(row.reg_number)}, ${cardWho(st)}`}
    >
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <Text style={{ fontSize: 17, fontWeight: '800', color: C.ink }}>{formatRegNumber(row.reg_number)}</Text>
        {pill ? <Pill label={pill.label} tone={pill.tone} /> : null}
      </View>
      <Text style={[U.body, { fontWeight: '600', color: C.ink }]} numberOfLines={1}>
        {cardWho(st)}{time ? <Text style={[U.hint, late && { color: C.late, fontWeight: '700' }]}>{`  ·  ${time}`}</Text> : null}
      </Text>
      <Text style={U.hint} numberOfLines={2}>{cardNext(st, row.payment_type)}</Text>
      {myRole ? (
        <Text style={{ fontSize: 14, fontWeight: '700', color: C.primary }}>
          {extra ? 'You are an extra worker · tap to add photos' : 'Your job · tap to add photos or mark Done'}
        </Text>
      ) : null}
      {st.column === 'waiting_team' ? (
        <View style={{ marginTop: 4 }}>
          <Button
            kind="primary"
            label="Assign team"
            onPress={() => router.push({ pathname: '/(tabs)/bodyshop-floor-team', params: { card: String(row.repair_card_id) } })}
          />
        </View>
      ) : null}
    </TouchableOpacity>
  )
}
