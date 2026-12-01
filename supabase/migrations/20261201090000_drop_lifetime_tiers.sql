-- The AppSumo tiers are gone: a lifetime code opens the lifetime plan on its own, and support caps
-- max_seats by hand. The stackable codes nobody redeemed go with them; max_seats stays as it is.
update public.invitation_codes set active = false where stackable and uses = 0;
alter table public.invitation_codes drop column if exists stackable;

drop index if exists public.workspaces_lifetime_purchase_id_idx;
alter table public.workspaces
    drop column if exists api_access,
    drop column if exists lifetime_tier,
    drop column if exists lifetime_purchase_id;
