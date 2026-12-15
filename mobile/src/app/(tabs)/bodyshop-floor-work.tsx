import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Image,
  KeyboardAvoidingView,
  Platform,
  AppState,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native'
import { MaterialIcons } from '@expo/vector-icons'
import {
  captureMultipleWorkPhotosFromCamera,
  pickMultipleWorkPhotosFromGallery,
} from '../../lib/workPhotoCapture'
import { useFocusEffect, useLocalSearchParams } from 'expo-router'
import { StaffScreenShell } from '../../components/staff/StaffScreenShell'
import { StaffRefreshButton } from '../../components/staff/StaffRefreshButton'
import { OptimisticActionErrorBar } from '../../components/OptimisticActionErrorBar'
import { useOptimisticAction } from '../../hooks/useOptimisticAction'
import { supabase } from '../../lib/supabase'
import { getLinkedEmployeeContext } from '../../lib/api/bodyshopFloorWorkContext'
import { loadBodyshopFloorInchargeScope } from '../../lib/bodyshopFloorInchargeScope'
import {
  filterFloorWorkTasksForInchargeFloor,
  shouldUseFloorWorkAdminOverview,
} from '../../lib/bodyshopFloorWork/inchargeOverview'
import {
  fetchBodyshopAssignmentsForEmployee,
  fetchBodyshopSupportAssignmentsForEmployee,
} from '../../lib/api/bodyshopFloorWorkAssignments'
import {
  attachQcStatusToVehicleMeta,
  fetchRepairCardVehicleByJcs,
} from '../../lib/api/bodyshopFloorWorkVehicles'
import {
  floorWorkVehicleSubtitle,
  floorWorkVehicleTitle,
  floorWorkStandingLine,
  buildFloorWorkMonthFilterOptions,
  istYearMonthFromIso,
  sortFloorWorkTasksByFloorDayRecency,
  floorWorkVehicleHasCompleteReg,
  floorWorkJobCardLookupKeys,
  currentIstYearMonth,
  floorWorkVehicleAgeSummary,
  type FloorWorkVehicleMeta,
} from '../../lib/bodyshopFloorWork/display'
import {
  buildAssignmentRowByJobCard,
  canSubmitFloorWorkTask,
  canUploadFloorWorkPhotos,
  isFloorWorkTaskAtActivePipelineStep,
  isFloorWorkTaskStepCompleted,
  isFloorWorkTaskVisible,
  isWorkerQcTurn,
  resolveCanonicalAssignmentRowForJobCard,
} from '../../lib/bodyshopFloorWork/pipeline'
import {
  fetchWorkerRoleQcForJobCards,
  saveWorkerRoleQcFromFloorWork,
  type WorkerQcDecision,
} from '../../lib/api/bodyshopFloorWorkerRoleQc'
import { isWorkerSelfQcRole, type WorkerRoleQcMap } from '../../lib/bodyshopFloorWork/workerRoleQc'
import { filterTasksByFloorWorkGoLive } from '../../lib/bodyshopFloorWork/eligibility'
import { completeBodyshopFloorWorkRoleOnAssignment } from '../../lib/api/bodyshopFloorWorkPipeline'
import { humanizeStaffAuthError } from '../../lib/staffAuthErrors'
import {
  buildAdminFloorWorkerRoster,
  fetchAdminRosterPeople,
  fetchAllActiveBodyshopAssignmentRows,
  type AdminFloorWorkerCard,
  type AdminRosterPerson,
} from '../../lib/api/bodyshopFloorWorkerHome'
import {
  BODYSHOP_FLOOR_WORK_ROLE_LABELS,
  listAllWorkTasksForAdmin,
  listWorkTasksForEmployee,
  workTaskEmployeeCode,
  type BodyshopFloorWorkTask,
} from '../../lib/bodyshopFloorWork/roles'

function normFloorEmployeeCode(raw: string | null | undefined): string {
  return String(raw ?? '').trim().toUpperCase()
}

function formatJobCardAssignments(slots: BodyshopFloorWorkTask[] | undefined, jobCardNumber: string): string {
  const list = [...(slots ?? [])].sort((a, b) => a.floorRole.localeCompare(b.floorRole))
  if (list.length === 0) return 'Assigned: —'
  const parts = list.map((t) => {
    const role = BODYSHOP_FLOOR_WORK_ROLE_LABELS[t.floorRole]
    const who = t.employeeName?.trim() || t.assignedEmployeeCode || '—'
    return `${role}: ${who}${t.isSupport ? ' (support)' : ''}`
  })
  return parts.join(' · ')
}

function employeeTasksOnJobCard(
  tasks: BodyshopFloorWorkTask[],
  jobCardNumber: string,
  employeeCode: string,
): BodyshopFloorWorkTask[] {
  const code = normFloorEmployeeCode(employeeCode)
  return tasks.filter(
    (t) => t.jobCardNumber === jobCardNumber && normFloorEmployeeCode(t.assignedEmployeeCode) === code,
  )
}

/** Worker finished all their slots on this job card (Dentor / Painter lane Done). */
function isWorkerVehicleStepDone(
  jobCardNumber: string,
  workerTasks: BodyshopFloorWorkTask[],
  assignmentByJc: Record<string, Record<string, unknown>>,
): boolean {
  const row = assignmentByJc[jobCardNumber]
  const onJc = workerTasks.filter((t) => t.jobCardNumber === jobCardNumber)
  if (onJc.length === 0) return false
  return onJc.every((t) => isFloorWorkTaskStepCompleted(t, row))
}
import {
  bodyshopFloorWorkTodayIstDate,
  workLogMapKey,
  type BodyshopFloorRoleDailyLogRow,
} from '../../lib/bodyshopFloorRoleWorkLog'
import {
  fetchAllFloorWorkPhotosForJobCardKeys,
  fetchRoleDailyLogPhotos,
  fetchRoleDailyLogsForDate,
  openRoleDailyLogPhoto,
  resolveRoleLogPhotoPreviewUrl,
  syncFloorWorkPhotosToDrive,
  uploadRoleDailyLogPhotoFromUri,
  upsertRoleDailyLog,
} from '../../lib/api/bodyshopFloorRoleWorkLog'
import type { BodyshopFloorRoleDailyLogPhotoRow } from '../../lib/bodyshopFloorRoleWorkLog'
import {
  enqueueFloorWorkDriveAutoSync,
  floorWorkPhotoNeedsDriveSync,
  kickFloorWorkDriveAutoSync,
  subscribeFloorWorkDriveAutoSync,
} from '../../lib/api/floorWorkDriveSyncQueue'
import { ensureFloorJobOrder } from '../../lib/api/bodyshopFloorJobOrder'

function mergeFloorWorkDrivePhotoRows(
  prev: BodyshopFloorRoleDailyLogPhotoRow[],
  synced: BodyshopFloorRoleDailyLogPhotoRow[],
): BodyshopFloorRoleDailyLogPhotoRow[] {
  if (synced.length === 0) return prev
  const byId = new Map(synced.map((p) => [p.id, p]))
  return prev.map((p) => byId.get(p.id) ?? p)
}

type VehicleOutcomeFilter = 'all' | 'pending' | 'done'

function FloorWorkStatsThree({
  total,
  pending,
  done,
  compact,
  activeFilter,
  onFilterPress,
}: {
  total: number
  pending: number
  done: number
  compact?: boolean
  activeFilter?: VehicleOutcomeFilter
  onFilterPress?: (filter: VehicleOutcomeFilter) => void
}) {
  const cells: Array<{ key: VehicleOutcomeFilter; label: string; value: number }> = [
    { key: 'all', label: 'Total', value: total },
    { key: 'pending', label: 'Pending', value: pending },
    { key: 'done', label: 'Done', value: done },
  ]
  return (
    <View style={[S.statsThreeRow, compact && S.statsThreeRowCompact]}>
      {cells.map(({ key, label, value }) => {
        const active = onFilterPress != null && activeFilter === key
        const inner = (
          <>
            <Text style={[S.statsThreeL, active && S.statsThreeLActive]}>{label}</Text>
            <Text style={[S.statsThreeN, active && S.statsThreeNActive]}>{value}</Text>
          </>
        )
        if (!onFilterPress) {
          return (
            <View key={key} style={S.statsThreeCell}>
              {inner}
            </View>
          )
        }
        return (
          <TouchableOpacity
            key={key}
            style={[S.statsThreeCell, S.statsThreeCellBtn, active && S.statsThreeCellActive]}
            onPress={() => onFilterPress(active ? 'all' : key)}
            activeOpacity={0.75}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            accessibilityLabel={`Show ${label.toLowerCase()} vehicles, ${value}`}
          >
            {inner}
          </TouchableOpacity>
        )
      })}
    </View>
  )
}

function AdminFloorTeamRoster({
  cards,
  loading,
  error,
  onSelect,
}: {
  cards: AdminFloorWorkerCard[] | null
  loading: boolean
  error: string | null
  onSelect: (person: AdminFloorWorkerCard) => void
}) {
  const monthLabel = cards?.[0]?.monthLabel
  const groups: Array<'Denters' | 'Painters'> = ['Denters', 'Painters']
  return (
    <ScrollView contentContainerStyle={S.rosterScroll}>
      <Text style={S.rosterIntro}>
        Tap a team member to see their vehicles and pipeline step — same as web admin floor work.
        {monthLabel ? ` · ${monthLabel}` : ''}
      </Text>
      {loading && cards === null ? (
        <ActivityIndicator color="#2a4cd0" style={{ marginVertical: 16 }} />
      ) : null}
      {error ? <Text style={S.rosterError}>{error}</Text> : null}
      {groups.map((group) => {
        const people = (cards ?? []).filter((card) => card.groupLabel === group)
        if (!loading && people.length === 0) return null
        return (
          <View key={group} style={S.rosterGroup}>
            <Text style={S.rosterGroupTitle}>{group}</Text>
            {people.map((person) => (
              <TouchableOpacity
                key={person.employeeCode}
                onPress={() => onSelect(person)}
                style={S.rosterCard}
                activeOpacity={0.85}
              >
                <Text style={S.rosterName}>{person.employeeName}</Text>
                <Text style={S.rosterMeta}>
                  {person.roleLabel} · {person.employeeCode}
                </Text>
                <FloorWorkStatsThree
                  total={person.vehiclesTotal}
                  pending={person.vehiclesPending}
                  done={person.vehiclesDone}
                  compact
                />
                <Text style={S.rosterTapHint}>View work →</Text>
              </TouchableOpacity>
            ))}
          </View>
        )
      })}
      {!loading && (cards?.length ?? 0) === 0 && !error ? (
        <Text style={S.emptyText}>No active denters or painters in Employee Master.</Text>
      ) : null}
    </ScrollView>
  )
}

function FilterChip({
  label,
  count,
  active,
  onPress,
  tone = 'default',
}: {
  label: string
  count?: number
  active: boolean
  onPress: () => void
  tone?: 'default' | 'accent'
}) {
  return (
    <TouchableOpacity
      onPress={onPress}
      style={[
        S.filterChip,
        active && (tone === 'accent' ? S.filterChipAccentActive : S.filterChipActive),
      ]}
    >
      <Text style={[S.filterChipText, active && S.filterChipTextActive]}>
        {label}
        {count !== undefined ? ` (${count})` : ''}
      </Text>
    </TouchableOpacity>
  )
}

export default function BodyshopFloorWorkScreen() {
  const today = bodyshopFloorWorkTodayIstDate()
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [employeeCode, setEmployeeCode] = useState('')
  const [employeeName, setEmployeeName] = useState<string | null>(null)
  const [tasks, setTasks] = useState<BodyshopFloorWorkTask[]>([])
  const [logsByKey, setLogsByKey] = useState<Record<string, BodyshopFloorRoleDailyLogRow>>({})
  const [selected, setSelected] = useState<BodyshopFloorWorkTask | null>(null)
  const [note, setNote] = useState('')
  const [photoUris, setPhotoUris] = useState<Array<{ uri: string; mime?: string }>>([])
  const [savedPhotos, setSavedPhotos] = useState<BodyshopFloorRoleDailyLogPhotoRow[]>([])
  const [photoThumbs, setPhotoThumbs] = useState<Record<number, string>>({})
  const [vehicleByJc, setVehicleByJc] = useState<Record<string, FloorWorkVehicleMeta>>({})
  const [saving, setSaving] = useState(false)
  const [uploadingPhotos, setUploadingPhotos] = useState(false)
  const [isAdminOverview, setIsAdminOverview] = useState(false)
  const [selectedAdminEmployee, setSelectedAdminEmployee] = useState<AdminFloorWorkerCard | null>(null)
  const [adminRosterPeople, setAdminRosterPeople] = useState<AdminRosterPerson[]>([])
  const [adminRosterLoading, setAdminRosterLoading] = useState(false)
  const [adminRosterError, setAdminRosterError] = useState<string | null>(null)
  const [adminPrimaryRows, setAdminPrimaryRows] = useState<Record<string, unknown>[]>([])
  const [adminSupportRows, setAdminSupportRows] = useState<Record<string, unknown>[]>([])
  const [assignmentMonthFilter, setAssignmentMonthFilter] = useState(() =>
    currentIstYearMonth(bodyshopFloorWorkTodayIstDate()),
  )
  const [vehicleOutcomeFilter, setVehicleOutcomeFilter] = useState<VehicleOutcomeFilter>('all')
  const [assignmentByJc, setAssignmentByJc] = useState<Record<string, Record<string, unknown>>>({})
  const [workerAssignedSlotCount, setWorkerAssignedSlotCount] = useState(0)
  const [allVehiclePhotos, setAllVehiclePhotos] = useState<BodyshopFloorRoleDailyLogPhotoRow[]>([])
  const [loadingAllPhotos, setLoadingAllPhotos] = useState(false)
  const [allPhotosError, setAllPhotosError] = useState<string | null>(null)
  const [loadingMoreMeta, setLoadingMoreMeta] = useState(false)
  const [workerQcFailReason, setWorkerQcFailReason] = useState('')
  const [roleQcByJc, setRoleQcByJc] = useState<Record<string, WorkerRoleQcMap>>({})
  const optimistic = useOptimisticAction()
  const metaLoadedJcsRef = useRef<Set<string>>(new Set())

  // Deep link sent by the My jobs today screen (Done ✓): open that car's job directly.
  const linkParams = useLocalSearchParams<{ jc?: string; role?: string }>()
  const linkedRef = useRef<string | null>(null)
  useEffect(() => {
    const jc = String(linkParams.jc ?? '').trim().toUpperCase()
    const role = String(linkParams.role ?? '').trim().toUpperCase()
    const key = `${jc}|${role}`
    if (!jc || linkedRef.current === key || tasks.length === 0) return
    const hit = tasks.find((t) => t.jobCardNumber.trim().toUpperCase() === jc && (!role || t.floorRole === role))
    if (hit) {
      linkedRef.current = key
      setSelected(hit)
    }
  }, [linkParams.jc, linkParams.role, tasks])
  const assignmentMonthFilterRef = useRef(assignmentMonthFilter)
  assignmentMonthFilterRef.current = assignmentMonthFilter
  const adminMonthFilterBootRef = useRef(false)

  const monthFilterOptions = useMemo(() => buildFloorWorkMonthFilterOptions(today, 5), [today])

  const adminRoster = useMemo(() => {
    if (!isAdminOverview || adminRosterPeople.length === 0) return null
    return buildAdminFloorWorkerRoster(
      assignmentMonthFilter,
      adminRosterPeople,
      adminPrimaryRows,
      adminSupportRows,
    )
  }, [
    isAdminOverview,
    adminRosterPeople,
    adminPrimaryRows,
    adminSupportRows,
    assignmentMonthFilter,
  ])

  const tasksByJobCard = useMemo(() => {
    const map = new Map<string, BodyshopFloorWorkTask[]>()
    for (const t of tasks) {
      const list = map.get(t.jobCardNumber) ?? []
      list.push(t)
      map.set(t.jobCardNumber, list)
    }
    return map
  }, [tasks])

  const adminEmployeeScopedTasks = useMemo(() => {
    if (!isAdminOverview || !selectedAdminEmployee) return tasks
    if (adminPrimaryRows.length > 0 || adminSupportRows.length > 0) {
      return listWorkTasksForEmployee(
        selectedAdminEmployee.employeeCode,
        adminPrimaryRows,
        adminSupportRows,
      )
    }
    const code = selectedAdminEmployee.employeeCode
    return tasks.filter((t) => normFloorEmployeeCode(t.assignedEmployeeCode) === code)
  }, [tasks, isAdminOverview, selectedAdminEmployee, adminPrimaryRows, adminSupportRows])

  const tasksForList = isAdminOverview && selectedAdminEmployee ? adminEmployeeScopedTasks : tasks

  const monthFilteredTasks = useMemo(() => {
    if (assignmentMonthFilter === 'all') return tasksForList
    return tasksForList.filter((t) => {
      const ym =
        istYearMonthFromIso(vehicleByJc[t.jobCardNumber]?.floorSinceAt)
        ?? istYearMonthFromIso(t.assignedAt)
      return ym === assignmentMonthFilter
    })
  }, [tasksForList, assignmentMonthFilter, vehicleByJc])

  const sortedMonthTasks = useMemo(() => {
    const withReg = monthFilteredTasks.filter((t) =>
      floorWorkVehicleHasCompleteReg(t.jobCardNumber, vehicleByJc[t.jobCardNumber]),
    )
    return sortFloorWorkTasksByFloorDayRecency(withReg, vehicleByJc, today)
  }, [monthFilteredTasks, vehicleByJc, today])

  const vehicleStepPendingForAdmin = useCallback(
    (jobCardNumber: string, employeeCode?: string | null) => {
      const row = assignmentByJc[jobCardNumber]
      const slots = employeeCode
        ? employeeTasksOnJobCard(adminEmployeeScopedTasks, jobCardNumber, employeeCode)
        : tasks.filter((t) => t.jobCardNumber === jobCardNumber)
      if (slots.length === 0) return true
      return slots.some((t) => !isFloorWorkTaskStepCompleted(t, row))
    },
    [assignmentByJc, adminEmployeeScopedTasks, tasks],
  )

  const roleQcForJc = useCallback((jc: string) => roleQcByJc[jc] ?? {}, [roleQcByJc])
  const repairCardQcForJc = useCallback((jc: string) => vehicleByJc[jc]?.qcStatus, [vehicleByJc])

  const visibleTasks = useMemo(() => {
    // Workers need full assignment history for Done / Pending counts and filters.
    if (!isAdminOverview) return sortedMonthTasks
    return sortedMonthTasks
  }, [sortedMonthTasks, isAdminOverview])

  const visibleListTasks = useMemo(() => {
    if (!isAdminOverview) {
      const ordered: BodyshopFloorWorkTask[] = []
      const seen = new Set<string>()
      for (const t of visibleTasks) {
        if (seen.has(t.jobCardNumber)) continue
        seen.add(t.jobCardNumber)
        const onJc = tasks.filter((x) => x.jobCardNumber === t.jobCardNumber)
        const row = assignmentByJc[t.jobCardNumber]
        const pick =
          onJc.find((x) =>
            isWorkerQcTurn(x, row, roleQcForJc(x.jobCardNumber), repairCardQcForJc(x.jobCardNumber)),
          )
          ?? onJc.find((x) => isFloorWorkTaskAtActivePipelineStep(x, row))
          ?? onJc.find((x) => !isFloorWorkTaskStepCompleted(x, row))
          ?? onJc.find((x) => isFloorWorkTaskStepCompleted(x, row))
          ?? onJc[0]
        if (pick) ordered.push(pick)
      }
      return ordered
    }
    if (!isAdminOverview || !selectedAdminEmployee) return visibleTasks
    const code = selectedAdminEmployee.employeeCode
    const ordered: BodyshopFloorWorkTask[] = []
    const seen = new Set<string>()
    for (const t of visibleTasks) {
      if (seen.has(t.jobCardNumber)) continue
      seen.add(t.jobCardNumber)
      const onJc = employeeTasksOnJobCard(adminEmployeeScopedTasks, t.jobCardNumber, code)
      if (onJc.length === 0) continue
      const row = assignmentByJc[t.jobCardNumber]
      const pick =
        onJc.find((x) =>
          isWorkerQcTurn(x, row, roleQcForJc(x.jobCardNumber), repairCardQcForJc(x.jobCardNumber)),
        )
        ?? onJc.find((x) => isFloorWorkTaskAtActivePipelineStep(x, row))
        ?? onJc.find((x) => !isFloorWorkTaskStepCompleted(x, row))
        ?? onJc[0]
      ordered.push(pick)
    }
    return ordered
  }, [
    visibleTasks,
    isAdminOverview,
    selectedAdminEmployee,
    adminEmployeeScopedTasks,
    assignmentByJc,
    roleQcForJc,
    repairCardQcForJc,
    tasks,
    visibleTasks,
  ])

  useEffect(() => {
    setVehicleOutcomeFilter('all')
  }, [selectedAdminEmployee?.employeeCode, assignmentMonthFilter, isAdminOverview, employeeCode])

  const workerTaskStats = useMemo(() => {
    if (isAdminOverview) return null
    let pending = 0
    let done = 0
    for (const t of visibleListTasks) {
      if (isWorkerVehicleStepDone(t.jobCardNumber, tasks, assignmentByJc)) done += 1
      else pending += 1
    }
    return { total: visibleListTasks.length, pending, done }
  }, [isAdminOverview, visibleListTasks, tasks, assignmentByJc])

  const listTasksForFlatList = useMemo(() => {
    if (vehicleOutcomeFilter === 'all') return visibleListTasks
    if (isAdminOverview && selectedAdminEmployee) {
      const code = selectedAdminEmployee.employeeCode
      return visibleListTasks.filter((t) => {
        const isPending = vehicleStepPendingForAdmin(t.jobCardNumber, code)
        return vehicleOutcomeFilter === 'pending' ? isPending : !isPending
      })
    }
    if (!isAdminOverview) {
      return visibleListTasks.filter((t) => {
        const isPending = !isWorkerVehicleStepDone(t.jobCardNumber, tasks, assignmentByJc)
        return vehicleOutcomeFilter === 'pending' ? isPending : !isPending
      })
    }
    return visibleListTasks
  }, [
    visibleListTasks,
    vehicleOutcomeFilter,
    isAdminOverview,
    selectedAdminEmployee,
    vehicleStepPendingForAdmin,
    isAdminOverview,
    assignmentByJc,
    tasks,
  ])

  const pagedTasks = listTasksForFlatList

  const adminEmployeeVehicleStats = useMemo(() => {
    if (!isAdminOverview || !selectedAdminEmployee) return null
    const code = selectedAdminEmployee.employeeCode
    let total = 0
    let pending = 0
    let done = 0
    const seen = new Set<string>()
    for (const t of sortedMonthTasks) {
      if (seen.has(t.jobCardNumber)) continue
      if (employeeTasksOnJobCard(adminEmployeeScopedTasks, t.jobCardNumber, code).length === 0) continue
      seen.add(t.jobCardNumber)
      total += 1
      if (vehicleStepPendingForAdmin(t.jobCardNumber, code)) pending += 1
      else done += 1
    }
    return { total, pending, done }
  }, [
    isAdminOverview,
    selectedAdminEmployee,
    sortedMonthTasks,
    adminEmployeeScopedTasks,
    vehicleStepPendingForAdmin,
  ])

  useEffect(() => {
    if (!adminRoster) return
    setSelectedAdminEmployee((prev) => {
      if (!prev) return null
      const fresh = adminRoster.find((c) => c.employeeCode === prev.employeeCode)
      if (!fresh) return prev
      if (
        fresh.vehiclesTotal === prev.vehiclesTotal
        && fresh.vehiclesPending === prev.vehiclesPending
        && fresh.vehiclesDone === prev.vehiclesDone
      ) {
        return prev
      }
      return fresh
    })
  }, [adminRoster])

  const uniqueJcsFromTasks = useCallback((taskList: BodyshopFloorWorkTask[], maxJcs: number) => {
    const seen = new Set<string>()
    const jcs: string[] = []
    for (const t of taskList) {
      if (seen.has(t.jobCardNumber)) continue
      seen.add(t.jobCardNumber)
      jcs.push(t.jobCardNumber)
      if (jcs.length >= maxJcs) break
    }
    return jcs
  }, [])

  const enrichVehicleMetaBatch = useCallback(async (jcs: string[]) => {
    const todo = jcs.filter((jc) => jc && !metaLoadedJcsRef.current.has(jc))
    if (todo.length === 0) return
    setLoadingMoreMeta(true)
    try {
      const batch = await fetchRepairCardVehicleByJcs(todo)
      for (const jc of todo) metaLoadedJcsRef.current.add(jc)
      setVehicleByJc((prev) => ({ ...prev, ...batch }))
    } finally {
      setLoadingMoreMeta(false)
    }
  }, [])

  const load = useCallback(async () => {
    setError(null)
    try {
      const [ctx, inchargeScope] = await Promise.all([
        getLinkedEmployeeContext(),
        loadBodyshopFloorInchargeScope(),
        ensureFloorJobOrder(),
      ])
      const myCode = String(ctx.employeeCode ?? '').trim().toUpperCase()
      const adminOverview = shouldUseFloorWorkAdminOverview(ctx, inchargeScope)
      setIsAdminOverview(adminOverview)
      setEmployeeCode(myCode)
      setEmployeeName(ctx.employeeName)

      let assRows: Record<string, unknown>[] = []
      let supportRows: Record<string, unknown>[] = []
      let taskList: BodyshopFloorWorkTask[] = []

      if (adminOverview) {
        const loaded = await fetchAllActiveBodyshopAssignmentRows()
        assRows = loaded.primaryRows
        supportRows = loaded.supportRows
        const monthYm = assignmentMonthFilterRef.current
        if (monthYm !== 'all') {
          const ym = monthYm
          const inMonth = (row: Record<string, unknown>) =>
            istYearMonthFromIso(String(row.assigned_at ?? row.created_at ?? '')) === ym
          assRows = assRows.filter(inMonth)
          supportRows = supportRows.filter(inMonth)
        }
        taskList = listAllWorkTasksForAdmin(assRows, supportRows)
        setAdminPrimaryRows(assRows)
        setAdminSupportRows(supportRows)
      } else if (myCode) {
        setAdminPrimaryRows([])
        setAdminSupportRows([])
        assRows = await fetchBodyshopAssignmentsForEmployee(myCode)
        supportRows = await fetchBodyshopSupportAssignmentsForEmployee(myCode)
        taskList = listWorkTasksForEmployee(myCode, assRows, supportRows)
      } else {
        throw new Error('No employee linked to your login.')
      }

      const assignmentMap = buildAssignmentRowByJobCard(assRows)
      if (!adminOverview) {
        setWorkerAssignedSlotCount(taskList.length)
      } else {
        setWorkerAssignedSlotCount(0)
      }
      const assignmentJcs = Array.from(
        new Set((assRows ?? []).map((r) => String(r.job_card_number ?? '').trim().toUpperCase()).filter(Boolean)),
      )
      let minimal: Record<string, FloorWorkVehicleMeta> = {}
      const allJcs = Array.from(
        new Set([...assignmentJcs, ...taskList.map((t) => t.jobCardNumber)]),
      )
      if (allJcs.length > 0) {
        minimal = await fetchRepairCardVehicleByJcs(allJcs)
        minimal = await attachQcStatusToVehicleMeta(minimal, allJcs)
      }
      let qcByJc: Record<string, WorkerRoleQcMap> = {}
      try {
        qcByJc = await fetchWorkerRoleQcForJobCards(allJcs)
      } catch {
        qcByJc = {}
      }
      setRoleQcByJc(qcByJc)
      taskList = filterTasksByFloorWorkGoLive(taskList, minimal, assignmentMap)
      if (adminOverview && inchargeScope.lockedBodyshopFloor && !inchargeScope.isAdmin) {
        taskList = filterFloorWorkTasksForInchargeFloor(
          taskList,
          minimal,
          inchargeScope.lockedBodyshopFloor,
        )
      }

      setAssignmentByJc(assignmentMap)
      setTasks(taskList)

      metaLoadedJcsRef.current = new Set(allJcs)
      setVehicleByJc(allJcs.length > 0 ? minimal : {})
      if (!adminOverview) {
        const logJcKeys = allJcs.length > 0 ? allJcs : taskList.map((t) => t.jobCardNumber)
        try {
          const logs = await fetchRoleDailyLogsForDate(today, logJcKeys.length > 0 ? logJcKeys : undefined)
          const lmap: Record<string, BodyshopFloorRoleDailyLogRow> = {}
          for (const row of logs) {
            lmap[workLogMapKey(row.job_card_number, row.floor_role, row.employee_code, row.is_support)] = row
          }
          setLogsByKey(lmap)
        } catch {
          setLogsByKey({})
        }
      } else {
        setLogsByKey({})
      }

      if (adminOverview) {
        setAdminRosterLoading(true)
        setAdminRosterError(null)
        void fetchAdminRosterPeople()
          .then((people) => {
            setAdminRosterPeople(people)
            setSelectedAdminEmployee((prev) => {
              if (!prev) return null
              const cards = buildAdminFloorWorkerRoster('all', people, assRows, supportRows)
              return cards.find((c) => c.employeeCode === prev.employeeCode) ?? null
            })
          })
          .catch((e) => {
            setAdminRosterPeople([])
            setAdminRosterError(e instanceof Error ? e.message : 'Could not load floor team')
          })
          .finally(() => {
            setAdminRosterLoading(false)
          })
      } else {
        setAdminRosterPeople([])
        setAdminRosterError(null)
        setSelectedAdminEmployee(null)
      }
    } catch (e) {
      const raw = e instanceof Error ? e.message : 'Load failed'
      setError(humanizeStaffAuthError(raw))
    }
  }, [today, enrichVehicleMetaBatch, uniqueJcsFromTasks])

  useEffect(() => {
    setLoading(true)
    void load().finally(() => setLoading(false))
  }, [load])

  useEffect(() => {
    if (!isAdminOverview) {
      adminMonthFilterBootRef.current = false
      return
    }
    if (!adminMonthFilterBootRef.current) {
      adminMonthFilterBootRef.current = true
      return
    }
    setLoading(true)
    void load().finally(() => setLoading(false))
  }, [assignmentMonthFilter, isAdminOverview, load])

  useEffect(() => {
    if (loading || pagedTasks.length === 0) return
    const jcs = uniqueJcsFromTasks(pagedTasks, pagedTasks.length)
    void enrichVehicleMetaBatch(jcs)
  }, [loading, pagedTasks, uniqueJcsFromTasks, enrichVehicleMetaBatch])

  const onRefresh = useCallback(async () => {
    setRefreshing(true)
    await load()
    setRefreshing(false)
  }, [load])

  const onAssignmentMonthFilterChange = useCallback((value: string) => {
    setAssignmentMonthFilter(value)
  }, [])

  // a string, so later vehicle meta refreshes that give the same keys do not reload the photos
  const selectedPhotoLookupKeys = useMemo(
    () => (selected ? floorWorkJobCardLookupKeys(selected.jobCardNumber, vehicleByJc[selected.jobCardNumber]).join('|') : ''),
    [selected, vehicleByJc],
  )

  useEffect(() => {
    if (!selected) {
      setAllVehiclePhotos([])
      return
    }
    // every floor user sees every team member's photos for the vehicle, not only the incharge
    let cancelled = false
    const keys = selectedPhotoLookupKeys.split('|').filter(Boolean)
    setLoadingAllPhotos(true)
    setAllPhotosError(null)
    void fetchAllFloorWorkPhotosForJobCardKeys(keys)
      .then((photos) => {
        if (!cancelled) setAllVehiclePhotos(photos)
      })
      .catch((e) => {
        if (cancelled) return
        setAllVehiclePhotos([])
        setAllPhotosError(e instanceof Error ? e.message : 'Could not load photos')
      })
      .finally(() => {
        if (!cancelled) setLoadingAllPhotos(false)
      })
    return () => {
      cancelled = true
    }
  }, [selected, selectedPhotoLookupKeys])

  const reloadAdminVehiclePhotos = useCallback(async (task: BodyshopFloorWorkTask) => {
    const meta = vehicleByJc[task.jobCardNumber]
    const keys = floorWorkJobCardLookupKeys(task.jobCardNumber, meta)
    try {
      const photos = await fetchAllFloorWorkPhotosForJobCardKeys(keys)
      setAllVehiclePhotos(photos)
      setAllPhotosError(null)
    } catch (e) {
      setAllPhotosError(e instanceof Error ? e.message : 'Could not load photos')
    }
  }, [vehicleByJc])

  useEffect(() => {
    if (!selected) {
      setNote('')
      setPhotoUris([])
      setSavedPhotos([])
      return
    }
    const slotCode = workTaskEmployeeCode(selected, employeeCode)
    if (!slotCode) {
      setNote('')
      setPhotoUris([])
      setSavedPhotos([])
      return
    }
    const key = workLogMapKey(selected.jobCardNumber, selected.floorRole, slotCode, selected.isSupport)
    setNote(String(logsByKey[key]?.note_text ?? ''))
    setPhotoUris([])
    const logId = logsByKey[key]?.id
    if (!logId) {
      setSavedPhotos([])
      return
    }
    void fetchRoleDailyLogPhotos([logId])
      .then(setSavedPhotos)
      .catch(() => setSavedPhotos([]))
  }, [selected, logsByKey, employeeCode])

  useEffect(() => {
    const photos = [...savedPhotos, ...allVehiclePhotos]
    if (photos.length === 0) {
      setPhotoThumbs({})
      return
    }
    let cancelled = false
    void (async () => {
      const next: Record<number, string> = {}
      await Promise.all(
        photos.map(async (photo) => {
          const url = await resolveRoleLogPhotoPreviewUrl(photo, 3600)
          if (url) next[photo.id] = url
        }),
      )
      if (!cancelled) setPhotoThumbs(next)
    })()
    return () => {
      cancelled = true
    }
  }, [savedPhotos, allVehiclePhotos])

  // the user's own photos for this step are listed separately under "Saved on server"
  const otherVehiclePhotos = useMemo(() => {
    const own = new Set(savedPhotos.map((p) => p.id))
    return allVehiclePhotos.filter((p) => !own.has(p.id))
  }, [savedPhotos, allVehiclePhotos])

  const queueVisibleFloorWorkDriveSync = useCallback(() => {
    if (!selected) return
    const jc = selected.jobCardNumber
    const batch: BodyshopFloorRoleDailyLogPhotoRow[] = [...savedPhotos]
    // other people's pending uploads are retried only from the incharge/admin view, so phones do not race each other
    if (isAdminOverview) batch.push(...allVehiclePhotos)
    const pending = batch.filter(floorWorkPhotoNeedsDriveSync)
    if (pending.length > 0) enqueueFloorWorkDriveAutoSync(pending, jc)
    else kickFloorWorkDriveAutoSync()
  }, [selected, savedPhotos, allVehiclePhotos, isAdminOverview])

  useEffect(() => {
    return subscribeFloorWorkDriveAutoSync((synced) => {
      setSavedPhotos((prev) => mergeFloorWorkDrivePhotoRows(prev, synced))
      setAllVehiclePhotos((prev) => mergeFloorWorkDrivePhotoRows(prev, synced))
    })
  }, [])

  useEffect(() => {
    queueVisibleFloorWorkDriveSync()
  }, [queueVisibleFloorWorkDriveSync])

  useFocusEffect(
    useCallback(() => {
      queueVisibleFloorWorkDriveSync()
    }, [queueVisibleFloorWorkDriveSync]),
  )

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') queueVisibleFloorWorkDriveSync()
    })
    return () => sub.remove()
  }, [queueVisibleFloorWorkDriveSync])

  async function addPhotosFromCamera() {
    await captureMultipleWorkPhotosFromCamera((photo) => {
      setPhotoUris((prev) => [...prev, photo])
    })
  }

  async function addPhotosFromGallery() {
    await pickMultipleWorkPhotosFromGallery((photos) => {
      setPhotoUris((prev) => [...prev, ...photos])
    })
  }

  const totalPhotoCount = photoUris.length + savedPhotos.length

  async function resolveLogUploadContext() {
    if (!selected) return null
    const slotCode = workTaskEmployeeCode(selected, employeeCode)
    if (!slotCode) return null
    const { data: { user } } = await supabase.auth.getUser()
    const [{ data: dealerCodeRaw, error: dealerErr }, { data: myCodeRaw, error: myCodeErr }] = await Promise.all([
      supabase.rpc('my_dealer_code'),
      supabase.rpc('my_employee_code'),
    ])
    if (dealerErr) throw new Error(dealerErr.message)
    if (myCodeErr) throw new Error(myCodeErr.message)
    const dealerCode = String(dealerCodeRaw ?? selected.dealerCode ?? '').trim()
    if (!dealerCode) throw new Error('Dealer code missing')
    const loginEmployeeCode = String(myCodeRaw ?? employeeCode ?? slotCode).trim().toUpperCase()
    const employeeCodeForLog = isAdminOverview ? slotCode : loginEmployeeCode || slotCode
    return {
      slotCode,
      user,
      dealerCode,
      employeeCodeForLog,
      trimmedNote: note.trim(),
    }
  }

  /** Upload current queue; returns total saved photo count for this log. Does not complete the step. */
  async function uploadQueuedPhotos(): Promise<number> {
    if (!selected || photoUris.length === 0) return savedPhotos.length
    const pending = [...photoUris]
    const ctx = await resolveLogUploadContext()
    if (!ctx) return savedPhotos.length
    const row = await upsertRoleDailyLog({
      jobCardNumber: selected.jobCardNumber,
      repairCardId: selected.repairCardId,
      dealerCode: ctx.dealerCode,
      floorRole: selected.floorRole,
      employeeCode: ctx.employeeCodeForLog,
      employeeName: selected.employeeName ?? employeeName,
      noteText: ctx.trimmedNote,
      isSupport: selected.isSupport,
      actorEmail: ctx.user?.email ?? null,
    })
    const baseOrder = savedPhotos.length
    const uploadedPhotos = await Promise.all(
      pending.map((p, i) =>
        uploadRoleDailyLogPhotoFromUri({
          logId: row.id,
          dealerCode: ctx.dealerCode,
          jobCardNumber: selected.jobCardNumber,
          regNumber: vehicleByJc[selected.jobCardNumber]?.reg ?? null,
          uri: p.uri,
          mimeType: p.mime,
          sortOrder: baseOrder + i,
        }),
      ),
    )
    let syncedPhotos = uploadedPhotos
    if (uploadedPhotos.length > 0) {
      syncedPhotos = await syncFloorWorkPhotosToDrive(uploadedPhotos, selected.jobCardNumber)
    }
    const newTotal = baseOrder + syncedPhotos.length
    if (syncedPhotos.length > 0) {
      setSavedPhotos((prev) => [...prev, ...syncedPhotos])
    }
    const key = workLogMapKey(selected.jobCardNumber, selected.floorRole, ctx.employeeCodeForLog, selected.isSupport)
    setLogsByKey((prev) => ({ ...prev, [key]: row }))
    setPhotoUris([])
    return newTotal
  }

  async function savePhotosOnly() {
    if (!selected || !canUploadPhotosSelected) return
    if (photoUris.length === 0) {
      Alert.alert('No new photos', 'Take or pick photos first, then tap Save photos.')
      return
    }
    setUploadingPhotos(true)
    try {
      const total = await uploadQueuedPhotos()
      if (total <= 0) throw new Error('Upload failed')
      Alert.alert(
        'Photos saved',
        'Saved in Supabase and copied to Google Drive (same folder as panel). Add more if needed, then tap Done.',
      )
    } catch (e) {
      Alert.alert('Upload failed', e instanceof Error ? e.message : 'Upload failed')
    } finally {
      setUploadingPhotos(false)
    }
  }

  const selectedWorkerQcTurn = useMemo(() => {
    if (!selected) return false
    const row = assignmentByJc[selected.jobCardNumber]
    const jc = selected.jobCardNumber
    return isWorkerQcTurn(
      selected,
      row,
      roleQcForJc(jc),
      repairCardQcForJc(jc),
    )
  }, [selected, assignmentByJc, roleQcForJc, repairCardQcForJc])

  const canSubmitSelected = useMemo(() => {
    if (!selected) return false
    const row = assignmentByJc[selected.jobCardNumber]
    const jc = selected.jobCardNumber
    return canSubmitFloorWorkTask(selected, row, roleQcForJc(jc), {
      isAdminOverview,
      repairCardQcStatus: repairCardQcForJc(jc),
    })
  }, [selected, isAdminOverview, assignmentByJc, roleQcForJc, repairCardQcForJc])

  const canUploadPhotosSelected = useMemo(() => {
    if (!selected) return false
    const row = assignmentByJc[selected.jobCardNumber]
    const jc = selected.jobCardNumber
    return canUploadFloorWorkPhotos(selected, row, roleQcForJc(jc), repairCardQcForJc(jc))
  }, [selected, assignmentByJc, roleQcForJc, repairCardQcForJc])

  async function submitWorkerQc(decision: WorkerQcDecision) {
    if (!selected || !canSubmitSelected || !selectedWorkerQcTurn) return
    if (!isWorkerSelfQcRole(selected.floorRole)) return
    if (decision === 'fail' && !workerQcFailReason.trim()) {
      Alert.alert('QC Fail', 'Enter a fail reason before submitting.')
      return
    }
    const row = assignmentByJc[selected.jobCardNumber] as Record<string, unknown> | undefined
    if (!row) {
      Alert.alert('QC', 'Assignment missing — pull to refresh.')
      return
    }
    const meta = vehicleByJc[selected.jobCardNumber]
    const repairCardId = meta?.repairCardId ?? selected.repairCardId
    if (!repairCardId) {
      Alert.alert('QC', 'Vehicle record is still loading. Pull to refresh and try again.')
      return
    }
    const checker = String(selected.employeeName ?? employeeName ?? employeeCode).trim()
    const failReasonSnapshot = workerQcFailReason
    const jc = selected.jobCardNumber
    const floorRole = selected.floorRole
    const prevVehicleByJc = vehicleByJc
    const prevAssignmentByJc = assignmentByJc
    const prevRoleQcByJc = roleQcByJc
    const prevTasks = tasks
    const prevSelected = selected

    await optimistic.run(`qc-${jc}-${floorRole}`, {
      apply: () => {
        setSaving(true)
      },
      rollback: () => {
        setVehicleByJc(prevVehicleByJc)
        setAssignmentByJc(prevAssignmentByJc)
        setRoleQcByJc(prevRoleQcByJc)
        setTasks(prevTasks)
        setSelected(prevSelected)
        setSaving(false)
      },
      execute: async () => {
        const { data: { user } } = await supabase.auth.getUser()
        const result = await saveWorkerRoleQcFromFloorWork({
          repairCardId,
          jobCardNumber: jc,
          assignmentRow: row,
          floorRole,
          decision,
          employeeCode: selected.assignedEmployeeCode,
          checkerName: checker,
          failReason: failReasonSnapshot,
          actorEmail: user?.email ?? null,
        })
        setRoleQcByJc((prev) => ({ ...prev, [jc]: result.roleQcMap }))
        setVehicleByJc((prev) => ({
          ...prev,
          [jc]: {
            ...(prev[jc] ?? { reg: null, customer: null }),
            qcStatus: result.repairCardQcStatus,
          },
        }))
        if (result.repairCardQcStatus === 'pass') {
          const now = new Date().toISOString()
          setAssignmentByJc((prev) => ({
            ...prev,
            [jc]: { ...(prev[jc] ?? row), bs_floor_completed_at: now },
          }))
        }
        setTasks((prev) =>
          prev.filter((t) => {
            const assignRow = assignmentByJc[t.jobCardNumber]
            const cardQc = t.jobCardNumber === jc ? result.repairCardQcStatus : vehicleByJc[t.jobCardNumber]?.qcStatus
            const rq = t.jobCardNumber === jc ? result.roleQcMap : roleQcForJc(t.jobCardNumber)
            return isFloorWorkTaskVisible(t, assignRow, rq, cardQc)
          }),
        )
      },
      onSuccess: () => {
        setWorkerQcFailReason('')
        setSaving(false)
        Alert.alert(
          decision === 'pass' ? 'QC passed' : 'QC failed',
          decision === 'pass'
            ? 'Your QC is saved. When Denter, Painter and Technician all pass (and floor work is done), the car moves to RI for Floor Incharge.'
            : 'Fail reason saved. Fix work and submit QC again.',
        )
      },
    })
  }

  async function save() {
    if (!selected || !canUploadPhotosSelected) return
    if (photoUris.length === 0 && savedPhotos.length === 0) {
      Alert.alert('Photos required', 'Add at least one work photo before marking Done.')
      return
    }
    setSaving(true)
    try {
      let photoTotal = savedPhotos.length
      if (photoUris.length > 0) {
        photoTotal = await uploadQueuedPhotos()
      }
      if (photoTotal <= 0) {
        Alert.alert('Photos required', 'Add at least one work photo before marking Done.')
        return
      }
      const ctx = await resolveLogUploadContext()
      if (!ctx) return

      if (selected.isSupport) {
        // Extra worker (support): photos are saved, but only the main worker on this
        // job moves the car to the next step.
        void reloadAdminVehiclePhotos(selected)
        Alert.alert(
          'Photos saved',
          'You are an extra worker on this job. Your photos are saved. The main worker marks the job Done.',
        )
        return
      }

      await completeBodyshopFloorWorkRoleOnAssignment({
        jobCardNumber: selected.jobCardNumber,
        floorRole: selected.floorRole,
        actorEmail: ctx.user?.email ?? null,
      })

      const { data: assRows, error: assReadErr } = await supabase
        .from('bodyshop_assignments')
        .select('*')
        .eq('is_active', true)
        .ilike('job_card_number', selected.jobCardNumber.trim())
      if (assReadErr) throw new Error(assReadErr.message)
      const jcNorm = selected.jobCardNumber.trim().toUpperCase()
      const matching = ((assRows ?? []) as Record<string, unknown>[]).filter(
        (r) => String(r.job_card_number ?? '').trim().toUpperCase() === jcNorm,
      )
      const picked = resolveCanonicalAssignmentRowForJobCard(matching, selected.floorRole)
      if (picked) {
        const assignmentRow = picked
        setAssignmentByJc((prev) => ({ ...prev, [selected.jobCardNumber]: assignmentRow }))
        if (!isAdminOverview) {
          setTasks((prev) =>
            prev.filter((t) => {
              const rowForTask =
                t.jobCardNumber === selected.jobCardNumber ? assignmentRow : assignmentByJc[t.jobCardNumber]
              const meta = vehicleByJc[t.jobCardNumber]
              return isFloorWorkTaskVisible(
                t,
                rowForTask,
                roleQcForJc(t.jobCardNumber),
                meta?.qcStatus,
              )
            }),
          )
        }
      }

      if (savedPhotos.length > 0 || photoUris.length > 0) {
        void reloadAdminVehiclePhotos(selected)
      }
      Alert.alert(
        'Done',
        'Your step is complete — vehicle moves to the next role. Photos stay on this job; Drive sync runs in the background.',
      )
    } catch (e) {
      Alert.alert('Save failed', e instanceof Error ? e.message : 'Save failed')
    } finally {
      setSaving(false)
    }
  }

  const floorWorkSubtitle = isAdminOverview
    ? selectedAdminEmployee
      ? `${selectedAdminEmployee.employeeName} · ${selectedAdminEmployee.roleLabel}`
      : `Admin · floor team · ${today} (IST)`
    : `${employeeName ?? employeeCode} · ${today} (IST)`

  if (loading) {
    return (
      <StaffScreenShell title="Bodyshop Floor Work" subtitle="Loading assignments…">
        <View style={S.centered}>
          <ActivityIndicator size="large" color="#2a4cd0" />
        </View>
      </StaffScreenShell>
    )
  }

  if (error) {
    return (
      <StaffScreenShell
        title="Bodyshop Floor Work"
        subtitle={floorWorkSubtitle}
        rightAction={<StaffRefreshButton onPress={() => void onRefresh()} />}
      >
        <View style={{ flex: 1, padding: 20, backgroundColor: '#f4f2ec' }}>
        <Text style={{ color: '#DC2626', marginBottom: 12, fontWeight: '700' }}>{error}</Text>
        <Text style={{ color: '#4b4e59', lineHeight: 22, marginBottom: 12 }}>
          Common reasons: login not linked to employee code, slow network, or session expired. Pull down after Retry or sign in again.
        </Text>
        <Text style={{ color: '#82858f', lineHeight: 20, marginBottom: 16 }}>
          Your login is linked to employee code <Text style={{ fontWeight: '700' }}>{employeeCode || '—'}</Text>. Admin: module{' '}
          <Text style={{ fontWeight: '700' }}>bodyshop_floor_work</Text>, user → employee mapping, role DENTOR/PAINTER/HELPER in Employee Master.
        </Text>
        <TouchableOpacity onPress={() => void onRefresh()} style={S.loadMoreBtn} accessibilityRole="button" accessibilityLabel="Retry loading">
          <Text style={S.loadMoreBtnText}>Retry</Text>
        </TouchableOpacity>
        </View>
      </StaffScreenShell>
    )
  }

  const adminRosterView = isAdminOverview && !selected && !selectedAdminEmployee
  const adminEmployeeWorkView = isAdminOverview && !selected && Boolean(selectedAdminEmployee)

  const monthFilterBar = (
    <>
      <Text style={S.filterSectionLabel}>Month on floor (IST)</Text>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={S.filterScrollRow}
        contentContainerStyle={S.filterScrollContent}
      >
        {monthFilterOptions.map((opt) => (
          <FilterChip
            key={opt.value}
            label={opt.label}
            active={assignmentMonthFilter === opt.value}
            onPress={() => onAssignmentMonthFilterChange(opt.value)}
          />
        ))}
      </ScrollView>
    </>
  )

  return (
    <StaffScreenShell
      title="Bodyshop Floor Work"
      subtitle={floorWorkSubtitle}
      rightAction={<StaffRefreshButton onPress={() => void onRefresh()} />}
    >
      <View style={S.root}>
      {optimistic.failure ? (
        <OptimisticActionErrorBar
          message={optimistic.failure.message}
          onRetry={() => void optimistic.retry()}
          onDismiss={optimistic.clearFailure}
        />
      ) : null}
      {!selected && !isAdminOverview && workerTaskStats ? (
        <View style={S.workerSummaryCard}>
          <Text style={S.workerSummaryTitle}>My vehicles on floor</Text>
          <Text style={S.workerSummarySub}>
            {employeeName ? `${employeeName} · ` : ''}
            Tap Pending or Done to see which cars are still open or already completed by you.
          </Text>
          <FloorWorkStatsThree
            total={workerTaskStats.total}
            pending={workerTaskStats.pending}
            done={workerTaskStats.done}
            activeFilter={vehicleOutcomeFilter}
            onFilterPress={setVehicleOutcomeFilter}
          />
          {vehicleOutcomeFilter !== 'all' ? (
            <Text style={S.statsFilterHint}>
              Showing {vehicleOutcomeFilter === 'pending' ? 'pending' : 'done'} only · tap Total to show all
            </Text>
          ) : null}
        </View>
      ) : null}

      {adminRosterView ? (
        <>
          {monthFilterBar}
          <AdminFloorTeamRoster
            cards={adminRoster}
            loading={adminRosterLoading || loading}
            error={adminRosterError}
            onSelect={(person) => setSelectedAdminEmployee(person)}
          />
        </>
      ) : null}

      {selected ? (
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          style={{ flex: 1 }}
          keyboardVerticalOffset={8}
        >
          <ScrollView
            style={{ flex: 1 }}
            contentContainerStyle={S.detailScroll}
            keyboardShouldPersistTaps="handled"
          >
            <TouchableOpacity onPress={() => setSelected(null)} style={S.backBtn}>
              <Text style={S.backBtnText}>
                {isAdminOverview && selectedAdminEmployee ? '← Back to vehicles' : '← Back to list'}
              </Text>
            </TouchableOpacity>
            <Text style={S.detailTitle}>
              {floorWorkVehicleTitle(vehicleByJc[selected.jobCardNumber], selected.jobCardNumber)}
            </Text>
            <Text style={S.detailSub}>
              {floorWorkVehicleSubtitle(vehicleByJc[selected.jobCardNumber], selected.jobCardNumber)}
            </Text>
            <View style={S.detailMetaRow}>
              <View style={S.roleBadge}>
                <Text style={S.roleBadgeText}>
                  {BODYSHOP_FLOOR_WORK_ROLE_LABELS[selected.floorRole]}
                  {selected.isSupport ? ' · support' : ''}
                </Text>
              </View>
              {isAdminOverview ? (
                <Text style={S.arrivalBadge}>
                  {selected.employeeName?.trim() || selected.assignedEmployeeCode || '—'}
                </Text>
              ) : null}
            </View>
            {!canSubmitSelected && isAdminOverview ? (
              <Text style={S.adminViewOnlyHint}>
                This pipeline step is not active on this vehicle — view all photos below, or open the row for the active role to add work (same as denter/painter).
              </Text>
            ) : null}
            {(() => {
              const selMeta = vehicleByJc[selected.jobCardNumber]
              const selAge = floorWorkVehicleAgeSummary(selMeta)
              const standing = floorWorkStandingLine(selMeta)
              if (!selAge.label && !standing) return null
              return (
                <View style={S.floorAgeDetailBox}>
                  {selAge.label ? (
                    <Text style={[S.floorAgeDetailTitle, selAge.color ? { color: selAge.color } : null]}>
                      {selAge.label}
                    </Text>
                  ) : null}
                  {standing ? <Text style={S.standingLine}>{standing}</Text> : null}
                </View>
              )
            })()}
            {selectedWorkerQcTurn && canSubmitSelected ? (
              <View style={S.qcPanel}>
                <Text style={S.qcPanelTitle}>Quality check — your turn</Text>
                <Text style={S.qcPanelHint}>
                  Your work step is Done. Pass or fail QC on your work for this vehicle (Dentor / Painter / Technician).
                </Text>
                <View style={S.qcBtnRow}>
                  <TouchableOpacity
                    style={[S.qcBtn, S.qcBtnPass, saving && S.saveBtnDisabled]}
                    disabled={saving}
                    onPress={() => void submitWorkerQc('pass')}
                  >
                    <Text style={S.qcBtnPassText}>QC Pass</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[S.qcBtn, S.qcBtnFail, saving && S.saveBtnDisabled]}
                    disabled={saving}
                    onPress={() => void submitWorkerQc('fail')}
                  >
                    <Text style={S.qcBtnFailText}>QC Fail</Text>
                  </TouchableOpacity>
                </View>
                <Text style={S.fieldLabel}>Fail reason (required if Fail)</Text>
                <TextInput
                  style={S.noteInput}
                  multiline
                  placeholder="Describe defect if QC fails"
                  placeholderTextColor="#a8abb4"
                  value={workerQcFailReason}
                  onChangeText={setWorkerQcFailReason}
                />
              </View>
            ) : null}
            {canUploadPhotosSelected ? (
              <View style={S.photoBlock}>
                <Text style={S.photoSectionTitle}>Work photos</Text>
                <Text style={S.cameraHint}>
                  Camera: take multiple shots (tap “Take another” after each). Upload on Save photos or Done (Supabase +
                  Google Drive). Use Gallery to pick photos already on the phone.
                </Text>
                <View style={S.photoBtnRow}>
                  <TouchableOpacity
                    onPress={() => void addPhotosFromCamera()}
                    style={[S.photoBtn, S.photoBtnPrimary]}
                    disabled={uploadingPhotos || saving}
                    accessibilityRole="button"
                    accessibilityLabel="Take photo with camera"
                  >
                    <MaterialIcons name="photo-camera" size={22} color="#fff" />
                    <Text style={S.photoBtnTextOnPrimary}>Camera</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={() => void addPhotosFromGallery()}
                    style={S.photoBtn}
                    disabled={uploadingPhotos || saving}
                    accessibilityRole="button"
                    accessibilityLabel="Choose photos from gallery"
                  >
                    <MaterialIcons name="photo-library" size={22} color="#2a4cd0" />
                    <Text style={S.photoBtnText}>Gallery</Text>
                  </TouchableOpacity>
                </View>
                {photoUris.length > 0 ? (
                  <>
                    <Text style={S.photoQueueLabel}>
                      Ready to upload ({photoUris.length}) — not sent until Save photos or Done
                    </Text>
                    <View style={S.thumbRow}>
                      {photoUris.map((photo, index) => (
                        <View key={`${photo.uri}-${index}`} style={S.thumbWrap}>
                          <Image source={{ uri: photo.uri }} style={S.thumb} />
                          <TouchableOpacity
                            style={S.thumbRemove}
                            onPress={() => setPhotoUris((prev) => prev.filter((_, i) => i !== index))}
                            accessibilityLabel="Remove photo"
                          >
                            <Text style={S.thumbRemoveText}>×</Text>
                          </TouchableOpacity>
                        </View>
                      ))}
                    </View>
                  </>
                ) : null}
                {photoUris.length > 0 ? (
                  <TouchableOpacity
                    onPress={() => void savePhotosOnly()}
                    disabled={uploadingPhotos || saving}
                    style={[S.saveDraftBtn, (uploadingPhotos || saving) && S.saveBtnDisabled]}
                    accessibilityRole="button"
                    accessibilityLabel="Save photos without completing step"
                  >
                    {uploadingPhotos ? (
                      <ActivityIndicator color="#2a4cd0" />
                    ) : (
                      <Text style={S.saveDraftBtnText}>Save photos (add more, then Done)</Text>
                    )}
                  </TouchableOpacity>
                ) : null}
                {totalPhotoCount > 0 ? (
                  <Text style={S.photoCountLine}>
                    Total for this step: {totalPhotoCount} photo{totalPhotoCount === 1 ? '' : 's'}
                  </Text>
                ) : null}
              </View>
            ) : !isAdminOverview && canSubmitSelected === false && selected && !selectedWorkerQcTurn ? (
              <Text style={S.adminViewOnlyHint}>
                Photos unlock when this vehicle is on your pipeline step (Dentor → Painter → …). Ask Floor Incharge if you are assigned but do not see your turn.
              </Text>
            ) : null}
              {loadingAllPhotos || allPhotosError || otherVehiclePhotos.length > 0 ? (
                <View style={S.savedPhotosBox}>
                  <Text style={S.savedPhotosHint}>
                    {loadingAllPhotos
                      ? 'Loading all floor photos for this vehicle…'
                      : allPhotosError
                        ? `Could not load floor photos: ${allPhotosError}`
                        : `All floor photos (${otherVehiclePhotos.length})`}
                  </Text>
                  <View style={S.thumbRow}>
                    {otherVehiclePhotos.map((p) => (
                      <TouchableOpacity
                        key={`all-${p.id}`}
                        onPress={() =>
                          void openRoleDailyLogPhoto(p).catch((e) =>
                            Alert.alert('Photo', e instanceof Error ? e.message : 'Open failed'),
                          )
                        }
                      >
                        {photoThumbs[p.id] ? (
                          <Image source={{ uri: photoThumbs[p.id] }} style={S.thumb} />
                        ) : (
                          <View style={[S.thumb, S.thumbPlaceholder]} />
                        )}
                      </TouchableOpacity>
                    ))}
                  </View>
                </View>
              ) : null}
              {savedPhotos.length > 0 ? (
                <View style={S.savedPhotosBox}>
                  <Text style={S.savedPhotosHint}>Saved on server ({savedPhotos.length})</Text>
                  <View style={S.thumbRow}>
                    {savedPhotos.map((p) => (
                      <View key={p.id} style={S.thumbWrap}>
                        <TouchableOpacity
                          onPress={() =>
                            void openRoleDailyLogPhoto(p).catch((e) =>
                              Alert.alert('Photo', e instanceof Error ? e.message : 'Open failed'),
                            )
                          }
                        >
                          {photoThumbs[p.id] ? (
                            <Image source={{ uri: photoThumbs[p.id] }} style={S.thumb} />
                          ) : (
                            <View style={[S.thumb, S.thumbPlaceholder]} />
                          )}
                        </TouchableOpacity>
                        {p.drive_url ? (
                          <Text style={S.driveBadge}>Drive</Text>
                        ) : (
                          <Text style={S.drivePendingBadge}>Drive…</Text>
                        )}
                      </View>
                    ))}
                  </View>
                </View>
              ) : null}
            {canUploadPhotosSelected ? (
            <TouchableOpacity
              onPress={() => void save()}
              disabled={saving || uploadingPhotos || totalPhotoCount === 0}
              style={[S.saveBtn, (saving || uploadingPhotos || totalPhotoCount === 0) && S.saveBtnDisabled]}
              accessibilityRole="button"
              accessibilityLabel="Done send to next step"
            >
              {saving ? (
                <ActivityIndicator color="#fff" />
              ) : (
                <Text style={S.saveBtnText}>
                  {selected.isSupport ? 'Save my photos (extra worker)' : 'Done — send to next step'}
                </Text>
              )}
            </TouchableOpacity>
            ) : null}
          </ScrollView>
        </KeyboardAvoidingView>
      ) : adminRosterView ? null : (
        <>
          {adminEmployeeWorkView && selectedAdminEmployee ? (
            <>
              <TouchableOpacity onPress={() => setSelectedAdminEmployee(null)} style={S.backBtn}>
                <Text style={S.backBtnText}>← Floor team</Text>
              </TouchableOpacity>
              <View style={S.adminStatsCard}>
                <Text style={S.adminStatsTitle}>{selectedAdminEmployee.employeeName}</Text>
                <Text style={S.adminStatsSub}>
                  {selectedAdminEmployee.roleLabel} · {assignmentMonthFilter === 'all' ? 'All months' : selectedAdminEmployee.monthLabel}
                </Text>
                <FloorWorkStatsThree
                  total={adminEmployeeVehicleStats?.total ?? selectedAdminEmployee.vehiclesTotal}
                  pending={adminEmployeeVehicleStats?.pending ?? selectedAdminEmployee.vehiclesPending}
                  done={adminEmployeeVehicleStats?.done ?? selectedAdminEmployee.vehiclesDone}
                  activeFilter={vehicleOutcomeFilter}
                  onFilterPress={setVehicleOutcomeFilter}
                />
                {vehicleOutcomeFilter !== 'all' ? (
                  <Text style={S.statsFilterHint}>
                    Showing {vehicleOutcomeFilter === 'pending' ? 'pending' : 'done'} only · tap again to show all
                  </Text>
                ) : null}
              </View>
            </>
          ) : null}

          {isAdminOverview ? monthFilterBar : (
            <>
              <Text style={S.filterSectionLabel}>Month on floor (IST)</Text>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                style={S.filterScrollRow}
                contentContainerStyle={S.filterScrollContent}
              >
                {monthFilterOptions.map((opt) => (
                  <FilterChip
                    key={opt.value}
                    label={opt.label}
                    active={assignmentMonthFilter === opt.value}
                    onPress={() => onAssignmentMonthFilterChange(opt.value)}
                  />
                ))}
              </ScrollView>
            </>
          )}

          <Text style={S.listOrderHint}>
            {isAdminOverview
              ? `${selectedAdminEmployee?.employeeName ?? 'Employee'} — vehicles (newest on floor first)`
              : 'Your pipeline step only · pick month above'}
            {' · '}
            Showing {pagedTasks.length} of {visibleListTasks.length}{' '}
            {adminEmployeeWorkView ? 'vehicles' : 'rows'}
            {vehicleOutcomeFilter !== 'all'
              ? ` · ${vehicleOutcomeFilter === 'pending' ? 'Pending' : 'Done'} filter`
              : ''}
            {loadingMoreMeta ? ' · loading details…' : ''}
          </Text>

          <FlatList
            data={pagedTasks}
            keyExtractor={(item) =>
              adminEmployeeWorkView || !isAdminOverview
                ? item.jobCardNumber
                : `${item.jobCardNumber}-${item.floorRole}-${item.isSupport}`
            }
            contentContainerStyle={S.listContent}
            refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} tintColor="#2a4cd0" />}
            ListEmptyComponent={
              <View style={S.empty}>
                <Text style={S.emptyIcon}>🚗</Text>
                <Text style={S.emptyText}>
                  {vehicleOutcomeFilter !== 'all' && visibleListTasks.length > 0 && pagedTasks.length === 0
                    ? `No ${vehicleOutcomeFilter === 'pending' ? 'pending' : 'done'} vehicles — tap Total to show all.`
                    : isAdminOverview
                    ? adminEmployeeWorkView
                      ? tasksForList.length === 0
                        ? 'No active assignments for this employee.'
                        : 'No vehicles for this month — try All months.'
                      : tasks.length === 0
                        ? 'No active floor assignments yet.'
                        : 'No vehicles for this month — try All months.'
                    : workerAssignedSlotCount === 0
                      ? 'No vehicle assigned to you on Bodyshop Floor yet. Ask Floor Incharge to put your name on that job card (Denter / Painter / etc.).'
                      : tasks.length === 0
                        ? 'You have assignments, but none at your pipeline step yet — wait until the previous role finishes.'
                        : 'No rows for this month — try All months.'}
                </Text>
              </View>
            }
            renderItem={({ item }) => {
              const meta = vehicleByJc[item.jobCardNumber]
              const floorAge = floorWorkVehicleAgeSummary(meta)
              const assignRow = assignmentByJc[item.jobCardNumber]
              const qcTurn =
                !isAdminOverview
                && isWorkerQcTurn(item, assignRow, roleQcForJc(item.jobCardNumber), meta?.qcStatus)
              const yourTurn = !isAdminOverview && isFloorWorkTaskAtActivePipelineStep(item, assignRow)
              const stepDone = isFloorWorkTaskStepCompleted(item, assignRow)
              const done = adminEmployeeWorkView && selectedAdminEmployee
                ? !vehicleStepPendingForAdmin(item.jobCardNumber, selectedAdminEmployee.employeeCode)
                : qcTurn
                  ? false
                  : isAdminOverview
                    ? stepDone
                    : isWorkerVehicleStepDone(item.jobCardNumber, tasks, assignmentByJc)
              const pillLabel = qcTurn ? 'QC due' : yourTurn ? 'Your turn' : done ? 'Done' : 'Waiting'
              const assigneeLine = formatJobCardAssignments(tasksByJobCard.get(item.jobCardNumber), item.jobCardNumber)
              const employeeSlots = selectedAdminEmployee
                ? employeeTasksOnJobCard(adminEmployeeScopedTasks, item.jobCardNumber, selectedAdminEmployee.employeeCode)
                : [item]
              const roleLine = employeeSlots
                .map((t) => `${BODYSHOP_FLOOR_WORK_ROLE_LABELS[t.floorRole]}${t.isSupport ? ' (support)' : ''}`)
                .join(', ')
              return (
                <TouchableOpacity
                  onPress={() => setSelected(item)}
                  style={[
                    S.card,
                    qcTurn ? S.cardQc : done ? S.cardDone : yourTurn ? S.cardPending : S.cardWaiting,
                  ]}
                >
                  <View style={S.cardTopRow}>
                    <Text style={S.cardTitle}>{floorWorkVehicleTitle(meta, item.jobCardNumber)}</Text>
                    <View style={S.cardTopBadges}>
                      {floorAge.label ? (
                        <View style={[
                          S.floorAgeBadge,
                          floorAge.days != null && floorAge.days >= 3 ? S.floorAgeBadgeLate : S.floorAgeBadgeFresh,
                        ]}>
                          <Text style={[
                            S.floorAgeBadgeText,
                            floorAge.days != null && floorAge.days >= 3 ? S.floorAgeBadgeTextLate : S.floorAgeBadgeTextFresh,
                          ]} numberOfLines={2}>
                            {floorAge.label}
                          </Text>
                        </View>
                      ) : null}
                      <View style={[
                        S.statusPill,
                        qcTurn ? S.statusPillQc : done ? S.statusPillDone : yourTurn ? S.statusPillPending : S.statusPillWaiting,
                      ]}>
                        <Text style={[
                          S.statusPillText,
                          qcTurn ? S.statusPillTextQc : done ? S.statusPillTextDone : yourTurn ? S.statusPillTextPending : S.statusPillTextWaiting,
                        ]}>
                          {pillLabel}
                        </Text>
                      </View>
                    </View>
                  </View>
                  {floorWorkVehicleSubtitle(meta, item.jobCardNumber) ? (
                    <Text style={S.cardSub}>{floorWorkVehicleSubtitle(meta, item.jobCardNumber)}</Text>
                  ) : null}
                  {isAdminOverview ? (
                    <Text style={S.cardAssignee}>{assigneeLine}</Text>
                  ) : null}
                  {floorWorkStandingLine(meta) ? (
                    <Text style={S.cardStanding}>{floorWorkStandingLine(meta)}</Text>
                  ) : null}
                  <View style={S.cardFooter}>
                    <Text style={S.cardRole}>
                      {adminEmployeeWorkView
                        ? (roleLine || '—')
                        : `${BODYSHOP_FLOOR_WORK_ROLE_LABELS[item.floorRole]}${item.isSupport ? ' · support' : ''}`}
                    </Text>
                  </View>
                </TouchableOpacity>
              )
            }}
          />
        </>
      )}
      </View>
    </StaffScreenShell>
  )
}

const S = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#f4f2ec' },
  centered: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  topBar: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 10,
    backgroundColor: '#fff',
    borderBottomWidth: 1,
    borderBottomColor: '#e7e3d9',
  },
  screenTitle: { fontSize: 20, fontWeight: '800', color: '#1a1b21' },
  screenSubtitle: { fontSize: 12, color: '#82858f', marginTop: 3 },
  refreshBtn: { padding: 8 },
  refreshBtnText: { fontSize: 22, color: '#2a4cd0', fontWeight: '700' },
  rosterScroll: { paddingHorizontal: 16, paddingBottom: 24, paddingTop: 8 },
  rosterIntro: { fontSize: 12, color: '#82858f', lineHeight: 18, marginBottom: 12 },
  rosterError: { color: '#DC2626', fontSize: 13, fontWeight: '600', marginBottom: 12 },
  rosterGroup: { marginBottom: 8 },
  rosterGroupTitle: { fontSize: 16, fontWeight: '800', color: '#1a1b21', marginBottom: 8 },
  rosterCard: {
    backgroundColor: '#fff',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#e7e3d9',
    padding: 14,
    marginBottom: 10,
  },
  rosterName: { fontSize: 16, fontWeight: '800', color: '#1a1b21' },
  rosterMeta: { fontSize: 11, color: '#82858f', marginTop: 2, marginBottom: 10 },
  statsThreeRow: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 8,
    marginBottom: 6,
  },
  statsThreeRowCompact: { marginTop: 10, marginBottom: 8 },
  statsThreeCell: { flex: 1, alignItems: 'center' },
  statsThreeCellBtn: {
    paddingVertical: 8,
    paddingHorizontal: 4,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  statsThreeCellActive: {
    backgroundColor: '#eef2ff',
    borderColor: '#c7d2fe',
  },
  statsThreeL: { fontSize: 10, color: '#82858f', fontWeight: '700', textTransform: 'uppercase' },
  statsThreeLActive: { color: '#2a4cd0' },
  statsThreeN: { fontSize: 18, fontWeight: '800', color: '#1a1b21', marginTop: 4 },
  statsThreeNActive: { color: '#2a4cd0' },
  statsFilterHint: { fontSize: 11, color: '#2a4cd0', fontWeight: '600', marginTop: 6 },
  workerSummaryCard: {
    marginHorizontal: 16,
    marginTop: 8,
    marginBottom: 4,
    padding: 14,
    borderRadius: 12,
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: '#e7e3d9',
  },
  workerSummaryTitle: { fontSize: 15, fontWeight: '800', color: '#1a1b21' },
  workerSummarySub: { fontSize: 11, color: '#82858f', marginTop: 4, marginBottom: 8, lineHeight: 16 },
  adminStatsCard: {
    marginHorizontal: 16,
    marginTop: 4,
    marginBottom: 4,
    padding: 14,
    borderRadius: 12,
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: '#e7e3d9',
  },
  adminStatsTitle: { fontSize: 17, fontWeight: '800', color: '#1a1b21' },
  adminStatsSub: { fontSize: 12, color: '#82858f', marginTop: 2, marginBottom: 4 },
  rosterTapHint: { fontSize: 11, color: '#2a4cd0', fontWeight: '700', marginTop: 6 },
  summaryRow: { flexDirection: 'row', gap: 10, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 4 },
  summaryPill: {
    flex: 1,
    borderRadius: 12,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderWidth: 1,
  },
  summaryPillPending: { backgroundColor: '#fff8ed', borderColor: '#f1dcb8' },
  summaryPillDone: { backgroundColor: '#eef6ff', borderColor: '#cadcf8' },
  summaryPillN: { fontSize: 20, fontWeight: '800', color: '#1a1b21' },
  summaryPillL: { fontSize: 11, fontWeight: '600', color: '#82858f', marginTop: 2 },
  searchWrap: { paddingHorizontal: 16, paddingTop: 8 },
  searchInput: {
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: '#e7e3d9',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    color: '#1a1b21',
  },
  filterSectionLabel: {
    fontSize: 10.5,
    fontWeight: '800',
    color: '#82858f',
    textTransform: 'uppercase',
    letterSpacing: 0.4,
    marginTop: 10,
    marginBottom: 4,
    paddingHorizontal: 16,
  },
  filterScrollRow: { flexGrow: 0, flexShrink: 0 },
  filterScrollRowLast: { marginBottom: 6 },
  listOrderHint: {
    fontSize: 11,
    color: '#82858f',
    paddingHorizontal: 16,
    marginTop: 4,
    marginBottom: 2,
  },
  filterScrollContent: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    gap: 8,
    paddingVertical: 2,
  },
  filterChip: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 16,
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: '#e7e3d9',
  },
  filterChipActive: { backgroundColor: '#1a1b21', borderColor: '#1a1b21' },
  filterChipAccentActive: { backgroundColor: '#2a4cd0', borderColor: '#2a4cd0' },
  filterChipText: { fontSize: 12, fontWeight: '700', color: '#4b4e59' },
  filterChipTextActive: { color: '#fff' },
  loadMoreBtn: {
    marginTop: 8,
    marginBottom: 16,
    paddingVertical: 12,
    borderRadius: 12,
    backgroundColor: '#2a4cd0',
    alignItems: 'center',
  },
  loadMoreBtnText: { color: '#fff', fontWeight: '800', fontSize: 14 },
  listContent: { padding: 16, paddingTop: 8, paddingBottom: 32 },
  card: {
    backgroundColor: '#fff',
    padding: 14,
    borderRadius: 14,
    marginBottom: 10,
    borderWidth: 1,
    shadowColor: '#000',
    shadowOpacity: 0.04,
    shadowRadius: 3,
    elevation: 1,
  },
  cardPending: { borderColor: '#f1dcb8' },
  cardDone: { borderColor: '#cadcf8' },
  cardTopRow: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 },
  cardTopBadges: { flexDirection: 'column', alignItems: 'flex-end', gap: 6, maxWidth: '42%' },
  cardTitle: { flex: 1, fontWeight: '800', color: '#1a1b21', fontSize: 17 },
  floorAgeBadge: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
    borderWidth: 1,
    maxWidth: 140,
  },
  floorAgeBadgeFresh: { backgroundColor: '#e4f4ec', borderColor: '#1c8f63' },
  floorAgeBadgeLate: { backgroundColor: '#fbe9ec', borderColor: '#c33b53' },
  floorAgeBadgeText: { fontSize: 10, fontWeight: '800', textAlign: 'right' },
  floorAgeBadgeTextFresh: { color: '#1c8f63' },
  floorAgeBadgeTextLate: { color: '#c33b53' },
  floorAgeDetailBox: {
    marginTop: 10,
    padding: 12,
    borderRadius: 12,
    backgroundColor: '#f0f4fa',
    borderWidth: 1,
    borderColor: '#cadcf8',
  },
  floorAgeDetailTitle: { fontSize: 16, fontWeight: '800', color: '#1c8f63' },
  cardSub: { fontSize: 12, color: '#4b4e59', marginTop: 4 },
  cardAssignee: { fontSize: 12, color: '#1a1b21', fontWeight: '600', marginTop: 6, lineHeight: 17 },
  cardStanding: { fontSize: 12, color: '#2a4cd0', marginTop: 6, fontWeight: '700' },
  cardFooter: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 10 },
  cardRole: { fontSize: 11.5, color: '#82858f', fontWeight: '600', flex: 1 },
  cardArrival: { fontSize: 11, fontWeight: '800', color: '#41617f' },
  statusPill: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, borderWidth: 1 },
  statusPillPending: { backgroundColor: '#fff8ed', borderColor: '#f1dcb8' },
  statusPillDone: { backgroundColor: '#eef6ff', borderColor: '#cadcf8' },
  statusPillText: { fontSize: 10, fontWeight: '800' },
  statusPillTextPending: { color: '#9a6700' },
  statusPillTextDone: { color: '#2a4cd0' },
  empty: { alignItems: 'center', marginTop: 48, gap: 8, paddingHorizontal: 24 },
  emptyIcon: { fontSize: 36 },
  emptyText: { fontSize: 14, color: '#82858f', textAlign: 'center', lineHeight: 20 },
  detailScroll: { padding: 16, paddingBottom: 40 },
  backBtn: { marginBottom: 10 },
  backBtnText: { color: '#2a4cd0', fontWeight: '700', fontSize: 15 },
  detailTitle: { fontWeight: '800', fontSize: 20, color: '#1a1b21' },
  detailSub: { fontSize: 13, color: '#4b4e59', marginTop: 4, lineHeight: 18 },
  detailMetaRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10 },
  roleBadge: { backgroundColor: '#e9eef3', borderRadius: 8, paddingHorizontal: 10, paddingVertical: 5 },
  roleBadgeText: { fontSize: 12, fontWeight: '700', color: '#41617f' },
  arrivalBadge: { fontSize: 12, fontWeight: '800', color: '#4b4e59', alignSelf: 'center' },
  adminViewOnlyHint: { fontSize: 13, color: '#82858f', marginTop: 10, lineHeight: 18 },
  standingLine: { fontSize: 12, color: '#2a4cd0', marginTop: 8, fontWeight: '700' },
  fieldLabel: {
    fontSize: 10.5,
    fontWeight: '800',
    color: '#82858f',
    marginTop: 16,
    marginBottom: 6,
    textTransform: 'uppercase',
    letterSpacing: 0.3,
  },
  noteInput: {
    borderWidth: 1,
    borderColor: '#e7e3d9',
    borderRadius: 10,
    padding: 12,
    minHeight: 100,
    textAlignVertical: 'top',
    fontSize: 14,
    color: '#1a1b21',
    backgroundColor: '#fff',
  },
  photoBlock: { marginTop: 16, alignSelf: 'stretch' },
  photoSectionTitle: { fontSize: 15, fontWeight: '700', color: '#1a1b21', marginBottom: 6 },
  photoBtnRow: { flexDirection: 'row', gap: 10, marginTop: 10, alignSelf: 'stretch' },
  photoBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 14,
    borderRadius: 10,
    borderWidth: 1.5,
    borderColor: '#2a4cd0',
    backgroundColor: '#fff',
  },
  photoBtnPrimary: { backgroundColor: '#2a4cd0', borderColor: '#2a4cd0' },
  photoBtnText: { fontSize: 15, fontWeight: '700', color: '#2a4cd0' },
  photoBtnTextOnPrimary: { fontSize: 15, fontWeight: '700', color: '#fff' },
  cameraHint: { fontSize: 12, color: '#5c5f69', lineHeight: 18 },
  photoQueueLabel: { marginTop: 12, fontSize: 12, fontWeight: '600', color: '#374151' },
  photoCountLine: { marginTop: 8, fontSize: 12, color: '#5c5f69' },
  saveDraftBtn: {
    marginTop: 12,
    alignSelf: 'stretch',
    paddingVertical: 12,
    borderRadius: 10,
    borderWidth: 1.5,
    borderColor: '#2a4cd0',
    alignItems: 'center',
    backgroundColor: '#f8fafc',
  },
  saveDraftBtnText: { fontSize: 14, fontWeight: '700', color: '#2a4cd0' },
  thumbRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  thumbWrap: { position: 'relative' },
  thumb: { width: 84, height: 84, borderRadius: 10, backgroundColor: '#eceae4' },
  thumbPlaceholder: { borderWidth: 1, borderColor: '#e7e3d9' },
  thumbRemove: {
    position: 'absolute',
    top: 4,
    right: 4,
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: 'rgba(0,0,0,0.65)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  thumbRemoveText: { color: '#fff', fontSize: 16, lineHeight: 18, fontWeight: '700' },
  driveBadge: {
    position: 'absolute',
    left: 4,
    bottom: 4,
    fontSize: 9,
    fontWeight: '800',
    color: '#fff',
    backgroundColor: '#15803d',
    paddingHorizontal: 4,
    paddingVertical: 1,
    borderRadius: 4,
    overflow: 'hidden',
  },
  drivePendingBadge: {
    position: 'absolute',
    left: 4,
    bottom: 4,
    fontSize: 9,
    fontWeight: '700',
    color: '#92400e',
    backgroundColor: '#fef3c7',
    paddingHorizontal: 4,
    paddingVertical: 1,
    borderRadius: 4,
  },
  savedPhotosBox: { marginTop: 12, backgroundColor: '#fff', borderRadius: 10, padding: 12, borderWidth: 1, borderColor: '#e7e3d9' },
  savedPhotosHint: { fontSize: 11, color: '#82858f', marginBottom: 6 },
  savedPhotoRow: { paddingVertical: 6 },
  savedPhotoText: { color: '#2a4cd0', fontSize: 13 },
  saveBtn: {
    marginTop: 18,
    backgroundColor: '#2a4cd0',
    padding: 14,
    borderRadius: 10,
    alignItems: 'center',
  },
  saveBtnDisabled: { opacity: 0.6 },
  saveBtnText: { color: '#fff', fontWeight: '800', fontSize: 15 },
  qcPanel: {
    marginTop: 12,
    padding: 14,
    borderRadius: 12,
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: '#cadcf8',
  },
  qcPanelTitle: { fontSize: 15, fontWeight: '800', color: '#1a1b21', marginBottom: 6 },
  qcPanelHint: { fontSize: 12, color: '#4b4e59', lineHeight: 18, marginBottom: 12 },
  qcBtnRow: { flexDirection: 'row', gap: 10, marginBottom: 12 },
  qcBtn: { flex: 1, paddingVertical: 14, borderRadius: 10, alignItems: 'center', borderWidth: 1 },
  qcBtnPass: { backgroundColor: '#e4f4ec', borderColor: '#1c8f63' },
  qcBtnFail: { backgroundColor: '#fbe9ec', borderColor: '#c33b53' },
  qcBtnPassText: { fontWeight: '800', color: '#1c8f63', fontSize: 14 },
  qcBtnFailText: { fontWeight: '800', color: '#c33b53', fontSize: 14 },
  stepBanner: {
    marginTop: 10,
    padding: 12,
    borderRadius: 10,
    backgroundColor: '#e9f0fd',
    borderWidth: 1,
    borderColor: '#cadcf8',
  },
  stepBannerTitle: { fontSize: 14, fontWeight: '800', color: '#2f63cf', marginBottom: 6 },
  stepBannerHint: { fontSize: 12, color: '#4b4e59', lineHeight: 18 },
  cardQc: { borderColor: '#7048cf', backgroundColor: '#faf8ff' },
  cardWaiting: { borderColor: '#e7e3d9', opacity: 0.92 },
  statusPillQc: { backgroundColor: '#efeafb' },
  statusPillWaiting: { backgroundColor: '#f6f4ee' },
  statusPillTextQc: { color: '#7048cf' },
  statusPillTextWaiting: { color: '#82858f' },
})
