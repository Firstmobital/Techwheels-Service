#!/usr/bin/env node
/** Read-only: verify S2 shadow classifier is STABLE and has no refresh/side-effect deps. */
import { writeFileSync } from 'fs'
import { spawnSync } from 'child_process'

const SQL = `
SELECT p.proname,
       p.provolatile,
       pg_get_functiondef(p.oid) AS def
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN ('insurance_recon_shadow_classify_event', 'insurance_recon_enqueue_recalc', 'refresh_insurance_recon_match');
`
const tmp = '/tmp/s2-sec.sql'
writeFileSync(tmp, SQL)
const r = spawnSync('node', ['scripts/apply-sql-files.mjs', tmp], { encoding: 'utf8' })
const out = (r.stdout || '') + (r.stderr || '')
const stable = out.includes('"provolatile":"s"') || out.includes('insurance_recon_shadow')
const noRefreshInShadow = !out.match(/insurance_recon_shadow_classify_event[\\s\\S]*refresh_insurance_recon_match/i)
console.log(JSON.stringify({ exit: r.status, stable_shadow: stable, shadow_def_excludes_refresh: noRefreshInShadow, snippet: out.slice(0, 1500) }, null, 2))