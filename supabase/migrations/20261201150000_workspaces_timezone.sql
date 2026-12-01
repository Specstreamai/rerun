-- The IANA time zone the workspace's coworkers give dates and hours in, and the one a new routine
-- starts in. Null keeps them in UTC, as every workspace was before this column. No check: whether a
-- zone exists is for Intl to say, and its list moves with each release of the time zone database.
alter table public.workspaces
    add column if not exists timezone text;
