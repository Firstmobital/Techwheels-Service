/**
 * dealerSettings.ts (web)
 * Read and write dealer-level settings from dealer_settings table.
 */
import { supabase } from '../supabase'
import { getCachedSession } from '../session'

const DEALER_CODE = '3000840'

export interface DealerSettings {
  /** Comma-separated raw string (legacy) */
  reportEmail: string | null
  /** Parsed array — use this for sending to multiple recipients */
  reportEmails: string[]
}

export async function getDealerSettings(): Promise<DealerSettings> {
  const { data, error } = await supabase
    .from('dealer_settings')
    .select('setting_key, setting_value')
    .eq('dealer_code', DEALER_CODE)

  if (error || !data) {
    console.warn('[dealerSettings] fetch failed:', error?.message)
    return { reportEmail: null, reportEmails: [] }
  }

  const map: Record<string, string | null> = {}
  for (const row of data as Array<{ setting_key: string; setting_value: string | null }>) {
    map[row.setting_key] = row.setting_value
  }

  const raw = map['report_email'] ?? null
  const emails = raw
    ? raw.split(',').map((e) => e.trim()).filter((e) => e.length > 0)
    : []

  return { reportEmail: raw, reportEmails: emails }
}

export async function saveDealerSetting(
  key: string,
  value: string,
  updatedBy?: string,
): Promise<{ error: string | null }> {
  const { data: sessionData } = await getCachedSession()
  const email = sessionData.session?.user?.email ?? updatedBy ?? 'unknown'

  const { error } = await supabase
    .from('dealer_settings')
    .upsert(
      {
        dealer_code: DEALER_CODE,
        setting_key: key,
        setting_value: value.trim(),
        updated_by: email,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'dealer_code,setting_key' },
    )

  return { error: error?.message ?? null }
}
