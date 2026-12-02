-- A vote no longer copies the text of the message it rates: it points at the message, which is read on
-- the workspace's engine. The column goes in 20261202120000, once no hub writes it any more; until
-- then a vote may come without it. Re-runnable.
alter table public.message_feedback alter column message_text drop not null;
