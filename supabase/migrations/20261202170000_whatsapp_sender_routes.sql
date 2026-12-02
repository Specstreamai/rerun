-- One WhatsApp number for a whole team (RER-285): each sender listed on the number wakes the coworker
-- picked for them, anyone else the number's default coworker, nobody, or (nothing set) every coworker
-- that wakes on it, as before. A route only ever names a coworker that holds the account: taking the
-- account off the coworker takes its routes with it. Safe to push before the code that reads it.

create table public.app_connection_routes (
    id uuid primary key default gen_random_uuid(),
    connection_id uuid not null,
    agent_id uuid not null,
    -- E.164, as the wake payload gives the sender's number.
    sender_number text not null check (sender_number ~ '^\+[1-9][0-9]{6,14}$'),
    sender_name text check (char_length(sender_name) <= 80),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    unique (connection_id, sender_number),
    foreign key (agent_id, connection_id) references public.app_connection_agents (agent_id, connection_id) on delete cascade
);

create index app_connection_routes_agent_idx on public.app_connection_routes (agent_id, connection_id);

-- A sender the number does not list: woken coworker (`unlisted_agent_id`), nobody (`ignore_unlisted`),
-- or, with neither, every coworker that wakes on the number.
alter table public.app_connections add column unlisted_agent_id uuid;
alter table public.app_connections add column ignore_unlisted boolean not null default false;
alter table public.app_connections
    add constraint app_connections_unlisted_agent_fkey foreign key (unlisted_agent_id, id)
    references public.app_connection_agents (agent_id, connection_id) on delete set null (unlisted_agent_id);

alter table public.app_connection_routes enable row level security;

revoke all on table public.app_connection_routes from anon, authenticated;
grant select on table public.app_connection_routes to authenticated;
grant all on table public.app_connection_routes to service_role;
grant select (unlisted_agent_id, ignore_unlisted) on table public.app_connections to authenticated;

create policy app_connection_routes_select_workspace_members
    on public.app_connection_routes
    for select
    to authenticated
    using (connection_id in (
        select app_connections.id from public.app_connections
        where app_connections.workspace_id in (select workspace_members.workspace_id from public.workspace_members where workspace_members.user_id = auth.uid())
    ));

create policy two_step_required on public.app_connection_routes as restrictive for all to authenticated
    using (coalesce((select auth.jwt()) -> 'app_metadata' ->> 'two_step', 'false') <> 'true' or (select auth.jwt()) ->> 'aal' = 'aal2')
    with check (coalesce((select auth.jwt()) -> 'app_metadata' ->> 'two_step', 'false') <> 'true' or (select auth.jwt()) ->> 'aal' = 'aal2');
