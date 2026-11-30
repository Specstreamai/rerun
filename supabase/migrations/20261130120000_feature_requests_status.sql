-- The team marks a request closed once it has been handled (its Linear issue closed, by hand).
alter table public.feature_requests
    add column if not exists status text not null default 'open' check (status in ('open', 'closed'));
