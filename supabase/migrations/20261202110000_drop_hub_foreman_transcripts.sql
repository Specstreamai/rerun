-- The onboarding chat of the hub is gone, and with it the only conversations the hub ever kept
-- whole: every transcript of the Chief of Staff lives on the workspace's engine. Its rows go, with
-- the column that held their messages, and the table only holds the copies of engine conversations
-- that the app builds published before the one that listens to `sessions` still follow. Re-runnable.
-- Applied once the hub without that chat is live: the one before it still writes these rows.
delete from public.foreman_conversations where backend = 'hub';

alter table public.foreman_conversations drop column if exists messages;

alter table public.foreman_conversations alter column backend set default 'engine';
alter table public.foreman_conversations drop constraint if exists foreman_conversations_backend_check;
alter table public.foreman_conversations add constraint foreman_conversations_backend_check check (backend = 'engine');
