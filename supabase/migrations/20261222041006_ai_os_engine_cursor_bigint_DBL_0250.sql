-- Switch connection generations are 64-bit (observed 8589934599 from Switch
-- 0.33.3), so the bridge's cursor save overflowed `integer`.
alter table public.ai_os_engine_cursors alter column generation type bigint;
