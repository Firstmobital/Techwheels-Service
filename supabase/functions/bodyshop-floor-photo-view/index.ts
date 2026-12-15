/**
 * bodyshop-floor-photo-view — floor work photos for staff (web + app), whoever uploaded them.
 *
 * Floor work photos are copied to Google Drive and the Supabase copy is removed, so the only file is the Drive one,
 * which is not public. Before this, the app showed it through a public Drive thumbnail link, so everyone except the
 * uploader saw an empty box (owner, 15 Dec 2026: "all employees are uploading photos but are not visible to floor
 * incharge ... must be visible to all").
 *
 * POST  { photo_ids: number[] }  with the user's Authorization: Bearer <jwt>
 *   Reads the photo rows with the user's own token, so the table's row-level security decides who may see what
 *   (bodyshop_floor_work_can_access_daily_log: admin, or the floor / floor-work module in the same dealer).
 *   Returns short-lived signed links: { ok, photos: { [id]: { thumb, full } } }.
 * GET   ?id=&s=thumb|full&exp=&sig=
 *   Checks the signature and expiry, then streams the image (Supabase storage if the copy still exists, else Drive
 *   with the service account). Plain links, so they work in <Image>, <img> and the phone's browser.
 *
 * No top-level remote imports (see universal-drive-upload: a static esm.sh import blocked cold start).
 */

type SupabaseClient = {
  from: (table: string) => any
  storage: { from: (bucket: string) => any }
}
let supabaseModulePromise: Promise<{ createClient: (url: string, key: string, opts?: unknown) => SupabaseClient }> | null = null
function loadSupabase() {
  if (!supabaseModulePromise) supabaseModulePromise = import('npm:@supabase/supabase-js@2.43.5')
  return supabaseModulePromise
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
}
const LINK_TTL_SEC = 6 * 60 * 60
const MAX_IDS = 200
const PHOTO_TABLE = 'bodyshop_floor_role_daily_log_photos'
const PHOTO_COLS = 'id, log_id, storage_bucket, storage_path, drive_url, drive_file_id, content_type'
const PHOTO_BUCKET = 'autodoc'

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })
}

// ── signing ──────────────────────────────────────────────────────────────────
function b64url(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i])
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}
let hmacKeyPromise: Promise<CryptoKey> | null = null
function hmacKey(secret: string): Promise<CryptoKey> {
  if (!hmacKeyPromise) {
    hmacKeyPromise = crypto.subtle.importKey(
      'raw', new TextEncoder().encode(`floor-photo-view:${secret}`), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
    )
  }
  return hmacKeyPromise
}
async function sign(secret: string, id: number, size: string, exp: number): Promise<string> {
  const key = await hmacKey(secret)
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${id}.${size}.${exp}`)))
  return b64url(mac)
}
function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let d = 0
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return d === 0
}

// ── Google Drive (service account) ───────────────────────────────────────────
function pemToPkcs8(pem: string): ArrayBuffer {
  const b64 = pem.replace(/-----BEGIN PRIVATE KEY-----/g, '').replace(/-----END PRIVATE KEY-----/g, '').replace(/\s+/g, '')
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out.buffer
}
function servicePrivateKey(): string | null {
  const b64 = Deno.env.get('GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY_BASE64')
  if (b64) {
    // same handling as universal-drive-upload: a PEM (maybe with escaped \n) or the bare key body
    try { return atob(b64).replace(/\\n/g, '\n') } catch { /* fall through */ }
  }
  const raw = Deno.env.get('GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY')
  return raw ? raw.replace(/\\n/g, '\n') : null
}
let cachedToken: { token: string; until: number } | null = null
async function driveToken(): Promise<string> {
  if (cachedToken && cachedToken.until > Date.now() + 60_000) return cachedToken.token
  const email = Deno.env.get('GOOGLE_SERVICE_ACCOUNT_EMAIL')
  const pem = servicePrivateKey()
  if (!email || !pem) throw new Error('Drive is not configured on the server')
  const key = await crypto.subtle.importKey('pkcs8', pemToPkcs8(pem), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign'])
  const now = Math.floor(Date.now() / 1000)
  const enc = new TextEncoder()
  const head = b64url(enc.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' })))
  const body = b64url(enc.encode(JSON.stringify({
    iss: email, sub: email, aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600,
    scope: 'https://www.googleapis.com/auth/drive.readonly',
  })))
  const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, enc.encode(`${head}.${body}`)))
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${head}.${body}.${b64url(sig)}` }),
  })
  if (!res.ok) throw new Error(`Drive sign-in failed: ${res.status}`)
  const j = await res.json() as { access_token?: string; expires_in?: number }
  if (!j.access_token) throw new Error('Drive sign-in failed')
  cachedToken = { token: j.access_token, until: Date.now() + (j.expires_in ?? 3600) * 1000 }
  return j.access_token
}
function driveIdOf(row: { drive_file_id?: string | null; drive_url?: string | null }): string | null {
  const id = String(row.drive_file_id ?? '').trim()
  if (id) return id
  const url = String(row.drive_url ?? '').trim()
  return url.match(/\/file\/d\/([^/?#]+)/)?.[1] ?? url.match(/[?&]id=([^&#]+)/)?.[1] ?? null
}
/**
 * The Drive id on the row can be edited by staff, so it is not trusted on its own: universal-drive-upload names every
 * floor photo `<REG>_SA_BODYSHOP_FLOOR_WORK_<date>_<photo id>.<ext>`, and only a file with that name for this photo
 * id, and an image type, is served. Any other file the service account can see is refused.
 */
async function driveImage(fileId: string, photoId: number, size: string): Promise<Response | null> {
  const token = await driveToken()
  const auth = { Authorization: `Bearer ${token}` }
  const base = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`
  const metaRes = await fetch(`${base}?fields=name,mimeType,thumbnailLink,trashed&supportsAllDrives=true`, { headers: auth })
  if (!metaRes.ok) return null
  const meta = await metaRes.json() as { name?: string; mimeType?: string; thumbnailLink?: string; trashed?: boolean }
  const nameOk = new RegExp(`_SA_BODYSHOP_FLOOR_WORK_.*_${photoId}\\.[a-z0-9]+$`, 'i').test(String(meta.name ?? ''))
  if (!nameOk || meta.trashed || !String(meta.mimeType ?? '').startsWith('image/')) {
    console.warn('[bodyshop-floor-photo-view] drive file refused for photo', photoId)
    return null
  }
  if (size === 'thumb' && meta.thumbnailLink) {
    // thumbnailLink is a googleusercontent.com address returned by the Drive API itself
    const link = String(meta.thumbnailLink)
    if (/^https:\/\/[a-z0-9.-]+\.googleusercontent\.com\//i.test(link)) {
      const t = await fetch(link.replace(/=s\d+$/, '=s480'), { headers: auth })
      if (t.ok) return t
    }
  }
  const full = await fetch(`${base}?alt=media&supportsAllDrives=true`, { headers: auth })
  return full.ok ? full : null
}

// ── handlers ─────────────────────────────────────────────────────────────────
async function handlePost(req: Request, url: string, anonKey: string, secret: string): Promise<Response> {
  const authHeader = req.headers.get('Authorization') ?? ''
  if (!authHeader.startsWith('Bearer ')) return json(401, { ok: false, error: 'Sign in again.' })
  let body: { photo_ids?: unknown }
  try { body = await req.json() } catch { return json(400, { ok: false, error: 'Bad request' }) }
  const ids = Array.from(new Set((Array.isArray(body.photo_ids) ? body.photo_ids : [])
    .map((v) => Number(v)).filter((n) => Number.isInteger(n) && n > 0))).slice(0, MAX_IDS)
  if (ids.length === 0) return json(200, { ok: true, photos: {} })

  const { createClient } = await loadSupabase()
  const userClient = createClient(url, anonKey, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false, autoRefreshToken: false },
  })
  // the user's own token: row-level security decides which photos come back
  const { data, error } = await userClient.from(PHOTO_TABLE).select('id').in('id', ids)
  if (error) return json(/jwt|token|auth/i.test(error.message) ? 401 : 400, { ok: false, error: error.message })

  const exp = Math.floor(Date.now() / 1000) + LINK_TTL_SEC
  const self = `${url}/functions/v1/bodyshop-floor-photo-view`
  const photos: Record<string, { thumb: string; full: string }> = {}
  for (const row of (data ?? []) as Array<{ id: number }>) {
    const link = async (s: string) => `${self}?id=${row.id}&s=${s}&exp=${exp}&sig=${await sign(secret, row.id, s, exp)}`
    photos[String(row.id)] = { thumb: await link('thumb'), full: await link('full') }
  }
  return json(200, { ok: true, photos, expires_at: new Date(exp * 1000).toISOString() })
}

// only ever serve image types, so a hand-edited row cannot make this domain serve a page or script
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'image/gif'])
function imageType(raw: string | null | undefined): string {
  const t = String(raw ?? '').split(';')[0].trim().toLowerCase()
  return IMAGE_TYPES.has(t) ? t : 'image/jpeg'
}

async function handleGet(reqUrl: URL, url: string, serviceKey: string): Promise<Response> {
  const id = Number(reqUrl.searchParams.get('id'))
  const size = reqUrl.searchParams.get('s') === 'full' ? 'full' : 'thumb'
  const exp = Number(reqUrl.searchParams.get('exp'))
  const sig = reqUrl.searchParams.get('sig') ?? ''
  if (!Number.isInteger(id) || id <= 0 || !Number.isFinite(exp) || !sig) return json(400, { ok: false, error: 'Bad link' })
  if (exp < Math.floor(Date.now() / 1000)) return json(403, { ok: false, error: 'This photo link has expired. Open the page again.' })
  if (!sameText(sig, await sign(serviceKey, id, size, exp))) return json(403, { ok: false, error: 'Bad link' })

  const { createClient } = await loadSupabase()
  const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } })
  const { data: row } = await admin.from(PHOTO_TABLE).select(PHOTO_COLS).eq('id', id).maybeSingle()
  if (!row) return json(404, { ok: false, error: 'Photo not found' })

  const headers = {
    ...CORS,
    'Content-Type': imageType(row.content_type),
    'Cache-Control': 'private, max-age=21600',
    'X-Content-Type-Options': 'nosniff',
    'Content-Disposition': `inline; filename="floor-photo-${id}"`,
    'Content-Security-Policy': "default-src 'none'; sandbox",
  }
  const bucket = String(row.storage_bucket ?? '').trim()
  const path = String(row.storage_path ?? '').trim()
  // bucket and path are also editable on the row: only the floor photo folder of this photo's own log is read
  const segs = path.split('/')
  const pathOk = bucket === PHOTO_BUCKET && segs.length === 5 && segs[1] === 'bodyshop-floor-work'
    && segs[3] === String(row.log_id) && segs.every((x) => x !== '' && x !== '.' && x !== '..')
  if (pathOk) {
    const { data: blob } = await admin.storage.from(bucket).download(path)
    if (blob) return new Response(blob, { status: 200, headers })
  }
  const fileId = driveIdOf(row)
  if (fileId) {
    try {
      const res = await driveImage(fileId, id, size)
      if (res?.body) {
        return new Response(res.body, { status: 200, headers: { ...headers, 'Content-Type': imageType(res.headers.get('Content-Type') || row.content_type) } })
      }
    } catch (e) {
      console.error('[bodyshop-floor-photo-view] drive', id, e instanceof Error ? e.message : e)
    }
  }
  return json(404, { ok: false, error: 'The photo file could not be found.' })
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS })
  const url = Deno.env.get('SUPABASE_URL')
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY')
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!url || !anonKey || !serviceKey) return json(500, { ok: false, error: 'Server is not configured' })
  try {
    if (req.method === 'POST') return await handlePost(req, url, anonKey, serviceKey)
    if (req.method === 'GET') return await handleGet(new URL(req.url), url, serviceKey)
    return json(405, { ok: false, error: 'Method not allowed' })
  } catch (e) {
    console.error('[bodyshop-floor-photo-view]', e instanceof Error ? e.message : e)
    return json(500, { ok: false, error: 'Could not load the photo' })
  }
})
