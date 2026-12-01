-- The domain an organization's emails leave from, verified on Resend. Without one they leave from the
-- shared address (ORGANIZATION_EMAIL_FROM_DOMAIN), under the organization's name all the same.
create table public.organization_email_domains (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null unique references public.organizations(id) on delete cascade,
    -- Lowercase, in ASCII (punycode), without a trailing dot.
    domain text not null unique check (domain = lower(domain) and char_length(domain) between 3 and 253 and domain ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'),
    resend_domain_id text not null unique,
    -- The DNS records Resend asks for, as it last listed them: [{ type, name, value, priority }].
    records jsonb not null default '[]'::jsonb,
    -- `verified` alone is sent from. An `error` failed its check, and its emails went back to the shared address.
    status text not null default 'pending' check (status in ('pending', 'verified', 'error')),
    -- What the last check found wrong, as a code the console words.
    problem text,
    verified_at timestamptz,
    last_checked_at timestamptz,
    created_at timestamptz not null default now()
);

create index organization_email_domains_status_idx on public.organization_email_domains (status, last_checked_at);

alter table public.organization_email_domains enable row level security;
revoke all on table public.organization_email_domains from anon, authenticated;
grant all on table public.organization_email_domains to service_role;

create policy two_step_required on public.organization_email_domains as restrictive for all to authenticated
    using (coalesce((select auth.jwt()) -> 'app_metadata' ->> 'two_step', 'false') <> 'true' or (select auth.jwt()) ->> 'aal' = 'aal2')
    with check (coalesce((select auth.jwt()) -> 'app_metadata' ->> 'two_step', 'false') <> 'true' or (select auth.jwt()) ->> 'aal' = 'aal2');
