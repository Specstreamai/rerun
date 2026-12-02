-- The onboarding chat of the hub built the first team itself and claimed this row so two requests
-- never built it twice. The chat is gone: the welcome page starts the workspace, and nothing reads
-- or writes the table any more.
drop table if exists public.foreman_builds;
