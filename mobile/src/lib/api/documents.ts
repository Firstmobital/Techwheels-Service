import { supabase } from '../supabase'
import { AUTODOC_BUCKET } from '../autodocStorage'
import { getSupabaseBaseUrl } from '../env'
import { fail, ok, type ApiResult } from './types'

type UniversalDriveResponse = {
  ok?: boolean
  error?: string
  resource_type?: 'document' | 'panel_photo'
  file_type?: string
  drive_url?: string
  drive_file_id?: string
}

export async function invokeUniversalDriveUpload(input: {
  jobCardId: string
  fileType: string
  storagePath: string
  fileSizeMb: number
  resourceType?: 'document' | 'panel_photo'
  bucketId?: string
}): Promise<ApiResult<UniversalDriveResponse>> {
  const supabaseUrl = getSupabaseBaseUrl()
  const sessionRes = await supabase.auth.getSession()
  const token = sessionRes.data.session?.access_token

  if (!supabaseUrl || !token) return fail('No active session for Drive offload request')

  try {
    const res = await fetch(`${supabaseUrl}/functions/v1/universal-drive-upload`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        resource_type: input.resourceType ?? 'document',
        bucket_id: input.bucketId ?? AUTODOC_BUCKET,
        object_name: input.storagePath,
        job_card_id: input.jobCardId,
        file_type: input.fileType,
        doc_type: input.fileType,
        file_size_mb: input.fileSizeMb,
      }),
    })

    const payload = await res.json().catch(() => ({} as UniversalDriveResponse))
    if (!res.ok || payload?.ok === false) {
      const message = payload?.error || `Universal drive upload failed (${res.status})`
      return fail(message)
    }

    return ok(payload)
  } catch (err) {
    return fail(err instanceof Error ? err.message : 'Universal drive upload failed')
  }
}

