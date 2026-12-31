-- DBL-0393: employees on our own AI servers (provider "Self-Hosted AI / Ollama") have no instruction length limit.
-- Every other provider keeps the 8,000 characters. No data is changed.
-- Also written down here, because production has them already but no migration does: ai_os_provider_accounts.context_auto
-- and ai_os_inference_server_save with it (the function text is the live one).
SET LOCAL lock_timeout = '10s';

ALTER TABLE public.ai_control_agent_registry DROP CONSTRAINT IF EXISTS ai_control_agent_registry_instructions_check;
ALTER TABLE public.ai_control_agent_registry ADD CONSTRAINT ai_control_agent_registry_instructions_check
  CHECK (char_length(TRIM(BOTH FROM instructions)) >= 1
         AND (provider = 'Self-Hosted AI / Ollama' OR char_length(TRIM(BOTH FROM instructions)) <= 8000));

ALTER TABLE public.ai_os_provider_accounts ADD COLUMN IF NOT EXISTS context_auto boolean;
COMMENT ON COLUMN public.ai_os_provider_accounts.context_auto IS
  'true: the runner gives every task as much context as it needs, up to what its model can hold. false: context_tokens is used.';
COMMENT ON COLUMN public.ai_os_provider_accounts.request_timeout_seconds IS
  'Only for short questions to the server (is it there, which models). Answers have no time limit.';
COMMENT ON COLUMN public.ai_control_agent_registry.max_turns IS 'Not used for provider "Self-Hosted AI / Ollama": those tasks have no turn limit.';
COMMENT ON COLUMN public.ai_control_agent_registry.timeout_seconds IS 'Not used for provider "Self-Hosted AI / Ollama": those tasks have no time limit.';
GRANT SELECT (context_auto) ON public.ai_os_provider_accounts TO authenticated;

create or replace function public.ai_os_inference_server_save(p_id uuid, p_config jsonb, p_sealed jsonb default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  c_host constant text := 'oracle-inference';
  v public.ai_os_provider_accounts; v_host public.ai_os_agent_hosts; v_new boolean; k text;
  v_label text; v_url text; v_kind text; v_clear boolean; v_info jsonb;
begin
  if not public.ai_os_allowed('approve') then raise exception 'Access denied' using errcode = '42501'; end if;
  if p_id is null or p_config is null or jsonb_typeof(p_config) <> 'object' then raise exception 'A server id and settings are required' using errcode = '22023'; end if;
  for k in select jsonb_object_keys(p_config) loop
    if k not in ('label','endpoint_url','server_kind','max_concurrency','request_timeout_seconds','max_retries','context_tokens','context_auto','capabilities','clear_key') then
      raise exception 'Unknown server setting: %', k using errcode = '22023';
    end if;
  end loop;
  select * into v_host from public.ai_os_agent_hosts where id = c_host and kind = 'inference';
  if v_host.id is null or v_host.key_id is null then raise exception 'The Oracle inference gateway has not reported in yet' using errcode = '55000'; end if;
  select * into v from public.ai_os_provider_accounts where id = p_id for update;
  v_new := v.id is null;
  if not v_new and v.runtime <> 'self_hosted' then raise exception 'That is not a self-hosted server' using errcode = '22023'; end if;
  v_label := coalesce(nullif(btrim(p_config->>'label'), ''), v.label);
  v_url := regexp_replace(coalesce(nullif(btrim(p_config->>'endpoint_url'), ''), v.endpoint_url), '/+$', '');
  v_kind := coalesce(p_config->>'server_kind', v.server_kind, 'ollama');
  v_clear := coalesce((p_config->>'clear_key')::boolean, false);
  if v_label is null then raise exception 'Give the server a name' using errcode = '22023'; end if;
  if not public.ai_os_inference_endpoint_ok(v_url) then
    raise exception 'The address must look like http://10.77.0.2:11434 (a private address and port)' using errcode = '22023';
  end if;
  if exists (select 1 from public.ai_os_provider_accounts a where a.endpoint_url = v_url and a.id <> p_id) then
    raise exception 'A server with this address already exists' using errcode = '23505';
  end if;
  if p_sealed is not null and (not public.ai_os_is_sealed(p_sealed) or p_sealed->>'key_id' <> v_host.key_id) then
    raise exception 'The key must be sealed for the Oracle inference gateway; reload and try again' using errcode = '22023';
  end if;
  -- A saved key is only ever sent to the address it was entered for.
  if not v_new and v.sealed_credential is not null and v_url <> v.endpoint_url and p_sealed is null and not v_clear then
    raise exception 'Enter the key again (or remove it) when you change the address' using errcode = '22023';
  end if;
  v_info := coalesce(v.server_info, '{}'::jsonb);
  if p_config ? 'capabilities' then
    if jsonb_typeof(p_config->'capabilities') <> 'object' then raise exception 'capabilities must be an object' using errcode = '22023'; end if;
    v_info := v_info || jsonb_build_object('capabilities', p_config->'capabilities');
  end if;
  if v_new then
    insert into public.ai_os_provider_accounts(id, runtime, label, host_id, auth_method, sealed_credential, credential_revision, status, is_default,
        endpoint_url, server_kind, max_concurrency, request_timeout_seconds, max_retries, context_tokens, context_auto, server_info)
    values (p_id, 'self_hosted', v_label, c_host, case when p_sealed is null then 'none' else 'api_key' end, p_sealed, case when p_sealed is null then 0 else 1 end, 'pending',
        not exists (select 1 from public.ai_os_provider_accounts a where a.runtime = 'self_hosted' and a.host_id = c_host and a.is_default),
        v_url, v_kind, coalesce((p_config->>'max_concurrency')::int, 1), coalesce((p_config->>'request_timeout_seconds')::int, 900),
        coalesce((p_config->>'max_retries')::int, 1), coalesce((p_config->>'context_tokens')::int, 8192),
        coalesce((p_config->>'context_auto')::boolean, true), v_info)
    returning * into v;
  else
    update public.ai_os_provider_accounts set
        label = v_label, endpoint_url = v_url, server_kind = v_kind, server_info = v_info,
        max_concurrency = coalesce((p_config->>'max_concurrency')::int, max_concurrency),
        request_timeout_seconds = coalesce((p_config->>'request_timeout_seconds')::int, request_timeout_seconds),
        max_retries = coalesce((p_config->>'max_retries')::int, max_retries),
        context_tokens = coalesce((p_config->>'context_tokens')::int, context_tokens),
        context_auto = coalesce((p_config->>'context_auto')::boolean, context_auto),
        auth_method = case when p_sealed is not null then 'api_key' when v_clear or sealed_credential is null then 'none' else auth_method end,
        sealed_credential = case when p_sealed is not null then p_sealed when v_clear then null else sealed_credential end,
        credential_revision = credential_revision + case when p_sealed is not null or v_clear then 1 else 0 end,
        status = 'pending', status_detail = null
     where id = p_id returning * into v;
  end if;
  perform public.ai_os_log('human', 'inference_server.' || case when v_new then 'created' else 'updated' end, 'provider_account', p_id::text,
    format('Self-hosted server "%s" %s (%s, %s at a time)', v.label, case when v_new then 'added' else 'changed' end, v.endpoint_url, v.max_concurrency));
  return public.ai_os_provider_queue_op(v, 'check');
end; $$;
