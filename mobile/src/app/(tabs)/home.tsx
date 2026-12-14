import { useCallback, useEffect, useMemo, useState } from 'react'
import { ScrollView, Text, TouchableOpacity, View } from 'react-native'
import { useRouter } from 'expo-router'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useFocusEffect } from 'expo-router'
import { supabase } from '../../lib/supabase'
import { Icon } from '../../components/ui/Icon'
import {
  fetchBodyshopFloorWorkerHomeMetrics,
  isBodyshopFloorWorkerBusinessRole,
  type BodyshopFloorWorkerHomeMetrics,
} from '../../lib/api/bodyshopFloorWorkerHome'
import { getStaffAdvisorChatUnreadCount } from '../../lib/api/advisorChat'
import { getStaffTaskNavCounts } from '../../lib/api/tasks'
import { registerStaffPush } from '../../lib/notifications/pushRegistration'
import { useStaffNavigationMenu } from '../../hooks/useStaffNavigationMenu'
import { filterStaffHomeModules, type StaffHomeModule } from '../../lib/staffHomeModules'
import { StaffDrawerMenu } from '../../components/staff/StaffDrawerMenu'
import { listNavModuleGroups } from '../../lib/api/navModuleGroups'
import { countCarsAtSteps } from '../../lib/api/bodyshopStepCounts'
import { countFloorStages } from '../../lib/api/bodyshopFloorBoard'
import { floorStageOfTile, type FloorStageKey } from '../../lib/bodyshopFloor/floorStageModules'
import { groupHomeModules, type NavModuleGroup } from '../../lib/homeModuleGroups'

export default function PlatformHomeScreen() {
  const router = useRouter()
  const { showMenu, openMenu, closeMenu, allowedModules, linkedEmployee, displayName } = useStaffNavigationMenu()
  const [floorWorkerHome, setFloorWorkerHome] = useState<BodyshopFloorWorkerHomeMetrics | null>(null)
  const [showFloorWorkerHome, setShowFloorWorkerHome] = useState(false)
  const [chatUnread, setChatUnread] = useState(0)
  const [taskBadge, setTaskBadge] = useState(0)
  const [navGroups, setNavGroups] = useState<NavModuleGroup[]>([])
  const [stepCounts, setStepCounts] = useState<Record<number, number>>({})
  const [floorCounts, setFloorCounts] = useState<Partial<Record<FloorStageKey, number>>>({})
  const [closedGroups, setClosedGroups] = useState<Set<string>>(new Set())

  const canOpenTasks = allowedModules.has('task_management') || allowedModules.has('admin')

  const userInitials = useMemo(() => {
    return displayName
      .split(' ')
      .map((n) => n[0])
      .join('')
      .toUpperCase()
      .slice(0, 2)
  }, [displayName])

  const loadDashboard = useCallback(async () => {
    const monthIst = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }).slice(0, 7)
    const { data: scopeRows } = await supabase.rpc('get_my_bodyshop_employee_scope')

    const scope = (scopeRows ?? [])[0] as { employee_code?: string; role?: string } | undefined
    const empCode = String(scope?.employee_code ?? '').trim()
    const role = scope?.role ?? null
    if (empCode && isBodyshopFloorWorkerBusinessRole(role)) {
      setShowFloorWorkerHome(true)
      const workerRes = await fetchBodyshopFloorWorkerHomeMetrics(empCode, monthIst)
      setFloorWorkerHome(
        workerRes.data ?? {
          vehiclesTotal: 0,
          vehiclesDone: 0,
          vehiclesPending: 0,
          monthLabel: monthIst,
          monthKey: monthIst,
        },
      )
    } else {
      setShowFloorWorkerHome(false)
      setFloorWorkerHome(null)
    }
  }, [])

  useEffect(() => {
    void loadDashboard()
  }, [loadDashboard])

  useFocusEffect(
    useCallback(() => {
      void loadDashboard()
      void listNavModuleGroups().then(setNavGroups)
      void getStaffAdvisorChatUnreadCount()
        .then(setChatUnread)
        .catch(() => setChatUnread(0))
      if (canOpenTasks) {
        void getStaffTaskNavCounts()
          .then((c) => setTaskBadge(c.badge))
          .catch(() => setTaskBadge(0))
      } else {
        setTaskBadge(0)
      }
      void registerStaffPush()
    }, [loadDashboard, canOpenTasks])
  )

  const homeModules = useMemo(
    () => filterStaffHomeModules(allowedModules, linkedEmployee),
    [allowedModules, linkedEmployee],
  )

  // step tiles (1. Receive the car …) show how many cars wait at that step
  const tileSteps = useMemo(
    () => homeModules.map((m) => /^bodyshop-step-(\d)$/.exec(m.key)).filter(Boolean).map((m) => Number(m![1])),
    [homeModules],
  )
  const tileStepsKey = tileSteps.join(',')
  useFocusEffect(
    useCallback(() => {
      if (!tileStepsKey) return
      void countCarsAtSteps(tileStepsKey.split(',').map(Number)).then(setStepCounts).catch(() => undefined)
    }, [tileStepsKey])
  )

  // floor tiles (Denting, Painting …) show how many cars are at that stage
  const hasFloorTiles = homeModules.some((m) => floorStageOfTile(m.key) != null)
  useFocusEffect(
    useCallback(() => {
      if (!hasFloorTiles) return
      void countFloorStages().then((c) => setFloorCounts(c ?? {})).catch(() => undefined)
    }, [hasFloorTiles])
  )

  const modulesWithStatus = useMemo(() => {
    const statusByKey: Record<string, string> = {
      settings: '',
      tasks: taskBadge > 0 ? `${taskBadge} active` : '',
    }

    return homeModules.map((module) => {
      const step = /^bodyshop-step-(\d)$/.exec(module.key)
      return {
        ...module,
        status: statusByKey[module.key] ?? '',
        count: step ? stepCounts[Number(step[1])] : (() => {
          const stage = floorStageOfTile(module.key)
          return stage ? floorCounts[stage] : undefined
        })(),
      }
    })
  }, [
    homeModules,
    taskBadge,
    stepCounts,
    floorCounts,
  ])

  // same groups as the web top nav (Admin → Module Groups)
  const moduleGroups = useMemo(() => groupHomeModules(modulesWithStatus, navGroups), [modulesWithStatus, navGroups])

  const toggleGroup = (key: string) =>
    setClosedGroups((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })

  const openModule = (tile: StaffHomeModule) => {
    if (!tile.route) {
      return
    }
    router.push(tile.route)
  }

  return (
    <SafeAreaView className="flex-1 bg-slate-50" edges={['top']}>
      <StaffDrawerMenu
        visible={showMenu}
        onClose={closeMenu}
        allowedModules={allowedModules}
        linkedEmployee={linkedEmployee}
        userDisplayName={displayName}
      />

      <ScrollView className="flex-1" contentContainerStyle={{ paddingBottom: 28 }}>
        {/* BLUE HERO HEADER */}
        <View className="bg-blue-600 px-4 pt-4 pb-6">
          <View className="flex-row items-center justify-between mb-4">
            <View className="flex-row items-center gap-2 flex-1 min-w-0">
              <TouchableOpacity
                onPress={openMenu}
                accessibilityRole="button"
                accessibilityLabel="Open navigation menu"
                className="h-10 w-10 rounded-xl bg-blue-500 border border-blue-400 items-center justify-center"
              >
                <Icon name="menu" size={20} color="#ffffff" strokeWidth={2.4} />
              </TouchableOpacity>
              <View className="flex-1 min-w-0">
                <Text className="text-white text-lg font-bold" numberOfLines={1}>
                  Techwheels
                </Text>
                <Text className="text-blue-100 text-xs tracking-wider">SERVICE PLATFORM</Text>
              </View>
            </View>
            <View className="flex-row items-center gap-3">
              {canOpenTasks ? (
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel="Open task management"
                  className="h-10 w-10 rounded-full bg-blue-500 items-center justify-center"
                  onPress={() => router.push('/(tabs)/tasks')}
                >
                  <Icon name="check-circle" size={20} color="#ffffff" strokeWidth={2} />
                  {taskBadge > 0 ? (
                    <View
                      style={{
                        position: 'absolute',
                        top: -4,
                        right: -4,
                        minWidth: 18,
                        height: 18,
                        borderRadius: 9,
                        backgroundColor: '#ea580c',
                        alignItems: 'center',
                        justifyContent: 'center',
                        paddingHorizontal: 4,
                      }}
                    >
                      <Text style={{ color: '#fff', fontSize: 10, fontWeight: '800' }}>
                        {taskBadge > 9 ? '9+' : taskBadge}
                      </Text>
                    </View>
                  ) : null}
                </TouchableOpacity>
              ) : null}
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel="Open advisor chats"
                className="h-10 w-10 rounded-full bg-blue-500 items-center justify-center"
                onPress={() => router.push('/(tabs)/chat')}
              >
                <Icon name="message-square" size={20} color="#ffffff" strokeWidth={2} />
                {chatUnread > 0 ? (
                  <View
                    style={{
                      position: 'absolute',
                      top: -4,
                      right: -4,
                      minWidth: 18,
                      height: 18,
                      borderRadius: 9,
                      backgroundColor: '#ef4444',
                      alignItems: 'center',
                      justifyContent: 'center',
                      paddingHorizontal: 4,
                    }}
                  >
                    <Text style={{ color: '#fff', fontSize: 10, fontWeight: '800' }}>
                      {chatUnread > 9 ? '9+' : chatUnread}
                    </Text>
                  </View>
                ) : null}
              </TouchableOpacity>
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel="Open profile"
                className="h-10 w-10 rounded-full bg-blue-500 items-center justify-center"
                onPress={() => router.push('/(tabs)/profile')}
              >
                <Text className="text-white text-sm font-bold">{userInitials}</Text>
              </TouchableOpacity>
            </View>
          </View>

          <View className="mb-4">
            <Text className="text-blue-100 text-sm">Good morning,</Text>
            <Text className="text-white text-3xl font-bold mt-0.5">{displayName} 👋</Text>
          </View>

          <TouchableOpacity
            className="bg-blue-500 border border-blue-400 rounded-2xl px-4 py-3 flex-row items-center"
            onPress={() => router.push('/(tabs)/search')}
            accessibilityRole="button"
            accessibilityLabel="Search modules, job cards, and reports"
          >
            <Icon name="search" size={18} color="#cbd5e1" strokeWidth={2} />
            <Text className="text-blue-200 flex-1 ml-3 text-[15px]">Search module, job card, report...</Text>
            <Icon name="arrow-right" size={18} color="#bfdbfe" strokeWidth={2} />
          </TouchableOpacity>
        </View>

        {/* Stats Cards */}
        <View className="px-4 pt-6 pb-4">
          {showFloorWorkerHome && floorWorkerHome !== null ? (
            <>
              <Text className="text-slate-500 text-xs font-semibold mb-2 uppercase tracking-wide">
                Your floor work · {floorWorkerHome.monthLabel}
              </Text>
              <View className="flex-row gap-2 mb-2">
                <View className="flex-1 bg-white rounded-xl border border-slate-100 p-3 items-center">
                  <Text className="text-slate-400 text-xs mb-1">Total</Text>
                  <Text className="text-slate-900 text-lg font-bold">{floorWorkerHome.vehiclesTotal}</Text>
                  <Text className="text-slate-500 text-xs mt-1">assigned</Text>
                </View>
                <View className="flex-1 bg-white rounded-xl border border-slate-100 p-3 items-center">
                  <Text className="text-slate-400 text-xs mb-1">Done</Text>
                  <Text className="text-slate-900 text-lg font-bold">{floorWorkerHome.vehiclesDone}</Text>
                  <Text className="text-slate-500 text-xs mt-1">step complete</Text>
                </View>
                <View className="flex-1 bg-white rounded-xl border border-slate-100 p-3 items-center">
                  <Text className="text-slate-400 text-xs mb-1">Pending</Text>
                  <Text className="text-slate-900 text-lg font-bold">{floorWorkerHome.vehiclesPending}</Text>
                  <Text className="text-slate-500 text-xs mt-1">your step</Text>
                </View>
              </View>
            </>
          ) : null}
        </View>

        <View className="px-4 pb-4">
          {moduleGroups.map((group) => {
            const open = !closedGroups.has(group.key)
            return (
              <View key={group.key} className="mb-3">
                <TouchableOpacity
                  className="flex-row items-center justify-between py-2"
                  onPress={() => toggleGroup(group.key)}
                  accessibilityRole="button"
                  accessibilityState={{ expanded: open }}
                  accessibilityLabel={`${group.title}, ${group.modules.length} modules`}
                >
                  <View className="flex-row items-center gap-2">
                    <Text className="text-slate-600 text-xs font-bold tracking-wide uppercase">{group.title}</Text>
                    <Text className="text-slate-500 text-xs bg-slate-200 px-1.5 rounded-full font-semibold">{group.modules.length}</Text>
                  </View>
                  <Icon name={open ? 'chevron-up' : 'chevron-down'} size={16} color="#64748b" strokeWidth={2.2} />
                </TouchableOpacity>

                {open
                  ? group.modules.map((module) => (
                      <TouchableOpacity
                        key={module.key}
                        className="bg-white rounded-xl border border-slate-100 flex-row items-center p-3 mb-2"
                        activeOpacity={0.7}
                        onPress={() => openModule(module)}
                        disabled={!module.route}
                        accessibilityRole="button"
                        accessibilityLabel={`Open ${module.label}${module.count != null ? `, ${module.count} cars waiting` : ''}`}
                      >
                        <View className={`h-12 w-12 rounded-full ${module.iconBg} items-center justify-center mr-3`}>
                          <Icon name={module.icon} size={22} color="#1e293b" strokeWidth={1.8} />
                        </View>
                        <View className="flex-1">
                          <View className="flex-row items-center gap-1.5 mb-0.5">
                            <Text className="text-slate-900 font-bold text-sm">{module.label}</Text>
                            {module.count != null ? (
                              <View
                                className="min-w-[24px] h-6 px-1.5 rounded-full bg-yellow-400 items-center justify-center"
                                accessibilityLabel={`${module.count} cars waiting`}
                              >
                                <Text className="text-slate-900 text-xs font-extrabold">{module.count}</Text>
                              </View>
                            ) : (
                              <View className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                            )}
                          </View>
                          <Text className="text-slate-500 text-xs">{module.description}</Text>
                        </View>
                        <View className="items-end gap-2">
                          {module.status ? (
                            <Text className="text-slate-600 text-xs bg-slate-100 px-2 py-1 rounded-full font-medium">
                              {module.status}
                            </Text>
                          ) : null}
                          <Icon name="arrow-right" size={16} color="#cbd5e1" strokeWidth={2} />
                        </View>
                      </TouchableOpacity>
                    ))
                  : null}
              </View>
            )
          })}
        </View>
      </ScrollView>
    </SafeAreaView>
  )
}
