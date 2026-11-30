-- Who suspended an organization: Rerun's team by hand, or the end of the subscription it pays on its
-- own. Null while it is active. Only a suspension of the billing is lifted by a payment; a suspended
-- organization with no value here was suspended by hand.
alter table public.organizations
    add column if not exists suspended_by text check (suspended_by in ('rerun', 'billing'));

-- Before organizations could pay on their own, every suspension was Rerun's.
update public.organizations set suspended_by = 'rerun' where status = 'suspended' and suspended_by is null;
