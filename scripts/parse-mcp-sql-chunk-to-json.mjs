#!/usr/bin/env node
/** Parse Supabase MCP execute_sql write_to_file output → JSON array file */
import fs from 'node:fs'
import path from 'node:path'

const [mcpFile, outFile] = process.argv.slice(2)
if (!mcpFile || !outFile) {
  console.error('Usage: node parse-mcp-sql-chunk-to-json.mjs <mcp.txt> <out.json>')
  process.exit(1)
}
const raw = fs.readFileSync(mcpFile, 'utf8')
const payload = JSON.parse(raw)
const markers = [...payload.result.matchAll(/\[\{"chunk":"/g)]
if (!markers.length) {
  // try single row formats: rows, data, arr
  for (const key of ['chunk', 'rows', 'data']) {
    const start = payload.result.indexOf(`[{"${key}":`)
    if (start >= 0) {
      const end = payload.result.indexOf('</untrusted-data', start)
      const wrapper = JSON.parse(payload.result.slice(start, end).trim())
      const inner = wrapper[0][key]
      const arr = typeof inner === 'string' ? JSON.parse(inner) : inner
      fs.writeFileSync(outFile, JSON.stringify(arr))
      console.log('wrote', arr.length, outFile)
      process.exit(0)
    }
  }
  throw new Error('chunk not found in ' + mcpFile)
}
const start = payload.result.indexOf('[{"chunk":')
const end = payload.result.indexOf('</untrusted-data', start)
const wrapper = JSON.parse(payload.result.slice(start, end).trim())
const arr = JSON.parse(wrapper[0].chunk)
fs.mkdirSync(path.dirname(outFile), { recursive: true })
fs.writeFileSync(outFile, JSON.stringify(arr))
console.log('wrote', arr.length, outFile)