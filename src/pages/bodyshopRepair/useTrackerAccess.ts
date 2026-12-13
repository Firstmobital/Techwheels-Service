import { useEffect, useState } from 'react'
import { supabase } from '../../lib/supabase'
import { isBodyshopManagerRole, normalizeAccessToken } from '../../lib/businessRoles'

export type TrackerAccess = {
  loading: boolean
  /** Platform admin or BODYSHOP_MANAGER (Manager control + Settings). */
  isManager: boolean
  /** Platform admin only (users.role ADMIN / SUPER ADMIN), as public.is_admin(). */
  isAdmin: boolean
  email: string | null
}

/** Same rule as bodyshop_is_step_manager() in the database. */
export function useTrackerAccess(): TrackerAccess {
  const [state, setState] = useState<TrackerAccess>({ loading: true, isManager: false, isAdmin: false, email: null })

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const { data: auth } = await supabase.auth.getUser()
        const userId = auth.user?.id
        if (!userId) {
          if (!cancelled) setState({ loading: false, isManager: false, isAdmin: false, email: null })
          return
        }
        const [profileRes, scopeRes] = await Promise.all([
          supabase.from('users').select('role, is_active').eq('id', userId).maybeSingle(),
          supabase.rpc('get_my_bodyshop_employee_scope'),
        ])
        const role = normalizeAccessToken((profileRes.data as { role?: string | null } | null)?.role)
        const active = (profileRes.data as { is_active?: boolean | null } | null)?.is_active === true
        const isAdmin = active && (role === 'ADMIN' || role === 'SUPER ADMIN')
        const rows = (scopeRes.data ?? []) as { role?: string | null }[]
        const isManager = isAdmin || rows.some((r) => isBodyshopManagerRole(r.role))
        if (!cancelled) setState({ loading: false, isManager, isAdmin, email: auth.user?.email ?? null })
      } catch {
        if (!cancelled) setState({ loading: false, isManager: false, isAdmin: false, email: null })
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  return state
}
