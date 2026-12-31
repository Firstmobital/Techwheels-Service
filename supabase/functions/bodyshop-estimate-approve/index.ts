/**
 * bodyshop-estimate-approve — a person approves the estimate of step 2 (DBL-0328).
 *
 * { card_id, rev, total }: rev and total are what the person had on the screen.
 *  1. bodyshop_ai_estimate_approve  freezes the lines (database checks who may approve, and that nothing changed);
 *  2. the PDF is made from those frozen lines and stored in the car's document folder;
 *  3. bodyshop_ai_estimate_finish   attaches the file, fills the amount and moves the car on.
 * { card_id, rev, preview: true }: the same PDF of the draft, only to print and check (DBL-0383). Nothing is saved.
 * Steps 1 and 3 run as the signed-in person. If step 2 or 3 fails, approving again carries on with the same version.
 */
import { encodeBase64 } from 'jsr:@std/encoding@1/base64'
import { createClient } from 'npm:@supabase/supabase-js@2'
import { estimatePdf, type EstimatePdfData } from '../_shared/bodyshopEstimatePdf.ts'

const URL_ = Deno.env.get('SUPABASE_URL') ?? ''
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type' }
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { ...cors, 'Cache-Control': 'no-store' } })

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  const authorization = req.headers.get('Authorization') ?? ''
  if (!authorization) return json({ ok: false, error: 'Please sign in again.' }, 401)
  const user = createClient(URL_, Deno.env.get('SUPABASE_ANON_KEY') ?? '', { global: { headers: { Authorization: authorization } }, auth: { persistSession: false } })
  try {
    const body = await req.json().catch(() => ({}))
    const cardId = Number(body.card_id), rev = Number(body.rev), total = Number(body.total)
    if (body.preview === true) {
      if (!Number.isInteger(cardId) || cardId <= 0 || !Number.isInteger(rev)) return json({ ok: false, error: 'Open the estimate again.' }, 400)
      const { data: p, error } = await user.rpc('bodyshop_ai_estimate_preview', { p_card_id: cardId, p_rev: rev })
      if (error) throw new Error(error.message)
      if (!p?.ok) return json(p)
      const est = p.estimate as EstimatePdfData
      return json({ ok: true, file_name: `Estimate_${est.reg_number}_${est.number}_${est.draft ? 'draft' : `v${est.version}`}.pdf`, pdf_base64: encodeBase64(await estimatePdf(est)) })
    }
    if (!Number.isInteger(cardId) || cardId <= 0 || !Number.isInteger(rev) || !Number.isFinite(total)) return json({ ok: false, error: 'Open the estimate again.' }, 400)

    const { data: a, error } = await user.rpc('bodyshop_ai_estimate_approve', { p_card_id: cardId, p_rev: rev, p_total: total })
    if (error) throw new Error(error.message)
    if (!a?.ok || a.done) return json(a)

    const est = a.estimate as EstimatePdfData
    const pdf = await estimatePdf(est)
    const file = `Estimate_${est.reg_number}_${est.number}_v${est.version}.pdf`
    const path = `${a.dealer}/service-advisor-bodyshop-docs/${cardId}/doc_estimate/${Date.now()}_${file}`
    const service = createClient(URL_, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '', { auth: { persistSession: false } })
    const { error: upErr } = await service.storage.from('autodoc').upload(path, pdf, { contentType: 'application/pdf' })
    if (upErr) throw new Error(upErr.message)

    const { data: f, error: finErr } = await user.rpc('bodyshop_ai_estimate_finish', {
      p_card_id: cardId, p_version: a.version, p_storage_path: path, p_file_name: file, p_file_size_bytes: pdf.length,
    })
    if (finErr) throw new Error(finErr.message)
    return json({ ...f, file_name: file, storage_path: path, file_size_bytes: pdf.length })
  } catch (e) {
    console.error('[bodyshop-estimate-approve]', e instanceof Error ? e.message : e)
    return json({ ok: false, error: 'The approval is not finished. Please press Approve again.' }, 500)
  }
})
