-- ═══════════════════════════════════════════════════════════════════
-- Owner cockpit (2026-12-06): morning briefing, profit per client,
-- goals (company / team / person), proactive alerts, weekly voice summary.
--
-- Safe on live data:
--   • Idempotent — create-if-not-exists / drop-if-exists everywhere.
--   • Additive — new tables and new nullable columns only. No existing row
--     is changed (no backfills: code falls back to updated_at where
--     tasks.completed_at is still empty).
--   • Every new table has RLS switched on. Writes go through the website's
--     API (service role, after a role check); the policies below are for
--     any direct read/write with a user session.
--
-- Apply AFTER the 20261205* migrations (needs tasks.visibility, tracker,
-- ads/fx tables).
-- ═══════════════════════════════════════════════════════════════════

-- ─── 1. Tasks: what was delivered, and when it was finished ─────────
-- deliverable_type is also added by the "deliverables" work — same column,
-- same allowed values, so either migration can run first.
alter table public.tasks
  add column if not exists deliverable_type text;

alter table public.tasks drop constraint if exists tasks_deliverable_type_check;
alter table public.tasks
  add constraint tasks_deliverable_type_check check (
    deliverable_type is null
    or deliverable_type in ('short_video', 'long_video', 'static_post', 'carousel', 'story', 'photo_shoot', 'other')
  );

-- When a task was marked done (goals count "done this month"). Set by the
-- trigger below from now on; older done tasks keep null and the code uses
-- updated_at for those.
alter table public.tasks
  add column if not exists completed_at timestamptz;

create or replace function public.set_task_completed_at()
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

-- Named so it fires AFTER guard_task_direct_writes (BEFORE triggers run in
-- name order): the guard only ever sees the caller's own change.
drop trigger if exists tasks_set_completed_at on public.tasks;
create trigger tasks_set_completed_at
  before insert or update of status on public.tasks
  for each row execute function public.set_task_completed_at();

create index if not exists tasks_completed_at_idx on public.tasks (completed_at) where completed_at is not null;
create index if not exists tasks_deliverable_type_idx on public.tasks (deliverable_type) where deliverable_type is not null;
create index if not exists time_entries_entry_date_idx on public.time_entries (entry_date);

-- ─── 2. Teams (simple: a name, a colour, and who's in it) ───────────
create table if not exists public.teams (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (char_length(btrim(name)) between 1 and 60),
  color       text not null default '#6E1318' check (color ~ '^#[0-9A-Fa-f]{6}$'),
  created_by  uuid references public.profiles on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create unique index if not exists teams_name_unique on public.teams (lower(btrim(name)));
alter table public.teams enable row level security;

drop policy if exists "teams read" on public.teams;
create policy "teams read" on public.teams
  for select to authenticated using (public.is_staff());

drop policy if exists "teams managers write" on public.teams;
create policy "teams managers write" on public.teams
  for all to authenticated
  using (coalesce(public.my_role() in ('owner', 'admin', 'manager'), false))
  with check (coalesce(public.my_role() in ('owner', 'admin', 'manager'), false));

-- One team per person keeps "my team" unambiguous.
create table if not exists public.team_members (
  team_id     uuid not null references public.teams on delete cascade,
  user_id     uuid not null references public.profiles on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (team_id, user_id)
);
create unique index if not exists team_members_one_team on public.team_members (user_id);
alter table public.team_members enable row level security;

drop policy if exists "team members read" on public.team_members;
create policy "team members read" on public.team_members
  for select to authenticated using (public.is_staff());

drop policy if exists "team members managers write" on public.team_members;
create policy "team members managers write" on public.team_members
  for all to authenticated
  using (coalesce(public.my_role() in ('owner', 'admin', 'manager'), false))
  with check (coalesce(public.my_role() in ('owner', 'admin', 'manager'), false));

-- ─── 3. Goals: monthly targets ──────────────────────────────────────
--   company → everyone on the team sees it (revenue: finance people only)
--   team    → everyone on the team sees it
--   person  → that person + owner/admin/manager
-- Managers+ set company/team goals; anyone sets their own personal goals.
create table if not exists public.goals (
  id          uuid primary key default gen_random_uuid(),
  scope       text not null check (scope in ('company', 'team', 'person')),
  team_id     uuid references public.teams on delete cascade,
  user_id     uuid references public.profiles on delete cascade,
  metric      text not null check (metric in ('revenue', 'leads', 'videos', 'tasks_done', 'hours')),
  month       date not null check (extract(day from month) = 1),
  target      numeric(14, 2) not null check (target > 0),
  note        text check (note is null or char_length(note) <= 200),
  created_by  uuid references public.profiles on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint goals_scope_owner check (
    (scope = 'company' and team_id is null and user_id is null)
    or (scope = 'team' and team_id is not null and user_id is null)
    or (scope = 'person' and user_id is not null and team_id is null)
  ),
  -- Revenue is company-wide money: no team/person revenue targets.
  constraint goals_revenue_company_only check (metric <> 'revenue' or scope = 'company')
);
create unique index if not exists goals_one_per_target on public.goals (
  scope,
  coalesce(team_id, '00000000-0000-0000-0000-000000000000'::uuid),
  coalesce(user_id, '00000000-0000-0000-0000-000000000000'::uuid),
  metric,
  month
);
create index if not exists goals_month_idx on public.goals (month);
alter table public.goals enable row level security;

drop policy if exists "goals read" on public.goals;
create policy "goals read" on public.goals
  for select to authenticated
  using (
    public.is_staff()
    and (metric <> 'revenue' or public.is_admin() or public.has_permission((select auth.uid()), 'finance.read'))
    and (
      scope in ('company', 'team')
      or user_id = (select auth.uid())
      or coalesce(public.my_role() in ('owner', 'admin', 'manager'), false)
    )
  );

drop policy if exists "goals write" on public.goals;
create policy "goals write" on public.goals
  for all to authenticated
  using (
    public.is_staff()
    and (
      coalesce(public.my_role() in ('owner', 'admin', 'manager'), false)
      or (scope = 'person' and user_id = (select auth.uid()))
    )
  )
  with check (
    public.is_staff()
    and (metric <> 'revenue' or public.is_admin() or public.has_permission((select auth.uid()), 'finance.read'))
    and (
      coalesce(public.my_role() in ('owner', 'admin', 'manager'), false)
      or (scope = 'person' and user_id = (select auth.uid()))
    )
  );

-- ─── 4. Proactive alerts (deduped: one row per thing noticed) ───────
create table if not exists public.owner_alerts (
  id               uuid primary key default gen_random_uuid(),
  alert_key        text not null unique,            -- e.g. 'invoice_overdue:<invoice id>'
  kind             text not null check (kind in ('content_waiting', 'overdue_tasks', 'invoice_overdue', 'lead_uncontacted', 'client_idle', 'goal_behind')),
  -- Who may see it: managers (owner/admin/manager), finance (finance.read),
  -- leads (managers with leads.read), admins (owner/admin).
  audience         text not null default 'managers' check (audience in ('managers', 'finance', 'leads', 'admins')),
  severity         text not null default 'normal' check (severity in ('normal', 'serious')),
  title            text not null,
  body             text,
  href             text,
  entity_type      text,
  entity_id        uuid,
  first_seen_at    timestamptz not null default now(),
  last_seen_at     timestamptz not null default now(),
  notified_at      timestamptz,                     -- individual push sent (serious ones)
  resolved_at      timestamptz                      -- no longer true
);
create index if not exists owner_alerts_open_idx on public.owner_alerts (kind) where resolved_at is null;
alter table public.owner_alerts enable row level security;

drop policy if exists "owner alerts read" on public.owner_alerts;
create policy "owner alerts read" on public.owner_alerts
  for select to authenticated
  using (
    (audience = 'managers' and coalesce(public.my_role() in ('owner', 'admin', 'manager'), false))
    or (audience = 'finance' and (public.is_admin() or public.has_permission((select auth.uid()), 'finance.read')))
    or (audience = 'leads' and coalesce(public.my_role() in ('owner', 'admin', 'manager'), false)
        and (public.is_admin() or public.has_permission((select auth.uid()), 'leads.read')))
    or (audience = 'admins' and public.is_admin())
  );
-- Written only by the daily job (service role).

-- ─── 5. Weekly voice summary ────────────────────────────────────────
create table if not exists public.weekly_summaries (
  id            uuid primary key default gen_random_uuid(),
  week_start    date not null unique,               -- first day covered (Dubai)
  week_end      date not null,                      -- last day covered
  script        text not null,                      -- what the phone / browser reads aloud
  facts         jsonb not null default '{}'::jsonb, -- the numbers it was written from
  model         text,                               -- 'gemini-2.5-flash' or 'template'
  generated_by  text not null default 'cron' check (generated_by in ('cron', 'manual')),
  created_by    uuid references public.profiles on delete set null,
  notified_at   timestamptz,
  created_at    timestamptz not null default now()
);
alter table public.weekly_summaries enable row level security;

-- Includes money, so owner/admin only.
drop policy if exists "weekly summaries admins read" on public.weekly_summaries;
create policy "weekly summaries admins read" on public.weekly_summaries
  for select to authenticated using (public.is_admin());

-- ─── 6. Job runs (so a retried cron never sends the same push twice) ─
create table if not exists public.cockpit_runs (
  job      text not null,
  run_key  text not null,
  ran_at   timestamptz not null default now(),
  result   jsonb,
  primary key (job, run_key)
);
-- Server-only: RLS on, no policies.
alter table public.cockpit_runs enable row level security;

select 'Owner cockpit migration complete' as status;
