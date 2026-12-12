import { createClient } from '@supabase/supabase-js'
import { perfMark } from './perf'

function envString(...keys: string[]): string | undefined {
	const bag =
		typeof process !== 'undefined' && process.env
			? (process.env as Record<string, string | undefined>)
			: {}
	for (const key of keys) {
		const v = String(bag[key] ?? '').trim()
		if (v) return v
	}
	return undefined
}

const FALLBACK_SUPABASE_URL = 'https://jmdndcphkmaljhwgzqxq.supabase.co'
const FALLBACK_SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImptZG5kY3Boa21hbGpod2d6cXhxIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzgwNTQwNTIsImV4cCI6MjA5MzYzMDA1Mn0.ZvYw9-2fsrQQbqgIUfiWlIlvklZZtnkJSJ-V-LvgDE0'

const supabaseUrl =
	envString('VITE_SUPABASE_URL', 'EXPO_PUBLIC_SUPABASE_URL') ?? FALLBACK_SUPABASE_URL
const supabaseAnonKey =
	envString('VITE_SUPABASE_ANON_KEY', 'EXPO_PUBLIC_SUPABASE_ANON_KEY') ?? FALLBACK_SUPABASE_ANON_KEY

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