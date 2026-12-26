/** Document bytes from storage, or from Google Drive when the file is only there (needs GOOGLE_SERVICE_ACCOUNT_*, as send-transactional-email). */
import { importPKCS8, SignJWT } from 'npm:jose@5.9.6'
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import type { IntimationFile } from '../_shared/bodyshopMail/claimIntimation.ts'

function driveId(f: IntimationFile): string {
  const v = (f.drive_file_id || f.drive_url || '').trim()
  if (!v.includes('http')) return v
  return /\/file\/d\/([\w-]+)/.exec(v)?.[1] ?? /[?&]id=([\w-]+)/.exec(v)?.[1] ?? ''
}

let login: { token: Promise<string>; until: number } | null = null
/** One login for all files of a run (Google's lasts an hour). */
function driveToken(): Promise<string> {
  if (!login || login.until < Date.now()) {
    login = { token: driveLogin(), until: Date.now() + 45 * 60_000 }
    login.token.catch(() => { login = null })
  }
  return login.token
}

async function driveLogin(): Promise<string> {
  const email = Deno.env.get('GOOGLE_SERVICE_ACCOUNT_EMAIL') ?? ''
  // stored either as it is or base64 encoded, like in the other functions
  const b64 = Deno.env.get('GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY_BASE64')
  const pem = (b64 ? atob(b64) : Deno.env.get('GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY') ?? '').replace(/\\n/g, '\n')
  if (!email || !pem) throw new Error('Google Drive is not connected')
  const key = pem.includes('BEGIN PRIVATE KEY') ? pem : `-----BEGIN PRIVATE KEY-----\n${pem.replace(/\s/g, '')}\n-----END PRIVATE KEY-----`
  const aud = 'https://oauth2.googleapis.com/token'
  const assertion = await new SignJWT({ scope: 'https://www.googleapis.com/auth/drive.readonly' })
    .setProtectedHeader({ alg: 'RS256', typ: 'JWT' }).setIssuer(email).setSubject(email).setAudience(aud)
    .setIssuedAt().setExpirationTime('10m').sign(await importPKCS8(key, 'RS256'))
  const res = await fetch(aud, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
  })
  const token = (await res.json().catch(() => null))?.access_token
  if (!token) throw new Error(`Google Drive login answered ${res.status}`)
  return token
}

/** Google's own JPEG of a file in Drive, at most `size` pixels: for types the AI cannot open (HEIC) and for smaller photos. Null if there is none. */
export async function driveJpeg(f: Pick<IntimationFile, 'drive_file_id' | 'drive_url'>, size: number): Promise<Uint8Array | null> {
  const id = driveId(f as IntimationFile)
  if (!id) return null
  const headers = { Authorization: `Bearer ${await driveToken()}` }
  const meta = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}?fields=thumbnailLink&supportsAllDrives=true`, { headers })
  const link = String((await meta.json().catch(() => null))?.thumbnailLink ?? '')
  if (!/^https:\/\/[\w.-]+\.(googleusercontent|google)\.com\//.test(link)) return null
  const res = await fetch(link.replace(/=s\d+$/, `=s${size}`), { headers })
  if (!res.ok || !/^image\/(jpeg|png)/.test(res.headers.get('content-type') ?? '')) return null
  const bytes = new Uint8Array(await res.arrayBuffer())
  return bytes.length ? bytes : null
}

export async function fileBytes(sb: SupabaseClient, f: IntimationFile): Promise<Uint8Array> {
  let why = 'no file'
  if (f.storage_path) {
    const { data, error } = await sb.storage.from(f.storage_bucket || 'autodoc').download(f.storage_path.replace(/^\/+/, ''))
    if (data && data.size > 0) return new Uint8Array(await data.arrayBuffer())
    why = error?.message ?? 'empty file'
  }
  const id = driveId(f)
  if (id) {
    const res = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true`, {
      headers: { Authorization: `Bearer ${await driveToken()}` },
    })
    if (res.ok) {
      const bytes = new Uint8Array(await res.arrayBuffer())
      if (bytes.length) return bytes
    }
    why = `Google Drive answered ${res.status}`
  }
  throw new Error(why)
}
