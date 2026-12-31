import { useEffect } from 'react'
import * as Notifications from 'expo-notifications'
import { router } from 'expo-router'
import { useAuth } from '../../context/AuthContext'
import { useCustomerSession } from '../../context/CustomerSessionContext'
import {
  readStaffPushEnabled,
  registerCustomerPush,
  registerStaffPush,
} from './pushRegistration'

type CustomerPushRoute =
  | 'survey-approval'
  | 'estimate'
  | 'gatepass'
  | 'invoices'
  | 'tracker'
  | 'chat'

function navigateCustomerRoute(route: CustomerPushRoute) {
  switch (route) {
    case 'survey-approval':
      router.push('/(customer)/survey-approval')
      return
    case 'estimate':
      router.push('/(customer)/estimate')
      return
    case 'gatepass':
      router.push('/(customer)/gatepass')
      return
    case 'invoices':
      router.push('/(customer)/invoices')
      return
    case 'tracker':
      router.push('/(customer)/tracker')
      return
    case 'chat':
      router.push('/(customer)/chat')
      return
    default:
      router.push('/(customer)')
  }
}

export function openFromNotificationData(
  data: Record<string, unknown> | undefined,
  setSelectedReg?: (reg: string) => void
) {
  if (!data) return

  const audience = String(data.audience || '')
  const reg = typeof data.reg_number === 'string' ? data.reg_number : ''

  if (audience === 'customer') {
    if (reg && setSelectedReg) setSelectedReg(reg)
    const route = String(data.route || '').trim() as CustomerPushRoute
    if (route) {
      navigateCustomerRoute(route)
      return
    }
    if (data.chat_id) {
      const contact = typeof data.contact_key === 'string' ? data.contact_key : ''
      router.push({
        pathname: '/(customer)/chat',
        params:
          reg && contact && contact !== 'advisor'
            ? { reg, contact }
            : reg
              ? { reg }
              : {},
      })
    }
    return
  }

  if (data.type === 'bodyshop_alert') {
    // Bodyshop team alerts: bodyshop-notify sends the screen to open.
    switch (String(data.screen || '')) {
      case 'bodyshop-my-jobs':
        router.push('/(tabs)/bodyshop-my-jobs')
        return
      case 'bodyshop-floor-team':
        router.push('/(tabs)/bodyshop-floor-team')
        return
      case 'bodyshop-floor':
        router.push('/bodyshop-floor-board')
        return
      default:
        router.push('/bodyshop-tracker')
        return
    }
  }

  if (data.type === 'bodyshop_estimate') {
    // The AI estimate is ready to check, or needs something from staff (DBL-0328).
    const cardId = Number(data.repair_card_id)
    if (cardId > 0) router.push(`/bodyshop-estimate/${cardId}`)
    return
  }

  if (data.type === 'job_card_alert') {
    // The AI could not open a job card (DBL-0326): the list is on Reception.
    router.push('/(tabs)/reception')
    return
  }

  if (data.type === 'driver_trip') {
    // A trip taken away from the driver can no longer be opened: show the list.
    const tripId = Number(data.trip_id)
    if (data.kind !== 'removed' && Number.isFinite(tripId) && tripId > 0) router.push(`/driver-trips/${tripId}`)
    else router.push('/(tabs)/driver-tasks')
    return
  }

  if (!data.chat_id) return
  const chatId = String(data.chat_id)
  router.push({ pathname: '/(tabs)/chat', params: { chat: chatId } })
}

export function useChatPush() {
  const { user } = useAuth()
  const { token, setSelectedReg } = useCustomerSession()

  useEffect(() => {
    void Notifications.getLastNotificationResponseAsync().then((response) => {
      if (!response) return
      const data = response.notification.request.content.data as Record<string, unknown> | undefined
      openFromNotificationData(data, setSelectedReg)
    })
  }, [setSelectedReg])

  useEffect(() => {
    const sub = Notifications.addNotificationResponseReceivedListener((response) => {
      const data = response.notification.request.content.data as Record<string, unknown> | undefined
      openFromNotificationData(data, setSelectedReg)
    })
    return () => sub.remove()
  }, [setSelectedReg])

  useEffect(() => {
    let cancelled = false
    if (user?.id) {
      void (async () => {
        const enabled = await readStaffPushEnabled()
        if (cancelled || !enabled) return
        await registerStaffPush()
      })()
    } else if (token) {
      const active = token
      void (async () => {
        if (cancelled) return
        await registerCustomerPush(active)
      })()
    }
    return () => {
      cancelled = true
    }
  }, [user?.id, token])
}
