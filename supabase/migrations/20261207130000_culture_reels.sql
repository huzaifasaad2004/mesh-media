-- ═══════════════════════════════════════════════════════════════════
-- Culture & recap reels (2026-12-07)
--   1. culture_settings  — owner switches: culture on/off, leaderboard,
--                          peer shout-outs, revenue on the office TV
--   2. culture_prefs     — each person can leave the leaderboard
--   3. shoutouts         — "thank you" notes that land on everyone's home
--   4. culture_badges    — milestone badges (each earned once)
--   5. tv_screens        — secret office-TV links (only a hash is stored)
--   6. recap_reels       — month-end client recap videos + private bucket
--
-- Safe on live data:
--   • Idempotent — create-if-not-exists / drop-if-exists everywhere.
--   • Additive — new tables and one new storage bucket only. No existing
--     table, column or row is changed.
--   • Every new table has row-level security switched on. All writes go
--     through the website API (role-gated, service role after the gate);
--     the policies below only cover direct reads with a user session.
--
-- Apply AFTER the 20261205* / 20261206* migrations (uses is_staff(),
-- my_role(), my_client_ids(), my_assigned_client_ids(), update_updated_at()).
-- ═══════════════════════════════════════════════════════════════════

-- ─── 1. Owner switches (one row) ────────────────────────────────────
create table if not exists public.culture_settings (
  id                  smallint primary key default 1 check (id = 1),
  enabled             boolean not null default true,   -- master switch: streaks, badges, leaderboard, shout-outs
  leaderboard_enabled boolean not null default true,
  peer_shoutouts      boolean not null default true,   -- off = only owner/admin/managers can give them
  tv_show_revenue     boolean not null default false,  -- office TV never shows money unless this is on
  updated_by          uuid references public.profiles(id) on delete set null,
  updated_at          timestamptz not null default now()
);
insert into public.culture_settings (id) values (1) on conflict (id) do nothing;
alter table public.culture_settings enable row level security;

drop policy if exists "culture settings staff read" on public.culture_settings;
create policy "culture settings staff read" on public.culture_settings
  for select to authenticated using (public.is_staff());

-- ─── 2. Per-person preferences ──────────────────────────────────────
create table if not exists public.culture_prefs (
  user_id             uuid primary key references public.profiles(id) on delete cascade,
  leaderboard_opt_out boolean not null default false,
  updated_at          timestamptz not null default now()
);
alter table public.culture_prefs enable row level security;

drop policy if exists "culture prefs own read" on public.culture_prefs;
create policy "culture prefs own read" on public.culture_prefs
  for select to authenticated using (user_id = (select auth.uid()));

-- ─── 3. Shout-outs ──────────────────────────────────────────────────
create table if not exists public.shoutouts (
  id         uuid primary key default gen_random_uuid(),
  from_user  uuid not null references public.profiles(id) on delete cascade,
  to_user    uuid not null references public.profiles(id) on delete cascade,
  note       text not null check (char_length(btrim(note)) between 1 and 280),
  value_tag  text check (value_tag is null or value_tag in ('above_beyond','team_player','client_hero','creative_spark','fast_mover','detail')),
  created_at timestamptz not null default now(),
  hidden_at  timestamptz,                       -- a manager took it down (or the sender withdrew it)
  hidden_by  uuid references public.profiles(id) on delete set null,
  constraint shoutouts_not_self check (from_user <> to_user)
);
create index if not exists shoutouts_created_idx on public.shoutouts (created_at desc);
create index if not exists shoutouts_to_idx on public.shoutouts (to_user, created_at desc);
create index if not exists shoutouts_from_idx on public.shoutouts (from_user, created_at desc);
alter table public.shoutouts enable row level security;

drop policy if exists "shoutouts staff read" on public.shoutouts;
create policy "shoutouts staff read" on public.shoutouts
  for select to authenticated using (public.is_staff() and hidden_at is null);

-- ─── 4. Badges ──────────────────────────────────────────────────────
-- Each badge once per person. Others see someone's badges through the API
-- (which respects the leaderboard opt-out); directly you only see your own.
create table if not exists public.culture_badges (
  user_id    uuid not null references public.profiles(id) on delete cascade,
  badge_key  text not null check (char_length(badge_key) between 1 and 40),
  awarded_at timestamptz not null default now(),
  detail     text check (detail is null or char_length(detail) <= 200),
  primary key (user_id, badge_key)
);
create index if not exists culture_badges_awarded_idx on public.culture_badges (awarded_at desc);
alter table public.culture_badges enable row level security;

drop policy if exists "culture badges own read" on public.culture_badges;
create policy "culture badges own read" on public.culture_badges
  for select to authenticated using (user_id = (select auth.uid()));

-- ─── 5. Office TV links ─────────────────────────────────────────────
-- The link's key is shown once when a manager creates it; only its
-- SHA-256 is kept. Revoking stamps revoked_at — the TV stops on its next
-- refresh. Server-only: RLS on, no policies.
create table if not exists public.tv_screens (
  id           uuid primary key default gen_random_uuid(),
  name         text not null check (char_length(btrim(name)) between 1 and 60),
  token_hash   text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  token_hint   text check (token_hint is null or char_length(token_hint) <= 8),
  created_by   uuid references public.profiles(id) on delete set null,
  created_at   timestamptz not null default now(),
  last_seen_at timestamptz,
  revoked_at   timestamptz,
  revoked_by   uuid references public.profiles(id) on delete set null
);
alter table public.tv_screens enable row level security;

-- ─── 6. Client recap reels ──────────────────────────────────────────
-- One reel per client per month (regenerating replaces it). Rendered in
-- the browser and uploaded straight to the private bucket below through a
-- one-time signed upload link. 'draft' = staff only; 'shared' = the client
-- sees it in their portal / app.
create table if not exists public.recap_reels (
  id               uuid primary key default gen_random_uuid(),
  client_id        uuid not null references public.clients(id) on delete cascade,
  month            date not null check (extract(day from month) = 1),
  status           text not null default 'draft' check (status in ('draft','shared')),
  storage_path     text not null check (char_length(storage_path) between 3 and 300),
  mime_type        text not null check (mime_type in ('video/mp4','video/webm')),
  size_bytes       bigint check (size_bytes is null or size_bytes > 0),
  duration_seconds numeric(6,2) check (duration_seconds is null or duration_seconds > 0),
  width            integer,
  height           integer,
  summary          jsonb not null default '{}'::jsonb check (jsonb_typeof(summary) = 'object'),
  created_by       uuid references public.profiles(id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  shared_at        timestamptz,
  shared_by        uuid references public.profiles(id) on delete set null,
  unique (client_id, month)
);
create index if not exists recap_reels_month_idx on public.recap_reels (month desc);

drop trigger if exists recap_reels_updated_at on public.recap_reels;
create trigger recap_reels_updated_at before update on public.recap_reels
  for each row execute procedure public.update_updated_at();

alter table public.recap_reels enable row level security;

-- Managers+ see all; a member only for clients they're assigned to; a
-- client only their own company's reels once shared.
drop policy if exists "recap reels read" on public.recap_reels;
create policy "recap reels read" on public.recap_reels
  for select to authenticated
  using (
    coalesce(public.my_role() in ('owner','admin','manager'), false)
    or (public.my_role() = 'member' and client_id in (select public.my_assigned_client_ids()))
    or (status = 'shared' and client_id in (select public.my_client_ids()))
  );

revoke all on public.recap_reels from anon;
grant select on public.recap_reels to authenticated;

-- Private bucket: files are only ever served through short-lived signed
-- URLs from the API. 100 MB cap (a 30 s reel is ~10–30 MB).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('recap-reels', 'recap-reels', false, 104857600, array['video/mp4','video/webm'])
on conflict (id) do nothing;

select 'Culture & recap reels migration complete' as status;
