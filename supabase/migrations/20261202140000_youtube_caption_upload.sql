-- A coworker connected to YouTube adds a subtitle track to a video of the channel, and fixes one,
-- instead of only reading them (RER-342). The Composio auth config already asks for youtube.force-ssl.
-- The hub reads allowedTools on every call; the skill reaches a coworker when its services are next compiled.
update public.services
   set manifest = jsonb_set(
         jsonb_set(
           manifest,
           '{authMethods,0,composio,allowedTools}',
           (manifest #> '{authMethods,0,composio,allowedTools}') || '["YOUTUBE_UPLOAD_CAPTION_TRACK", "YOUTUBE_UPLOAD_CAPTION_MEDIA", "YOUTUBE_UPDATE_CAPTION"]'::jsonb
         ),
         '{skills,0,body}',
         to_jsonb(replace(
           manifest #>> '{skills,0,body}',
           E'which only works on the connected channel''s own videos.\n\n',
           E'which only works on the connected channel''s own videos.\n\n' ||
             $s$Subtitles: YOUTUBE_UPLOAD_CAPTION_TRACK adds a track to one of the channel's videos from the path of a caption file (.srt), a BCP-47 language such as `de` and a track name. The track is published unless the user asked for a draft. To change an existing track, find its id with YOUTUBE_LIST_CAPTION_TRACK, then replace its text with YOUTUBE_UPLOAD_CAPTION_MEDIA, or its name, language or draft status with YOUTUBE_UPDATE_CAPTION.$s$ || E'\n\n'
         ))
       ),
       updated_at = now()
 where slug = 'youtube'
   and manifest #>> '{authMethods,0,composio,toolkit}' = 'youtube'
   and not (manifest #> '{authMethods,0,composio,allowedTools}') ? 'YOUTUBE_UPLOAD_CAPTION_TRACK';
