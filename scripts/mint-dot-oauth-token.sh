#!/usr/bin/env bash
# Mint Dot OAuth access JWT for local MCP tests (Deno + dotReconOAuth.ts).
set -euo pipefail
SCOPE="${1:-insurance_recon:ingest offline_access}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export DOT_OAUTH_JWT_SIGNING_SECRET="${DOT_OAUTH_JWT_SIGNING_SECRET:-local-test-jwt-signing-secret-32b}"
export SUPABASE_URL="${DOT_RECON_FUNCTIONS_BASE_URL:-${SUPABASE_URL:-http://127.0.0.1:54321}}"
cd "$ROOT/supabase/functions"
deno eval --allow-env "
import { issueDotAccessToken } from './_shared/dotReconOAuth.ts';
const t = await issueDotAccessToken({ scope: '$SCOPE' });
if (!t?.access_token) throw new Error('mint failed');
console.log(t.access_token);
"