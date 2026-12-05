#!/usr/bin/env node
/** Record applied SQL file versions in supabase_migrations.schema_migrations (Management API). */
import { spawnSync } from 'child_process'
import { writeFileSync } from 'fs'
import { resolve } from 'path'

const versions = process.argv.slice(2)
if (versions.length === 0) {
  console.error('Usage: node scripts/insurance-recon-record-migration-ledger.mjs 20261205200000 ...')
  process.exit(2)
}
const values = versions.map((v) => `('${v.replace(/'/g, '')}')`).join(',\n  ')
const sql = `INSERT INTO supabase_migrations.schema_migrations (version)
VALUES
  ${values}
ON CONFLICT (version) DO NOTHING;
SELECT version FROM supabase_migrations.schema_migrations WHERE version IN (${versions.map((v) => `'${v}'`).join(',')}) ORDER BY version;`
const tmp = resolve('/tmp/insurance-recon-ledger.sql')
writeFileSync(tmp, sql)
const r = spawnSync('node', ['scripts/apply-sql-files.mjs', tmp], { encoding: 'utf8', stdio: 'inherit', cwd: resolve('.') })
process.exit(r.status ?? 1)