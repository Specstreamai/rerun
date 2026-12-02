-- A conversation a person archived: out of its coworker's list and of every list of what waits on
-- someone, and refused any new turn until it is restored. Null for every conversation in use.
alter table public.sessions add column if not exists archived_at timestamptz;

-- The folded "Archived" section of a coworker's list reads them newest first.
create index if not exists sessions_agent_archived_idx on public.sessions (agent_id, updated_at desc) where archived_at is not null;

-- The line under each coworker shows its latest conversation still in use: an archived one, failed
-- more often than not, would keep saying "Error" after the person set it aside.
create or replace function public.coworker_previews(p_workspace_id integer)
returns table (agent_id uuid, session_id uuid, title text, status public.session_status, updated_at timestamptz, last_message text, last_message_from text, last_message_at timestamptz, last_message_author_id uuid)
language sql
stable
security invoker
set search_path = public
as $$
    select a.id, s.id, s.title, s.status, s.updated_at, s.last_message, s.last_message_from, s.last_message_at, s.last_message_author_id
    from public.agents a
    left join lateral (
        select s.id, s.title, s.status, s.updated_at, s.last_message, s.last_message_from, s.last_message_at, s.last_message_author_id
        from public.sessions s
        where s.agent_id = a.id
          and s.archived_at is null
        order by s.updated_at desc
        limit 1
    ) s on true
    where a.workspace_id = p_workspace_id
$$;
revoke all on function public.coworker_previews(integer) from public, anon;
grant execute on function public.coworker_previews(integer) to authenticated;
