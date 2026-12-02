-- The onboarding chat of the hub goes away: the workspaces that started it and never had their team
-- built finish on the welcome page instead. Its welcome card stamped them onboarded and wrote a
-- profile or a plan, which kept them out of the page and inside the chat. Re-runnable.

-- A workspace of the old chat that already runs (a coworker, a machine, a subscription) is past the
-- onboarding: its team counts as built, and the Chief of Staff of its engine takes it from there.
update public.workspace_onboarding o
set answers = jsonb_set(o.answers, '{foreman,firstRunAt}', to_jsonb(now()::text))
from public.workspaces w
where w.id = o.workspace_id
  and ((o.answers #>> '{foreman,profileAt}') is not null or (o.answers #> '{foreman,plan}') is not null)
  and (o.answers #>> '{foreman,firstRunAt}') is null
  and (
      exists (select 1 from public.agents a where a.workspace_id = w.id and a.kind = 'coworker')
      or exists (select 1 from public.engine_pool p where p.claimed_by_workspace_id = w.id)
      or w.subscription_status in ('active', 'trialing')
      or w.plan = 'lifetime'
  );

-- Every other one goes back to the welcome page, which asks its own questions.
with reset as (
    update public.workspace_onboarding o
    set answers = jsonb_set(o.answers, '{foreman}', (o.answers -> 'foreman') - 'profileAt' - 'plan')
    where ((o.answers #>> '{foreman,profileAt}') is not null or (o.answers #> '{foreman,plan}') is not null)
      and (o.answers #>> '{foreman,firstRunAt}') is null
    returning o.workspace_id
)
update public.workspaces w
set onboarded_at = null
from reset
where w.id = reset.workspace_id;
