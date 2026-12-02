-- Outgoing webhooks: a workspace has Rerun POST the events it picks to its own URL, signed with a
-- secret of the endpoint, retried when the URL does not answer 2xx, with the log of what was sent.
-- Every read and write goes through the hub's service role: nothing here is reachable from PostgREST.
create table public.webhook_endpoints (
    id uuid primary key default gen_random_uuid(),
    workspace_id bigint not null references public.workspaces(id) on delete cascade,
    name text not null check (char_length(name) between 1 and 80),
    url text not null check (char_length(url) between 8 and 2048),
    -- The signing secret (`whsec_…`), sealed with AES-GCM by the hub (lib/crypto/seal.ts): the hub
    -- signs with it and shows it to the workspace's admins, so it is not a hash.
    secret_sealed text not null,
    -- Event types of the catalog (packages/contracts/src/webhooks.ts), at least one.
    events text[] not null check (cardinality(events) > 0),
    -- The coworkers whose events are sent; null for every coworker of the workspace, the ones to come included.
    agent_ids uuid[],
    enabled boolean not null default true,
    created_by uuid references auth.users(id) on delete set null,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create index webhook_endpoints_workspace_idx on public.webhook_endpoints (workspace_id) where enabled;

-- One row per event that at least one endpoint listened to. `dedup_key` makes the same moment one
-- event when it is reported twice (the engine replays a run's end after a restart).
create table public.webhook_events (
    id text primary key,
    workspace_id bigint not null references public.workspaces(id) on delete cascade,
    type text not null,
    agent_id uuid,
    dedup_key text not null,
    -- `json`, not `jsonb`: the body is sent and shown with its keys in the order it was built
    -- (`id`, `type`, `created_at`… first), which `jsonb` would sort away.
    payload json not null,
    created_at timestamptz not null default now(),
    unique (workspace_id, dedup_key)
);

create index webhook_events_created_idx on public.webhook_events (created_at);

-- One row per event sent to one endpoint: its last attempt, and when the next one is due.
create table public.webhook_deliveries (
    id text primary key,
    endpoint_id uuid not null references public.webhook_endpoints(id) on delete cascade,
    event_id text not null references public.webhook_events(id) on delete cascade,
    workspace_id bigint not null references public.workspaces(id) on delete cascade,
    status text not null default 'pending' check (status in ('pending', 'retrying', 'delivered', 'failed')),
    attempt integer not null default 0,
    -- Null when the last attempt got no answer (time out, refused connection).
    response_code integer,
    duration_ms integer,
    -- The `t=` of the last attempt's signature, so the log shows the headers as they were sent.
    signed_at bigint,
    next_attempt_at timestamptz,
    created_at timestamptz not null default now(),
    finished_at timestamptz
);

create index webhook_deliveries_endpoint_idx on public.webhook_deliveries (endpoint_id, created_at desc);
-- The purge of old events cascades to their deliveries.
create index webhook_deliveries_event_idx on public.webhook_deliveries (event_id);
create index webhook_deliveries_due_idx on public.webhook_deliveries (next_attempt_at) where status in ('pending', 'retrying');

alter table public.webhook_endpoints enable row level security;
alter table public.webhook_events enable row level security;
alter table public.webhook_deliveries enable row level security;

revoke all on table public.webhook_endpoints from anon, authenticated;
revoke all on table public.webhook_events from anon, authenticated;
revoke all on table public.webhook_deliveries from anon, authenticated;
grant all on table public.webhook_endpoints to service_role;
grant all on table public.webhook_events to service_role;
grant all on table public.webhook_deliveries to service_role;

create policy two_step_required on public.webhook_endpoints as restrictive for all to authenticated
    using (coalesce((select auth.jwt()) -> 'app_metadata' ->> 'two_step', 'false') <> 'true' or (select auth.jwt()) ->> 'aal' = 'aal2')
    with check (coalesce((select auth.jwt()) -> 'app_metadata' ->> 'two_step', 'false') <> 'true' or (select auth.jwt()) ->> 'aal' = 'aal2');

create policy two_step_required on public.webhook_events as restrictive for all to authenticated
    using (coalesce((select auth.jwt()) -> 'app_metadata' ->> 'two_step', 'false') <> 'true' or (select auth.jwt()) ->> 'aal' = 'aal2')
    with check (coalesce((select auth.jwt()) -> 'app_metadata' ->> 'two_step', 'false') <> 'true' or (select auth.jwt()) ->> 'aal' = 'aal2');

create policy two_step_required on public.webhook_deliveries as restrictive for all to authenticated
    using (coalesce((select auth.jwt()) -> 'app_metadata' ->> 'two_step', 'false') <> 'true' or (select auth.jwt()) ->> 'aal' = 'aal2')
    with check (coalesce((select auth.jwt()) -> 'app_metadata' ->> 'two_step', 'false') <> 'true' or (select auth.jwt()) ->> 'aal' = 'aal2');
