import { supabase } from '../supabase'

const LIST_PAGE = 500

export type BodyshopRepairBoardPeriod = 'this-month' | 'all'

export function currentMonthReceivedRange(): { from: string; to: string } {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
  const year = today.slice(0, 4)
  const month = today.slice(5, 7)
  const lastDay = new Date(Number(year), Number(month), 0).getDate()
  return {
    from: `${year}-${month}-01`,
    to: `${year}-${month}-${String(lastDay).padStart(2, '0')}`,
  }
}

/** Web-aligned repair board load: status + received_at window (default this month). */
export async function fetchBodyshopRepairBoardCards<T = Record<string, unknown>>(options: {
  status: string
  period?: BodyshopRepairBoardPeriod
}): Promise<T[]> {
  const period = options.period ?? 'this-month'
  const range = period === 'this-month' ? currentMonthReceivedRange() : null
  const status = String(options.status ?? 'active').trim() || 'active'

  const all: T[] = []
  for (let from = 0; ; from += LIST_PAGE) {
    let query = supabase
      .from('bodyshop_repair_cards')
      .select('*')
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })

    if (status !== 'all') query = query.eq('overall_status', status)
    if (range) {
      query = query
        .gte('received_at', `${range.from}T00:00:00+05:30`)
        .lte('received_at', `${range.to}T23:59:59.999+05:30`)
    }

    const { data, error } = await query.range(from, from + LIST_PAGE - 1)
    if (error) throw new Error(error.message)

    const batch = (data ?? []) as T[]
    all.push(...batch)
    if (batch.length < LIST_PAGE) break
  }

  return all.filter((row) => String((row as { job_card_no?: string | null }).job_card_no ?? '').trim())
}