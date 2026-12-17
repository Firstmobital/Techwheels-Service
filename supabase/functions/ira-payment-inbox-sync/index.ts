// Insurance Renewal Accounts: pull credits from the Payment Inbox (separate Supabase project) into
// the IRA bank ledger so accounts can reconcile them here. Read-only on the Payment Inbox side.
// User-invoked by accounts (verify_jwt = false; the token is checked here). Import runs with the
// user's own token so the import batch and audit name the person.
// Link (DBL-0241): the Payment Inbox's read-only function crm_ira_incoming_payments, unlocked by a token
// kept in this project's Vault (read with ira_payment_inbox_link(), service_role only). No Payment Inbox
// service key is needed. Fallback: secrets PAYMENT_INBOX_URL + PAYMENT_INBOX_SERVICE_KEY, if set.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { corsHeaders } from '../_shared/cors.ts'

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders })
}

const COLS = 'id,source,status,category,reference_no,amount,received_at,method,payer_name,payer_vpa,bank_name,masked_account,insurance_renewal_record_id'

function istDate(ts: string): string {
  const d = new Date(ts)
  return new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 10)
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return json({ error: 'Use POST' }, 405)
  const auth = req.headers.get('Authorization') ?? ''
  if (!auth.startsWith('Bearer ')) return json({ error: 'Please sign in again.' }, 401)
  const url = Deno.env.get('SUPABASE_URL')!
  const anon = Deno.env.get('SUPABASE_ANON_KEY')!
  const userClient = createClient(url, anon, { global: { headers: { Authorization: auth } } })
  const { data: userData, error: userErr } = await userClient.auth.getUser(auth.slice(7))
  if (userErr || !userData.user) return json({ error: 'Please sign in again.' }, 401)
  const { data: isAccounts } = await userClient.rpc('ira_is_accounts')
  if (isAccounts !== true) return json({ error: 'Only accounts can sync the Payment Inbox.' }, 403)

  const envUrl = (Deno.env.get('PAYMENT_INBOX_URL') ?? '').replace(/\/+$/, '')
  const envKey = Deno.env.get('PAYMENT_INBOX_SERVICE_KEY') ?? ''
  let link: { url?: string; apikey?: string; token?: string } = {}
  if (!envUrl || !envKey) {
    const admin = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
    const { data } = await admin.rpc('ira_payment_inbox_link')
    link = (data ?? {}) as typeof link
  }
  const feedUrl = String(link.url ?? '').replace(/\/+$/, '')
  if ((!envUrl || !envKey) && (!feedUrl || !link.apikey || !link.token)) {
    return json({ error: 'Payment Inbox link is not set up (DBL-0241).', not_configured: true }, 503)
  }

  let body: { since?: string; commit?: boolean }
  try { body = await req.json() } catch { body = {} }
  const since = /^\d{4}-\d{2}-\d{2}$/.test(String(body.since ?? '')) ? String(body.since)
    : new Date(Date.now() - 45 * 86400_000).toISOString().slice(0, 10)

  // Credits that are insurance renewals, or not yet linked to anything (may be insurance).
  const rows: Record<string, unknown>[] = []
  for (let page = 0; page < 20; page++) {
    let res: Response
    if (envUrl && envKey) {
      const q = `${envUrl}/rest/v1/incoming_payments?select=${COLS}&received_at=gte.${since}T00:00:00%2B05:30`
        + `&or=(category.eq.INSURANCE_RENEWAL,status.eq.UNLINKED)&amount=gt.0&order=received_at.asc,id.asc`
      res = await fetch(q, { headers: { apikey: envKey, Authorization: `Bearer ${envKey}`, Range: `${page * 1000}-${page * 1000 + 999}` } })
    } else {
      res = await fetch(`${feedUrl}/rest/v1/rpc/crm_ira_incoming_payments`, {
        method: 'POST',
        headers: { apikey: link.apikey!, 'Content-Type': 'application/json' },
        body: JSON.stringify({ p_token: link.token, p_since: since, p_offset: page * 1000, p_limit: 1000 }),
      })
    }
    if (!res.ok) return json({ error: `Payment Inbox read failed (${res.status})` }, 502)
    const batch = await res.json() as Record<string, unknown>[]
    rows.push(...batch)
    if (batch.length < 1000) break
  }

  const mapped = rows.map((r, i) => ({
    i,
    dedupe_key: `pi:${r.id}`,
    external_ref: String(r.id),
    txn_date: istDate(String(r.received_at)),
    txn_time: new Date(new Date(String(r.received_at)).getTime() + 330 * 60_000).toISOString().slice(11, 16),
    narration: [r.source, r.method, r.bank_name, r.masked_account, r.category].filter(Boolean).join(' · '),
    credit: Number(r.amount),
    utr: r.reference_no ?? null,
    payer_name: r.payer_name ?? null,
    payer_vpa: r.payer_vpa ?? null,
    method: r.method ?? r.source ?? null,
    inbox_status: r.status ?? null,
    raw: { source: r.source, status: r.status, category: r.category, insurance_renewal_record_id: r.insurance_renewal_record_id },
  }))

  const { data: imported, error: impErr } = await userClient.rpc('ira_import_bank_rows', {
    p_source: 'payment_inbox', p_bank_account_id: null, p_file_name: `Payment Inbox since ${since}`, p_sha256: null,
    p_rows: mapped, p_commit: body.commit !== false,
  })
  if (impErr) return json({ error: impErr.message }, 400)
  const { data: refreshed } = await userClient.rpc('ira_refresh_inbox_status', {
    p_rows: mapped.map((m) => ({ dedupe_key: m.dedupe_key, inbox_status: m.inbox_status })),
  })
  const summary = imported as Record<string, unknown>
  delete summary.results
  return json({ since, fetched: rows.length, ...summary, status_updated: refreshed ?? 0 })
})
