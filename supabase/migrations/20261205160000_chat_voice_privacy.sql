-- Mesh Chat: voice messages + privacy hardening + faster sidebar.
-- Additive and safe to re-run. Apply BEFORE (or together with) the matching
-- website deploy; the website keeps working without it, but voice waveforms,
-- "played" state, duplicate-safe retries and the privacy fixes need it.
--
-- What it does
--   1. Voice: waveform + client_id columns on chat_messages, chat_voice_plays
--      ("played" state), and more audio types on the private bucket.
--   2. Privacy: every chat write goes through the website API (service role)
--      after a membership check. Signed-in users keep READ access through RLS
--      only (needed for realtime). This closes two holes in phase 50:
--        - a member could UPDATE their own chat_channel_members row and change
--          channel_id to any private channel / DM (joining it silently);
--        - a sender could UPDATE their message's attachment_path / channel_id
--          to point at another conversation's files.
--      Archived staff lose chat access at the database level too, replies must
--      quote a message from the same conversation, and the chat bucket is
--      readable only through short-lived signed URLs issued by the API.
--   3. Speed: one SQL call for the sidebar's unread counts + last messages.

-- ───────────── 1. Voice messages ─────────────

ALTER TABLE public.chat_messages ADD COLUMN IF NOT EXISTS voice_waveform smallint[];
ALTER TABLE public.chat_messages ADD COLUMN IF NOT EXISTS client_id text;

DO $$ BEGIN
  ALTER TABLE public.chat_messages ADD CONSTRAINT chat_voice_waveform_shape CHECK (
    voice_waveform IS NULL OR (
      coalesce(array_length(voice_waveform, 1), 0) <= 64
      AND 0 <= ALL (voice_waveform) AND 100 >= ALL (voice_waveform)
    )
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE public.chat_messages ADD CONSTRAINT chat_client_id_length CHECK (client_id IS NULL OR char_length(client_id) <= 64);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- A retried send (lost connection after the server saved it) must not post twice.
CREATE UNIQUE INDEX IF NOT EXISTS chat_messages_sender_client_id
  ON public.chat_messages (sender_id, client_id) WHERE client_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.chat_voice_plays (
  message_id uuid NOT NULL REFERENCES public.chat_messages(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  played_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (message_id, user_id)
);
ALTER TABLE public.chat_voice_plays ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "chat users see accessible voice plays" ON public.chat_voice_plays;
CREATE POLICY "chat users see accessible voice plays" ON public.chat_voice_plays FOR SELECT
  TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.chat_messages m
    WHERE m.id = message_id AND public.chat_can_access_channel(m.channel_id)
  ));

DO $$ BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.chat_voice_plays;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Same private bucket as other chat files. Voice: audio/mp4 (iPhone, Android,
-- Safari, Chrome) and audio/wav (Firefox / older browsers, recorded as WAV so
-- iPhones can play it — they cannot play WebM).
UPDATE storage.buckets
SET public = false,
    file_size_limit = 20971520,
    allowed_mime_types = ARRAY[
      'image/jpeg','image/png','image/gif','image/webp','application/pdf',
      'audio/webm','audio/mp4','audio/mpeg','audio/ogg','audio/wav','audio/x-wav','audio/aac','audio/x-m4a',
      'video/webm'
    ]
WHERE id = 'chat-attachments';

-- ───────────── 2. Privacy ─────────────

-- Archived staff accounts lose access, even with a still-valid session token.
CREATE OR REPLACE FUNCTION public.chat_can_access_channel(target_channel uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM chat_channels c
    WHERE c.id = target_channel
      AND is_staff()
      AND NOT EXISTS (SELECT 1 FROM profiles p WHERE p.id = auth.uid() AND p.archived_at IS NOT NULL)
      AND (NOT c.is_private OR EXISTS (
        SELECT 1 FROM chat_channel_members m
        WHERE m.channel_id = c.id AND m.user_id = auth.uid()
      ))
  );
$$;

CREATE OR REPLACE FUNCTION public.chat_can_access_realtime_topic(target_topic text)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE channel_id uuid;
BEGIN
  IF target_topic = 'mesh-chat-presence' THEN
    RETURN is_staff() AND NOT EXISTS (SELECT 1 FROM profiles p WHERE p.id = auth.uid() AND p.archived_at IS NOT NULL);
  END IF;
  IF target_topic !~ '^mesh-chat-room:[0-9a-f-]{36}$' THEN RETURN false; END IF;
  channel_id := split_part(target_topic, ':', 2)::uuid;
  RETURN chat_can_access_channel(channel_id);
EXCEPTION WHEN invalid_text_representation THEN RETURN false;
END;
$$;

REVOKE ALL ON FUNCTION public.chat_can_access_channel(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.chat_can_access_realtime_topic(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.chat_can_access_channel(uuid) FROM anon;
REVOKE EXECUTE ON FUNCTION public.chat_can_access_realtime_topic(text) FROM anon;
GRANT EXECUTE ON FUNCTION public.chat_can_access_channel(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.chat_can_access_realtime_topic(text) TO authenticated;

-- Read-only for signed-in users (RLS decides which rows); nothing for anon.
-- The website and the phone app write only through /api/chat/* (service role).
REVOKE ALL ON public.chat_channels, public.chat_channel_members, public.chat_messages,
  public.chat_reactions, public.chat_message_receipts, public.chat_mentions, public.chat_voice_plays
  FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.chat_channels, public.chat_channel_members,
  public.chat_messages, public.chat_reactions, public.chat_message_receipts, public.chat_mentions, public.chat_voice_plays
  FROM authenticated;
GRANT SELECT ON public.chat_channels, public.chat_channel_members, public.chat_messages,
  public.chat_reactions, public.chat_message_receipts, public.chat_mentions, public.chat_voice_plays
  TO authenticated;

DROP POLICY IF EXISTS "members update own read marker" ON public.chat_channel_members;
DROP POLICY IF EXISTS "staff send accessible messages" ON public.chat_messages;
DROP POLICY IF EXISTS "senders edit own messages" ON public.chat_messages;
DROP POLICY IF EXISTS "staff add own reactions" ON public.chat_reactions;
DROP POLICY IF EXISTS "staff remove own reactions" ON public.chat_reactions;

-- Belt and braces for every writer (including the service role): attachments
-- live in their own conversation's folder, replies quote the same
-- conversation, and a saved message can't be moved or re-pointed.
CREATE OR REPLACE FUNCTION public.chat_messages_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NEW.attachment_path IS NOT NULL AND NEW.attachment_path NOT LIKE NEW.channel_id::text || '/%' THEN
    RAISE EXCEPTION 'Chat attachments must belong to their own conversation' USING ERRCODE = '42501';
  END IF;
  IF NEW.reply_to_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.reply_to_id IS DISTINCT FROM OLD.reply_to_id)
     AND NOT EXISTS (SELECT 1 FROM chat_messages r WHERE r.id = NEW.reply_to_id AND r.channel_id = NEW.channel_id) THEN
    RAISE EXCEPTION 'A reply must quote a message from the same conversation' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'UPDATE' AND (
       NEW.channel_id IS DISTINCT FROM OLD.channel_id
    OR NEW.sender_id IS DISTINCT FROM OLD.sender_id
    OR NEW.attachment_path IS DISTINCT FROM OLD.attachment_path
    OR NEW.created_at IS DISTINCT FROM OLD.created_at) THEN
    RAISE EXCEPTION 'Chat messages cannot be moved or re-assigned' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS chat_messages_guard ON public.chat_messages;
CREATE TRIGGER chat_messages_guard BEFORE INSERT OR UPDATE ON public.chat_messages
  FOR EACH ROW EXECUTE FUNCTION public.chat_messages_guard();

-- Membership rows can't be moved to another conversation either.
CREATE OR REPLACE FUNCTION public.chat_members_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NEW.channel_id IS DISTINCT FROM OLD.channel_id OR NEW.user_id IS DISTINCT FROM OLD.user_id THEN
    RAISE EXCEPTION 'Chat memberships cannot be moved' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS chat_members_guard ON public.chat_channel_members;
CREATE TRIGGER chat_members_guard BEFORE UPDATE ON public.chat_channel_members
  FOR EACH ROW EXECUTE FUNCTION public.chat_members_guard();

-- Chat files are served only as short-lived signed URLs, created by the API
-- after it has checked membership. No direct reads from the browser or app.
DROP POLICY IF EXISTS "chat users read attachments" ON storage.objects;

-- ───────────── 3. Speed: sidebar summary in one call ─────────────

-- Unread count (messages from others since my read marker) and the latest
-- message for each conversation. Service role only — the API passes the
-- caller's id after its own access check.
CREATE OR REPLACE FUNCTION public.chat_sidebar_summary(p_user uuid, p_channels uuid[])
RETURNS TABLE (
  channel_id uuid, unread_count bigint,
  last_id uuid, last_sender_id uuid, last_body text, last_type text, last_created_at timestamptz
) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT c.id,
    (SELECT count(*) FROM chat_messages m
      WHERE m.channel_id = c.id AND m.deleted_at IS NULL AND m.sender_id <> p_user
        AND m.created_at > coalesce(
          (SELECT mm.last_read_at FROM chat_channel_members mm WHERE mm.channel_id = c.id AND mm.user_id = p_user),
          'epoch'::timestamptz)),
    l.id, l.sender_id, l.body, l.message_type, l.created_at
  FROM unnest(p_channels) AS c(id)
  LEFT JOIN LATERAL (
    SELECT m.id, m.sender_id, m.body, m.message_type, m.created_at
    FROM chat_messages m
    WHERE m.channel_id = c.id AND m.deleted_at IS NULL
    ORDER BY m.created_at DESC LIMIT 1
  ) l ON true;
$$;

REVOKE ALL ON FUNCTION public.chat_sidebar_summary(uuid, uuid[]) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.chat_sidebar_summary(uuid, uuid[]) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.chat_sidebar_summary(uuid, uuid[]) TO service_role;

SELECT 'Mesh Chat voice + privacy migration complete' AS status;
