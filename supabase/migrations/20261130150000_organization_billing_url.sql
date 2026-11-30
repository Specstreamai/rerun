-- Where an organization's clients pay it: its Stripe customer portal, or any page of its own.
-- Printed as the target of a link, so never another scheme.
alter table public.organizations add column if not exists billing_url text check (billing_url ~ '^https://');
