/**
 * Floor job screen: one car, one job. Uses the same tables and functions as the Floor Work screen
 * (bodyshop_floor_role_daily_logs + photos, complete_bodyshop_floor_work_role) and the floor app
 * functions (bodyshop_my_floor_jobs, bodyshop_floor_start_role, bodyshop_floor_report_problem).
 */
import { supabase } from '../supabase'
import { fetchMyFloorJobs, type StepResult } from './bodyshopSteps'
import { fetchFloorBoard, fetchMyEmployeeCode } from './bodyshopFloorBoard'
import {
  fetchRoleDailyLogPhotos,
  resolveRoleLogPhotoPreviewUrl,
  syncFloorWorkPhotosToDrive,
  uploadRoleDailyLogPhotoFromUri,
  upsertRoleDailyLog,
} from './bodyshopFloorRoleWorkLog'
import { bodyshopFloorWorkTodayIstDate, normalizeBodyshopFloorWorkJc } from '../bodyshopFloorRoleWorkLog'
import { cleanNote, extraFloorJobs, sameJobRoles, type FloorRole } from '../bodyshopSteps/floorJobApp'
import type { MyFloorJob } from '../bodyshopSteps/appSteps'
import type { PickedWorkPhoto } from '../workPhotoCapture'

export type JobPhoto = { id: number; url: string | null; takenAt: string; mine: boolean; byName: string | null }

export type FloorJobDetail = {
  job: MyFloorJob
  photos: JobPhoto[]
  /** photos I added for this job since I started it (or all mine when the start time is unknown) */
  myPhotoCount: number
  todayNote: string
}

type LogRow = { id: number; employee_code: string; employee_name: string | null; floor_role: string; update_date: string; note_text: string | null; is_support: boolean | null }

async function me(): Promise<{ code: string; dealer: string; email: string | null; name: string | null }> {
  const [{ data: auth }, code, dealer] = await Promise.all([
    supabase.auth.getUser(),
    supabase.rpc('my_employee_code'),
    supabase.rpc('my_dealer_code'),
  ])
  if (code.error) throw new Error(code.error.message)
  if (dealer.error) throw new Error(dealer.error.message)
  const c = String(code.data ?? '').trim().toUpperCase()
  const d = String(dealer.data ?? '').trim()
  if (!c) throw new Error('Your login is not linked to an employee. Ask the admin.')
  if (!d) throw new Error('Your dealer is not set up. Ask the admin.')
  let name: string | null = null
  if (auth.user?.id) {
    const { data: link } = await supabase
      .from('user_employee_links')
      .select('employee_master(employee_name)')
      .eq('user_id', auth.user.id)
      .eq('employee_code', c)
      .eq('is_active', true)
      .limit(1)
      .maybeSingle()
    const em = (link as { employee_master?: unknown } | null)?.employee_master
    const one = (Array.isArray(em) ? em[0] : em) as { employee_name?: string | null } | null | undefined
    name = String(one?.employee_name ?? '').trim() || null
  }
  return { code: c, dealer: d, email: auth.user?.email ?? null, name }
}

/** Jobs where I am an extra worker (DBL-0230). Empty when the floor board cannot be read. */
export async function fetchMyExtraFloorJobs(): Promise<MyFloorJob[]> {
  const [rows, code] = await Promise.all([fetchFloorBoard(), fetchMyEmployeeCode()])
  return extraFloorJobs(rows ?? [], code)
}

export async function loadFloorJob(jobCardNumber: string, role: FloorRole, extra = false): Promise<FloorJobDetail> {
  const jc = normalizeBodyshopFloorWorkJc(jobCardNumber)
  const same = (j: MyFloorJob) => normalizeBodyshopFloorWorkJc(j.job_card_number) === jc && j.floor_role === role
  const [jobs, who] = await Promise.all([extra ? Promise.resolve([] as MyFloorJob[]) : fetchMyFloorJobs(), me()])
  // Main worker / helper first; otherwise an extra worker on this job.
  const job = jobs.find(same) ?? (await fetchMyExtraFloorJobs()).find(same)
  if (!job) throw new Error('This job is not in your list any more. It may be finished or given to someone else.')
  const asExtra = !!job.is_extra

  const { data, error } = await supabase
    .from('bodyshop_floor_role_daily_logs')
    .select('id, employee_code, employee_name, floor_role, update_date, note_text, is_support')
    .eq('job_card_number', jc)
    .in('floor_role', sameJobRoles(role))
    .order('update_date', { ascending: false })
    .limit(60)
  if (error) throw new Error(error.message)
  const logs = (data ?? []) as LogRow[]
  const logById = new Map(logs.map((l) => [l.id, l]))
  const today = bodyshopFloorWorkTodayIstDate()
  const todayLog = logs.find((l) => l.update_date === today && l.floor_role === role && l.employee_code.toUpperCase() === who.code && !!l.is_support === asExtra)

  const rows = (await fetchRoleDailyLogPhotos(logs.map((l) => l.id)))
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
  const photos: JobPhoto[] = await Promise.all(
    rows.slice(0, 30).map(async (p) => {
      const log = logById.get(p.log_id)
      return {
        id: p.id,
        url: await resolveRoleLogPhotoPreviewUrl(p, 3600).catch(() => null),
        takenAt: p.created_at,
        mine: !!log && log.employee_code.toUpperCase() === who.code && log.floor_role === role,
        byName: log?.employee_name ?? null,
      }
    }),
  )
  const startedMs = job.started_at ? new Date(job.started_at).getTime() : null
  const myPhotoCount = rows.filter((p) => {
    const log = logById.get(p.log_id)
    if (!log || log.employee_code.toUpperCase() !== who.code || log.floor_role !== role) return false
    return startedMs == null || new Date(p.created_at).getTime() >= startedMs - 60_000
  }).length

  return { job, photos, myPhotoCount, todayNote: todayLog?.note_text ?? '' }
}

async function upsertMyLog(job: MyFloorJob, note: string) {
  const who = await me()
  const row = await upsertRoleDailyLog({
    jobCardNumber: job.job_card_number,
    repairCardId: job.repair_card_id,
    dealerCode: who.dealer,
    floorRole: job.floor_role,
    employeeCode: who.code,
    employeeName: who.name,
    noteText: cleanNote(note),
    // an extra worker's log is a support log, as on the old Floor Work screen
    isSupport: !!job.is_extra,
    actorEmail: who.email,
  })
  return { row, who }
}

/** Upload work photos into today's log for this job; copies to Google Drive like the Floor Work screen. */
export async function addJobPhotos(job: MyFloorJob, photos: PickedWorkPhoto[], note: string, startOrder: number): Promise<number> {
  if (!photos.length) return 0
  const { row, who } = await upsertMyLog(job, note)
  const saved = []
  for (let i = 0; i < photos.length; i++) {
    saved.push(await uploadRoleDailyLogPhotoFromUri({
      logId: row.id,
      dealerCode: who.dealer,
      jobCardNumber: job.job_card_number,
      regNumber: job.reg_number,
      uri: photos[i].uri,
      mimeType: photos[i].mime,
      sortOrder: startOrder + i,
    }))
  }
  // Drive copy; the photos stay saved even if this fails (the Floor Work queue retries).
  void syncFloorWorkPhotosToDrive(saved, job.job_card_number).catch(() => undefined)
  return saved.length
}

export async function saveJobNote(job: MyFloorJob, note: string): Promise<void> {
  await upsertMyLog(job, note)
}

/** "Done": the database checks the slot is mine and it is this job's turn. */
export async function finishJob(job: MyFloorJob): Promise<StepResult> {
  const { data: auth } = await supabase.auth.getUser()
  const { data, error } = await supabase.rpc('complete_bodyshop_floor_work_role', {
    p_job_card_number: normalizeBodyshopFloorWorkJc(job.job_card_number),
    p_floor_role: job.floor_role,
    p_actor_email: auth.user?.email ?? null,
  })
  if (error) throw new Error(error.message)
  const res = (data ?? {}) as { ok?: boolean; error?: string }
  return res.error ? { ok: false, error: res.error } : { ok: true }
}
