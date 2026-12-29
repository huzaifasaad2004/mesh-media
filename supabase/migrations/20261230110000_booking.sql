-- Booking & shared availability (replaces Calendly).
-- Additive only. Bookings become normal meetings / shoots; availability is
-- worked out on the server from Google free/busy + meetings + shoots + leave.

-- 1. Working hours (one row). Times are Asia/Dubai.
create table if not exists public.booking_settings (
  id              smallint primary key default 1 check (id = 1),
  work_days       smallint[] not null default '{1,2,3,4,5,6}', -- 0=Sun … 6=Sat
  day_start       time not null default '10:00',
  day_end         time not null default '18:00',
  friday_break_start time default '12:00',                   -- Jumu'ah
  friday_break_end   time default '14:30',
  min_notice_hours int not null default 24 check (min_notice_hours between 0 and 336),
  horizon_days    int not null default 30 check (horizon_days between 1 and 120),
  buffer_minutes  int not null default 15 check (buffer_minutes between 0 and 120),
  updated_by      uuid references public.profiles(id) on delete set null,
  updated_at      timestamptz not null default now()
);
insert into public.booking_settings (id) values (1) on conflict (id) do nothing;

-- 2. What can be booked, and whose diaries it needs.
create table if not exists public.booking_types (
  id               uuid primary key default gen_random_uuid(),
  name             text not null check (char_length(name) between 1 and 80),
  description      text check (description is null or char_length(description) <= 300),
  kind             text not null default 'meeting' check (kind in ('meeting','shoot')),
  duration_minutes int not null check (duration_minutes between 15 and 720),
  people           uuid[] not null default '{}',   -- everyone must be free
  client_bookable  boolean not null default true,  -- clients see it in the app / portal
  public_bookable  boolean not null default false, -- anyone on the website /book page
  active           boolean not null default true,
  position         int not null default 0,
  created_at       timestamptz not null default now()
);

-- Starter types: the owner is in every one; add Adil / production in the app.
insert into public.booking_types (name, description, kind, duration_minutes, people, client_bookable, public_bookable, position)
select v.name, v.description, v.kind, v.mins, coalesce((select array_agg(id) from public.profiles where role = 'owner'), '{}'), v.client, v.public, v.pos
  from (values
    ('Intro call', 'A quick 30-minute video call to get to know you.', 'meeting', 30, false, true, 0),
    ('Strategy meeting', 'One hour to plan campaigns, content or results.', 'meeting', 60, true, false, 1),
    ('Shoot · half day', 'Four hours with our production crew.', 'shoot', 240, true, false, 2),
    ('Shoot · full day', 'Eight hours with our production crew.', 'shoot', 480, true, false, 3)
  ) as v(name, description, kind, mins, client, public, pos)
 where not exists (select 1 from public.booking_types);

-- 3. Where a meeting / shoot came from.
alter table public.meetings add column if not exists booking_type_id uuid references public.booking_types(id) on delete set null;
alter table public.meetings add column if not exists booked_via text check (booked_via is null or booked_via in ('app','portal','website'));
alter table public.shoots add column if not exists booking_type_id uuid references public.booking_types(id) on delete set null;
alter table public.shoots add column if not exists booked_via text check (booked_via is null or booked_via in ('app','portal','website'));

-- 4. Access: staff read; owner/admin/manager edit. Clients go through the API.
alter table public.booking_settings enable row level security;
alter table public.booking_types enable row level security;
drop policy if exists "staff read booking settings" on public.booking_settings;
create policy "staff read booking settings" on public.booking_settings for select using (public.is_staff());
drop policy if exists "managers edit booking settings" on public.booking_settings;
create policy "managers edit booking settings" on public.booking_settings for update using (public.my_role() in ('owner','admin','manager'));
drop policy if exists "staff read booking types" on public.booking_types;
create policy "staff read booking types" on public.booking_types for select using (public.is_staff());
drop policy if exists "managers edit booking types" on public.booking_types;
create policy "managers edit booking types" on public.booking_types for all
  using (public.my_role() in ('owner','admin','manager')) with check (public.my_role() in ('owner','admin','manager'));

notify pgrst, 'reload schema';
select 'booking ready' as status;
