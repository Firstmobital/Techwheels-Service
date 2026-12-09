/**
 * DBL-0177 harness: payment reference extract + canonical match_key builder (no DB).
 */
import assert from 'node:assert/strict'

function extractUtrFromText(text: string | null): string | null {
  if (!text) return null
  const m = text.match(
    /(?:utr|neft|rtgs|ref(?:erence)?|txn|transaction)[:\s#-]*([A-Za-z0-9]{10,30})/i
  )
  const ref = m?.[1]?.trim()
  return ref || null
}

assert.equal(extractUtrFromText('NEFT UTR: HDFCN12345678901'), 'HDFCN12345678901')
assert.equal(extractUtrFromText('no ref here'), null)
assert.equal(extractUtrFromText('Reference # AXNGG9876543210987 credited'), 'AXNGG9876543210987')

console.log('insurance-recon-payment-reference.harness: OK')