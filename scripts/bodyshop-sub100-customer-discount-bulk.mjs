#!/usr/bin/env node
/**
 * One-time bulk bodyshop customer discounts for residual outstanding < ₹100.
 * Uses public.accounts_apply_customer_discount as an authenticated Accounts/Admin user.
 *
 *   # Preview eligible cases (read via service DB or post sign-in query)
 *   node scripts/bodyshop-sub100-customer-discount-bulk.mjs --dry-run
 *
 *   # Apply (requires Accounts modify)
 *   ACCOUNTS_BULK_EMAIL=... ACCOUNTS_BULK_PASSWORD=... \\
 *     node scripts/bodyshop-sub100-customer-discount-bulk.mjs --execute \\
 *     --approved-by "Techwheels Admin"
 */
import { readFileSync } from 'node:fs'
import { createClient } from '@supabase/supabase-js'

const REMARK = 'Residual customer outstanding below Rs.100 adjusted as discount.'
const IDEMPOTENCY_PREFIX = 'bodyshop-sub100-bulk-20261225'
const DEFAULT_EXCLUDE_REPAIR_CARD_IDS = [376]

function loadEnvLocal() {
  try {
    const text = readFileSync('.env.local', 'utf8')
    for (const line of text.split('\n')) {
      const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
      if (m && !process.env[m[1]]) {
        process.env[m[1]] = m[2].replace(/^"|"$/g, '')
      }
    }
    return text
  } catch {
    return ''
  }
}

const env = loadEnvLocal()
const url = env.match(/VITE_SUPABASE_URL=(.+)/)?.[1]?.trim()
const anonKey = env.match(/VITE_SUPABASE_ANON_KEY=(.+)/)?.[1]?.trim()
const serviceKey =
  process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ||
  env.match(/SUPABASE_SERVICE_ROLE_KEY=(.+)/)?.[1]?.trim() ||
  env.match(/VITE_SUPABASE_SERVICE_KEY=(.+)/)?.[1]?.trim()

const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const execute = args.includes('--execute')
const approvedByIdx = args.indexOf('--approved-by')
const approvedBy =
  (approvedByIdx >= 0 ? args[approvedByIdx + 1] : process.env.ACCOUNTS_BULK_APPROVED_BY)?.trim() ||
  'Techwheels Admin'

const excludeIdx = args.indexOf('--exclude')
const excludeFromArgs =
  excludeIdx >= 0 && args[excludeIdx + 1]
    ? args[excludeIdx + 1]
        .split(',')
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isFinite(n) && n > 0)
    : []
const excludeRepairCardIds = new Set([...DEFAULT_EXCLUDE_REPAIR_CARD_IDS, ...excludeFromArgs])

const email = process.env.ACCOUNTS_BULK_EMAIL?.trim() || process.env.BUSY_DIAG_EMAIL?.trim()
const password = process.env.ACCOUNTS_BULK_PASSWORD?.trim() || process.env.BUSY_DIAG_PASSWORD?.trim()

if (!url || !anonKey) {
  console.error('Missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY in .env.local')
  process.exit(1)
}
if (!dryRun && !execute) {
  console.error('Pass --dry-run or --execute')
  process.exit(2)
}

const ELIGIBLE_SQL = `
  SELECT s.repair_card_id,
         s.job_card_no,
         c.reg_number,
         c.customer_name,
         c.branch,
         s.invoice_date,
         s.invoice_amount::float8 AS invoice_amount,
         s.customer_remaining_amount::float8 AS customer_remaining_amount,
         s.insurance_due_amount::float8 AS insurance_due_amount,
         s.customer_discount_amount::float8 AS customer_discount_amount
    FROM public.bodyshop_settlements s
    JOIN public.bodyshop_repair_cards c ON c.id = s.repair_card_id
   WHERE COALESCE(c.overall_status, 'active') <> 'cancelled'
     AND COALESCE(s.invoice_amount, 0) > 0
     AND COALESCE(s.customer_remaining_amount, 0) > 0
     AND COALESCE(s.customer_remaining_amount, 0) < 100
   ORDER BY s.customer_remaining_amount DESC, s.repair_card_id ASC
`

async function fetchEligibleViaPg() {
  const host = process.env.SUPABASE_DB_HOST?.trim()
  const user = process.env.SUPABASE_DB_USER?.trim()
  const dbName = process.env.SUPABASE_DB_NAME?.trim()
  const dbPassword = process.env.SUPABASE_DB_PASSWORD
  if (!host || !user || !dbName || !dbPassword) return null
  const { spawnSync } = await import('node:child_process')
  const res = spawnSync(
    'psql',
    ['-h', host, '-U', user, '-d', dbName, '-t', '-A', '-c', `SELECT COALESCE(json_agg(t), '[]'::json) FROM (${ELIGIBLE_SQL}) t`],
    { encoding: 'utf8', env: { ...process.env, PGPASSWORD: dbPassword } },
  )
  if (res.status !== 0) return null
  return JSON.parse(String(res.stdout ?? '').trim() || '[]')
}

async function fetchEligibleViaServiceRole() {
  if (!serviceKey) return null
  const admin = createClient(url, serviceKey, { auth: { persistSession: false } })
  const { data, error } = await admin.rpc('exec_sql', { query: ELIGIBLE_SQL })
  if (error) return null
  return data
}

async function fetchEligibleRows() {
  const fromPg = await fetchEligibleViaPg()
  if (fromPg) return fromPg

  if (serviceKey) {
    const admin = createClient(url, serviceKey, { auth: { persistSession: false } })
    const pageSize = 1000
    const rows = []
    for (let from = 0; ; from += pageSize) {
      const { data, error } = await admin
        .from('bodyshop_settlements')
        .select(
          'repair_card_id, job_card_no, invoice_date, invoice_amount, customer_remaining_amount, insurance_due_amount, customer_discount_amount, bodyshop_repair_cards!inner(reg_number, customer_name, branch, overall_status)',
        )
        .gt('invoice_amount', 0)
        .gt('customer_remaining_amount', 0)
        .lt('customer_remaining_amount', 100)
        .neq('bodyshop_repair_cards.overall_status', 'cancelled')
        .order('repair_card_id', { ascending: true })
        .range(from, from + pageSize - 1)
      if (error) throw new Error(error.message)
      for (const raw of data ?? []) {
        const card = raw.bodyshop_repair_cards
        if (!card || card.overall_status === 'cancelled') continue
        rows.push({
          repair_card_id: raw.repair_card_id,
          job_card_no: raw.job_card_no,
          reg_number: card.reg_number,
          customer_name: card.customer_name,
          branch: card.branch,
          invoice_date: raw.invoice_date,
          invoice_amount: Number(raw.invoice_amount),
          customer_remaining_amount: Number(raw.customer_remaining_amount),
          insurance_due_amount: Number(raw.insurance_due_amount ?? 0),
          customer_discount_amount: Number(raw.customer_discount_amount ?? 0),
        })
      }
      if ((data ?? []).length < pageSize) break
    }
    rows.sort((a, b) => b.customer_remaining_amount - a.customer_remaining_amount || a.repair_card_id - b.repair_card_id)
    return rows
  }

  return []
}

function summarize(rows) {
  const total = Math.round(rows.reduce((s, r) => s + Number(r.customer_remaining_amount), 0) * 100) / 100
  return { count: rows.length, total }
}

function filterRows(rows) {
  return rows.filter((r) => !excludeRepairCardIds.has(Number(r.repair_card_id)))
}

async function snapshotPaymentLinesPg(cardIds) {
  const host = process.env.SUPABASE_DB_HOST?.trim()
  const user = process.env.SUPABASE_DB_USER?.trim()
  const dbName = process.env.SUPABASE_DB_NAME?.trim()
  const dbPassword = process.env.SUPABASE_DB_PASSWORD
  if (!host || !cardIds.length) return null
  const { spawnSync } = await import('node:child_process')
  const ids = cardIds.join(',')
  const sql = `SELECT COUNT(*)::int AS cnt, COALESCE(ROUND(SUM(amount)::numeric,2),0) AS amt FROM bodyshop_settlement_lines WHERE repair_card_id IN (${ids}) AND NOT is_reversed`
  const res = spawnSync(
    'psql',
    ['-h', host, '-U', user, '-d', dbName, '-t', '-A', '-c', sql],
    { encoding: 'utf8', env: { ...process.env, PGPASSWORD: dbPassword } },
  )
  if (res.status !== 0) return null
  const [cnt, amt] = String(res.stdout ?? '').trim().split('|')
  return { line_count: Number(cnt), line_amount_sum: Number(amt) }
}

async function verifyViaPg(cardIds, insuranceBefore, excludeId) {
  const host = process.env.SUPABASE_DB_HOST?.trim()
  const user = process.env.SUPABASE_DB_USER?.trim()
  const dbName = process.env.SUPABASE_DB_NAME?.trim()
  const dbPassword = process.env.SUPABASE_DB_PASSWORD
  if (!host || !cardIds.length) return null
  const { spawnSync } = await import('node:child_process')
  const ids = cardIds.join(',')
  const verifySql = `
    WITH targets AS (SELECT unnest(ARRAY[${ids}]::int[]) AS repair_card_id)
    SELECT t.repair_card_id, s.customer_remaining_amount, s.customer_payment_status, s.insurance_due_amount
      FROM targets t
      JOIN bodyshop_settlements s ON s.repair_card_id = t.repair_card_id;
  `
  const res = spawnSync(
    'psql',
    ['-h', host, '-U', user, '-d', dbName, '-t', '-A', '-c', `SELECT COALESCE(json_agg(x), '[]') FROM (${verifySql}) x`],
    { encoding: 'utf8', env: { ...process.env, PGPASSWORD: dbPassword } },
  )
  if (res.status !== 0) return null
  const settlements = JSON.parse(String(res.stdout ?? '').trim() || '[]')

  const dupSql = `SELECT source_id::int AS repair_card_id, COUNT(*)::int AS n
    FROM accounts_customer_discounts
   WHERE source = 'bodyshop' AND idempotency_key LIKE '${IDEMPOTENCY_PREFIX}-%'
     AND reversed_at IS NULL AND source_id IN (${ids})
   GROUP BY source_id HAVING COUNT(*) > 1`
  const dupRes = spawnSync(
    'psql',
    ['-h', host, '-U', user, '-d', dbName, '-t', '-A', '-c', `SELECT COALESCE(json_agg(x),'[]') FROM (${dupSql}) x`],
    { encoding: 'utf8', env: { ...process.env, PGPASSWORD: dbPassword } },
  )

  const excludedSql = `SELECT customer_remaining_amount, customer_payment_status FROM bodyshop_settlements WHERE repair_card_id = ${excludeId}`
  const exRes = spawnSync(
    'psql',
    ['-h', host, '-U', user, '-d', dbName, '-t', '-A', '-c', excludedSql],
    { encoding: 'utf8', env: { ...process.env, PGPASSWORD: dbPassword } },
  )

  let notPaid = 0
  let stillCust = 0
  let insChanged = 0
  for (const s of settlements) {
    if (Number(s.customer_remaining_amount) > 0.005) stillCust += 1
    const st = String(s.customer_payment_status ?? '').toLowerCase()
    if (st !== 'received') notPaid += 1
    const before = insuranceBefore.get(s.repair_card_id) ?? 0
    if (Math.abs(before - Number(s.insurance_due_amount)) > 0.01) insChanged += 1
  }
  const dupRows = dupRes.status === 0 ? JSON.parse(String(dupRes.stdout ?? '').trim() || '[]') : []
  const exParts = String(exRes.stdout ?? '').trim().split('|')

  return {
    customer_remaining_nonzero: stillCust,
    customer_not_received_status: notPaid,
    insurance_due_changed: insChanged,
    duplicate_discount_rows: dupRows,
    excluded_card_376: { customer_remaining_amount: exParts[0], customer_payment_status: exParts[1] },
  }
}

async function main() {
  let rows = filterRows(await fetchEligibleRows())
  if (rows.length === 0) {
    console.error('No eligible rows loaded. Set SUPABASE_DB_* or SUPABASE_SERVICE_ROLE_KEY in .env.local')
    process.exit(3)
  }
  const sum = summarize(rows)
  console.log(
    JSON.stringify(
      {
        mode: dryRun ? 'dry-run' : 'execute',
        eligible: sum,
        excluded_repair_card_ids: [...excludeRepairCardIds],
        approved_by: approvedBy,
        remark: REMARK,
      },
      null,
      2,
    ),
  )
  console.log('--- cases ---')
  for (const r of rows) {
    console.log(
      [
        r.repair_card_id,
        r.job_card_no,
        r.reg_number ?? '',
        Number(r.customer_remaining_amount).toFixed(2),
        `ins_due=${Number(r.insurance_due_amount).toFixed(2)}`,
      ].join('\t'),
    )
  }

  if (dryRun) {
    console.log('\nDry run complete. Re-run with --execute and ACCOUNTS_BULK_EMAIL / ACCOUNTS_BULK_PASSWORD.')
    return
  }

  if (!email || !password) {
    console.error(
      'No authenticated Accounts session: set ACCOUNTS_BULK_EMAIL and ACCOUNTS_BULK_PASSWORD in your shell, then re-run --execute.\n' +
        'Use an Accounts modify or Admin login (same as the Accounts desk). Do not use the service role for applies.',
    )
    process.exit(4)
  }

  const cardIds = rows.map((r) => r.repair_card_id)
  const paymentLinesBefore = await snapshotPaymentLinesPg(cardIds)

  const supabase = createClient(url, anonKey)
  const { data: signIn, error: signInError } = await supabase.auth.signInWithPassword({ email, password })
  if (signInError) {
    console.error('Sign-in failed:', signInError.message)
    process.exit(5)
  }
  console.log('Signed in as', signIn.user?.email)

  const { data: canModify } = await supabase.rpc('accounts_can_modify')
  if (!canModify) {
    console.error('This user does not have accounts_can_modify().')
    process.exit(6)
  }

  const results = { success: [], failed: [], duplicate: [], totalDiscount: 0 }
  const insuranceBefore = new Map(rows.map((r) => [r.repair_card_id, Number(r.insurance_due_amount)]))

  for (const r of rows) {
    const amount = Math.round(Number(r.customer_remaining_amount) * 100) / 100
    const idempotencyKey = `${IDEMPOTENCY_PREFIX}-${r.repair_card_id}`
    const { data, error } = await supabase.rpc('accounts_apply_customer_discount', {
      p_source: 'bodyshop',
      p_source_id: r.repair_card_id,
      p_amount: amount,
      p_approved_by_name: approvedBy,
      p_remark: REMARK,
      p_idempotency_key: idempotencyKey,
    })
    if (error) {
      results.failed.push({
        repair_card_id: r.repair_card_id,
        job_card_no: r.job_card_no,
        amount,
        error: error.message,
      })
      continue
    }
    const dup = Boolean(data?.duplicate)
    if (dup) {
      results.duplicate.push({ repair_card_id: r.repair_card_id, job_card_no: r.job_card_no, amount })
      continue
    }
    results.success.push({ repair_card_id: r.repair_card_id, job_card_no: r.job_card_no, amount })
    results.totalDiscount += amount
  }
  results.totalDiscount = Math.round(results.totalDiscount * 100) / 100

  console.log('\n--- apply results ---')
  console.log(JSON.stringify(results, null, 2))

  const paymentLinesAfter = await snapshotPaymentLinesPg(cardIds)
  const pgVerify = await verifyViaPg(cardIds, insuranceBefore, 376)

  console.log('\n--- verification report ---')
  console.log(
    JSON.stringify(
      {
        applied: {
          success_count: results.success.length,
          failed_count: results.failed.length,
          duplicate_idempotency_count: results.duplicate.length,
          total_discount_inr: results.totalDiscount,
        },
        payment_lines_unchanged:
          paymentLinesBefore && paymentLinesAfter
            ? paymentLinesBefore.line_count === paymentLinesAfter.line_count &&
              paymentLinesBefore.line_amount_sum === paymentLinesAfter.line_amount_sum
            : null,
        payment_lines_before: paymentLinesBefore,
        payment_lines_after: paymentLinesAfter,
        settlement_checks: pgVerify,
        pass:
          results.failed.length === 0 &&
          (pgVerify?.customer_remaining_nonzero ?? 1) === 0 &&
          (pgVerify?.customer_not_received_status ?? 1) === 0 &&
          (pgVerify?.insurance_due_changed ?? 1) === 0 &&
          (pgVerify?.duplicate_discount_rows?.length ?? 0) === 0,
      },
      null,
      2,
    ),
  )
}

main().catch((e) => {
  console.error(e)
  process.exit(99)
})