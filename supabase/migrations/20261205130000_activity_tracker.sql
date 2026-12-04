-- Mesh Tracker: Upwork-style activity tracking for staff.
-- The desktop app sends one row per 10-minute block while the timer runs:
-- seconds tracked, seconds with keyboard/mouse activity, and one screenshot.
-- Owners, admins and managers see everyone's; each person sees their own and
-- can delete a block (then it doesn't count as worked time).
-- Additive and safe to re-run.

CREATE TABLE IF NOT EXISTS public.tracker_blocks (
  id                uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id           uuid NOT NULL REFERENCES public.profiles ON DELETE CASCADE,
  time_entry_id     uuid REFERENCES public.time_entries ON DELETE SET NULL,
  block_start       timestamptz NOT NULL,           -- aligned to 10 minutes
  tracked_seconds   int NOT NULL DEFAULT 0 CHECK (tracked_seconds BETWEEN 0 AND 3600),
  active_seconds    int NOT NULL DEFAULT 0 CHECK (active_seconds >= 0),
  taken_at          timestamptz,
  storage_path      text,                            -- screenshot in bucket tracker-screenshots
  screenshot_status text NOT NULL DEFAULT 'ok' CHECK (screenshot_status IN ('ok','denied','failed','none','deleted')),
  deleted_at        timestamptz,                     -- deleted by the person → not counted
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, block_start)
);
CREATE INDEX IF NOT EXISTS tracker_blocks_user_time ON public.tracker_blocks (user_id, block_start DESC);
CREATE INDEX IF NOT EXISTS tracker_blocks_time ON public.tracker_blocks (block_start);
ALTER TABLE public.tracker_blocks ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "tracker blocks read" ON public.tracker_blocks;
CREATE POLICY "tracker blocks read" ON public.tracker_blocks FOR SELECT USING (
  user_id = auth.uid()
  OR EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.role IN ('owner','admin','manager'))
);
-- Writes go through the API (service role) only.

-- Who has the tracker open right now (heartbeat every minute).
CREATE TABLE IF NOT EXISTS public.tracker_status (
  user_id           uuid PRIMARY KEY REFERENCES public.profiles ON DELETE CASCADE,
  last_seen_at      timestamptz NOT NULL DEFAULT now(),
  tracking          boolean NOT NULL DEFAULT false,
  time_entry_id     uuid REFERENCES public.time_entries ON DELETE SET NULL,
  app_version       text,
  platform          text,
  screen_permission text
);
ALTER TABLE public.tracker_status ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "tracker status read" ON public.tracker_status;
CREATE POLICY "tracker status read" ON public.tracker_status FOR SELECT USING (
  user_id = auth.uid()
  OR EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.role IN ('owner','admin','manager'))
);

-- Private bucket for screenshots (served only through short-lived signed URLs).
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('tracker-screenshots', 'tracker-screenshots', false, 3145728, ARRAY['image/jpeg'])
ON CONFLICT (id) DO NOTHING;
