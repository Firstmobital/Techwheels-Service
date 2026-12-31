/** Step 2 estimate by an AI employee (DBL-0328): photos, video, draft lines, approval. Contract: docs/ai-os-platform/BODYSHOP_AI_ESTIMATE.md */
import * as FileSystem from 'expo-file-system/legacy'
import * as Print from 'expo-print'
import { supabase } from '../supabase'
import { AUTODOC_BUCKET } from '../autodocStorage'
import { syncBodyshopDocumentToDrive } from './bodyshopRepairDocumentUpload'
import type { AiEstimate, EstimateLine } from '../bodyshopSteps/aiEstimate'

type Reply = { ok: boolean; error?: string; code?: string } & Record<string, unknown>

async function call(fn: string, args: Record<string, unknown>): Promise<Reply> {
  const { data, error } = await supabase.rpc(fn, args)
  if (error) throw new Error(error.message)
  const r = data as Reply
  if (!r?.ok) throw new Error(r?.error || 'Please try again.')
  return r
}

/** null = the database does not have it yet: the screen works as before. */
export async function loadAiEstimate(cardId: number): Promise<AiEstimate | null> {
  const { data, error } = await supabase.rpc('bodyshop_ai_estimate_get', { p_card_id: cardId })
  if (error) {
    if (error.code === 'PGRST202' || error.code === '42883') return null
    throw new Error(error.message)
  }
  return data?.ok ? (data as AiEstimate) : null
}

const urls = new Map<string, { url: string; until: number }>()
/** Links to show photos and the video; kept for an hour so the pictures do not load again on every refresh. */
export async function signedUrls(paths: string[]): Promise<Record<string, string>> {
  const missing = paths.filter((p) => (urls.get(p)?.until ?? 0) < Date.now())
  if (missing.length) {
    const { data } = await supabase.storage.from(AUTODOC_BUCKET).createSignedUrls(missing, 4000)
    for (const d of data ?? []) if (d.path && d.signedUrl) urls.set(d.path, { url: d.signedUrl, until: Date.now() + 3_600_000 })
  }
  return Object.fromEntries(paths.flatMap((p) => (urls.get(p) ? [[p, urls.get(p)!.url]] : [])))
}

export async function uploadEstimateMedia(
  cardId: number,
  file: { kind: 'photo'; slot: string; uri: string } | { kind: 'video'; uri: string; seconds: number },
): Promise<void> {
  const { data: dc } = await supabase.rpc('my_dealer_code')
  const dealer = String(dc ?? '').trim()
  if (!dealer) throw new Error('Your dealer is not set up. Ask the admin.')
  const mov = file.kind === 'video' && /\.mov$/i.test(file.uri)
  const mime = file.kind === 'photo' ? 'image/jpeg' : mov ? 'video/quicktime' : 'video/mp4'
  const name = `${file.kind === 'photo' ? file.slot : 'video'}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.${file.kind === 'photo' ? 'jpg' : mov ? 'mov' : 'mp4'}`
  const path = `${dealer}/bodyshop-estimate-media/${cardId}/${name}`
  const info = await FileSystem.getInfoAsync(file.uri)
  if (!info.exists) throw new Error('The file is no longer on this phone. Please take it again.')
  const { data: signed, error } = await supabase.storage.from(AUTODOC_BUCKET).createSignedUploadUrl(path)
  if (error || !signed?.signedUrl) throw new Error(error?.message ?? 'Could not prepare the upload')
  const up = await FileSystem.uploadAsync(signed.signedUrl, file.uri, {
    httpMethod: 'PUT', uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT, headers: { 'Content-Type': mime },
  })
  if (up.status < 200 || up.status >= 300) throw new Error(`Upload failed (HTTP ${up.status})`)
  await call('bodyshop_estimate_add_media', {
    p_card_id: cardId, p_kind: file.kind, p_slot: file.kind === 'photo' ? file.slot : null, p_storage_path: path, p_content_type: mime,
    p_file_size_bytes: Number('size' in info ? info.size ?? 0 : 0), p_duration_seconds: file.kind === 'video' ? file.seconds : null,
  })
}

/** 'ai' = send (again) to the AI; 'own' = staff make the estimate themselves. */
export async function chooseEstimateWay(cardId: number, way: 'ai' | 'own', note?: string): Promise<void> {
  await call('bodyshop_ai_estimate_choose', { p_card_id: cardId, p_way: way, p_note: note?.trim() || null })
}

export async function saveEstimateLines(cardId: number, rev: number, lines: EstimateLine[]): Promise<void> {
  await call('bodyshop_ai_estimate_save_lines', { p_card_id: cardId, p_rev: rev, p_lines: lines })
}

export async function reopenEstimate(cardId: number): Promise<void> {
  await call('bodyshop_ai_estimate_reopen', { p_card_id: cardId })
}

/** Back to the photos and video, so the AI makes the estimate again. The car goes back to step 2; the approved version stays in the history. */
export async function makeEstimateAgain(cardId: number): Promise<void> {
  await call('bodyshop_ai_estimate_make_again', { p_card_id: cardId })
}

/** Opens the phone's print screen with the estimate as it stands now. Nothing is approved or saved. */
export async function printEstimate(cardId: number, rev: number): Promise<void> {
  const { data, error } = await supabase.functions.invoke('bodyshop-estimate-approve', { body: { card_id: cardId, rev, preview: true } })
  if (error) throw new Error('The print could not be made. Check the internet and try again.')
  const r = data as Reply & { pdf_base64?: string; file_name?: string }
  if (!r?.ok || !r.pdf_base64) throw new Error(r?.error || 'Please try again.')
  const uri = `${FileSystem.cacheDirectory}${r.file_name ?? 'Estimate.pdf'}`
  await FileSystem.writeAsStringAsync(uri, r.pdf_base64, { encoding: FileSystem.EncodingType.Base64 })
  try {
    await Print.printAsync({ uri })
  } catch (e) {
    // iPhone reports a closed print screen as an error
    if (!/did not complete/i.test(e instanceof Error ? e.message : '')) throw new Error('The print screen could not be opened. Please try again.')
  }
}

/** Makes the PDF, attaches it, fills the amount and moves the car on. Safe to press again after an error. */
export async function approveEstimate(card: { id: number; reg_number: string | null }, rev: number, total: number): Promise<{ moved: boolean; step: number | null }> {
  const { data, error } = await supabase.functions.invoke('bodyshop-estimate-approve', { body: { card_id: card.id, rev, total } })
  if (error) throw new Error('The approval is not finished. Check the internet and press Approve again.')
  const r = data as Reply & { doc_id?: number; storage_path?: string; file_size_bytes?: number; moved?: boolean; step?: number }
  if (!r?.ok) throw new Error(r?.error || 'Please try again.')
  if (r.doc_id && r.storage_path) {
    // Drive copy, as for every other estimate file; the estimate stays saved even if this fails.
    void syncBodyshopDocumentToDrive({ id: r.doc_id, docKey: 'doc_estimate', storagePath: r.storage_path, fileSize: r.file_size_bytes ?? 0, regNo: card.reg_number ?? '' }).catch(() => undefined)
  }
  return { moved: !!r.moved, step: r.step ?? null }
}
