/**
 * jobCardPending.ts — accident cars whose job card the EV / PV AI employee could not open (DBL-0326).
 * Same file on web and mobile.
 */
import { supabase } from '../supabase'
import { ok, fail, type ApiResult } from './types'

export interface JobCardPending {
  reception_entry_id: number
  reg_number: string
  model: string | null
  sa_name: string | null
  employee: 'EV' | 'PV'
  reason: string
  /** What staff should do. */
  todo: string
  /** "Fixed, check now" may be pressed. */
  can_check: boolean
  /** "Don't retry" may be pressed. */
  can_pause: boolean
  /** Staff paused automatic re-checks. */
  retry_paused: boolean
  /** Resume automatic re-checks (undo Don't retry). */
  can_resume: boolean
  /** Admin: queue again even after "tried 3 times". */
  can_force?: boolean
  /** The AI is looking at this car now. */
  checking: boolean
  next_check_at: string | null
  blocked_since: string
  entry_at: string
}

export async function listJobCardPending(): Promise<ApiResult<JobCardPending[]>> {
  try {
    const { data, error } = await supabase.rpc('ai_job_card_pending')
    return error ? fail(error) : ok((data ?? []) as JobCardPending[])
  } catch (e) {
    return fail(e, 'Could not load pending job cards')
  }
}

/** Starts the AI for this car now. Data is null when started, else the reason it could not. */
export async function checkJobCardNow(entryId: number): Promise<ApiResult<string | null>> {
  try {
    const { data, error } = await supabase.rpc('ai_job_card_check_now', { p_entry: entryId })
    if (error) return fail(error)
    return ok(data === 'queued' ? null : String(data ?? 'Could not start'))
  } catch (e) {
    return fail(e, 'Could not start the check')
  }
}

/** Resume automatic AI re-checks after Don't retry (does not run the AI immediately unless queued). */
export async function forceJobCardRetry(entryId: number): Promise<ApiResult<string | null>> {
  try {
    const { data, error } = await supabase.rpc('ai_job_card_force_retry', { p_entry: entryId })
    if (error) return fail(error)
    return ok(data === 'queued' ? null : String(data ?? 'Could not start'))
  } catch (e) {
    return fail(e, 'Could not force retry')
  }
}

export async function resumeJobCardRetry(entryId: number): Promise<ApiResult<string | null>> {
  try {
    const { data, error } = await supabase.rpc('ai_job_card_resume_retry', { p_entry: entryId })
    if (error) return fail(error)
    return ok(data === 'queued' ? null : String(data ?? 'Could not resume'))
  } catch (e) {
    return fail(e, 'Could not resume automatic retry')
  }
}

/** Pauses automatic AI re-checks until staff press Fixed, check now. */
export async function pauseJobCardRetry(entryId: number): Promise<ApiResult<null>> {
  try {
    const { error } = await supabase.rpc('ai_job_card_dont_retry', { p_entry: entryId })
    return error ? fail(error) : ok(null)
  } catch (e) {
    return fail(e, 'Could not pause automatic retry')
  }
}

export function jobCardStatusText(row: JobCardPending): string {
  if (row.checking) return 'AI is checking now…'
  if (row.retry_paused) return 'Automatic retry paused — press Fixed, check now when you are ready.'
  if (!row.next_check_at) return 'No automatic check planned'
  return `Next automatic check ${new Date(row.next_check_at).toLocaleString('en-IN', {
    day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata',
  })}`
}
