/**
 * claim-intimation-form — Dual-auth (Customer Mobile App + Staff/Service Advisor Web & Mobile)
 * Edge Function for RC Auto-Fill Claim Intimation and Automated Insurer Claim Form PDF generation (DBL-0377).
 *
 * Auth:
 *   - Staff / Service Advisor / Sales Team: Authorization: Bearer <Supabase Auth JWT>
 *     (verified via sb.auth.getUser + user_can_view_claim_intimation / user_can_modify_claim_intimation).
 *   - Customer Mobile App: body.session_token
 *     (verified via customer_require_session(p_session_token) — same pattern as customer-portal-upload).
 *
 * verify_jwt = false in supabase/config.toml because Customer App uses custom session tokens.
 */
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { decodeBase64, encodeBase64 } from 'jsr:@std/encoding@1/base64'
import { corsHeaders } from '../_shared/cors.ts'
import {
  asObject,
  extractIdspayDataForResponse,
  isIdspayVerificationFailure,
  isIdspayVerificationSuccess,
  mapIdspayDataToColumns,
  pickIdspayDataPayload,
} from '../_shared/idspayRcFields.ts'
import {
  buildEmptyAccidentData,
  cleanText,
  hasIndianLetters,
  matchInsurerCompany,
  normalizeRegNo,
  validateAccidentData,
  type ClaimIntimationAccidentData,
  type ClaimIntimationRcData,
  type InsurerAliasRow,
  type InsurerMatchCandidate,
} from '../_shared/claimIntimationSchema.ts'
import {
  fillInsurerClaimFormPdf,
  inspectPdfTemplate,
  testPrintClaimForm,
} from '../_shared/claimIntimationPdf.ts'
import { CLAIM_FORM_KEYS, fileHash, mapForFile, readFormLayout, readSavedMap, sampleFormValues, type SavedClaimFormMap } from '../_shared/claimFormSetup.ts'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? ''
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY') ?? ''

const RTO_IDSPAY_TABLE = 'rto_idspay'
const APPS_TABLE = 'claim_intimation_applications'
const AUDIT_TABLE = 'rc_lookup_audit'
const TEMPLATES_BUCKET = 'insurance-claim-forms'
const OUTPUT_BUCKET = 'claim-intimation-pdfs'

const CUSTOMER_LIVE_LIMIT_PER_HOUR = Number(Deno.env.get('RC_CUSTOMER_LIVE_LIMIT_HOUR') ?? '5')
const STAFF_LIVE_LIMIT_PER_HOUR = Number(Deno.env.get('RC_STAFF_LIVE_LIMIT_HOUR') ?? '25')
const ORG_LIVE_LIMIT_PER_HOUR = Number(Deno.env.get('RC_ORG_LIVE_LIMIT_HOUR') ?? '120')

type Actor =
  | {
      kind: 'staff'
      userId: string
      email: string
      canView: boolean
      canModify: boolean
      isAdmin: boolean
      canSettings: boolean
    }
  | {
      kind: 'customer'
      profileId: string
      phone: string
    }

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  })
}

function idspayBaseUrl(env: string): string {
  return env.trim().toLowerCase() === 'uat'
    ? 'https://javabackend.idspay.in/api/v1/uat'
    : 'https://javabackend.idspay.in/api/v1/prod'
}

async function resolveActor(
  sb: SupabaseClient,
  req: Request,
  body: Record<string, unknown>,
): Promise<Actor | Response> {
  const sessionToken = cleanText(body.session_token)
  if (sessionToken) {
    const { data, error } = await sb.rpc('customer_require_session', { p_session_token: sessionToken })
    if (error || !Array.isArray(data) || !data[0]?.profile_id) {
      return jsonResponse({ ok: false, error: 'Customer session expired. Please sign in again.' }, 401)
    }
    const row = data[0] as { profile_id: string; phone: string }
    return {
      kind: 'customer',
      profileId: String(row.profile_id),
      phone: String(row.phone ?? ''),
    }
  }

  const authHeader = req.headers.get('Authorization') ?? ''
  const jwt = authHeader.replace(/^Bearer\s+/i, '').trim()
  if (!jwt || jwt === ANON_KEY) {
    return jsonResponse({ ok: false, error: 'Sign in required.' }, 401)
  }

  const { data: who, error: authErr } = await sb.auth.getUser(jwt)
  if (authErr || !who?.user) {
    return jsonResponse({ ok: false, error: 'Session expired. Please log in again.' }, 401)
  }

  const userClient = createClient(SUPABASE_URL, ANON_KEY, {
    auth: { persistSession: false },
    global: { headers: { Authorization: `Bearer ${jwt}` } },
  })

  const [viewRes, modRes, adminRes, settingsRes] = await Promise.all([
    userClient.rpc('user_can_view_claim_intimation'),
    userClient.rpc('user_can_modify_claim_intimation'),
    userClient.rpc('is_admin'),
    userClient.rpc('has_module_view', { p_module: 'settings' }),
  ])

  const isAdmin = adminRes.data === true
  const canView = isAdmin || viewRes.data === true
  const canModify = isAdmin || modRes.data === true

  const canSettings = isAdmin || settingsRes.data === true
  const forSettings = canSettings && cleanText(body.action).startsWith('form_setup_')

  if (!canView && !forSettings) {
    return jsonResponse({ ok: false, error: 'You do not have permission to access Claim Intimation.' }, 403)
  }

  return {
    kind: 'staff',
    userId: who.user.id,
    email: String(who.user.email ?? ''),
    canView,
    canModify,
    isAdmin,
    canSettings,
  }
}

async function loadInsurers(sb: SupabaseClient): Promise<{
  companies: Array<InsurerMatchCandidate & { claim_form_field_map?: unknown }>
  aliases: InsurerAliasRow[]
}> {
  const [{ data: companies }, { data: aliases }] = await Promise.all([
    sb
      .from('settings_insurance_companies')
      .select('id, display_name, sort_order, claim_form_pdf_path, claim_form_pdf_name, claim_form_field_map')
      .eq('is_active', true)
      .order('sort_order', { ascending: true })
      .order('display_name', { ascending: true }),
    sb.from('settings_insurance_company_aliases').select('company_id, alias_key, alias_key_compact'),
  ])
  return {
    companies: (companies ?? []) as Array<InsurerMatchCandidate & { claim_form_field_map?: unknown }>,
    aliases: (aliases ?? []) as InsurerAliasRow[],
  }
}

async function checkAndLogRateLimit(sb: SupabaseClient, actor: Actor): Promise<string | null> {
  const sinceIso = new Date(Date.now() - 60 * 60 * 1000).toISOString()
  const actorId = actor.kind === 'customer' ? actor.profileId : actor.userId
  const actorLimit = actor.kind === 'customer' ? CUSTOMER_LIVE_LIMIT_PER_HOUR : STAFF_LIVE_LIMIT_PER_HOUR

  const [{ count: actorCount }, { count: orgCount }] = await Promise.all([
    sb
      .from(AUDIT_TABLE)
      .select('id', { count: 'exact', head: true })
      .eq('actor_kind', actor.kind)
      .eq('actor_id', actorId)
      .eq('source', 'live')
      .gte('created_at', sinceIso),
    sb
      .from(AUDIT_TABLE)
      .select('id', { count: 'exact', head: true })
      .eq('source', 'live')
      .gte('created_at', sinceIso),
  ])

  if ((actorCount ?? 0) >= actorLimit) {
    return `Hourly RC fetch limit (${actorLimit}/hour) reached. Please try again shortly or enter details manually.`
  }
  if ((orgCount ?? 0) >= ORG_LIVE_LIMIT_PER_HOUR) {
    return 'Workshop RC verification quota reached for this hour. Please try again shortly or enter details manually.'
  }
  return null
}

async function recordAudit(
  sb: SupabaseClient,
  actor: Actor,
  regNo: string,
  source: 'cache' | 'live' | 'error',
  httpStatus: number,
  durationMs: number,
) {
  const actorId = actor.kind === 'customer' ? actor.profileId : actor.userId
  await sb.from(AUDIT_TABLE).insert({
    actor_kind: actor.kind,
    actor_id: actorId,
    reg_no: regNo,
    source,
    http_status: httpStatus,
    duration_ms: Math.max(0, Math.round(durationMs)),
  })
}

async function handleFetchRc(sb: SupabaseClient, actor: Actor, body: Record<string, unknown>): Promise<Response> {
  const regNo = normalizeRegNo(body.reg_no ?? body.vehicleNumber)
  if (regNo.length < 4 || regNo.length > 15) {
    return jsonResponse({ ok: false, error: 'Please enter a valid vehicle registration number (e.g. RJ14AB1234).' }, 400)
  }

  const forceRefresh = body.force_refresh === true && actor.kind === 'staff' && actor.canModify
  const nowMs = Date.now()
  const { companies, aliases } = await loadInsurers(sb)

  // 1) Check rto_idspay cache first
  const { data: cachedRows, error: cacheErr } = await sb
    .from(RTO_IDSPAY_TABLE)
    .select('*')
    .eq('registration_no', regNo)
    .order('cached_at', { ascending: false })
    .limit(1)

  if (cacheErr) {
    return jsonResponse({ ok: false, error: `RC cache lookup failed: ${cacheErr.message}` }, 500)
  }

  const cached = (cachedRows?.[0] as Record<string, unknown> | undefined) ?? null
  const cacheValid = Boolean(
    !forceRefresh && cached?.expires_at && new Date(String(cached.expires_at)).getTime() > nowMs,
  )

  if (cached && cacheValid) {
    await sb
      .from(RTO_IDSPAY_TABLE)
      .update({
        access_count: Number(cached.access_count ?? 0) + 1,
        last_accessed_at: new Date().toISOString(),
      })
      .eq('id', cached.id)

    await recordAudit(sb, actor, regNo, 'cache', 200, 0)
    const rcData = extractIdspayDataForResponse(cached) as ClaimIntimationRcData
    const matched = matchInsurerCompany(String(rcData.vehicle_insurance_company_name ?? ''), companies, aliases)
    return jsonResponse({
      ok: true,
      source: 'rto_idspay',
      from_cache: true,
      rto_idspay_id: cached.id,
      fetched_at: cached.cached_at ?? new Date().toISOString(),
      reg_no: regNo,
      data: rcData,
      matched_insurer: matched
        ? {
            id: matched.id,
            display_name: matched.display_name,
            has_pdf: Boolean(matched.claim_form_pdf_path),
            pdf_name: matched.claim_form_pdf_name ?? null,
          }
        : null,
    })
  }

  // 2) Enforce live rate limit before hitting IDSPay
  const limitErr = await checkAndLogRateLimit(sb, actor)
  if (limitErr) {
    return jsonResponse({ ok: false, error: limitErr }, 429)
  }

  const apiId = Deno.env.get('IDSPAY_API_ID') ?? ''
  const apiKey = Deno.env.get('IDSPAY_API_KEY') ?? ''
  const tokenId = Deno.env.get('IDSPAY_TOKEN_ID') ?? ''
  const idspayEnv = Deno.env.get('IDSPAY_ENV') ?? 'prod'
  const cacheTtlHours = Number(Deno.env.get('RTO_CACHE_TTL_HOURS') ?? '24')

  if (!apiId || !apiKey || !tokenId) {
    return jsonResponse({ ok: false, error: 'RC verification service credentials are not configured on the server.' }, 500)
  }

  const url = `${idspayBaseUrl(idspayEnv).replace(/\/$/, '')}/srv2/validation/rc`
  const startedAt = performance.now()
  let apiRes: Response
  try {
    apiRes = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_id: apiId,
        api_key: apiKey,
        token_id: tokenId,
        reg_no: regNo,
      }),
      signal: AbortSignal.timeout(25000),
    })
  } catch (e) {
    const durationMs = performance.now() - startedAt
    await recordAudit(sb, actor, regNo, 'error', 504, durationMs)
    return jsonResponse(
      { ok: false, error: `RC lookup timed out (${e instanceof Error ? e.message : 'network error'}). Please retry or type details manually.` },
      504,
    )
  }

  const durationMs = performance.now() - startedAt
  const upstreamJson = await apiRes.json().catch(() => ({}))

  if (!apiRes.ok) {
    await recordAudit(sb, actor, regNo, 'error', apiRes.status, durationMs)
    const msg = String(asObject(upstreamJson)?.message ?? `RC provider error (HTTP ${apiRes.status})`)
    return jsonResponse({ ok: false, error: msg }, 502)
  }

  if (isIdspayVerificationFailure(upstreamJson)) {
    await recordAudit(sb, actor, regNo, 'error', 422, durationMs)
    const root = asObject(upstreamJson)
    return jsonResponse(
      { ok: false, error: String(root?.message ?? 'RC verification failed. Please check the registration number.') },
      422,
    )
  }

  if (!isIdspayVerificationSuccess(upstreamJson)) {
    await recordAudit(sb, actor, regNo, 'error', 502, durationMs)
    return jsonResponse({ ok: false, error: 'Unexpected RC provider response. Please retry or fill manually.' }, 502)
  }

  const data = pickIdspayDataPayload(upstreamJson)
  if (!data.reg_no) data.reg_no = regNo

  const ttl = Number.isFinite(cacheTtlHours) && cacheTtlHours > 0 ? cacheTtlHours : 24
  const now = new Date()
  const expires = new Date(now.getTime() + ttl * 60 * 60 * 1000)
  const cachePayload: Record<string, unknown> = {
    registration_no: regNo,
    source: 'idspay',
    provider_response: upstreamJson,
    verified: true,
    verified_at: now.toISOString(),
    cached_at: now.toISOString(),
    expires_at: expires.toISOString(),
    cache_ttl_hours: ttl,
    last_accessed_at: now.toISOString(),
    access_count: 1,
    last_api_call_duration_ms: Math.max(0, Math.round(durationMs)),
    ...mapIdspayDataToColumns(data),
  }

  let savedRow: Record<string, unknown> | null = null
  if (cached?.id) {
    const { data: updated, error: updErr } = await sb
      .from(RTO_IDSPAY_TABLE)
      .update({
        ...cachePayload,
        access_count: Number(cached.access_count ?? 0) + 1,
      })
      .eq('id', cached.id)
      .select('*')
      .single()
    if (!updErr && updated) savedRow = updated as Record<string, unknown>
  } else {
    const { data: inserted, error: insErr } = await sb
      .from(RTO_IDSPAY_TABLE)
      .insert(cachePayload)
      .select('*')
      .single()
    if (!insErr && inserted) savedRow = inserted as Record<string, unknown>
  }

  await recordAudit(sb, actor, regNo, 'live', 200, durationMs)

  const responseData = extractIdspayDataForResponse(savedRow ?? mapIdspayDataToColumns(data)) as ClaimIntimationRcData
  const matched = matchInsurerCompany(String(responseData.vehicle_insurance_company_name ?? ''), companies, aliases)

  return jsonResponse({
    ok: true,
    source: 'live',
    from_cache: false,
    rto_idspay_id: savedRow?.id ?? null,
    fetched_at: now.toISOString(),
    reg_no: regNo,
    data: responseData,
    matched_insurer: matched
      ? {
          id: matched.id,
          display_name: matched.display_name,
          has_pdf: Boolean(matched.claim_form_pdf_path),
          pdf_name: matched.claim_form_pdf_name ?? null,
        }
      : null,
  })
}

async function saveApplication(
  sb: SupabaseClient,
  actor: Actor,
  body: Record<string, unknown>,
  requireValidAccident: boolean,
): Promise<{ row: Record<string, unknown> } | Response> {
  if (actor.kind === 'staff' && !actor.canModify) {
    return jsonResponse({ ok: false, error: 'You have view-only access to Claim Intimation.' }, 403)
  }

  const regNo = normalizeRegNo(body.reg_no)
  if (regNo.length < 4 || regNo.length > 15) {
    return jsonResponse({ ok: false, error: 'Valid vehicle registration number is required.' }, 400)
  }

  const rcData = (asObject(body.rc_data) ?? {}) as ClaimIntimationRcData
  const accidentData = buildEmptyAccidentData((asObject(body.accident_data) ?? {}) as Partial<ClaimIntimationAccidentData>)
  if (accidentData.driver_same_as_owner && !cleanText(accidentData.driver_name)) {
    accidentData.driver_name = cleanText(rcData.owner_name)
  }
  if (actor.kind === 'customer' && !cleanText(accidentData.customer_mobile) && actor.phone) {
    accidentData.customer_mobile = actor.phone.replace(/\D/g, '').slice(-10)
  }

  if (requireValidAccident) {
    const errs = validateAccidentData(accidentData)
    if (errs.length) {
      return jsonResponse({ ok: false, error: errs.join(' ') }, 400)
    }
  }

  const insurerCompanyId = Number(body.insurer_company_id) || null
  let insurerDisplayName = cleanText(body.insurer_display_name) || cleanText(rcData.vehicle_insurance_company_name)
  if (insurerCompanyId) {
    const { data: ins } = await sb
      .from('settings_insurance_companies')
      .select('display_name')
      .eq('id', insurerCompanyId)
      .maybeSingle()
    if (ins?.display_name) insurerDisplayName = String(ins.display_name)
  }

  const statusInput = cleanText(body.status)
  const nextStatus = statusInput === 'submitted' || statusInput === 'archived' || statusInput === 'pdf_generated'
    ? statusInput
    : (requireValidAccident ? 'submitted' : 'draft')

  const existingId = Number(body.id) || null
  const fields: Record<string, unknown> = {
    reg_no: regNo,
    status: nextStatus,
    rto_idspay_id: cleanText(body.rto_idspay_id) || null,
    rc_source: ['rto_idspay', 'live', 'manual'].includes(String(body.rc_source ?? '')) ? body.rc_source : 'manual',
    rc_fetched_at: cleanText(body.rc_fetched_at) || null,
    rc_data: rcData,
    accident_data: accidentData,
    insurer_company_id: insurerCompanyId,
    insurer_display_name: insurerDisplayName || null,
    owner_name: cleanText(rcData.owner_name) || null,
    model: cleanText(rcData.model) || null,
    chassis: cleanText(rcData.chassis) || null,
    engine: cleanText(rcData.engine) || null,
    policy_no: cleanText(rcData.vehicle_insurance_policy_number) || null,
    policy_valid_upto: cleanText(rcData.vehicle_insurance_upto) || null,
    rc_financer: cleanText(rcData.rc_financer) || null,
    customer_phone: cleanText(accidentData.customer_mobile).replace(/\D/g, '').slice(-10) || (actor.kind === 'customer' ? actor.phone : null),
  }

  if (body.rc_snapshot && typeof body.rc_snapshot === 'object') {
    fields.rc_snapshot = body.rc_snapshot
  }

  if (existingId) {
    let query = sb.from(APPS_TABLE).select('*').eq('id', existingId)
    if (actor.kind === 'customer') {
      query = query.eq('customer_profile_id', actor.profileId)
    }
    const { data: existing, error: findErr } = await query.maybeSingle()
    if (findErr || !existing) {
      return jsonResponse({ ok: false, error: 'Claim intimation record not found or access denied.' }, 404)
    }
    if (actor.kind === 'staff') {
      fields.updated_by = actor.userId
      fields.updated_by_email = actor.email
    }
    const { data: updated, error: updErr } = await sb
      .from(APPS_TABLE)
      .update(fields)
      .eq('id', existingId)
      .select('*')
      .single()
    if (updErr || !updated) {
      return jsonResponse({ ok: false, error: updErr?.message ?? 'Could not update claim intimation.' }, 500)
    }
    return { row: updated as Record<string, unknown> }
  }

  const insertPayload: Record<string, unknown> = {
    ...fields,
    submitted_by_kind: actor.kind,
    customer_profile_id: actor.kind === 'customer' ? actor.profileId : null,
    created_by: actor.kind === 'staff' ? actor.userId : null,
    created_by_email: actor.kind === 'staff' ? actor.email : null,
    updated_by: actor.kind === 'staff' ? actor.userId : null,
    updated_by_email: actor.kind === 'staff' ? actor.email : null,
  }

  const { data: created, error: insErr } = await sb
    .from(APPS_TABLE)
    .insert(insertPayload)
    .select('*')
    .single()

  if (insErr || !created) {
    return jsonResponse({ ok: false, error: insErr?.message ?? 'Could not save claim intimation.' }, 500)
  }
  return { row: created as Record<string, unknown> }
}

async function handleGeneratePdf(sb: SupabaseClient, actor: Actor, body: Record<string, unknown>): Promise<Response> {
  let row: Record<string, unknown>
  if (body.rc_data || body.accident_data || !body.id) {
    const saved = await saveApplication(sb, actor, body, true)
    if (saved instanceof Response) return saved
    row = saved.row
  } else {
    let q = sb.from(APPS_TABLE).select('*').eq('id', Number(body.id))
    if (actor.kind === 'customer') q = q.eq('customer_profile_id', actor.profileId)
    const { data, error } = await q.maybeSingle()
    if (error || !data) return jsonResponse({ ok: false, error: 'Application not found.' }, 404)
    row = data as Record<string, unknown>
  }

  const appId = Number(row.id)
  const appNo = String(row.application_no ?? `CI-${appId}`)
  const regNo = normalizeRegNo(row.reg_no)
  const rcData = (asObject(row.rc_data) ?? {}) as ClaimIntimationRcData
  const accidentData = buildEmptyAccidentData((asObject(row.accident_data) ?? {}) as Partial<ClaimIntimationAccidentData>)

  let insurerId = Number(row.insurer_company_id) || null
  let insurerName = cleanText(row.insurer_display_name) || cleanText(rcData.vehicle_insurance_company_name)
  let templatePath: string | null = null
  let templateName: string | null = null
  let savedMap: unknown = null

  const { companies, aliases } = await loadInsurers(sb)
  const matchedCompany = insurerId
    ? companies.find((c) => c.id === insurerId) ?? null
    : matchInsurerCompany(insurerName, companies, aliases)

  if (matchedCompany) {
    insurerId = matchedCompany.id
    insurerName = matchedCompany.display_name
    templatePath = matchedCompany.claim_form_pdf_path ?? null
    templateName = matchedCompany.claim_form_pdf_name ?? null
    savedMap = matchedCompany.claim_form_field_map ?? null
  }

  let templateBytes: Uint8Array | null = null
  if (templatePath) {
    const { data: blob, error: dlErr } = await sb.storage.from(TEMPLATES_BUCKET).download(templatePath)
    if (!dlErr && blob) {
      templateBytes = new Uint8Array(await blob.arrayBuffer())
    } else {
      console.error('Could not download insurer template PDF:', templatePath, dlErr?.message)
      return jsonResponse({ ok: false, error: `The blank claim form of ${insurerName} could not be opened. Please try again.` }, 502)
    }
  }

  // The form is printed in English letters: a cause typed in Hindi would come out empty
  if (hasIndianLetters(accidentData.cause_of_loss)) {
    const { data: cfg } = await sb.from('wa_agent_config').select('openai_api_key').eq('id', 1).maybeSingle()
    const key = String(cfg?.openai_api_key ?? '').trim()
    const english = key ? await causeInEnglish(key, `Spoken explanation: "${accidentData.cause_of_loss}"`).catch(() => '') : ''
    if (!english || hasIndianLetters(english)) {
      return jsonResponse({ ok: false, error: 'Please write "How did the accident happen?" in English. The form cannot print Hindi.' }, 422)
    }
    accidentData.cause_of_loss = english
  }

  const result = await fillInsurerClaimFormPdf({
    payload: {
      application_no: appNo,
      reg_no: regNo,
      insurer_display_name: insurerName,
      rc_data: rcData,
      accident_data: accidentData,
    },
    templateBytes,
    savedMap,
  })

  const safeInsurerSlug = (insurerName || 'motor').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 32)
  const fileName = `${appNo}_${regNo}_${safeInsurerSlug}_claim_form.pdf`
  const storagePath = `${appNo}/${Date.now()}_${fileName}`

  const { error: uploadErr } = await sb.storage
    .from(OUTPUT_BUCKET)
    .upload(storagePath, result.bytes, { contentType: 'application/pdf', upsert: true })

  if (uploadErr) {
    return jsonResponse({ ok: false, error: `Could not store generated PDF: ${uploadErr.message}` }, 500)
  }

  const nowIso = new Date().toISOString()
  const { data: updated } = await sb
    .from(APPS_TABLE)
    .update({
      status: 'pdf_generated',
      insurer_company_id: insurerId,
      insurer_display_name: insurerName || null,
      generated_pdf_path: storagePath,
      generated_pdf_name: fileName,
      generated_pdf_at: nowIso,
      generated_pdf_mode: result.mode,
    })
    .eq('id', appId)
    .select('*')
    .single()

  const { data: signed, error: signErr } = await sb.storage
    .from(OUTPUT_BUCKET)
    .createSignedUrl(storagePath, 3600, { download: false })

  if (signErr || !signed?.signedUrl) {
    return jsonResponse({ ok: false, error: signErr?.message ?? 'PDF saved, but signed download link failed.' }, 500)
  }

  return jsonResponse({
    ok: true,
    application: updated ?? row,
    pdf: {
      url: signed.signedUrl,
      file_name: fileName,
      mode: result.mode,
      page_count: result.pageCount,
      filled_field_count: result.filledFieldCount,
      insurer_template_used: Boolean(templateBytes),
      insurer_template_name: templateName,
    },
  })
}

async function handleDownloadPdf(sb: SupabaseClient, actor: Actor, body: Record<string, unknown>): Promise<Response> {
  const id = Number(body.id)
  if (!Number.isInteger(id) || id <= 0) {
    return jsonResponse({ ok: false, error: 'Application id is required.' }, 400)
  }
  let q = sb.from(APPS_TABLE).select('id, generated_pdf_path, generated_pdf_name, generated_pdf_mode').eq('id', id)
  if (actor.kind === 'customer') q = q.eq('customer_profile_id', actor.profileId)
  const { data, error } = await q.maybeSingle()
  if (error || !data) return jsonResponse({ ok: false, error: 'Application not found.' }, 404)
  if (!data.generated_pdf_path) {
    return jsonResponse({ ok: false, error: 'No PDF generated yet for this application.' }, 404)
  }
  const { data: signed, error: signErr } = await sb.storage
    .from(OUTPUT_BUCKET)
    .createSignedUrl(String(data.generated_pdf_path), 3600, { download: false })
  if (signErr || !signed?.signedUrl) {
    return jsonResponse({ ok: false, error: signErr?.message ?? 'Could not create PDF link.' }, 500)
  }
  return jsonResponse({
    ok: true,
    url: signed.signedUrl,
    file_name: data.generated_pdf_name,
    mode: data.generated_pdf_mode,
  })
}

let repairCardColumn: boolean | null = null
async function hasRepairCardColumn(sb: SupabaseClient): Promise<boolean> {
  if (repairCardColumn) return true
  const { error } = await sb.from(APPS_TABLE).select('repair_card_id').limit(1)
  repairCardColumn = !error
  return repairCardColumn
}

async function handleList(sb: SupabaseClient, actor: Actor, body: Record<string, unknown>): Promise<Response> {
  const search = cleanText(body.search)
  const sourceFilter = cleanText(body.submitted_by_kind)
  const limit = Math.min(200, Math.max(1, Number(body.limit) || 60))

  let q = sb
    .from(APPS_TABLE)
    .select(
      'id, application_no, reg_no, status, submitted_by_kind, customer_phone, rc_source, rc_fetched_at, insurer_company_id, insurer_display_name, owner_name, model, policy_no, policy_valid_upto, generated_pdf_path, generated_pdf_name, generated_pdf_at, generated_pdf_mode, created_by_email, created_at, updated_at',
    )
    .order('created_at', { ascending: false })
    .limit(limit)

  if (actor.kind === 'customer') {
    q = q.eq('customer_profile_id', actor.profileId)
  } else if (sourceFilter === 'customer' || sourceFilter === 'staff') {
    q = q.eq('submitted_by_kind', sourceFilter)
  }
  // records that "Receive the car" fills (Repair Tracker step 1) are listed once their form is printed; cash cars have none.
  // Read as a filter on a new column: skipped until DBL-0392 is in the database.
  if (await hasRepairCardColumn(sb)) q = q.or('repair_card_id.is.null,generated_pdf_at.not.is.null')

  if (search) {
    const safe = search.replace(/[,%()]/g, '')
    q = q.or(
      `application_no.ilike.%${safe}%,reg_no.ilike.%${safe}%,owner_name.ilike.%${safe}%,policy_no.ilike.%${safe}%,insurer_display_name.ilike.%${safe}%`,
    )
  }

  const { data, error } = await q
  if (error) return jsonResponse({ ok: false, error: error.message }, 500)
  return jsonResponse({ ok: true, items: data ?? [] })
}

async function handleGet(sb: SupabaseClient, actor: Actor, body: Record<string, unknown>): Promise<Response> {
  const id = Number(body.id)
  if (!Number.isInteger(id) || id <= 0) {
    return jsonResponse({ ok: false, error: 'Application id is required.' }, 400)
  }
  let q = sb.from(APPS_TABLE).select('*').eq('id', id)
  if (actor.kind === 'customer') q = q.eq('customer_profile_id', actor.profileId)
  const { data, error } = await q.maybeSingle()
  if (error || !data) return jsonResponse({ ok: false, error: 'Application not found.' }, 404)
  return jsonResponse({ ok: true, application: data })
}

async function handleInspectTemplates(sb: SupabaseClient, actor: Actor): Promise<Response> {
  if (actor.kind !== 'staff' || !actor.isAdmin) {
    return jsonResponse({ ok: false, error: 'Admin access required.' }, 403)
  }
  const { companies } = await loadInsurers(sb)
  const report = []
  for (const c of companies) {
    if (!c.claim_form_pdf_path) {
      report.push({ id: c.id, display_name: c.display_name, has_pdf: false })
      continue
    }
    const { data: blob, error } = await sb.storage.from(TEMPLATES_BUCKET).download(c.claim_form_pdf_path)
    if (error || !blob) {
      report.push({ id: c.id, display_name: c.display_name, has_pdf: true, error: error?.message ?? 'download failed' })
      continue
    }
    const bytes = new Uint8Array(await blob.arrayBuffer())
    const info = await inspectPdfTemplate(bytes)
    report.push({
      id: c.id,
      display_name: c.display_name,
      has_pdf: true,
      pdf_name: c.claim_form_pdf_name,
      ...info,
    })
  }
  return jsonResponse({ ok: true, templates: report })
}

/** Settings, Insurance companies: teach the system where the details go on a blank claim form. */
async function handleFormSetup(sb: SupabaseClient, actor: Actor, action: string, body: Record<string, unknown>): Promise<Response> {
  if (actor.kind !== 'staff' || !actor.canSettings) return jsonResponse({ ok: false, error: 'You need access to Settings for this.' }, 403)

  const load = async (path: string) => {
    const { data, error } = await sb.storage.from(TEMPLATES_BUCKET).download(path)
    if (error || !data) throw new Error('The blank claim form could not be opened. Please try again.')
    return new Uint8Array(await data.arrayBuffer())
  }
  const COLUMNS = 'id, display_name, claim_form_pdf_path, claim_form_field_map'

  if (action === 'form_setup_status') {
    const { data, error } = await sb.from('settings_insurance_companies').select(COLUMNS).not('claim_form_pdf_path', 'is', null)
    if (error) throw error
    const forms = await Promise.all((data ?? []).map(async (c) => {
      try {
        const bytes = await load(c.claim_form_pdf_path)
        const sha = await fileHash(bytes)
        if (mapForFile(sha, c.claim_form_field_map)) return { id: c.id, status: 'ready' }
        const inspected = await inspectPdfTemplate(bytes)
        if (inspected.acroFields.filter((f) => f.mappedKey).length >= 4) return { id: c.id, status: 'ready' }
        return { id: c.id, status: readSavedMap(c.claim_form_field_map)?.sha256 === sha ? 'draft' : 'blank' }
      } catch {
        return { id: c.id, status: 'error' }
      }
    }))
    return jsonResponse({ ok: true, forms })
  }

  if (action === 'form_setup_read') {
    const layout = String(body.layout ?? '')
    if (!layout.trim() || layout.length > 60_000) return jsonResponse({ ok: false, error: 'This form is too long for the AI. Please place the details by hand.' }, 400)
    const { data: cfg } = await sb.from('wa_agent_config').select('openai_api_key').eq('id', 1).maybeSingle()
    const key = String(cfg?.openai_api_key ?? '').trim()
    if (!key) return jsonResponse({ ok: false, error: 'The AI key is missing. Please place the details by hand.' }, 503)
    return jsonResponse({ ok: true, places: await readFormLayout(key, layout) })
  }

  const { data: company, error } = await sb.from('settings_insurance_companies').select(COLUMNS).eq('id', Number(body.company_id)).maybeSingle()
  if (error) throw error
  if (!company?.claim_form_pdf_path) return jsonResponse({ ok: false, error: 'Upload the blank claim form first.' }, 404)
  const bytes = await load(company.claim_form_pdf_path)
  const sha256 = await fileHash(bytes)

  if (action === 'form_setup_open') {
    const saved = readSavedMap(company.claim_form_field_map)
    const own = saved?.sha256 === sha256 ? saved : null
    const map = own ?? mapForFile(sha256, null)
    return jsonResponse({
      ok: true, sha256, pdf_base64: encodeBase64(bytes), keys: CLAIM_FORM_KEYS, sample: sampleFormValues(),
      status: own ? own.status : map ? 'approved' : 'none',
      map: map ? { unit: map.unit, size: map.size, items: map.items } : null,
    })
  }

  if (body.sha256 !== sha256) return jsonResponse({ ok: false, error: 'The PDF was replaced in the meantime. Please open it again.' }, 409)
  const next: SavedClaimFormMap = {
    version: 1, sha256, status: body.approve === true ? 'approved' : 'draft', unit: 1, size: Number(body.size) || 8.5,
    items: body.items as SavedClaimFormMap['items'], saved_at: new Date().toISOString(), approved_by: body.approve === true ? actor.userId : null,
  }
  const { pageCount } = await inspectPdfTemplate(bytes)
  const known = new Set(CLAIM_FORM_KEYS.map((k) => k.key))
  // details of the built-in forms that are not offered in Settings may stay
  for (const i of mapForFile(sha256, null)?.items ?? []) known.add(i.key)
  if (!readSavedMap(next) || !next.items.length || next.items.some((i) => i.page >= pageCount || !known.has(i.key))) {
    return jsonResponse({ ok: false, error: 'Nothing is placed on the form yet, or a place is not valid.' }, 400)
  }

  if (action === 'form_setup_test') {
    const pdf = await testPrintClaimForm(bytes, mapForFile(sha256, { ...next, status: 'approved' })!)
    return jsonResponse({ ok: true, pdf_base64: encodeBase64(pdf) })
  }
  if (action === 'form_setup_save') {
    const { data: done, error: saveError } = await sb.from('settings_insurance_companies')
      .update({ claim_form_field_map: next, updated_at: next.saved_at })
      .eq('id', company.id).eq('claim_form_pdf_path', company.claim_form_pdf_path).select('id')
    if (saveError) throw saveError
    if (!done?.length) return jsonResponse({ ok: false, error: 'The PDF was replaced in the meantime. Please open it again.' }, 409)
    return jsonResponse({ ok: true, status: next.status })
  }
  return jsonResponse({ ok: false, error: `Unknown action: ${action}` }, 400)
}

const MAX_AUDIO_BYTES = 10 * 1024 * 1024

function guessAudioFile(mimeRaw: string, nameRaw: string): { fileName: string; mimeType: string } {
  const mime = mimeRaw.split(';')[0].trim().toLowerCase()
  const lowerName = nameRaw.trim().toLowerCase()
  if (mime.includes('webm') || lowerName.endsWith('.webm')) return { fileName: 'accident.webm', mimeType: 'audio/webm' }
  if (mime.includes('ogg') || lowerName.endsWith('.ogg')) return { fileName: 'accident.ogg', mimeType: 'audio/ogg' }
  if (mime.includes('wav') || lowerName.endsWith('.wav')) return { fileName: 'accident.wav', mimeType: 'audio/wav' }
  if (mime.includes('mpeg') || mime.includes('mp3') || lowerName.endsWith('.mp3')) return { fileName: 'accident.mp3', mimeType: 'audio/mpeg' }
  if (mime.startsWith('video/') || lowerName.endsWith('.mp4')) return { fileName: 'accident.mp4', mimeType: 'video/mp4' }
  return { fileName: 'accident.m4a', mimeType: 'audio/mp4' }
}

/** The cause of the accident in English, as the insurer's form needs it. Empty when the AI did not answer. */
async function causeInEnglish(openaiKey: string, text: string): Promise<string> {
  const rewriteRes = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${openaiKey}`,
    },
    signal: AbortSignal.timeout(30_000),
    body: JSON.stringify({
      model: 'gpt-4o-mini',
      temperature: 0.2,
      max_tokens: 240,
      messages: [
        {
          role: 'system',
          content:
            'You format a customer\'s spoken car accident explanation (which may be in Hindi, Hinglish, or casual English) into a clear, formal, grammatically correct English "Cause of Accident" statement for an Indian motor insurance claim form. Keep it concise (1 to 3 clear sentences, max 350 characters), factual, and ready to print on the claim form. Strictly use ONLY facts stated by the speaker or provided context — NEVER invent dates, times, vehicle numbers, speeds, police reports, or injuries that were not mentioned. Output ONLY the final polished English paragraph with no quotes or preamble.',
        },
        { role: 'user', content: text },
      ],
    }),
  })

  if (!rewriteRes.ok) {
    console.error('[claim-intimation-form] Rewrite error', rewriteRes.status, (await rewriteRes.text()).slice(0, 300))
    return ''
  }
  const rewriteJson = await rewriteRes.json().catch(() => ({}))
  return cleanText(rewriteJson?.choices?.[0]?.message?.content)
}

async function handleTranscribeAccident(sb: SupabaseClient, body: Record<string, unknown>): Promise<Response> {
  const audioB64Raw = String(body.audio_base64 ?? '').trim()
  let rawTranscript = cleanText(body.raw_text)

  if (!audioB64Raw && !rawTranscript) {
    return jsonResponse({ ok: false, error: 'Please record your voice first.' }, 400)
  }

  const { data: cfg } = await sb.from('wa_agent_config').select('openai_api_key').eq('id', 1).maybeSingle()
  const openaiKey = String(cfg?.openai_api_key ?? '').trim()
  if (!openaiKey) {
    return jsonResponse({ ok: false, error: 'AI voice service is not configured (Settings -> WA Agent).' }, 500)
  }

  // Step 1: Speech-to-Text via OpenAI gpt-4o-transcribe (handles Hindi, Hinglish, and English cleanly)
  if (audioB64Raw) {
    const pureB64 = audioB64Raw.includes(',') ? audioB64Raw.slice(audioB64Raw.indexOf(',') + 1).trim() : audioB64Raw
    let bytes: Uint8Array
    try {
      bytes = decodeBase64(pureB64)
    } catch {
      return jsonResponse({ ok: false, error: 'Invalid audio recording payload. Please speak again.' }, 400)
    }
    if (bytes.byteLength < 400) {
      return jsonResponse({ ok: false, error: 'Recording was too short. Please hold/speak for at least 2 seconds.' }, 400)
    }
    if (bytes.byteLength > MAX_AUDIO_BYTES) {
      return jsonResponse({ ok: false, error: 'Recording is too large (max 10 MB). Please keep it brief.' }, 400)
    }

    const { fileName, mimeType } = guessAudioFile(String(body.mime_type ?? ''), String(body.file_name ?? ''))
    const form = new FormData()
    form.append('file', new File([bytes], fileName, { type: mimeType }))
    form.append('model', 'gpt-4o-transcribe')
    form.append(
      'prompt',
      'Indian car owner explaining a motor vehicle accident in Hindi, Hinglish, or English for an insurance claim form (bumper, bonnet, windshield, headlight, door, fender, side mirror, bike, scooter, auto, car, truck, brake, road, parking).',
    )
    form.append('response_format', 'json')

    const sttRes = await fetch('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${openaiKey}` },
      body: form,
      signal: AbortSignal.timeout(45_000),
    })

    if (!sttRes.ok) {
      console.error('[claim-intimation-form] STT error', sttRes.status, (await sttRes.text()).slice(0, 300))
      return jsonResponse({ ok: false, error: `Could not understand the voice recording right now (AI ${sttRes.status}). Please speak again.` }, 502)
    }
    const sttJson = await sttRes.json().catch(() => ({}))
    rawTranscript = cleanText(sttJson?.text)
    if (!rawTranscript) {
      return jsonResponse({ ok: false, error: 'No speech was detected in the recording. Please speak clearly and try again.' }, 422)
    }
  }

  // Step 2: Rewrite into a clear, formal, grammatically correct English insurance claim "Cause of Accident"
  const damagedParts = Array.isArray(body.damaged_parts)
    ? body.damaged_parts.map((x) => cleanText(x)).filter(Boolean)
    : []
  const accidentPlace = cleanText(body.accident_place)

  const contextLines = [
    `Spoken explanation: "${rawTranscript}"`,
    accidentPlace ? `Place mentioned on form: ${accidentPlace}` : '',
    damagedParts.length ? `Selected damaged areas: ${damagedParts.join(', ')}` : '',
  ].filter(Boolean).join('\n')

  const polishedCause = await causeInEnglish(openaiKey, contextLines) || rawTranscript

  return jsonResponse({
    ok: true,
    raw_transcript: rawTranscript,
    polished_cause: polishedCause,
  })
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return jsonResponse({ ok: false, error: 'POST only' }, 405)

  try {
    if (!SUPABASE_URL || !SERVICE_KEY) {
      return jsonResponse({ ok: false, error: 'Missing Supabase server configuration.' }, 500)
    }
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
    const sb = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } })

    const actor = await resolveActor(sb, req, body)
    if (actor instanceof Response) return actor

    const action = cleanText(body.action)
    switch (action) {
      case 'list_insurers': {
        const { companies } = await loadInsurers(sb)
        return jsonResponse({
          ok: true,
          insurers: companies.map((c) => ({
            id: c.id,
            display_name: c.display_name,
            has_pdf: Boolean(c.claim_form_pdf_path),
            pdf_name: c.claim_form_pdf_name ?? null,
          })),
        })
      }
      case 'fetch_rc':
        return await handleFetchRc(sb, actor, body)
      case 'transcribe_accident':
        return await handleTranscribeAccident(sb, body)
      case 'save': {
        const saved = await saveApplication(sb, actor, body, body.status === 'submitted')
        if (saved instanceof Response) return saved
        return jsonResponse({ ok: true, application: saved.row })
      }
      case 'list':
        return await handleList(sb, actor, body)
      case 'get':
        return await handleGet(sb, actor, body)
      case 'generate_pdf':
        return await handleGeneratePdf(sb, actor, body)
      case 'download_pdf':
        return await handleDownloadPdf(sb, actor, body)
      case 'inspect_templates':
        return await handleInspectTemplates(sb, actor)
      case 'form_setup_status':
      case 'form_setup_open':
      case 'form_setup_read':
      case 'form_setup_test':
      case 'form_setup_save':
        return await handleFormSetup(sb, actor, action, body)
      default:
        return jsonResponse({ ok: false, error: `Unknown action: ${action || '(empty)'}` }, 400)
    }
  } catch (err) {
    console.error('claim-intimation-form error:', err)
    return jsonResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500)
  }
})
