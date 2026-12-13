import { supabase } from '../supabase'
import { ok, type ApiResult } from './types'

export type HomeDashboardMetrics = {
  importDatasets: number | null
  latestImportUpdatedAt: string | null
  activeUsers: number | null
}

export async function getHomeDashboardMetrics(): Promise<ApiResult<HomeDashboardMetrics>> {
  const [importRes, activeUsersRes] = await Promise.all([
    supabase
      .from('import_metadata')
      .select('table_name, last_updated_at')
      .not('last_updated_at', 'is', null)
      .limit(500),
    supabase
      .from('users')
      .select('id', { count: 'estimated', head: true })
      .eq('is_active', true),
  ])

  let importDatasets: number | null = null
  let latestImportUpdatedAt: string | null = null

  if (!importRes.error) {
    const tableNames = new Set<string>()

    for (const row of importRes.data ?? []) {
      const tableName = String(row.table_name ?? '').trim()
      const updatedAt = String(row.last_updated_at ?? '').trim()

      if (tableName) tableNames.add(tableName)

      if (updatedAt) {
        if (!latestImportUpdatedAt || updatedAt > latestImportUpdatedAt) {
          latestImportUpdatedAt = updatedAt
        }
      }
    }

    importDatasets = tableNames.size
  }

  const activeUsers = activeUsersRes.error ? null : (activeUsersRes.count ?? 0)

  return ok({
    importDatasets,
    latestImportUpdatedAt,
    activeUsers,
  })
}
