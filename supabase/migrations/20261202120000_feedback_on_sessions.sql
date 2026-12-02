-- A vote and a feature request keep what points at the conversation, never a copy of it: the
-- transcript is read on the workspace's engine when the team opens one. Those of the Chief of Staff
-- were keyed on its copy in foreman_conversations; its conversations are `sessions` rows under the
-- same ids since 23/11/2026, so they move onto `session_id` and its agent row.
-- Applied once the hub that no longer writes these columns is live: the one before it sends them
-- with every vote and every request.
update public.message_feedback f
set session_id = s.id, agent_id = s.agent_id
from public.sessions s
where f.foreman_conversation_id is not null and f.session_id is null and s.id = f.foreman_conversation_id;

update public.feature_requests r
set session_id = s.id, agent_id = s.agent_id
from public.sessions s
where r.foreman_conversation_id is not null and r.session_id is null and s.id = r.foreman_conversation_id;

alter table public.message_feedback drop constraint if exists message_feedback_foreman_conversation_message_key;
alter table public.message_feedback drop column if exists foreman_conversation_id;
alter table public.message_feedback drop column if exists transcript;
alter table public.message_feedback drop column if exists message_text;

alter table public.feature_requests drop column if exists foreman_conversation_id;
alter table public.feature_requests drop column if exists transcript;
