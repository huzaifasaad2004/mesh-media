-- ═══════════════════════════════════════════════════════════════════
-- Content engine (2026-12-07)
--   1. content_items.status gains 'planned' — Aether's monthly-plan ideas
--      placed on the content calendar (staff only; never client-visible)
--   2. content_plans + content_plan_items — Aether's monthly content plan
--      drafts that staff review (approve / edit / regenerate / discard)
--   3. media_tags — "Find footage": Gemini-vision tags + an embedding for
--      every image / video in Files and on content items
--   4. social_posts + content_insights — organic Instagram / Facebook post
--      performance per client, matched to content items ("what's working")
--   5. competitors + competitor_ads + competitor_digests — weekly Meta
--      Ad Library watch per client
--
-- Safe on live data:
--   • Idempotent — if-not-exists / drop-if-exists everywhere.
--   • Additive — nothing is deleted or rewritten. The only change to an
--     existing object is WIDENING content_items' status CHECK with one new
--     value ('planned'); every existing row stays valid.
--   • Every new table has RLS on with staff-only SELECT policies that
--     re-use the existing tables' own RLS (a member only sees rows for the
--     clients / files / content they can already see). Clients (portal
--     users) and contractors can never read any of it. No insert / update /
--     delete policies: all writes go through the website API (service role,
--     after a role gate).
--
-- Apply AFTER the 20261205* and 20261206* migrations.
-- ═══════════════════════════════════════════════════════════════════

-- ─── 1. content_items: 'planned' status ─────────────────────────────
-- Drop whichever CHECK currently lists the statuses (phase27 created it
-- inline, so its name is generated) and re-add it with 'planned'.
do $$
declare c record;
begin
  for c in
    select con.conname
    from pg_constraint con
    where con.conrelid = 'public.content_items'::regclass
      and con.contype = 'c'
      and pg_get_constraintdef(con.oid) ilike '%pending_manager%'
  loop
    execute format('alter table public.content_items drop constraint %I', c.conname);
  end loop;
end $$;

alter table public.content_items
  add constraint content_items_status_check check (
    status in ('planned','pending_manager','manager_rejected','pending_client','client_approved','client_declined')
  );
-- The existing "content read scoped" policy already hides 'planned' from
-- clients (they only see pending_client / client_approved / client_declined).

-- ─── 2. Monthly content plans ───────────────────────────────────────
create table if not exists public.content_plans (
  id               uuid primary key default gen_random_uuid(),
  client_id        uuid not null references public.clients(id) on delete cascade,
  month            date not null,                       -- first day of the month
  status           text not null default 'draft' check (status in ('draft','tasks_created','archived')),
  brief            text,                                -- staff's extra direction for Aether
  season_keys      text[] not null default '{}',        -- seasonal templates applied
  targets          jsonb not null default '[]'::jsonb,  -- [{ deliverable_type, quantity }] used
  grounding        jsonb not null default '{}'::jsonb,  -- what Aether was given (for "why")
  model            text,
  created_by       uuid references public.profiles(id) on delete set null,
  tasks_created_at timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint content_plans_month_first_check check (extract(day from month) = 1),
  constraint content_plans_targets_array_check check (jsonb_typeof(targets) = 'array')
);

create index if not exists content_plans_client_month_idx on public.content_plans (client_id, month desc, created_at desc);

drop trigger if exists content_plans_updated_at on public.content_plans;
create trigger content_plans_updated_at before update on public.content_plans
  for each row execute procedure update_updated_at();

create table if not exists public.content_plan_items (
  id               uuid primary key default gen_random_uuid(),
  plan_id          uuid not null references public.content_plans(id) on delete cascade,
  client_id        uuid not null references public.clients(id) on delete cascade,
  position         integer not null default 0,
  deliverable_type text not null check (deliverable_type in ('short_video','long_video','static_post','carousel','story','photo_shoot','other')),
  platform         text check (platform is null or platform in ('instagram','tiktok','facebook','linkedin','youtube','x','snapchat','pinterest','website','other')),
  suggested_date   date,
  post_time        text check (post_time is null or post_time ~ '^\d{2}:\d{2}$'),
  title            text not null,
  hook             text,
  outline          text,                                 -- short script / outline
  shot_list        jsonb not null default '[]'::jsonb,   -- ["Drone reveal of storefront", …]
  caption          text,
  angle            text,                                 -- content pillar / theme
  season_key       text,
  status           text not null default 'proposed' check (status in ('proposed','approved','discarded','created')),
  task_id          uuid references public.tasks(id) on delete set null,
  content_item_id  uuid references public.content_items(id) on delete set null,
  edited           boolean not null default false,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint content_plan_items_shots_array_check check (jsonb_typeof(shot_list) = 'array')
);

create index if not exists content_plan_items_plan_idx on public.content_plan_items (plan_id, position);
create index if not exists content_plan_items_client_idx on public.content_plan_items (client_id);

drop trigger if exists content_plan_items_updated_at on public.content_plan_items;
create trigger content_plan_items_updated_at before update on public.content_plan_items
  for each row execute procedure update_updated_at();

alter table public.content_plans enable row level security;
alter table public.content_plan_items enable row level security;

-- Staff who can see the client (clients RLS applies inside the sub-select,
-- so a member is limited to the clients assigned to them).
drop policy if exists "content plans staff read" on public.content_plans;
create policy "content plans staff read" on public.content_plans
  for select to authenticated
  using (public.is_staff() and exists (select 1 from public.clients c where c.id = content_plans.client_id));

drop policy if exists "content plan items staff read" on public.content_plan_items;
create policy "content plan items staff read" on public.content_plan_items
  for select to authenticated
  using (public.is_staff() and exists (select 1 from public.clients c where c.id = content_plan_items.client_id));

revoke all on public.content_plans, public.content_plan_items from anon;
grant select on public.content_plans, public.content_plan_items to authenticated;

-- ─── 3. Find footage: media_tags ────────────────────────────────────
-- One row per tagged image / video: a file in Files, or the main media of
-- a content item. status 'skipped' = nothing we can look at (Drive link,
-- unsupported type, too large) — kept so the backfill doesn't retry it.
create extension if not exists vector;

create table if not exists public.media_tags (
  id               uuid primary key default gen_random_uuid(),
  source           text not null check (source in ('file','content_item')),
  file_id          uuid references public.files(id) on delete cascade,
  content_item_id  uuid references public.content_items(id) on delete cascade,
  client_id        uuid references public.clients(id) on delete cascade,
  project_id       uuid references public.projects(id) on delete set null,
  media_url        text,
  thumbnail_url    text,
  kind             text check (kind is null or kind in ('image','video')),
  title            text,
  description      text,
  tags             text[] not null default '{}',
  scene            text,
  place            text,
  time_of_day      text,
  shot_type        text,
  people           text,
  brand            text,
  search_text      text,                                -- everything above, for keyword search
  embedding        vector(768),
  status           text not null default 'pending' check (status in ('pending','tagged','skipped','error')),
  error            text,
  attempts         integer not null default 0,
  tagged_at        timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint media_tags_source_ref_check check (
    (source = 'file' and file_id is not null and content_item_id is null)
    or (source = 'content_item' and content_item_id is not null and file_id is null)
  )
);

create unique index if not exists media_tags_file_uidx on public.media_tags (file_id) where file_id is not null;
create unique index if not exists media_tags_content_uidx on public.media_tags (content_item_id) where content_item_id is not null;
create index if not exists media_tags_client_idx on public.media_tags (client_id, status);
create index if not exists media_tags_status_idx on public.media_tags (status, attempts);

drop trigger if exists media_tags_updated_at on public.media_tags;
create trigger media_tags_updated_at before update on public.media_tags
  for each row execute procedure update_updated_at();

alter table public.media_tags enable row level security;

-- Staff only, and only for media they can already open: the files /
-- content_items policies (client scoping, contractor-file privacy,
-- member assignment) apply inside the sub-selects.
drop policy if exists "media tags staff read" on public.media_tags;
create policy "media tags staff read" on public.media_tags
  for select to authenticated
  using (
    public.is_staff() and (
      (media_tags.file_id is not null and exists (select 1 from public.files f where f.id = media_tags.file_id))
      or (media_tags.content_item_id is not null and exists (select 1 from public.content_items ci where ci.id = media_tags.content_item_id))
    )
  );

revoke all on public.media_tags from anon;
grant select on public.media_tags to authenticated;

-- Similarity search, run AS the caller (SECURITY INVOKER) so the RLS
-- policy above still decides what comes back.
create or replace function public.match_media_tags(query_embedding vector(768), match_count int default 24, filter_client uuid default null)
returns table (id uuid, similarity float)
language sql stable security invoker set search_path = public, extensions as $$
  select m.id, 1 - (m.embedding <=> query_embedding) as similarity
  from public.media_tags m
  where m.embedding is not null
    and m.status = 'tagged'
    and (filter_client is null or m.client_id = filter_client)
  order by m.embedding <=> query_embedding
  limit least(greatest(coalesce(match_count, 24), 1), 100)
$$;

revoke all on function public.match_media_tags(vector, int, uuid) from anon;
grant execute on function public.match_media_tags(vector, int, uuid) to authenticated;

-- ─── 4. Organic post performance ────────────────────────────────────
create table if not exists public.social_posts (
  id                 uuid primary key default gen_random_uuid(),
  client_id          uuid not null references public.clients(id) on delete cascade,
  connection_id      uuid references public.campaign_connections(id) on delete set null,
  provider           text not null check (provider in ('instagram','facebook')),
  external_id        text not null,
  permalink          text,
  caption            text,
  media_type         text,            -- IMAGE / VIDEO / CAROUSEL_ALBUM / REEL …
  media_product_type text,            -- FEED / REELS / STORY
  format             text,            -- normalised: short_video / static_post / carousel / story / long_video / other
  thumbnail_url      text,
  posted_at          timestamptz not null,
  reach              bigint not null default 0,
  views              bigint not null default 0,
  likes              bigint not null default 0,
  comments           bigint not null default 0,
  saves              bigint not null default 0,
  shares             bigint not null default 0,
  interactions       bigint not null default 0,
  content_item_id    uuid references public.content_items(id) on delete set null,
  match_method       text check (match_method is null or match_method in ('permalink','caption','date','manual')),
  raw                jsonb not null default '{}'::jsonb,
  synced_at          timestamptz not null default now(),
  created_at         timestamptz not null default now(),
  unique (provider, external_id)
);

create index if not exists social_posts_client_posted_idx on public.social_posts (client_id, posted_at desc);
create index if not exists social_posts_content_idx on public.social_posts (content_item_id) where content_item_id is not null;

alter table public.social_posts enable row level security;

drop policy if exists "social posts staff read" on public.social_posts;
create policy "social posts staff read" on public.social_posts
  for select to authenticated
  using (public.is_staff() and exists (select 1 from public.clients c where c.id = social_posts.client_id));

revoke all on public.social_posts from anon;
grant select on public.social_posts to authenticated;

-- Cached "what's working" (numbers + Gemini's bullets), one row per client.
create table if not exists public.content_insights (
  client_id     uuid primary key references public.clients(id) on delete cascade,
  stats         jsonb not null default '{}'::jsonb,
  bullets       jsonb not null default '[]'::jsonb,
  posts_count   integer not null default 0,
  window_days   integer not null default 90,
  generated_at  timestamptz not null default now(),
  constraint content_insights_bullets_array_check check (jsonb_typeof(bullets) = 'array')
);

alter table public.content_insights enable row level security;

drop policy if exists "content insights staff read" on public.content_insights;
create policy "content insights staff read" on public.content_insights
  for select to authenticated
  using (public.is_staff() and exists (select 1 from public.clients c where c.id = content_insights.client_id));

revoke all on public.content_insights from anon;
grant select on public.content_insights to authenticated;

-- ─── 5. Competitor watch ────────────────────────────────────────────
create table if not exists public.competitors (
  id               uuid primary key default gen_random_uuid(),
  client_id        uuid not null references public.clients(id) on delete cascade,
  name             text not null check (char_length(btrim(name)) between 1 and 120),
  facebook_page    text,              -- page URL / username / numeric id as entered
  page_id          text,              -- numeric Facebook page id once known
  notes            text,              -- staff observations (fed into the weekly summary)
  active           boolean not null default true,
  last_checked_at  timestamptz,
  last_status      text check (last_status is null or last_status in ('ok','empty','no_token','not_authorised','error')),
  last_error       text,
  created_by       uuid references public.profiles(id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

create index if not exists competitors_client_idx on public.competitors (client_id) where active;

drop trigger if exists competitors_updated_at on public.competitors;
create trigger competitors_updated_at before update on public.competitors
  for each row execute procedure update_updated_at();

create table if not exists public.competitor_ads (
  id               uuid primary key default gen_random_uuid(),
  competitor_id    uuid not null references public.competitors(id) on delete cascade,
  client_id        uuid not null references public.clients(id) on delete cascade,
  ad_archive_id    text not null,
  page_name        text,
  body             text,
  title            text,
  description      text,
  link_caption     text,
  snapshot_url     text,              -- public Ad Library link (https://www.facebook.com/ads/library/?id=…), never a tokenised URL
  platforms        text[] not null default '{}',
  languages        text[] not null default '{}',
  started_at       date,
  stopped_at       date,
  first_seen_at    timestamptz not null default now(),
  last_seen_at     timestamptz not null default now(),
  raw              jsonb not null default '{}'::jsonb,
  unique (competitor_id, ad_archive_id)
);

create index if not exists competitor_ads_client_idx on public.competitor_ads (client_id, last_seen_at desc);

create table if not exists public.competitor_digests (
  id            uuid primary key default gen_random_uuid(),
  client_id     uuid not null references public.clients(id) on delete cascade,
  week_start    date not null,
  summary       jsonb not null default '{}'::jsonb,   -- { headline, offers[], formats[], themes[], new_this_week[], watch_out[] }
  ads_count     integer not null default 0,
  new_count     integer not null default 0,
  status        text not null default 'ok' check (status in ('ok','empty','no_token','not_authorised','error')),
  note          text,                                 -- what the owner must do, when not 'ok'
  created_at    timestamptz not null default now(),
  unique (client_id, week_start)
);

create index if not exists competitor_digests_client_idx on public.competitor_digests (client_id, week_start desc);

alter table public.competitors enable row level security;
alter table public.competitor_ads enable row level security;
alter table public.competitor_digests enable row level security;

drop policy if exists "competitors staff read" on public.competitors;
create policy "competitors staff read" on public.competitors
  for select to authenticated
  using (public.is_staff() and exists (select 1 from public.clients c where c.id = competitors.client_id));

drop policy if exists "competitor ads staff read" on public.competitor_ads;
create policy "competitor ads staff read" on public.competitor_ads
  for select to authenticated
  using (public.is_staff() and exists (select 1 from public.clients c where c.id = competitor_ads.client_id));

drop policy if exists "competitor digests staff read" on public.competitor_digests;
create policy "competitor digests staff read" on public.competitor_digests
  for select to authenticated
  using (public.is_staff() and exists (select 1 from public.clients c where c.id = competitor_digests.client_id));

revoke all on public.competitors, public.competitor_ads, public.competitor_digests from anon;
grant select on public.competitors, public.competitor_ads, public.competitor_digests to authenticated;

select 'Content engine migration complete' as status;
