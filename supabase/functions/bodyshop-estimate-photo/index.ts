/**
 * bodyshop-estimate-photo — one photo of the car of an estimate task, for the EV / PV estimate employees (DBL-0332).
 *
 * Receiving photos are moved to Google Drive soon after the upload, so the employee cannot open them from storage.
 * POST { task_id, path } → JPEG. The caller's own key is used to read the task: only the server key may do that
 * (bodyshop_ai_estimate_task_read), and only a photo on that task's list is given out.
 */
import { createClient } from 'npm:@supabase/supabase-js@2'
import { driveJpeg, fileBytes } from '../bodyshop-claim-intimation/files.ts'

const SIZE = 1568
const json = (body: unknown, status: number) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

Deno.serve(async (req) => {
  const key = (req.headers.get('Authorization') ?? '').replace(/^Bearer /, '') || (req.headers.get('apikey') ?? '')
  if (req.method !== 'POST' || !key) return json({ error: 'Not allowed.' }, 401)
  try {
    const { task_id, path } = await req.json().catch(() => ({}))
    const db = createClient(Deno.env.get('SUPABASE_URL') ?? '', key, { auth: { persistSession: false } })
    const { data: task, error } = await db.rpc('bodyshop_ai_estimate_task_read', { p_task_id: String(task_id ?? '') })
    if (error) return json({ error: 'Not allowed.' }, 403)
    if (!task?.ok || !(task.photos as { path: string }[]).some((p) => p.path === path)) return json({ error: 'This photo is not on the task.' }, 404)
    const { data: f, error: rowError } = await db.from('bodyshop_intake_vehicle_photos')
      .select('file_name, content_type, storage_bucket, storage_path, drive_file_id, drive_url').eq('storage_path', path).limit(1).maybeSingle()
    if (rowError) throw new Error(rowError.message)
    if (!f) return json({ error: 'The file is gone.' }, 404)
    const small = await driveJpeg(f, SIZE).catch(() => null)
    const bytes = small ?? (/^image\/(jpe?g|png)$/i.test(f.content_type ?? '') ? await fileBytes(db, { ...f, bytes: null }) : null)
    if (!bytes) return json({ error: `This type of file cannot be shown (${f.content_type || 'unknown'}).` }, 415)
    return new Response(bytes, { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' } })
  } catch (e) {
    console.error('[bodyshop-estimate-photo]', e instanceof Error ? e.message : e)
    return json({ error: 'Google Drive did not give the photo.' }, 502)
  }
})
