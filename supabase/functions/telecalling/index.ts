import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { corsHeaders } from '../_shared/cors.ts'

/**
 * Structural alias for mutable Supabase filter chain.
 * Supabase's deep generics hit TS2589 (type instantiation too deep) when a
 * chain result is reassigned across conditional branches. Casting to this
 * flat structural type at the chain boundary keeps the builder's runtime
 * behaviour while avoiding the compiler limit.
 * deno-lint-ignore no-explicit-any is needed only because the column values
 * are dynamically typed; the outer interface shape is still narrow.
 */
// deno-lint-ignore no-explicit-any
type TelecallQueryChain = {
  not(col: string, op: string, val: any): TelecallQueryChain
  neq(col: string, val: any): TelecallQueryChain
  gte(col: string, val: any): TelecallQueryChain
  lte(col: string, val: any): TelecallQueryChain
  eq(col: string, val: any): TelecallQueryChain
  then<T>(
    resolve: (v: { data: Record<string, unknown>[] | null; error: { message: string } | null }) => T,
    reject?: (r: unknown) => never,
  ): Promise<T>
}

export default async function handler(req: Request) {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!

    const serviceClient = createClient(supabaseUrl, serviceRoleKey)

    // ── Cron bypass: scheduled/system calls authenticate via shared secret ──
    const cronSecret = req.headers.get('x-cron-secret') || ''
    // TELECALLING_CRON_SECRET must be set in Supabase project secrets.
    // See HUMAN_ACTION_REQUIRED note in CI hardening result.
    const CRON_SECRET = Deno.env.get('TELECALLING_CRON_SECRET') ?? ''
    const isCronCall = cronSecret === CRON_SECRET && cronSecret.length > 0

    let userEmail: string
    let isAdmin: boolean
    let callerName: string

    if (isCronCall) {
      userEmail = 'system@auto-refresh'
      isAdmin = true
      callerName = 'Automated Daily Refresh'
    } else {
      const authHeader = req.headers.get('Authorization') || ''
      const token = authHeader.replace('Bearer ', '')
      if (!token) throw new Error('Missing auth token')

      // Use service-role client to validate the JWT — works for all session types
      const { data: { user }, error: authErr } = await serviceClient.auth.getUser(token)
      if (authErr || !user) throw new Error(`Auth failed: ${authErr?.message || 'no user returned for token'}`)

      const { data: userData, error: userErr } = await serviceClient
        .from('users')
        .select('email, role, full_name')
        .eq('id', user.id)
        .maybeSingle()

      if (userErr) throw new Error(`DB error looking up user ${user.id}: ${userErr.message}`)
      if (!userData) throw new Error(`User not found in public.users for auth id: ${user.id} email: ${user.email}`)
      if (!userData.email) throw new Error(`User found but email is null for id: ${user.id}`)
      userEmail = userData.email
      isAdmin = userData.role === 'admin'
      callerName = userData.full_name || userEmail
    }

    const body = await req.json()
    const action = body.action

    const OUR_DEALERS = ['techwheels', 'first mobital', 'firstmobital']
    const isOurDealer = (name: string | null) => {
      if (!name) return false
      const n = name.toLowerCase()
      return OUR_DEALERS.some(d => n.includes(d))
    }

    // Single source of truth for campaign bucket counts. Statuses must be
    // mutually exclusive across buckets so total_leads == sum of buckets.
    // 'pending' here means "actually callable via get_next" — claimed
    // (assigned/calling) and deferred (callback_later) leads get their own
    // buckets so the summary bar doesn't overstate what's left to call.
    const normReg = (p: string) => {
      const n = (p || '').replace(/\s+/g, '').toUpperCase()
      return n.length > 0 ? n : null
    }
    const phoneDigits = (p: string) => (p || '').replace(/\D/g, '')
    const escapeIlike = (s: string) => s.replace(/[%_\\]/g, '\\$&')

    /** Same rule as edit_assignment: admin, unassigned pool, or current assignee only. */
    const canMutateAssignment = (assignedTo: string | null | undefined) =>
      isAdmin || !assignedTo || assignedTo === userEmail

    const assertCanMutateAssignment = (assignedTo: string | null | undefined) => {
      if (!canMutateAssignment(assignedTo)) {
        throw new Error('Not authorised to update this assignment')
      }
    }

    const computeCampaignCounts = (rows: { status: string }[]) => ({
      pending: rows.filter(r => r.status === 'pending').length,
      in_progress: rows.filter(r => r.status === 'assigned' || r.status === 'calling').length,
      callback_later: rows.filter(r => r.status === 'callback_later').length,
      out_of_window: rows.filter(r => r.status === 'out_of_window').length,
      completed: rows.filter(r => ['completed', 'no_answer', 'not_reachable', 'wrong_number', 'not_interested', 'already_serviced', 'sold_vehicle'].includes(r.status)).length,
      booked: rows.filter(r => r.status === 'booked').length,
    })
    // total_leads must equal the sum of every bucket returned above, or the
    // campaign summary silently drops leads again (this was the original bug).

    // ── ACTION: create_campaign ───────────────────────────────────────────
    if (action === 'create_campaign') {
      if (!isAdmin) throw new Error('Only admin can create campaigns')

      const {
        campaign_name,
        date_from: date_from_raw,
        date_to: date_to_raw,
        upcoming_days = null,        // e.g. 20 → service due in next 20 days from today
        customer_segment = 'all',
        priority_mode = 'service_date',
        warranty_expiry_days = null,
        powertrain_filter = null,
      } = body

      if (!campaign_name) throw new Error('Missing campaign_name')

      // For service_date mode: derive date range from today + upcoming_days (server-side, IST)
      // This ensures the range is always fresh relative to today
      const todayIST = new Date(Date.now() + 5.5 * 3600000).toISOString().split('T')[0]
      let date_from: string
      let date_to: string

      if (priority_mode === 'service_date' || (!priority_mode)) {
        if (upcoming_days) {
          // Dynamic mode: today → today + N days
          date_from = todayIST
          date_to = new Date(Date.now() + 5.5 * 3600000 + Number(upcoming_days) * 86400000).toISOString().split('T')[0]
        } else if (date_from_raw && date_to_raw) {
          // Legacy fixed-date mode: still supported
          date_from = date_from_raw
          date_to = date_to_raw
        } else {
          throw new Error('For service reminder campaigns, provide either upcoming_days (e.g. 20) or date_from + date_to')
        }
      } else {
        // For warranty/insurance modes, dates are computed below; use raw or placeholder
        date_from = date_from_raw || todayIST
        date_to = date_to_raw || todayIST
      }

      const { data: campaign, error: campErr } = await serviceClient
        .from('telecall_campaigns')
        .insert({ campaign_name, date_from, date_to, status: 'active', created_by: userEmail, customer_segment, priority_mode, warranty_expiry_days, powertrain_filter })
        .select().single()

      if (campErr) throw new Error(`Failed to create campaign: ${campErr.message}`)

      let query: TelecallQueryChain = (serviceClient
        .from('all_service_data')
        .select('id, chassis_no, sold_dealer, last_service_dealer, extended_warranty_end_date, assumed_next_service_date, powertrain_type, last_insurance_expiry_date')
        .not('contact_phones', 'is', null)
        .neq('contact_phones', '') as unknown as TelecallQueryChain)

      if (priority_mode === 'warranty_expiry' && warranty_expiry_days) {
        const today = new Date().toISOString().split('T')[0]
        const expiry_to = new Date(Date.now() + warranty_expiry_days * 86400000).toISOString().split('T')[0]
        query = query.not('extended_warranty_end_date', 'is', null).gte('extended_warranty_end_date', today).lte('extended_warranty_end_date', expiry_to)
      } else {
        query = query.not('assumed_next_service_date', 'is', null).gte('assumed_next_service_date', date_from).lte('assumed_next_service_date', date_to)
      }

      if (powertrain_filter && powertrain_filter !== 'all') query = query.eq('powertrain_type', powertrain_filter)

      const { data: allCustomers, error: custErr } = await query
      if (custErr) throw new Error(`Failed to fetch customers: ${custErr.message}`)

      if (!allCustomers || allCustomers.length === 0) {
        await serviceClient.from('telecall_campaigns').delete().eq('id', campaign.id)
        return new Response(JSON.stringify({ success: true, campaign_id: null, total_leads: 0, message: `No customers found with service due between ${date_from} and ${date_to}. Check date range.` }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
      }

      // Deduplicate by chassis_no
      const seenChassis = new Set<string>()
      const uniqueCustomers = (allCustomers as any[]).filter((c: any) => {
        if (!c.chassis_no) return true
        if (seenChassis.has(c.chassis_no)) return false
        seenChassis.add(c.chassis_no)
        return true
      })

      const in30Days = new Date(Date.now() + 30 * 86400000).toISOString().split('T')[0]

      const scoredCustomers = uniqueCustomers.map((c: any) => {
        const soldUs = isOurDealer(c.sold_dealer)
        const lastUs = isOurDealer(c.last_service_dealer)
        const warrantyEndingSoon = c.extended_warranty_end_date && c.extended_warranty_end_date <= in30Days
        let segment: string
        let score: number
        if (soldUs && lastUs) { segment = 'retain_loyal'; score = 100 }
        else if (soldUs && !lastUs) { segment = 'retain_atrisk'; score = 80 }
        else if (!soldUs && lastUs) { segment = 'retain_service_loyal'; score = 60 }
        else { segment = 'conquest'; score = 40 }
        if (warrantyEndingSoon) score += 5
        return { customer: c, segment, score }
      })

      let filtered = scoredCustomers
      if (customer_segment === 'sold_us') filtered = scoredCustomers.filter((r: any) => r.segment === 'retain_loyal' || r.segment === 'retain_atrisk')
      else if (customer_segment === 'sold_others') filtered = scoredCustomers.filter((r: any) => r.segment === 'conquest' || r.segment === 'retain_service_loyal')
      else if (customer_segment === 'last_svc_us') filtered = scoredCustomers.filter((r: any) => isOurDealer(r.customer.last_service_dealer))
      else if (customer_segment === 'last_svc_others') filtered = scoredCustomers.filter((r: any) => r.customer.last_service_dealer && !isOurDealer(r.customer.last_service_dealer))
      else if (customer_segment === 'warranty_expiring') {
        const today = new Date().toISOString().split('T')[0]
        filtered = scoredCustomers.filter((r: any) => r.customer.extended_warranty_end_date && r.customer.extended_warranty_end_date >= today)
      }

      if (filtered.length === 0) {
        await serviceClient.from('telecall_campaigns').delete().eq('id', campaign.id)
        return new Response(JSON.stringify({ success: true, campaign_id: null, total_leads: 0, message: 'No customers match segment filters' }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
      }

      const segmentCounts = filtered.reduce((acc: Record<string, number>, r: any) => { acc[r.segment] = (acc[r.segment] || 0) + 1; return acc }, {} as Record<string, number>)
      const assignments = filtered.map((r: any) => ({ campaign_id: campaign.id, customer_id: r.customer.id, status: 'pending', priority_score: r.score, customer_segment: r.segment }))

      for (let i = 0; i < assignments.length; i += 500) {
        const { error: asgnErr } = await serviceClient.from('telecall_assignments').insert(assignments.slice(i, i + 500))
        if (asgnErr) throw new Error(`Failed to create assignments: ${asgnErr.message}`)
      }

      await serviceClient.from('telecall_campaigns').update({ total_leads: filtered.length, pending_count: filtered.length }).eq('id', campaign.id)

      // Log stats for visibility
      const statsMsg = `Campaign "${campaign_name}": ${allCustomers.length} raw → ${uniqueCustomers.length} after chassis dedup → ${filtered.length} after segment filter. Date range: ${date_from} to ${date_to}`
      console.log(statsMsg)

      return new Response(JSON.stringify({
        success: true,
        campaign_id: campaign.id,
        total_leads: filtered.length,
        segment_counts: segmentCounts,
        stats: {
          raw_from_db: allCustomers.length,
          after_chassis_dedup: uniqueCustomers.length,
          after_segment_filter: filtered.length,
          date_from,
          date_to,
        },
        message: statsMsg,
      }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
    }

    // ── ACTION: refresh_campaign ────────────────────────────────────────────
    // Rolls the campaign's date window forward to "today → today+N" and adds
    // newly-eligible customers. Never touches assignments that have already
    // been worked (any status other than 'pending'). Pending rows whose
    // customer has drifted outside the new window are marked 'out_of_window'
    // so they drop out of the active calling queue but stay in the audit trail.
    if (action === 'refresh_campaign') {
      if (!isAdmin) throw new Error('Admin only')
      const { campaign_id: refreshCampaignId } = body

      let campQuery = serviceClient.from('telecall_campaigns').select('*').eq('status', 'active').eq('priority_mode', 'service_date')
      if (refreshCampaignId) campQuery = campQuery.eq('id', refreshCampaignId)
      const { data: campaignsToRefresh, error: campListErr } = await campQuery
      if (campListErr) throw new Error(`Failed to load campaigns: ${campListErr.message}`)
      if (!campaignsToRefresh || campaignsToRefresh.length === 0) {
        return new Response(JSON.stringify({ success: true, refreshed: [], message: 'No active service_date campaigns to refresh' }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
      }

      const todayIST = new Date(Date.now() + 5.5 * 3600000).toISOString().split('T')[0]
      const results: any[] = []

      for (const camp of campaignsToRefresh) {
        const oldFrom = new Date(camp.date_from + 'T00:00:00Z').getTime()
        const oldTo = new Date(camp.date_to + 'T00:00:00Z').getTime()
        const windowDays = Math.max(1, Math.round((oldTo - oldFrom) / 86400000))
        const newDateFrom = todayIST
        const newDateTo = new Date(Date.now() + 5.5 * 3600000 + windowDays * 86400000).toISOString().split('T')[0]

        // 1) Pull currently-eligible customers under the NEW window
        let q = serviceClient
          .from('all_service_data')
          .select('id, chassis_no, sold_dealer, last_service_dealer, extended_warranty_end_date, assumed_next_service_date, powertrain_type')
          .not('contact_phones', 'is', null)
          .neq('contact_phones', '')
          .not('assumed_next_service_date', 'is', null)
          .gte('assumed_next_service_date', newDateFrom)
          .lte('assumed_next_service_date', newDateTo)

        if (camp.powertrain_filter && camp.powertrain_filter !== 'all') q = q.eq('powertrain_type', camp.powertrain_filter)

        const { data: eligible, error: eligErr } = await q
        if (eligErr) throw new Error(`Campaign ${camp.id}: eligibility query failed: ${eligErr.message}`)

        // Dedup by chassis
        const seenChassis = new Set<string>()
        const uniqueEligible = (eligible || []).filter((c: any) => {
          if (!c.chassis_no) return true
          if (seenChassis.has(c.chassis_no)) return false
          seenChassis.add(c.chassis_no)
          return true
        })

        // Segment + score (same logic as create_campaign)
        const in30Days = new Date(Date.now() + 30 * 86400000).toISOString().split('T')[0]
        const scored = uniqueEligible.map((c: any) => {
          const soldUs = isOurDealer(c.sold_dealer)
          const lastUs = isOurDealer(c.last_service_dealer)
          const warrantyEndingSoon = c.extended_warranty_end_date && c.extended_warranty_end_date <= in30Days
          let segment: string, score: number
          if (soldUs && lastUs) { segment = 'retain_loyal'; score = 100 }
          else if (soldUs && !lastUs) { segment = 'retain_atrisk'; score = 80 }
          else if (!soldUs && lastUs) { segment = 'retain_service_loyal'; score = 60 }
          else { segment = 'conquest'; score = 40 }
          if (warrantyEndingSoon) score += 5
          return { customer: c, segment, score }
        })

        let eligibleFiltered = scored
        if (camp.customer_segment === 'sold_us') eligibleFiltered = scored.filter((r: any) => r.segment === 'retain_loyal' || r.segment === 'retain_atrisk')
        else if (camp.customer_segment === 'sold_others') eligibleFiltered = scored.filter((r: any) => r.segment === 'conquest' || r.segment === 'retain_service_loyal')
        else if (camp.customer_segment === 'last_svc_us') eligibleFiltered = scored.filter((r: any) => isOurDealer(r.customer.last_service_dealer))
        else if (camp.customer_segment === 'last_svc_others') eligibleFiltered = scored.filter((r: any) => r.customer.last_service_dealer && !isOurDealer(r.customer.last_service_dealer))

        const eligibleIds = new Set(eligibleFiltered.map((r: any) => r.customer.id))

        // 2) Existing assignments for this campaign
        const { data: existing, error: existErr } = await serviceClient
          .from('telecall_assignments')
          .select('id, customer_id, status')
          .eq('campaign_id', camp.id)
        if (existErr) throw new Error(`Campaign ${camp.id}: failed to load existing assignments: ${existErr.message}`)

        const existingByCustomer = new Map<number, any>()
        for (const row of existing || []) existingByCustomer.set(row.customer_id, row)

        // 3) New customers = eligible now, but no assignment row yet
        const toInsert = eligibleFiltered
          .filter((r: any) => !existingByCustomer.has(r.customer.id))
          .map((r: any) => ({ campaign_id: camp.id, customer_id: r.customer.id, status: 'pending', priority_score: r.score, customer_segment: r.segment }))

        let insertedCount = 0
        for (let i = 0; i < toInsert.length; i += 500) {
          const chunk = toInsert.slice(i, i + 500)
          const { error: insErr } = await serviceClient.from('telecall_assignments').insert(chunk)
          if (insErr) throw new Error(`Campaign ${camp.id}: failed to insert new assignments: ${insErr.message}`)
          insertedCount += chunk.length
        }

        // 4) Pending rows whose customer is no longer eligible → retire as 'out_of_window'
        const stillPendingRows = (existing || []).filter((row: any) => row.status === 'pending')
        const toRetireIds = stillPendingRows.filter((row: any) => !eligibleIds.has(row.customer_id)).map((row: any) => row.id)

        let retiredCount = 0
        for (let i = 0; i < toRetireIds.length; i += 500) {
          const chunk = toRetireIds.slice(i, i + 500)
          const { error: retErr } = await serviceClient.from('telecall_assignments').update({ status: 'out_of_window' }).in('id', chunk)
          if (retErr) throw new Error(`Campaign ${camp.id}: failed to retire stale assignments: ${retErr.message}`)
          retiredCount += chunk.length
        }

        // 5) Roll the campaign's window forward + refresh counts
        const { data: refreshedStatuses, count: totalCount } = await serviceClient.from('telecall_assignments').select('status', { count: 'exact' }).eq('campaign_id', camp.id)
        const b = computeCampaignCounts((refreshedStatuses || []) as any[])

        await serviceClient.from('telecall_campaigns').update({
          date_from: newDateFrom,
          date_to: newDateTo,
          total_leads: totalCount ?? camp.total_leads,
          pending_count: b.pending,
          in_progress_count: b.in_progress,
          out_of_window_count: b.out_of_window,
          callback_later_count: b.callback_later,
          completed_count: b.completed,
          booked_count: b.booked,
        }).eq('id', camp.id)

        results.push({
          campaign_id: camp.id,
          campaign_name: camp.campaign_name,
          window: `${newDateFrom} → ${newDateTo}`,
          added: insertedCount,
          retired_out_of_window: retiredCount,
          total_leads: totalCount,
          pending_count: b.pending,
        })
      }

      console.log(`Refresh completed by ${callerName}: ${JSON.stringify(results)}`)
      return new Response(JSON.stringify({ success: true, refreshed: results }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
    }

    // ── ACTION: get_next ──────────────────────────────────────────────────
    if (action === 'get_next') {
      const { campaign_id } = body
      if (!campaign_id) throw new Error('Missing campaign_id')

      // Reclaim stale 'assigned' rows (claimed by someone who never followed
      // through, e.g. a crashed session/tab close) back into the pending pool
      // so they don't sit invisible forever while still counting as "pending".
      const staleCutoff = new Date(Date.now() - 24 * 3600000).toISOString()
      const { data: staleRows } = await serviceClient
        .from('telecall_assignments')
        .select('id')
        .eq('campaign_id', campaign_id)
        .eq('status', 'assigned')
        .lt('assigned_at', staleCutoff)
      if (staleRows && staleRows.length > 0) {
        await serviceClient
          .from('telecall_assignments')
          .update({ status: 'pending', assigned_to: null, assigned_at: null })
          .in('id', staleRows.map((r: any) => r.id))
      }

      const CUST_SELECT = `id, campaign_id, status, call_notes, booking_date, callback_date, called_at, call_count, no_answer_count, retry_after, whatsapp_sent, whatsapp_status, assigned_to, assigned_at,
        customer:customer_id (
          id, chassis_no, vehicle_registration_number, first_name, last_name, contact_phones,
          model, powertrain_type, product_line,
          assumed_next_service_date, assumed_next_service_type,
          scheduled_next_service_date, scheduled_next_service_type,
          last_service_date, last_service_type, last_service_km, last_service_dealer, sold_dealer,
          extended_warranty_end_date, extended_warranty_product, extended_warranty_end_kms,
          extended_warranty_policy_no, extended_warranty_order_status,
          last_insurance_expiry_date, last_insurance_comapny, last_insurance_policy_number
        )`

      // First: check callback_later due today
      const todayStr = new Date().toISOString().split('T')[0]
      const { data: callbackDue } = await serviceClient
        .from('telecall_assignments')
        .select(CUST_SELECT)
        .eq('campaign_id', campaign_id)
        .eq('assigned_to', userEmail)
        .eq('status', 'callback_later')
        .lte('callback_date', todayStr)
        .order('callback_date', { ascending: true })
        .limit(1)
        .maybeSingle()

      if (callbackDue) {
        return new Response(JSON.stringify({ success: true, assignment: callbackDue }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
      }

      // SIMPLE APPROACH: select top pending, update it, return full data
      // No complex optimistic locking — serviceRole bypasses RLS anyway
      const todayForRetry = new Date(Date.now() + 5.5 * 3600000).toISOString().split('T')[0]

      // First: check retry leads whose retry_after is today or earlier (no-answer callbacks)
      const { data: retryRows } = await serviceClient
        .from('telecall_assignments')
        .select('id')
        .eq('campaign_id', campaign_id)
        .eq('status', 'pending')
        .not('retry_after', 'is', null)
        .lte('retry_after', todayForRetry)
        .order('retry_after', { ascending: true })
        .order('priority_score', { ascending: false })
        .limit(1)

      // Then: fresh pending leads with no retry_after set
      const { data: freshRows } = await serviceClient
        .from('telecall_assignments')
        .select('id')
        .eq('campaign_id', campaign_id)
        .eq('status', 'pending')
        .is('retry_after', null)
        .order('priority_score', { ascending: false })
        .order('id', { ascending: true })
        .limit(1)

      // Prefer retry leads over fresh leads
      const rows = (retryRows && retryRows.length > 0) ? retryRows : (freshRows || [])
      if (!rows || rows.length === 0) {
        return new Response(JSON.stringify({ success: true, assignment: null, debug: { campaign_id, userEmail, msg: 'no pending rows found' } }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
      }

      const rowId = rows[0].id

      // Update to assigned
      const { error: updErr } = await serviceClient
        .from('telecall_assignments')
        .update({ status: 'assigned', assigned_to: userEmail, assigned_at: new Date().toISOString() })
        .eq('id', rowId)

      if (updErr) throw new Error(`Update failed: ${updErr.message}`)

      // Fetch full record with customer join
      const { data: full, error: fetchErr } = await serviceClient
        .from('telecall_assignments')
        .select(CUST_SELECT)
        .eq('id', rowId)
        .single()

      if (fetchErr) throw new Error(`Fetch failed: ${fetchErr.message}`)

      return new Response(JSON.stringify({ success: true, assignment: full }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
    }

    // ── ACTION: update_status ─────────────────────────────────────────────
    if (action === 'update_status') {
      const { assignment_id, campaign_id, status, call_notes, booking_date, booking_time, callback_date, pickup_required, service_centre, pickup_address, alt_phone, cre_name, driver_name } = body
      if (!assignment_id || !status) throw new Error('Missing assignment_id or status')

      const { data: existingRow } = await serviceClient
        .from('telecall_assignments')
        .select('assigned_to, no_answer_count, call_count')
        .eq('id', assignment_id)
        .single()
      if (!existingRow) throw new Error('Assignment not found')
      assertCanMutateAssignment(existingRow.assigned_to)

      const update: Record<string, unknown> = {
        status,
        called_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      }

      if (call_notes !== undefined) update.call_notes = call_notes
      if (booking_date) update.booking_date = booking_date
      if (callback_date) update.callback_date = callback_date

      if (status === 'no_answer') {
        const newNoAnswer = (existingRow.no_answer_count || 0) + 1
        update.no_answer_count = newNoAnswer
        update.call_count = (existingRow.call_count || 0) + 1
        if (newNoAnswer >= 3) {
          // 3rd no-answer — permanently done
          update.status = 'not_reachable'
          update.retry_after = null
        } else {
          // 1st or 2nd no-answer — put back in queue for next day
          const tomorrowIST = new Date(Date.now() + 5.5 * 3600000 + 86400000).toISOString().split('T')[0]
          update.status = 'pending'
          update.retry_after = tomorrowIST
          update.assigned_to = null
          update.assigned_at = null
        }
      } else {
        update.call_count = (existingRow.call_count || 0) + 1
      }

      const { error: updateErr } = await serviceClient.from('telecall_assignments').update(update).eq('id', assignment_id)
      if (updateErr) throw new Error(`Failed to update: ${updateErr.message}`)

      // Bridge: auto-create service_bookings when booked
      let servicebooking_id: number | null = null
      let servicebooking_error: string | null = null
      if (status === 'booked' && booking_date) {
        const { data: asgn } = await serviceClient.from('telecall_assignments')
          .select('customer_id, assigned_to, campaign_id, service_booking_id')
          .eq('id', assignment_id).single()

        if (asgn && !asgn.service_booking_id) {
          const { data: cust } = await serviceClient.from('all_service_data')
            .select('first_name, last_name, contact_phones, vehicle_registration_number, chassis_no, model, powertrain_type, assumed_next_service_type')
            .eq('id', asgn.customer_id).single()

          if (cust) {
            const { data: existingBooking } = await serviceClient.from('service_bookings').select('id').eq('telecall_assignment_id', assignment_id).maybeSingle()
            if (!existingBooking) {
              const rawPhone = String(cust.contact_phones || '').replace(/\D/g, '').slice(-10)
              const { data: newBooking, error: bookingErr } = await serviceClient.from('service_bookings').insert([{
                booking_source: 'Telecalling',
                status: 'New',
                booking_date: new Date().toISOString().split('T')[0],
                appointment_date: booking_date,
                booking_time: booking_time || null,
                customer_name: [cust.first_name, cust.last_name].filter(Boolean).join(' ').trim() || 'Unknown',
                customer_phone: rawPhone || '0000000000',
                reg_number: (cust.vehicle_registration_number || '').toUpperCase().trim(),
                model: cust.model || null,
                fuel_type: cust.powertrain_type || null,
                service_type: cust.assumed_next_service_type || null,
                pickup_required: pickup_required || false,
                pickup_address: pickup_address || null,
                alt_phone: alt_phone || null,
                cre_name: cre_name || null,
                driver_name: (pickup_required && driver_name) ? driver_name : null,
                caller_name: callerName,
                call_attempt: 1,
                call_outcome: 'Connected',
                call_notes: [call_notes, service_centre && `Service centre: ${service_centre}`].filter(Boolean).join(' | ') || null,
                telecall_assignment_id: assignment_id,
                telecall_campaign_id: asgn.campaign_id,
              }]).select('id').single()

              if (bookingErr) {
                console.error('service_bookings insert failed:', bookingErr.message)
                servicebooking_error = bookingErr.message
              }
              if (newBooking) {
                servicebooking_id = (newBooking as any).id
                await serviceClient.from('telecall_assignments').update({ service_booking_id: servicebooking_id }).eq('id', assignment_id)
              }
            } else {
              servicebooking_id = existingBooking.id
            }
          }
        } else if (asgn?.service_booking_id) {
          servicebooking_id = asgn.service_booking_id
        }
      }

      // Update campaign counts
      if (campaign_id) {
        const { data: counts } = await serviceClient.from('telecall_assignments').select('status').eq('campaign_id', campaign_id)
        if (counts) {
          const b = computeCampaignCounts(counts as any[])
          await serviceClient.from('telecall_campaigns').update({
            pending_count: b.pending,
            in_progress_count: b.in_progress,
            out_of_window_count: b.out_of_window,
            callback_later_count: b.callback_later,
            completed_count: b.completed,
            booked_count: b.booked,
            updated_at: new Date().toISOString(),
          }).eq('id', campaign_id)
        }
      }

      return new Response(JSON.stringify({
        success: true,
        message: 'Status updated',
        auto_marked_unreachable: status === 'no_answer' && Number(update.no_answer_count) >= 3,
        retry_queued: status === 'no_answer' && Number(update.no_answer_count) < 3,
        service_booking_id: servicebooking_id,
        service_booking_created: servicebooking_id !== null,
        service_booking_error: servicebooking_error,
      }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
    }

    // ── ACTION: log_whatsapp ──────────────────────────────────────────────
    if (action === 'log_whatsapp') {
      const { assignment_id, wa_type } = body
      if (!assignment_id) throw new Error('Missing assignment_id')
      const { data: waRow } = await serviceClient.from('telecall_assignments').select('assigned_to').eq('id', assignment_id).single()
      if (!waRow) throw new Error('Assignment not found')
      assertCanMutateAssignment(waRow.assigned_to)
      await serviceClient.from('telecall_assignments').update({ whatsapp_sent: true, whatsapp_status: wa_type, updated_at: new Date().toISOString() }).eq('id', assignment_id)
      return new Response(JSON.stringify({ success: true }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
    }

    // ── ACTION: edit_assignment ───────────────────────────────────────────
    if (action === 'edit_assignment') {
      const { assignment_id, call_notes, booking_date, callback_date, status } = body
      if (!assignment_id) throw new Error('Missing assignment_id')

      const { data: existing } = await serviceClient.from('telecall_assignments').select('id, assigned_to, status, campaign_id').eq('id', assignment_id).single()
      if (!existing) throw new Error('Assignment not found')
      if (existing.assigned_to !== userEmail && !isAdmin) throw new Error('Not authorised to edit this assignment')

      const update: Record<string, unknown> = { updated_at: new Date().toISOString() }
      if (call_notes !== undefined) update.call_notes = call_notes
      if (booking_date !== undefined) update.booking_date = booking_date || null
      if (callback_date !== undefined) update.callback_date = callback_date || null
      if (status !== undefined) update.status = status

      const { error: updateErr } = await serviceClient.from('telecall_assignments').update(update).eq('id', assignment_id)
      if (updateErr) throw new Error(`Failed to edit: ${updateErr.message}`)

      if (status !== undefined) {
        const { data: counts } = await serviceClient.from('telecall_assignments').select('status').eq('campaign_id', existing.campaign_id)
        if (counts) {
          const b = computeCampaignCounts(counts as any[])
          await serviceClient.from('telecall_campaigns').update({
            pending_count: b.pending,
            in_progress_count: b.in_progress,
            out_of_window_count: b.out_of_window,
            callback_later_count: b.callback_later,
            completed_count: b.completed,
            booked_count: b.booked,
            updated_at: new Date().toISOString(),
          }).eq('id', existing.campaign_id)
        }
      }

      return new Response(JSON.stringify({ success: true, message: 'Assignment updated' }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
    }

    // ── ACTION: find_customers (read-only search) ─────────────────────────
    if (action === 'find_customers') {
      const { query: rawQuery, campaign_id } = body
      const query = String(rawQuery || '').trim()
      if (!query) throw new Error('Enter a mobile number, registration number, name, or chassis number to search')
      if (query.length < 3) throw new Error('Search term must be at least 3 characters')

      const digits = phoneDigits(query)
      const regNorm = normReg(query)
      const ilikeTerm = escapeIlike(query)
      const customerIdSet = new Set<number>()

      if (digits.length >= 10) {
        const last10 = digits.slice(-10)
        const { data: byPhone } = await serviceClient
          .from('all_service_data')
          .select('id, contact_phones')
          .ilike('contact_phones', `%${escapeIlike(last10)}%`)
          .limit(50)
        for (const row of byPhone || []) {
          const stored = phoneDigits(String(row.contact_phones || ''))
          if (stored.endsWith(last10) || stored.includes(last10)) customerIdSet.add(row.id as number)
        }
      }

      if (regNorm && regNorm.length >= 4) {
        const { data: byRegCandidates } = await serviceClient
          .from('all_service_data')
          .select('id, vehicle_registration_number')
          .ilike('vehicle_registration_number', `%${escapeIlike(regNorm.slice(0, Math.min(regNorm.length, 8)))}%`)
          .limit(80)
        for (const row of byRegCandidates || []) {
          const rowReg = normReg(String(row.vehicle_registration_number || ''))
          if (rowReg && (rowReg === regNorm || rowReg.includes(regNorm))) {
            customerIdSet.add(row.id as number)
          }
        }
      }

      if (query.length >= 5 && /^[A-Za-z0-9-]+$/.test(query.replace(/\s/g, ''))) {
        const chassisNorm = query.replace(/\s/g, '').toUpperCase()
        const { data: byChassis } = await serviceClient
          .from('all_service_data')
          .select('id')
          .ilike('chassis_no', `%${escapeIlike(chassisNorm)}%`)
          .limit(30)
        for (const row of byChassis || []) customerIdSet.add(row.id as number)
      }

      if (!/^\d+$/.test(query.replace(/\s/g, '')) && query.length >= 3) {
        const { data: byName } = await serviceClient
          .from('all_service_data')
          .select('id')
          .or(`first_name.ilike.%${ilikeTerm}%,last_name.ilike.%${ilikeTerm}%`)
          .limit(30)
        for (const row of byName || []) customerIdSet.add(row.id as number)
      }

      if (customerIdSet.size === 0) {
        return new Response(JSON.stringify({ success: true, results: [], message: 'No Telecalling customer found for this search.' }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
      }

      const FIND_SELECT = `id, campaign_id, status, call_notes, booking_date, callback_date, called_at, call_count, no_answer_count, retry_after, whatsapp_sent, whatsapp_status, assigned_to, assigned_at,
        campaign:campaign_id (campaign_name),
        customer:customer_id (
          id, chassis_no, vehicle_registration_number, first_name, last_name, contact_phones,
          model, powertrain_type, product_line,
          assumed_next_service_date, assumed_next_service_type,
          scheduled_next_service_date, scheduled_next_service_type,
          last_service_date, last_service_type, last_service_km, last_service_dealer, sold_dealer,
          extended_warranty_end_date, extended_warranty_product, extended_warranty_end_kms,
          extended_warranty_policy_no, extended_warranty_order_status,
          last_insurance_expiry_date, last_insurance_comapny, last_insurance_policy_number
        )`

      const customerIds = [...customerIdSet].slice(0, 50)
      let asgnQuery = serviceClient
        .from('telecall_assignments')
        .select(FIND_SELECT)
        .in('customer_id', customerIds)
        .order('called_at', { ascending: false, nullsFirst: false })
        .limit(25)
      if (campaign_id) asgnQuery = asgnQuery.eq('campaign_id', campaign_id)

      const { data: results, error: findErr } = await asgnQuery
      if (findErr) throw new Error(`Search failed: ${findErr.message}`)

      return new Response(JSON.stringify({
        success: true,
        results: results || [],
        message: (results || []).length === 0 ? 'No Telecalling customer found for this search.' : undefined,
      }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
    }

    // ── ACTION: get_assignment (read-only — for opening a customer from search)
    if (action === 'get_assignment') {
      const { assignment_id } = body
      if (!assignment_id) throw new Error('Missing assignment_id')

      const CUST_SELECT_FULL = `id, campaign_id, status, call_notes, booking_date, callback_date, called_at, call_count, no_answer_count, retry_after, whatsapp_sent, whatsapp_status, assigned_to, assigned_at,
        customer:customer_id (
          id, chassis_no, vehicle_registration_number, first_name, last_name, contact_phones,
          model, powertrain_type, product_line,
          assumed_next_service_date, assumed_next_service_type,
          scheduled_next_service_date, scheduled_next_service_type,
          last_service_date, last_service_type, last_service_km, last_service_dealer, sold_dealer,
          extended_warranty_end_date, extended_warranty_product, extended_warranty_end_kms,
          extended_warranty_policy_no, extended_warranty_order_status,
          last_insurance_expiry_date, last_insurance_comapny, last_insurance_policy_number
        )`

      const { data: assignment, error: getErr } = await serviceClient
        .from('telecall_assignments')
        .select(CUST_SELECT_FULL)
        .eq('id', assignment_id)
        .maybeSingle()
      if (getErr) throw new Error(`Failed to load assignment: ${getErr.message}`)
      if (!assignment) throw new Error('Assignment not found')

      const can_update = canMutateAssignment((assignment as { assigned_to?: string | null }).assigned_to)

      return new Response(JSON.stringify({ success: true, assignment, can_update }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
    }

    // ── ACTION: my_queue ──────────────────────────────────────────────────
    if (action === 'my_queue') {
      const { campaign_id } = body
      const CUST_SEL = `id, campaign_id, status, call_notes, booking_date, callback_date, called_at, call_count, no_answer_count, whatsapp_sent, whatsapp_status, assigned_at,
        customer:customer_id (
          id, chassis_no, vehicle_registration_number, first_name, last_name, contact_phones,
          model, powertrain_type, product_line,
          assumed_next_service_date, assumed_next_service_type,
          last_service_date, last_service_type, last_service_km, last_service_dealer, sold_dealer,
          extended_warranty_end_date, extended_warranty_product, extended_warranty_order_status,
          last_insurance_expiry_date, last_insurance_comapny
        )`
      const queue: unknown[] = []
      const pageSize = 1000
      for (let from = 0; from < 20000; from += pageSize) {
        let pageQuery = serviceClient.from('telecall_assignments').select(CUST_SEL).eq('assigned_to', userEmail).in('status', ['assigned', 'calling', 'callback_later', 'booked'])
        if (campaign_id) pageQuery = pageQuery.eq('campaign_id', campaign_id)
        const { data: batch, error: queueErr } = await pageQuery.order('assigned_at', { ascending: false }).range(from, from + pageSize - 1)
        if (queueErr) throw new Error(`Failed to fetch queue: ${queueErr.message}`)
        const rows = batch || []
        queue.push(...rows)
        if (rows.length < pageSize) break
      }
      return new Response(JSON.stringify({ success: true, queue }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
    }

    // ── ACTION: my_summary ────────────────────────────────────────────────
    if (action === 'my_summary') {
      const today = new Date().toISOString().split('T')[0]
      const { data: todayCalls } = await serviceClient.from('telecall_assignments').select('status').eq('assigned_to', userEmail).gte('called_at', today + 'T00:00:00+00:00')
      const summary = {
        total_calls: todayCalls?.length || 0,
        booked: todayCalls?.filter((c: any) => c.status === 'booked').length || 0,
        no_answer: todayCalls?.filter((c: any) => c.status === 'no_answer').length || 0,
        not_interested: todayCalls?.filter((c: any) => c.status === 'not_interested').length || 0,
        callback_later: todayCalls?.filter((c: any) => c.status === 'callback_later').length || 0,
        wrong_number: todayCalls?.filter((c: any) => c.status === 'wrong_number').length || 0,
        not_reachable: todayCalls?.filter((c: any) => c.status === 'not_reachable').length || 0,
        already_serviced: todayCalls?.filter((c: any) => c.status === 'already_serviced').length || 0,
        sold_vehicle: todayCalls?.filter((c: any) => c.status === 'sold_vehicle').length || 0,
      }
      return new Response(JSON.stringify({ success: true, summary }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
    }

    // ── ACTION: admin_stats ───────────────────────────────────────────────
    if (action === 'admin_stats') {
      if (!isAdmin) throw new Error('Admin only')
      const { campaign_id, date_from, date_to } = body
      let q = serviceClient.from('telecall_assignments').select('assigned_to, status, call_count, no_answer_count, called_at')
      if (campaign_id) q = q.eq('campaign_id', campaign_id)
      q = q.neq('status', 'pending')  // only rows that have been touched
      // date_from/date_to filter on called_at (when the call actually happened) —
      // rows with no called_at yet (assigned but not called) are excluded once a
      // range is applied, since they aren't "calls" within that window.
      if (date_from) q = q.gte('called_at', `${date_from}T00:00:00`)
      if (date_to) q = q.lte('called_at', `${date_to}T23:59:59`)
      const { data: all } = await q

      const byAgent: Record<string, any> = {}
      const RESULT_STATUSES = ['booked', 'no_answer', 'not_interested', 'callback_later', 'wrong_number', 'not_reachable', 'already_serviced', 'sold_vehicle']
      const CONNECTED_STATUSES = ['booked', 'callback_later', 'not_interested', 'wrong_number', 'already_serviced', 'sold_vehicle', 'not_reachable']

      for (const row of (all || [])) {
        const agent = row.assigned_to || 'unassigned'
        if (agent === 'unassigned') continue
        if (!byAgent[agent]) byAgent[agent] = {
          email: agent,
          calls_made: 0,     // rows they've touched
          calls_connected: 0, // spoke to customer
          booked: 0,
          no_answer: 0,
          not_interested: 0,
          callback_later: 0,
          wrong_number: 0,
          not_reachable: 0,
          already_serviced: 0,
          sold_vehicle: 0,
          still_assigned: 0, // assigned but no outcome yet
        }
        byAgent[agent].calls_made++
        const s = row.status
        if (s === 'assigned' || s === 'calling') {
          byAgent[agent].still_assigned++
        } else if (RESULT_STATUSES.includes(s)) {
          byAgent[agent][s] = (byAgent[agent][s] || 0) + 1
        }
        if (CONNECTED_STATUSES.includes(s)) {
          byAgent[agent].calls_connected++
        }
      }

      const agent_stats = Object.values(byAgent).sort((a: any, b: any) => b.calls_made - a.calls_made)
      return new Response(JSON.stringify({ success: true, agent_stats }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
    }

    // ── ACTION: booking_list ──────────────────────────────────────────────
    if (action === 'booking_list') {
      const { campaign_id } = body
      let q = serviceClient.from('telecall_assignments')
        .select(`id, assigned_to, booking_date, call_notes, status, whatsapp_sent,
          customer:customer_id (chassis_no, vehicle_registration_number, first_name, last_name, contact_phones, model, powertrain_type, assumed_next_service_type)`)
        .eq('status', 'booked')
      if (campaign_id) q = q.eq('campaign_id', campaign_id)
      const { data: bookings } = await q.order('booking_date', { ascending: true })
      return new Response(JSON.stringify({ success: true, bookings: bookings || [] }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
    }

    // ── ACTION: overdue_list ──────────────────────────────────────────────
    if (action === 'overdue_list') {
      if (!isAdmin) throw new Error('Admin only')
      const today = new Date().toISOString().split('T')[0]
      const cutoff = new Date(Date.now() - 90 * 86400000).toISOString().split('T')[0]
      const { data: overdueCustomers } = await serviceClient
        .from('all_service_data')
        .select('id, chassis_no, vehicle_registration_number, first_name, last_name, contact_phones, model, powertrain_type, assumed_next_service_date, assumed_next_service_type, last_service_date, last_service_dealer, sold_dealer')
        .not('assumed_next_service_date', 'is', null)
        .not('contact_phones', 'is', null)
        .lt('assumed_next_service_date', today)
        .gte('assumed_next_service_date', cutoff)
        .order('assumed_next_service_date', { ascending: true })
        .limit(500)
      return new Response(JSON.stringify({ success: true, overdue: overdueCustomers || [] }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
    }

    // ── ACTION: close_campaign ────────────────────────────────────────────
    if (action === 'close_campaign') {
      if (!isAdmin) throw new Error('Only admin can close campaigns')
      const { campaign_id } = body
      if (!campaign_id) throw new Error('Missing campaign_id')
      const { error } = await serviceClient.from('telecall_campaigns').update({ status: 'closed', updated_at: new Date().toISOString() }).eq('id', campaign_id)
      if (error) throw new Error(`Failed to close: ${error.message}`)
      return new Response(JSON.stringify({ success: true, message: 'Campaign closed' }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
    }

    // ── ACTION: update_campaign ───────────────────────────────────────────
    if (action === 'update_campaign') {
      if (!isAdmin) throw new Error('Only admin can edit campaigns')
      const { campaign_id, campaign_name, date_from, date_to, customer_segment, priority_mode, warranty_expiry_days, powertrain_filter } = body
      if (!campaign_id) throw new Error('Missing campaign_id')
      const updates: Record<string, unknown> = { updated_at: new Date().toISOString() }
      if (campaign_name) updates.campaign_name = campaign_name
      if (date_from) updates.date_from = date_from
      if (date_to) updates.date_to = date_to
      if (customer_segment !== undefined) updates.customer_segment = customer_segment
      if (priority_mode !== undefined) updates.priority_mode = priority_mode
      if (warranty_expiry_days !== undefined) updates.warranty_expiry_days = warranty_expiry_days
      if (powertrain_filter !== undefined) updates.powertrain_filter = powertrain_filter
      const { error } = await serviceClient.from('telecall_campaigns').update(updates).eq('id', campaign_id)
      if (error) throw new Error(`Failed to update: ${error.message}`)
      return new Response(JSON.stringify({ success: true, message: 'Campaign updated' }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
    }

    // ── ACTION: delete_campaign ───────────────────────────────────────────
    if (action === 'delete_campaign') {
      if (!isAdmin) throw new Error('Only admin can delete campaigns')
      const { campaign_id } = body
      if (!campaign_id) throw new Error('Missing campaign_id')
      const { error: delAsgnErr } = await serviceClient.from('telecall_assignments').delete().eq('campaign_id', campaign_id)
      if (delAsgnErr) throw new Error(`Failed to delete assignments: ${delAsgnErr.message}`)
      const { error: delErr } = await serviceClient.from('telecall_campaigns').delete().eq('id', campaign_id)
      if (delErr) throw new Error(`Failed to delete campaign: ${delErr.message}`)
      return new Response(JSON.stringify({ success: true, message: 'Campaign deleted' }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
    }

    // ── ACTION: preview_campaign ──────────────────────────────────────────
    if (action === 'preview_campaign') {
      if (!isAdmin) throw new Error('Only admin can preview campaigns')
      const { date_from: dfr, date_to: dtr, upcoming_days: upd = null, customer_segment = 'all', priority_mode = 'service_date', warranty_expiry_days = null, powertrain_filter = null } = body

      // Resolve date range for preview — same logic as create
      const todayP = new Date(Date.now() + 5.5 * 3600000).toISOString().split('T')[0]
      let previewFrom: string = dfr || todayP
      let previewTo: string = dtr || todayP
      if ((priority_mode === 'service_date' || !priority_mode) && upd) {
        previewFrom = todayP
        previewTo = new Date(Date.now() + 5.5 * 3600000 + Number(upd) * 86400000).toISOString().split('T')[0]
      }

      let query: TelecallQueryChain = (serviceClient.from('all_service_data')
        .select('id, sold_dealer, last_service_dealer, extended_warranty_end_date, assumed_next_service_date, powertrain_type, last_insurance_expiry_date')
        .not('contact_phones', 'is', null) as unknown as TelecallQueryChain)

      if (priority_mode === 'warranty_expiry' && warranty_expiry_days) {
        const expiry_to = new Date(Date.now() + 5.5 * 3600000 + warranty_expiry_days * 86400000).toISOString().split('T')[0]
        query = query.not('extended_warranty_end_date', 'is', null).gte('extended_warranty_end_date', todayP).lte('extended_warranty_end_date', expiry_to)
      } else {
        query = query.not('assumed_next_service_date', 'is', null).gte('assumed_next_service_date', previewFrom).lte('assumed_next_service_date', previewTo)
      }

      if (powertrain_filter && powertrain_filter !== 'all') query = query.eq('powertrain_type', powertrain_filter)

      const { data: customers, error: custErr } = await query
      if (custErr) throw new Error(`Preview fetch failed: ${custErr.message}`)

      const today = new Date().toISOString().split('T')[0]
      const in30Days = new Date(Date.now() + 30 * 86400000).toISOString().split('T')[0]
      const counts = { total: 0, retain_loyal: 0, retain_atrisk: 0, retain_service_loyal: 0, conquest: 0, warranty_soon: 0, ev: 0, pv: 0 }

      for (const c of (customers || []) as any[]) {
        const soldUs = isOurDealer(c.sold_dealer)
        const lastUs = isOurDealer(c.last_service_dealer)
        const wSoon = c.extended_warranty_end_date && c.extended_warranty_end_date >= today && c.extended_warranty_end_date <= in30Days
        let seg: string
        if (soldUs && lastUs) seg = 'retain_loyal'
        else if (soldUs && !lastUs) seg = 'retain_atrisk'
        else if (!soldUs && lastUs) seg = 'retain_service_loyal'
        else seg = 'conquest'
        counts[seg as keyof typeof counts] = (counts[seg as keyof typeof counts] as number) + 1
        if (wSoon) counts.warranty_soon++
        if (c.powertrain_type === 'EV') counts.ev++
        else if (c.powertrain_type === 'PV') counts.pv++
        counts.total++
      }

      let filtered = counts.total
      if (customer_segment === 'sold_us') filtered = counts.retain_loyal + counts.retain_atrisk
      else if (customer_segment === 'sold_others') filtered = counts.conquest + counts.retain_service_loyal
      else if (customer_segment === 'last_svc_us') filtered = counts.retain_loyal + counts.retain_service_loyal
      else if (customer_segment === 'last_svc_others') filtered = counts.retain_atrisk + counts.conquest
      else if (customer_segment === 'warranty_expiring') filtered = counts.warranty_soon

      return new Response(JSON.stringify({ success: true, counts, filtered_count: filtered, date_from: previewFrom, date_to: previewTo }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
    }

    throw new Error(`Unknown action: ${action}`)

  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    const stack = err instanceof Error ? err.stack : ''
    console.error('TELECALLING_ERROR:', message, stack)
    return new Response(JSON.stringify({ success: false, error: message, stack }), { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
  }
}

// v2 — dynamic upcoming_days, fixed DB columns
Deno.serve(handler)
