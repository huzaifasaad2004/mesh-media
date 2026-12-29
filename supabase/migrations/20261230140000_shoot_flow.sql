-- Shoot flow: plan → approve → shoot day. Additive only.
-- Optional personal call time per crew member (null = the shoot's call time).
alter table public.shoot_crew add column if not exists call_at timestamptz;
-- Approval of the brief. null = no approval step (older shoots).
alter table public.shoots add column if not exists approval text check (approval in ('planning', 'pending', 'approved', 'changes'));
alter table public.shoots add column if not exists approval_note text;
alter table public.shoots add column if not exists approved_by uuid references public.profiles(id) on delete set null;
alter table public.shoots add column if not exists approved_at timestamptz;
-- Shot list rows can be a shot or a to-do on the day ("set up lights", "brief talent").
alter table public.shoot_shots add column if not exists kind text not null default 'shot' check (kind in ('shot', 'task'));
alter table public.shoot_shots add column if not exists ref_url text;
select 'shoot flow ready' as ok;
