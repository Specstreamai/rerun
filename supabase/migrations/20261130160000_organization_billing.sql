-- An organization either pays on its own (a Stripe subscription whose quantity is the number of client
-- workspaces it may hold), or is billed by Rerun's team by hand, as every organization opened before
-- this was. Still read and written by the service role alone. Its Stripe customer is the one it buys
-- credit with (`stripe_customer_id`, 20261130140000).
alter table public.organizations
    add column if not exists billing text not null default 'manual' check (billing in ('manual', 'stripe')),
    -- One subscription opens one organization: the checkout and the webhook that both try to write it
    -- meet on this.
    add column if not exists stripe_subscription_id text unique,
    -- As Stripe words it: active, past_due, unpaid, canceled...
    add column if not exists subscription_status text,
    add column if not exists current_period_end timestamptz,
    -- When a cancellation its owners asked for takes effect.
    add column if not exists cancel_at timestamptz,
    -- The White Label Partner Terms accepted on the checkout that opened or renewed it.
    add column if not exists terms_version text,
    add column if not exists terms_accepted_at timestamptz,
    -- When its subscription ended: its workspaces and their archives are deleted 90 days later.
    add column if not exists ended_at timestamptz,
    -- When its owners were told the deletion is near, so the daily task tells them once.
    add column if not exists deletion_notice_at timestamptz;

comment on column public.organizations.max_workspaces is 'How many workspaces it may hold, archived ones aside. For billing = stripe, the quantity it pays for.';
