-- Per-shoot / per-project pay for contractors (e.g. Adil): a default fee per
-- shoot, and each payment can point at the shoot it was for. Additive only.
alter table public.contractors add column if not exists shoot_rate numeric(12,2);
alter table public.contractor_payments add column if not exists shoot_id uuid references public.shoots(id) on delete set null;
create index if not exists contractor_payments_shoot_idx on public.contractor_payments(shoot_id);
select 'contractor shoot pay ready' as ok;
