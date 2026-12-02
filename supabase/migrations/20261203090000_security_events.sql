-- One row per text the screening read as an order planted for a coworker: a page, what a service
-- returned, a message that fired a trigger. Kept for the Rerun team to follow how often it happens
-- and on which workspaces; the text itself stays on the engine, only its fingerprint is here. Only
-- the service role reads or writes it.

create table public.security_events (
    id bigint generated always as identity primary key,
    workspace_id bigint not null references public.workspaces(id) on delete cascade,
    -- The engine's own id for the coworker, as sent in the request: not resolved to an agents row.
    engine_agent_id text,
    -- `tool`: a tool result, whose flagged passages were withheld from the model. `trigger`: a message
    -- that fired a trigger, whose run was held.
    kind text not null check (kind in ('tool', 'trigger')),
    -- Where the engine says the text came from: `web`, `mcp:<server>`, `trigger:<slug>`.
    source text not null,
    confidence real not null,
    chars integer not null,
    withheld_chars integer not null,
    content_sha256 text not null,
    created_at timestamptz not null default now()
);

create index security_events_workspace_created_idx on public.security_events (workspace_id, created_at desc);
create index security_events_created_idx on public.security_events (created_at desc);

alter table public.security_events enable row level security;

revoke all on table public.security_events from anon, authenticated;
-- Stated rather than left to the default privileges, which do not hand it over on every stack.
grant all on table public.security_events to service_role;

create policy two_step_required on public.security_events as restrictive for all to authenticated
    using (coalesce((select auth.jwt()) -> 'app_metadata' ->> 'two_step', 'false') <> 'true' or (select auth.jwt()) ->> 'aal' = 'aal2')
    with check (coalesce((select auth.jwt()) -> 'app_metadata' ->> 'two_step', 'false') <> 'true' or (select auth.jwt()) ->> 'aal' = 'aal2');
