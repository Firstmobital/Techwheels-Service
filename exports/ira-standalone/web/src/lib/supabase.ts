import { createClient } from '@supabase/supabase-js'

// Fill these in your .env file (Vite). Use the project URL and the ANON / publishable key only.
// Never put the service-role key or any AI provider key in frontend code.
const url = import.meta.env.VITE_SUPABASE_URL as string
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string

export const supabase = createClient(url, anonKey)
