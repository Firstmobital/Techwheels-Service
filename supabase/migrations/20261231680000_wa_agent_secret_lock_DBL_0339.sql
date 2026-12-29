-- Step 2 of 2. Apply only after the new screens are live. No signed-in user,
-- admins included, can read or write the three secrets of wa_agent_config any
-- more; the other columns work as before. A NEW column of this table must be
-- granted here-style to `authenticated`, or the screens cannot see it.
do $$
declare v_read text; v_write text;
begin
  select string_agg(quote_ident(column_name), ', '), string_agg(quote_ident(column_name), ', ') filter (where is_generated = 'NEVER' and column_name <> 'id')
    into v_read, v_write
    from information_schema.columns
   where table_schema = 'public' and table_name = 'wa_agent_config' and column_name not in ('meta_access_token', 'openai_api_key', 'wa_verify_token');
  revoke all on public.wa_agent_config from anon, authenticated;
  execute format('grant select (%s) on public.wa_agent_config to authenticated', v_read);
  execute format('grant update (%s) on public.wa_agent_config to authenticated', v_write);
end $$;
