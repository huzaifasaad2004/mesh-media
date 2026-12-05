-- ═══════════════════════════════════════════════════════════════════
-- Team work (2026-12-06): My Day, task templates, recurring tasks,
-- comment threads + @mentions, and safe offline replay for the phone app.
--
-- Safe on live data:
--   • Idempotent — every object is created-if-not-exists / replaced, every
--     policy and trigger is dropped-if-exists first. Run it twice: no harm.
--   • Additive — new nullable columns and new tables only. No existing row
--     changes meaning; nothing is deleted.
--   • Every new table has row-level security switched on. Writes go
--     through the website's API (role-gated, service role after the gate);
--     the policies below only cover what a signed-in session may read/write
--     directly.
--
-- Apply AFTER 20261205150000_task_privacy_security.sql (this file uses its
-- can_see_task() helper) and BEFORE deploying the matching website code.
-- ═══════════════════════════════════════════════════════════════════

-- ─── 1. tasks.deliverable_type (shared with the client package tracker) ──
alter table public.tasks
  add column if not exists deliverable_type text;

-- Added only if no other migration created it already (the package-tracker
-- migration adds the same column + rule).
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'tasks_deliverable_type_check' and conrelid = 'public.tasks'::regclass
  ) then
    alter table public.tasks
      add constraint tasks_deliverable_type_check check (
        deliverable_type is null
        or deliverable_type in ('short_video', 'long_video', 'static_post', 'carousel', 'story', 'photo_shoot', 'other')
      );
  end if;
end $$;

create index if not exists tasks_deliverable_type_idx on public.tasks (client_id, deliverable_type)
  where deliverable_type is not null;

-- ─── 2. Task templates ──────────────────────────────────────────────
-- A template is a named list of task lines:
--   { title, description?, deliverable_type?, quantity, priority,
--     assignee_id?, role?, due_offset? (days from start; null = spread
--     evenly over the working days of the period) }
-- The built-in "Monthly content package" lives in code (lib/taskTemplates.ts).
create table if not exists public.task_templates (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (char_length(name) between 1 and 120),
  description text,
  period      text not null default 'none' check (period in ('none', 'month')),
  lines       jsonb not null default '[]'::jsonb check (jsonb_typeof(lines) = 'array'),
  created_by  uuid references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  archived_at timestamptz
);
alter table public.task_templates enable row level security;

drop trigger if exists task_templates_updated_at on public.task_templates;
create trigger task_templates_updated_at before update on public.task_templates
  for each row execute procedure public.update_updated_at();

-- Only people who can create & assign tasks use templates.
drop policy if exists "task templates managers" on public.task_templates;
create policy "task templates managers" on public.task_templates
  for all to authenticated
  using (public.can_manage_tasks() or public.has_permission((select auth.uid()), 'tasks.manage'))
  with check (public.can_manage_tasks() or public.has_permission((select auth.uid()), 'tasks.manage'));

-- ─── 3. Recurring tasks ─────────────────────────────────────────────
-- One row per repeating task (or repeating template). The daily cron
-- (/api/cron/recurring-tasks) creates each occurrence ahead of time; the
-- unique tasks.recurrence_key makes that idempotent (re-runs, overlaps).
create table if not exists public.task_series (
  id               uuid primary key default gen_random_uuid(),
  created_by       uuid references public.profiles(id) on delete set null,
  -- What each occurrence looks like (single task)…
  title            text,
  description      text,
  client_id        uuid references public.clients(id) on delete set null,
  project_id       uuid references public.projects(id) on delete set null,
  assigned_to      uuid references public.profiles(id) on delete set null,
  priority         text not null default 'medium' check (priority in ('low', 'medium', 'high', 'urgent')),
  visibility       text not null default 'team' check (visibility in ('private', 'managers', 'team')),
  deliverable_type text,
  reference_url    text,
  -- …or a whole template (a snapshot of its lines + the chosen client/people).
  template_id      uuid references public.task_templates(id) on delete set null,
  template_input   jsonb,
  -- The rule.
  freq             text not null check (freq in ('daily', 'weekly', 'monthly')),
  interval_n       smallint not null default 1 check (interval_n between 1 and 52),
  weekdays         smallint[] not null default '{}',  -- ISO: 1 = Mon … 7 = Sun
  month_day        smallint check (month_day is null or (month_day between -1 and 31 and month_day <> 0)), -- -1 = last day
  starts_on        date not null,
  ends_on          date,
  lead_days        smallint not null default 7 check (lead_days between 0 and 60),
  active           boolean not null default true,
  generated_through date,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
alter table public.task_series enable row level security;

drop trigger if exists task_series_updated_at on public.task_series;
create trigger task_series_updated_at before update on public.task_series
  for each row execute procedure public.update_updated_at();

create index if not exists task_series_active_idx on public.task_series (active) where active;

-- Read: the person who set it up; for non-private series also task
-- managers and the person the occurrences go to. Writes: API only.
drop policy if exists "task series read" on public.task_series;
create policy "task series read" on public.task_series
  for select to authenticated
  using (
    created_by = (select auth.uid())
    or (
      visibility <> 'private'
      and (
        assigned_to = (select auth.uid())
        or (visibility = 'team' and public.can_manage_tasks())
        or (visibility = 'managers' and coalesce(public.my_role() in ('owner', 'admin', 'manager'), false))
      )
    )
  );

alter table public.tasks
  add column if not exists series_id uuid references public.task_series(id) on delete set null;
alter table public.tasks
  add column if not exists recurrence_key text;

-- Plain (non-partial) unique index so `insert … on conflict (recurrence_key)
-- do nothing` works; many NULLs are allowed.
create unique index if not exists tasks_recurrence_key_key on public.tasks (recurrence_key);
create index if not exists tasks_series_idx on public.tasks (series_id) where series_id is not null;

-- ─── 4. Comment threads + @mentions ─────────────────────────────────
alter table public.task_comments
  add column if not exists parent_id uuid references public.task_comments(id) on delete cascade;
alter table public.task_comments
  add column if not exists mentions uuid[] not null default '{}';

create index if not exists task_comments_parent_idx on public.task_comments (parent_id) where parent_id is not null;

-- When each person last read a task's comments (for unread badges).
create table if not exists public.task_comment_reads (
  user_id      uuid not null references public.profiles(id) on delete cascade,
  task_id      uuid not null references public.tasks(id) on delete cascade,
  last_read_at timestamptz not null default now(),
  primary key (user_id, task_id)
);
alter table public.task_comment_reads enable row level security;

drop policy if exists "task comment reads own" on public.task_comment_reads;
create policy "task comment reads own" on public.task_comment_reads
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()) and public.can_see_task(task_id));

-- Comment count + unread count per task, for the caller. SECURITY INVOKER:
-- it only counts comments the caller's own row-level security lets them
-- read (so a private task's comments never count for anyone else).
-- With no read marker yet, only the last 7 days count as unread — so the
-- first day after release isn't a wall of old "unread" badges.
create or replace function public.task_comment_counts()
returns table (task_id uuid, total integer, unread integer)
language sql stable security invoker set search_path = public as $$
  select
    c.task_id,
    count(*)::integer as total,
    (count(*) filter (
      where c.author_id is distinct from auth.uid()
        and c.created_at > coalesce(r.last_read_at, now() - interval '7 days')
    ))::integer as unread
  from public.task_comments c
  left join public.task_comment_reads r
    on r.task_id = c.task_id and r.user_id = auth.uid()
  group by c.task_id
$$;

revoke all on function public.task_comment_counts() from public, anon;
grant execute on function public.task_comment_counts() to authenticated;

-- ─── 5. My Day: personal snooze ("not today") ───────────────────────
-- Snoozing a task someone gave you hides it from your My Day until the
-- date — it never moves the real deadline. (Your own to-dos also get
-- their due date moved, through the API.)
create table if not exists public.task_snoozes (
  user_id    uuid not null references public.profiles(id) on delete cascade,
  task_id    uuid not null references public.tasks(id) on delete cascade,
  until      date not null,
  created_at timestamptz not null default now(),
  primary key (user_id, task_id)
);
alter table public.task_snoozes enable row level security;

drop policy if exists "task snoozes own" on public.task_snoozes;
create policy "task snoozes own" on public.task_snoozes
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()) and public.can_see_task(task_id));

-- ─── 6. Idempotent replay of phone actions made offline ─────────────
-- The phone queues "mark done", comments, timer start/stop while offline
-- and replays them with an Idempotency-Key header; the first response is
-- stored here so a replay (flaky signal, app killed mid-sync) returns the
-- same answer instead of acting twice. Server-only: RLS on, no policies.
-- Rows older than 30 days are cleared by the daily recurring-tasks cron.
create table if not exists public.request_idempotency (
  user_id     uuid not null references auth.users(id) on delete cascade,
  key         text not null check (char_length(key) between 8 and 100),
  route       text not null,
  status_code integer,
  response    jsonb,
  created_at  timestamptz not null default now(),
  primary key (user_id, key)
);
alter table public.request_idempotency enable row level security;
create index if not exists request_idempotency_created_idx on public.request_idempotency (created_at);

select 'Team work migration (My Day, templates, recurring tasks, mentions, offline sync) complete' as status;
