-- Step 1 of 2 (nothing is taken away yet): lets the screens work without ever
-- reading the three secrets of wa_agent_config. Yes/no columns say whether a
-- secret is saved; an admin replaces one through a function. Edge functions
-- (service role) are not affected.
alter table public.wa_agent_config
  add column if not exists meta_token_saved boolean generated always as (coalesce(meta_access_token, '') <> '') stored,
  add column if not exists openai_key_saved boolean generated always as (coalesce(openai_api_key, '') <> '') stored,
  add column if not exists verify_token_saved boolean generated always as (coalesce(wa_verify_token, '') <> '') stored;

create or replace function public.wa_agent_set_secret(p_name text, p_value text)
returns void language plpgsql security definer set search_path = '' as $$
declare v text := btrim(coalesce(p_value, ''));
begin
  if auth.uid() is null or not coalesce(public.is_admin(), false) then raise exception 'Only an admin can change a key' using errcode = '42501'; end if;
  if char_length(v) < 8 or char_length(v) > 2000 or v ~ '\s' then raise exception 'That does not look like a key or token' using errcode = '22023'; end if;
  if p_name = 'meta_access_token' then update public.wa_agent_config set meta_access_token = v, updated_at = now() where id = 1;
  elsif p_name = 'openai_api_key' then update public.wa_agent_config set openai_api_key = v, updated_at = now() where id = 1;
  elsif p_name = 'wa_verify_token' then update public.wa_agent_config set wa_verify_token = v, updated_at = now() where id = 1;
  else raise exception 'Unknown key' using errcode = '22023'; end if;
end; $$;
revoke all on function public.wa_agent_set_secret(text, text) from public, anon;
grant execute on function public.wa_agent_set_secret(text, text) to authenticated;
