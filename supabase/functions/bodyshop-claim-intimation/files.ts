/** Document bytes from storage, or from Google Drive when the file is only there (needs GOOGLE_SERVICE_ACCOUNT_*, as send-transactional-email). */
import { importPKCS8, SignJWT } from 'npm:jose@5.9.6'
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import type { IntimationFile } from '../_shared/bodyshopMail/claimIntimation.ts'

function driveId(f: IntimationFile): string {
  const v = (f.drive_file_id || f.drive_url || '').trim()
  if (!v.includes('http')) return v
  return /\/file\/d\/([\w-]+)/.exec(v)?.[1] ?? /[?&]id=([\w-]+)/.exec(v)?.[1] ?? ''
}

async function driveToken(): Promise<string> {
  const email = Deno.env.get('GOOGLE_SERVICE_ACCOUNT_EMAIL') ?? ''
  const raw = Deno.env.get('GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY_BASE64') ?? ''
  if (!email || !raw) throw new Error('Google Drive is not connected')
  const pem = atob(raw).replace(/\\n/g, '\n')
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
