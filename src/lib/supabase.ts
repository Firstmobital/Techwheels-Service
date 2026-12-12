import { createClient } from '@supabase/supabase-js'
import { perfMark } from './perf'

// Build-time env. Each value is a *static* `process.env.KEY` expression on purpose:
// - Vite replaces exactly these expressions at build time (vite.config.ts `define`);
// - Expo/Metro inlines static `process.env.EXPO_PUBLIC_*` the same way.
// A dynamic lookup (`process.env[key]`) is never replaced, and in the browser `process` does not
// exist, so it always fell back to the hard-coded project. No `import.meta` here: shared web code is
// also bundled into the mobile app (Hermes). A key that is not set is not replaced either and would
// throw "process is not defined" in the browser; pick() turns that into undefined.
function pick(read: () => string | undefined): string | undefined {
	try {
		const v = String(read() ?? '').trim()
		return v || undefined
	} catch {
		return undefined
	}
}

const FALLBACK_SUPABASE_URL = 'https://jmdndcphkmaljhwgzqxq.supabase.co'
const FALLBACK_SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImptZG5kY3Boa21hbGpod2d6cXhxIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzgwNTQwNTIsImV4cCI6MjA5MzYzMDA1Mn0.ZvYw9-2fsrQQbqgIUfiWlIlvklZZtnkJSJ-V-LvgDE0'

const supabaseUrl =
	pick(() => process.env.VITE_SUPABASE_URL) ??
	pick(() => process.env.EXPO_PUBLIC_SUPABASE_URL) ??
	FALLBACK_SUPABASE_URL
const supabaseAnonKey =
	pick(() => process.env.VITE_SUPABASE_ANON_KEY) ??
	pick(() => process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY) ??
	FALLBACK_SUPABASE_ANON_KEY

export { supabaseUrl, supabaseAnonKey }
export const hasSupabaseEnv = Boolean(supabaseUrl && supabaseAnonKey)

// Records when the first Supabase request leaves the browser (target: < 300 ms after navigation start).
let firstRequestMarked = false
const timedFetch: typeof fetch = (input, init) => {
	if (!firstRequestMarked) {
		firstRequestMarked = true
		const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
		perfMark('first-supabase-request', url.replace(/^https?:\/\/[^/]+/, ''))
	}
	return fetch(input, init)
}

// The only Supabase client in the web app. Auth state is read through lib/session.
export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
	global: { fetch: timedFetch },
})