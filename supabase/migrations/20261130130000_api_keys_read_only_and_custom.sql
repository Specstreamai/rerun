-- A key's reach, chosen when it is created. `read_only` calls only the tools that read; `custom`
-- sets each tool group to none, read or write in `tool_access` ({ "databases": "write", ... }).
-- Groups rather than tool names, so a tool added later falls into its group. Every key made before
-- stays `account`, every right of its creator.
alter table public.api_keys
    add column if not exists tool_access jsonb;

alter table public.api_keys drop constraint if exists api_keys_scope_check;
alter table public.api_keys add constraint api_keys_scope_check check (scope in ('account', 'agent_import', 'read_only', 'custom'));

alter table public.api_keys drop constraint if exists api_keys_tool_access_check;
alter table public.api_keys add constraint api_keys_tool_access_check check ((scope = 'custom') = (tool_access is not null));
