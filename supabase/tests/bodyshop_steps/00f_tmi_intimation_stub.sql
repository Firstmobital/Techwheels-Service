-- Stand-ins for the AI OS tables and the claim import used by DBL-0311 (only what it touches).
CREATE TABLE IF NOT EXISTS public.ai_control_agent_registry (id uuid PRIMARY KEY, archived boolean NOT NULL DEFAULT false, status text DEFAULT 'idle');
CREATE TABLE IF NOT EXISTS public.ai_os_tasks (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), title text NOT NULL, instruction text NOT NULL, kind text NOT NULL DEFAULT 'task',
  agent_id uuid, status text NOT NULL DEFAULT 'queued', priority integer DEFAULT 5, max_attempts integer DEFAULT 1, input jsonb DEFAULT '{}'::jsonb);
CREATE TABLE IF NOT EXISTS public.ai_os_browser_sessions (agent_id uuid PRIMARY KEY, url text, controller text NOT NULL DEFAULT 'agent', updated_at timestamptz DEFAULT now());
CREATE TABLE IF NOT EXISTS public.ai_os_txn_ledger (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), subject text NOT NULL, kind text NOT NULL,
  status text NOT NULL DEFAULT 'started', cleared_by uuid, cleared_reason text, updated_at timestamptz DEFAULT now());
CREATE TABLE IF NOT EXISTS public.bodyshop_claim_intimation_import_rows (id bigserial PRIMARY KEY, job_card_no text, ic_claim_number text, allow_overwrite boolean DEFAULT false,
  import_status text DEFAULT 'pending', result_status text, repair_card_id integer, result_message text, previous_claim_intimation_no text, applied_claim_intimation_no text, processed_at timestamptz);
CREATE OR REPLACE FUNCTION public._bodyshop_clean_visof_token(p_value text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT nullif(btrim(regexp_replace(btrim(coalesce(p_value, '')), '^`+|`+$', '', 'g')), '') $$;
