-- The last run the hub started from Slack in a conversation: only its end and its cards go back to
-- the Slack thread. A member who goes on with the same conversation in Rerun keeps that exchange in
-- Rerun, out of a channel the person in Slack may share with others.
alter table public.sessions
    add column channel_run_id text;
