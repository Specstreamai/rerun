-- The copies of the Chief of Staff's conversations are only a signal now, for the app builds that
-- still listen to this table: they read the list itself from the hub. Their title and first line go.
-- Re-runnable.
update public.foreman_conversations set title = null, first_message = null where title is not null or first_message is not null;
