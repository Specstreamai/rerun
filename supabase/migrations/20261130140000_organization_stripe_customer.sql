-- The Stripe customer an organization pays with when its team buys credit for its reserve from the
-- console. Read and written by the service role alone, like the rest of the table. Null until the
-- first purchase.
alter table public.organizations add column if not exists stripe_customer_id text;

create unique index if not exists organizations_stripe_customer_key on public.organizations (stripe_customer_id) where stripe_customer_id is not null;
