-- One row per reminder already sent (payday, repeat card charges), so the
-- daily run never repeats itself. Additive only.
create table if not exists public.smart_reminders_sent (
  key text primary key,
  sent_at timestamptz not null default now()
);
alter table public.smart_reminders_sent enable row level security;
revoke all on public.smart_reminders_sent from anon, authenticated;
select 'smart reminders ready' as ok;
