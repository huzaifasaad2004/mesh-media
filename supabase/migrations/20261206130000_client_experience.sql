-- ═══════════════════════════════════════════════════════════════════
-- Client experience (2026-12-06)
--   1. deliverable_type on tasks + content_items (shared contract)
--   2. tasks.completed_at — when a task was marked done (package months)
--   3. content calendar fields on content_items (date, platform, media)
--   4. client_packages — each client's monthly package
--   5. content_item_comments — threaded comments pinned on an image
--      (x/y %) or at a video timestamp
--   6. clients.portal_show_ad_results — staff can hide Ad results
--   7. invoice_payments.stripe_session_id — Stripe part payments are
--      recorded once per checkout session (webhook idempotency)
--
-- Safe on live data:
--   • Idempotent — add-if-not-exists / drop-if-exists everywhere.
--   • Additive — no existing column changes meaning, nothing is deleted,
--     no existing rows are rewritten (no backfill UPDATEs).
--   • New tables have RLS on. Clients can only ever read comments on their
--     own company's client-facing content; packages are staff-only in the
--     database (clients get their tracker through the API, which strips
--     prices and internal notes). All writes go through the website API.
--
-- Apply AFTER the 20261205* migrations and BEFORE deploying the matching
-- website/app code.
-- ═══════════════════════════════════════════════════════════════════

-- ─── 1. deliverable_type (shared with the task-work branch) ─────────
-- Values: short_video, long_video, static_post, carousel, story,
-- photo_shoot, other. The tasks column is deliberately left without a
-- CHECK here (the task-work migration owns task validation; the API
-- validates too) so the two migrations can be applied in either order.
alter table public.tasks
  add column if not exists deliverable_type text;

alter table public.content_items
  add column if not exists deliverable_type text;

alter table public.content_items drop constraint if exists content_items_deliverable_type_check;
alter table public.content_items
  add constraint content_items_deliverable_type_check check (
    deliverable_type is null
    or deliverable_type in ('short_video','long_video','static_post','carousel','story','photo_shoot','other')
  );

create index if not exists tasks_client_deliverable_idx
  on public.tasks (client_id, deliverable_type)
  where deliverable_type is not null;

-- ─── 2. tasks.completed_at ──────────────────────────────────────────
-- Stamped when a task moves to 'done', cleared if it is reopened. Older
-- done tasks keep completed_at = null; the package tracker falls back to
-- updated_at for those, so nothing needs backfilling.
alter table public.tasks
  add column if not exists completed_at timestamptz;

create or replace function public.stamp_task_completed_at()
returns trigger
language plpgsql set search_path = public as $$
begin
  if new.status = 'done' then
    if tg_op = 'INSERT' or old.status is distinct from 'done' then
      new.completed_at := coalesce(new.completed_at, now());
    end if;
  else
    new.completed_at := null;
  end if;
  return new;
end;
$$;

-- NOTE the name: BEFORE triggers fire in alphabetical order, and this one
-- must run AFTER guard_task_direct_writes (20261205150000), which only lets
-- a member change a task's status. "tasks_stamp…" sorts after "guard_…".
drop trigger if exists tasks_stamp_completed_at on public.tasks;
create trigger tasks_stamp_completed_at
  before insert or update of status on public.tasks
  for each row execute function public.stamp_task_completed_at();

create index if not exists tasks_client_completed_idx
  on public.tasks (client_id, completed_at)
  where status = 'done';

-- ─── 3. Content calendar fields ─────────────────────────────────────
-- description stays the caption; file_url stays the main media.
alter table public.content_items
  add column if not exists scheduled_for timestamptz,
  add column if not exists platform text,
  add column if not exists media_type text,
  add column if not exists media_urls jsonb not null default '[]'::jsonb,
  add column if not exists thumbnail_url text,
  add column if not exists task_id uuid references public.tasks(id) on delete set null;

alter table public.content_items drop constraint if exists content_items_platform_check;
alter table public.content_items
  add constraint content_items_platform_check check (
    platform is null
    or platform in ('instagram','tiktok','facebook','linkedin','youtube','x','snapchat','pinterest','website','other')
  );

alter table public.content_items drop constraint if exists content_items_media_type_check;
alter table public.content_items
  add constraint content_items_media_type_check check (
    media_type is null or media_type in ('image','video','carousel','text')
  );

alter table public.content_items drop constraint if exists content_items_media_urls_array_check;
alter table public.content_items
  add constraint content_items_media_urls_array_check check (jsonb_typeof(media_urls) = 'array');

create index if not exists content_items_client_schedule_idx
  on public.content_items (client_id, scheduled_for);
create index if not exists content_items_task_idx
  on public.content_items (task_id) where task_id is not null;

-- ─── 4. client_packages ─────────────────────────────────────────────
-- One row per package period. items = [{ deliverable_type, quantity,
-- unit_price? }]. starts_month / ends_month are the 1st of a month
-- (ends_month inclusive, null = ongoing). For a given month the package
-- with the latest starts_month that covers it applies.
create table if not exists public.client_packages (
  id           uuid primary key default gen_random_uuid(),
  client_id    uuid not null references public.clients(id) on delete cascade,
  name         text not null default 'Monthly package',
  starts_month date not null,
  ends_month   date,
  monthly_fee  numeric(14,2),
  currency     text not null default 'AED',
  items        jsonb not null default '[]'::jsonb,
  notes        text, -- internal only, never shown to the client
  created_by   uuid references public.profiles(id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  constraint client_packages_starts_first_check check (extract(day from starts_month) = 1),
  constraint client_packages_ends_check check (
    ends_month is null or (extract(day from ends_month) = 1 and ends_month >= starts_month)
  ),
  constraint client_packages_items_array_check check (jsonb_typeof(items) = 'array'),
  constraint client_packages_fee_check check (monthly_fee is null or monthly_fee >= 0)
);

create index if not exists client_packages_client_idx
  on public.client_packages (client_id, starts_month desc);

drop trigger if exists client_packages_updated_at on public.client_packages;
create trigger client_packages_updated_at before update on public.client_packages
  for each row execute procedure update_updated_at();

alter table public.client_packages enable row level security;

-- Managers+ may read directly (prices are commercial). Members, viewers
-- and clients get the tracker through the API, never the raw row.
drop policy if exists "client packages managers read" on public.client_packages;
create policy "client packages managers read" on public.client_packages
  for select to authenticated
  using (coalesce(public.my_role() in ('owner','admin','manager'), false));

revoke all on public.client_packages from anon;
grant select on public.client_packages to authenticated;

-- ─── 5. content_item_comments ───────────────────────────────────────
-- A pin is (media_index, x_pct, y_pct) on an image / carousel slide, or
-- video_seconds on a video. Replies set parent_id. author_name is stored
-- so a client can see who answered without reading staff profiles.
create table if not exists public.content_item_comments (
  id              uuid primary key default gen_random_uuid(),
  content_item_id uuid not null references public.content_items(id) on delete cascade,
  parent_id       uuid references public.content_item_comments(id) on delete cascade,
  author_id       uuid references public.profiles(id) on delete set null,
  author_name     text not null,
  author_kind     text not null check (author_kind in ('client','staff')),
  body            text not null check (char_length(btrim(body)) between 1 and 4000),
  media_index     integer not null default 0 check (media_index >= 0 and media_index < 50),
  x_pct           numeric(6,3) check (x_pct >= 0 and x_pct <= 100),
  y_pct           numeric(6,3) check (y_pct >= 0 and y_pct <= 100),
  video_seconds   numeric(10,2) check (video_seconds >= 0),
  resolved_at     timestamptz,
  resolved_by     uuid references public.profiles(id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint content_item_comments_pin_pair_check check ((x_pct is null) = (y_pct is null))
);

create index if not exists content_item_comments_item_idx
  on public.content_item_comments (content_item_id, created_at);
create index if not exists content_item_comments_parent_idx
  on public.content_item_comments (parent_id) where parent_id is not null;

drop trigger if exists content_item_comments_updated_at on public.content_item_comments;
create trigger content_item_comments_updated_at before update on public.content_item_comments
  for each row execute procedure update_updated_at();

alter table public.content_item_comments enable row level security;

-- Read: staff who can see the content item (the content_items policies
-- apply inside the sub-select, so members stay limited to their assigned
-- clients), and a client only for their own company's items once they
-- have reached the client (never during internal review).
drop policy if exists "content comments read" on public.content_item_comments;
create policy "content comments read" on public.content_item_comments
  for select to authenticated
  using (
    exists (
      select 1 from public.content_items ci
      where ci.id = content_item_comments.content_item_id
        and (
          public.is_staff()
          or (
            ci.status in ('pending_client','client_approved','client_declined')
            and ci.client_id in (select public.my_client_ids())
          )
        )
    )
  );
-- No insert/update/delete policies: writes go through
-- /api/content-items/[id]/comments (ownership checked, team notified).

revoke all on public.content_item_comments from anon;
grant select on public.content_item_comments to authenticated;

-- Live updates for the calendar and comment threads (RLS still applies).
do $$ begin
  alter publication supabase_realtime add table public.content_item_comments;
exception when duplicate_object then null; when undefined_object then null; end $$;
do $$ begin
  alter publication supabase_realtime add table public.content_items;
exception when duplicate_object then null; when undefined_object then null; end $$;

-- ─── 6. Ad results in the client portal ─────────────────────────────
-- On by default (the portal already showed campaign totals); staff can
-- switch it off per client from the client page. The paused report
-- EMAIL flags in app/api/cron/* are unaffected.
alter table public.clients
  add column if not exists portal_show_ad_results boolean not null default true;

-- ─── 7. Stripe part payments ────────────────────────────────────────
alter table public.invoice_payments
  add column if not exists stripe_session_id text;

create unique index if not exists invoice_payments_stripe_session_uidx
  on public.invoice_payments (stripe_session_id)
  where stripe_session_id is not null;

select 'Client experience migration complete' as status;
