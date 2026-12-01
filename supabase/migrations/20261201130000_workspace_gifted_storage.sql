-- Storage the team gives a workspace for free, in GB, on top of its size and its packs: an add-on that
-- nobody pays for, so the Stripe webhook never writes it. The machine is sized to the sum, and the
-- app measures the disk against it. Only the service role writes the column.
alter table public.workspaces
    add column if not exists gifted_storage_gib smallint not null default 0 constraint workspaces_gifted_storage_gib_check check (gifted_storage_gib between 0 and 500);
