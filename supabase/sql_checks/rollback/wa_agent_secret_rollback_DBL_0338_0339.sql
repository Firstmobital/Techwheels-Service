-- Rollback of DBL-0339, then DBL-0338. Opens the secrets to every signed-in user again: use only in an emergency.
grant select, insert, update, delete on public.wa_agent_config to authenticated;
-- After the old screens are live again:
-- drop function public.wa_agent_set_secret(text, text);
-- alter table public.wa_agent_config drop column meta_token_saved, drop column openai_key_saved, drop column verify_token_saved;
