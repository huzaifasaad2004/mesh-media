-- ═══════════════════════════════════════════════════════════════════
-- Field & shortcuts (2026-12-07): Shoot Day (plan a shoot, call sheet,
-- crew check-in, shot list, footage uploads) and lock-screen Live
-- Activity tokens (new-lead countdown pushed to a locked iPhone).
--
-- Safe on live data:
--   • Idempotent — create-if-not-exists / create-or-replace everywhere,
--     policies and triggers dropped-if-exists first. Run it twice: no harm.
--   • Additive — four new tables and one nullable column on files
--     (files.shoot_id). Nothing existing is changed or deleted.
--   • Row-level security is ON for every new table. All writes go through
--     the website's API (role-gated in code, service role only after the
--     gate); the policies below only allow signed-in staff to READ what they
--     are allowed to see (needed for the phone's live updates).
--
-- Apply AFTER the 20261205*.sql and 20261206*.sql migrations.
-- The website and app keep working before this is applied — the Shoots
-- pages say "not set up yet" and the token route quietly does nothing.
-- ═══════════════════════════════════════════════════════════════════

-- ─── 1. Shoots ──────────────────────────────────────────────────────
-- One row per shoot day. Times are real instants (timestamptz); the apps
-- show them in Dubai time. gear = ["Sony FX3", "2× LED panel", …];
-- contacts = [{ "name", "role", "phone" }] (location manager, talent, …).
create table if not exists public.shoots (
  id            uuid primary key default gen_random_uuid(),
  title         text not null check (char_length(title) between 1 and 160),
  client_id     uuid references public.clients(id) on delete set null,
  project_id    uuid references public.projects(id) on delete set null,
  -- Optional "shoot" task: crew can start the timer on it from Shoot Day.
  task_id       uuid references public.tasks(id) on delete set null,
  call_at       timestamptz not null,
  wrap_at       timestamptz,
  location_name text check (location_name is null or char_length(location_name) <= 200),
  address       text check (address is null or char_length(address) <= 500),
  lat           double precision check (lat is null or lat between -90 and 90),
  lng           double precision check (lng is null or lng between -180 and 180),
  maps_url      text check (maps_url is null or char_length(maps_url) <= 1000),
  gear          jsonb not null default '[]'::jsonb check (jsonb_typeof(gear) = 'array'),
  contacts      jsonb not null default '[]'::jsonb check (jsonb_typeof(contacts) = 'array'),
  notes         text check (notes is null or char_length(notes) <= 5000),
  status        text not null default 'planned' check (status in ('planned', 'wrapped', 'cancelled')),
  created_by    uuid references public.profiles(id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
alter table public.shoots enable row level security;
create index if not exists shoots_call_at_idx on public.shoots (call_at desc);
create index if not exists shoots_client_idx on public.shoots (client_id) where client_id is not null;
create index if not exists shoots_project_idx on public.shoots (project_id) where project_id is not null;

drop trigger if exists shoots_updated_at on public.shoots;
create trigger shoots_updated_at before update on public.shoots
  for each row execute procedure public.update_updated_at();

-- ─── 2. Crew (+ check-in) ───────────────────────────────────────────
-- check_in_distance_m is how far the phone was from the pin when they
-- checked in (null = the shoot has no pin, or the person checked in
-- without location — check_in_verified says which).
create table if not exists public.shoot_crew (
  shoot_id             uuid not null references public.shoots(id) on delete cascade,
  user_id              uuid not null references public.profiles(id) on delete cascade,
  role                 text check (role is null or char_length(role) <= 80),
  checked_in_at        timestamptz,
  check_in_lat         double precision,
  check_in_lng         double precision,
  check_in_accuracy_m  integer,
  check_in_distance_m  integer,
  check_in_verified    boolean not null default false,
  created_at           timestamptz not null default now(),
  primary key (shoot_id, user_id)
);
alter table public.shoot_crew enable row level security;
create index if not exists shoot_crew_user_idx on public.shoot_crew (user_id);

-- ─── 3. Shot list ───────────────────────────────────────────────────
create table if not exists public.shoot_shots (
  id         uuid primary key default gen_random_uuid(),
  shoot_id   uuid not null references public.shoots(id) on delete cascade,
  position   integer not null default 0,
  title      text not null check (char_length(title) between 1 and 300),
  notes      text check (notes is null or char_length(notes) <= 1000),
  done_at    timestamptz,
  done_by    uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
alter table public.shoot_shots enable row level security;
create index if not exists shoot_shots_shoot_idx on public.shoot_shots (shoot_id, position);

-- ─── 4. Footage lands in Files, linked back to the shoot ────────────
alter table public.files
  add column if not exists shoot_id uuid references public.shoots(id) on delete set null;
create index if not exists files_shoot_idx on public.files (shoot_id) where shoot_id is not null;

-- ─── 5. Who may see a shoot ─────────────────────────────────────────
-- Owners, admins, managers and viewers see every shoot; anyone else on
-- the staff sees the shoots they planned or are crew on. Clients and
-- contractors never do. SECURITY DEFINER so the crew lookup inside the
-- policies doesn't recurse through RLS.
create or replace function public.can_see_shoot(p_shoot uuid)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select exists (
    select 1 from public.shoots s
    where s.id = p_shoot
      and public.is_staff()
      and (
        public.my_role() in ('owner', 'admin', 'manager', 'viewer')
        or s.created_by = auth.uid()
        or exists (select 1 from public.shoot_crew c where c.shoot_id = s.id and c.user_id = auth.uid())
      )
  )
$$;
revoke all on function public.can_see_shoot(uuid) from public, anon;
grant execute on function public.can_see_shoot(uuid) to authenticated, service_role;

drop policy if exists "shoots read" on public.shoots;
create policy "shoots read" on public.shoots
  for select to authenticated using (public.can_see_shoot(id));

drop policy if exists "shoot crew read" on public.shoot_crew;
create policy "shoot crew read" on public.shoot_crew
  for select to authenticated using (public.can_see_shoot(shoot_id));

drop policy if exists "shoot shots read" on public.shoot_shots;
create policy "shoot shots read" on public.shoot_shots
  for select to authenticated using (public.can_see_shoot(shoot_id));

-- No insert/update/delete policies: the website's API writes (after its
-- own role + crew checks).
revoke all on public.shoots, public.shoot_crew, public.shoot_shots from anon;
grant select on public.shoots, public.shoot_crew, public.shoot_shots to authenticated;

-- Live check-ins and shot-list progress for managers (RLS still applies).
do $$ begin
  alter publication supabase_realtime add table public.shoot_crew;
exception when duplicate_object then null; when undefined_object then null; end $$;
do $$ begin
  alter publication supabase_realtime add table public.shoot_shots;
exception when duplicate_object then null; when undefined_object then null; end $$;

-- ─── 6. Live Activity push tokens (iPhone lock screen) ──────────────
-- iOS 17.2+ gives each phone a "push-to-start" token so the server can put
-- a new-lead countdown on a locked iPhone. Stored per person; written by
-- POST /api/push/live-activity, read only by the server (service role).
create table if not exists public.live_activity_tokens (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references public.profiles(id) on delete cascade,
  token      text not null unique check (char_length(token) between 16 and 400),
  kind       text not null default 'push_to_start' check (kind in ('push_to_start')),
  platform   text not null default 'ios' check (platform in ('ios')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.live_activity_tokens enable row level security;
create index if not exists live_activity_tokens_user_idx on public.live_activity_tokens (user_id);

drop trigger if exists live_activity_tokens_updated_at on public.live_activity_tokens;
create trigger live_activity_tokens_updated_at before update on public.live_activity_tokens
  for each row execute procedure public.update_updated_at();

drop policy if exists "live activity tokens own" on public.live_activity_tokens;
create policy "live activity tokens own" on public.live_activity_tokens
  for select to authenticated using (user_id = (select auth.uid()));

revoke all on public.live_activity_tokens from anon;
grant select on public.live_activity_tokens to authenticated;

select 'Field & shortcuts migration complete' as status;
