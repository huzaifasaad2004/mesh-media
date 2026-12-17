-- Shoot mood board: reference images, screenshots and links (Pinterest,
-- Instagram, YouTube…) the crew should see before the day. Additive only.
-- Items: { kind: 'image' | 'link', url: text, title?: text, note?: text }
alter table public.shoots add column if not exists moodboard jsonb not null default '[]'::jsonb;
