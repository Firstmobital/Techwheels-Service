-- "OpenAI API" as its own provider: API-key accounts on the serverless runner,
-- kept apart from Codex sign-ins. Reuses the existing account, sealing and
-- OpenAI execution path. Adds per-account usage attribution, the models each
-- key can use (read from OpenAI with that key) and per-account monthly budgets.
-- Additive only: no existing account, agent or assignment is changed.

-- Runtime and provider vocabularies.
alter table public.ai_os_provider_accounts drop constraint if exists ai_os_provider_accounts_runtime_check;
alter table public.ai_os_provider_accounts add constraint ai_os_provider_accounts_runtime_check
  check (runtime in ('claude_code','codex','gemini','cursor','copilot','opencode','openai_api'));

alter table public.ai_control_agent_registry drop constraint if exists ai_control_agent_registry_provider_check;
alter table public.ai_control_agent_registry add constraint ai_control_agent_registry_provider_check
  check (provider in ('Claude Code','Codex','Gemini','Cursor','GitHub Copilot','OpenCode','OpenAI API','CRM Native','Custom'));

-- OpenAI API keys live only on the serverless runner (no CLI, no sign-in).
create or replace function public.ai_os_runtime_method_ok(p_runtime text, p_method text, p_host_kind text)
returns boolean language sql immutable set search_path = '' as $$
  select case
    when p_host_kind = 'edge' then p_method = 'api_key' and p_runtime in ('claude_code','codex','gemini','openai_api')
    else (p_runtime, p_method) in (
      ('claude_code','browser'), ('claude_code','setup_token'), ('claude_code','api_key'),
      ('codex','browser'), ('codex','auth_json'), ('codex','api_key'),
      ('gemini','browser'), ('gemini','api_key'),
      ('cursor','browser'), ('cursor','api_key'),
      ('copilot','browser'), ('copilot','github_token'),
      ('opencode','browser'), ('opencode','api_key'), ('opencode','auth_json'))
  end;
$$;

create or replace function public.ai_os_runtime_provider(p_runtime text)
returns text language sql immutable set search_path = '' as $$
  select case p_runtime
    when 'claude_code' then 'Claude Code' when 'codex' then 'Codex' when 'gemini' then 'Gemini'
    when 'cursor' then 'Cursor' when 'copilot' then 'GitHub Copilot' when 'opencode' then 'OpenCode'
    when 'openai_api' then 'OpenAI API' end;
$$;

-- Per-account budget and the models the key can use (as OpenAI lists them).
alter table public.ai_os_provider_accounts
  add column if not exists monthly_budget_usd numeric(10,2) check (monthly_budget_usd is null or monthly_budget_usd > 0),
  add column if not exists models text[] not null default '{}'::text[] check (cardinality(models) <= 500),
  add column if not exists models_checked_at timestamptz;
grant select (monthly_budget_usd, models, models_checked_at) on public.ai_os_provider_accounts to authenticated;

-- Usage is attributed to the account whose key paid for it.
alter table public.ai_os_usage
  add column if not exists provider_account_id uuid references public.ai_os_provider_accounts(id) on delete set null;
create index if not exists ai_os_usage_account_idx on public.ai_os_usage(provider_account_id, created_at) where provider_account_id is not null;

create or replace view public.ai_os_usage_daily with (security_invoker = true) as
  select (u.created_at at time zone 'Asia/Kolkata')::date as day,
         u.agent_id, u.provider, u.model,
         count(*)::integer as calls,
         sum(u.input_tokens)::bigint as input_tokens,
         sum(u.output_tokens)::bigint as output_tokens,
         sum(u.cache_read_tokens)::bigint as cache_read_tokens,
         sum(u.cost_usd)::numeric(14,6) as cost_usd,
         u.provider_account_id
  from public.ai_os_usage u
  group by 1, 2, 3, 4, u.provider_account_id;

-- This month (IST) per account, for the AI Providers page and budget checks.
create or replace view public.ai_os_account_usage_month with (security_invoker = true) as
  select u.provider_account_id as account_id,
         count(*)::integer as calls,
         sum(u.input_tokens)::bigint as input_tokens,
         sum(u.output_tokens)::bigint as output_tokens,
         sum(u.cache_read_tokens)::bigint as cache_read_tokens,
         sum(u.cost_usd)::numeric(14,6) as cost_usd
  from public.ai_os_usage u
  where u.provider_account_id is not null
    and u.created_at >= (date_trunc('month', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata')
  group by u.provider_account_id;
revoke all on public.ai_os_account_usage_month from public, anon;
grant select on public.ai_os_account_usage_month to authenticated;

-- Set or clear (null) an account's monthly budget in USD.
create or replace function public.ai_os_provider_account_set_budget(p_id uuid, p_budget numeric)
returns void language plpgsql security definer set search_path = '' as $$
declare v public.ai_os_provider_accounts;
begin
  if not public.ai_os_allowed('approve') then raise exception 'Access denied' using errcode = '42501'; end if;
  if p_budget is not null and (p_budget <= 0 or p_budget > 100000) then raise exception 'Budget must be between 0 and 100000 USD' using errcode = '22023'; end if;
  select * into v from public.ai_os_provider_accounts where id = p_id for update;
  if v.id is null then raise exception 'Account not found' using errcode = 'P0002'; end if;
  update public.ai_os_provider_accounts set monthly_budget_usd = round(p_budget, 2) where id = p_id;
  perform public.ai_os_log('human','provider_account.budget','provider_account', p_id::text,
    case when p_budget is null then format('Monthly budget removed for "%s"', v.label)
         else format('Monthly budget for "%s" set to $%s', v.label, round(p_budget, 2)) end);
end; $$;
revoke all on function public.ai_os_provider_account_set_budget(uuid, numeric) from public, anon;
grant execute on function public.ai_os_provider_account_set_budget(uuid, numeric) to authenticated;
