-- Techwheels AI OS: connector settings JSON is approve-only.
--
-- The runner reads connector.config.operation and config.approval_tools to decide
-- whether an MCP or webhook tool call needs human approval, and inbound channels
-- read config.allow_all_chats. Those are security settings, so after a connector
-- exists its config changes only through ai_os_configure_connector, which
-- requires the 'approve' right. Users with 'edit' can still rename a connector.
-- New connectors may still carry an initial config: they are created disabled and
-- only an approver can enable them.

revoke update (config) on public.ai_os_connectors from authenticated;
grant update (name) on public.ai_os_connectors to authenticated;
