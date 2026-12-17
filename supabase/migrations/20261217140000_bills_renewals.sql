-- Bills & renewals (lib/bills.ts, /api/bills, phone app /bills).
-- Tracks bills paid in instalments (office rent by cheque), subscriptions and
-- document renewals (trade licence, visas). Each bill has dated dues; a due
-- is paid by one or more payments, and every payment is (or links to) a
-- company expense. Reminders go to the owner before each due date.
--
-- Additive only: four new tables, nothing existing is changed. All four are
-- server-only (RLS on, no policies) — the API reads and writes them with the
-- service role after the same finance.read / finance.write checks as
-- /api/expenses.

create table if not exists public.bills (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) > 0),
  kind text not null default 'instalments' check (kind in ('instalments', 'subscription', 'document')),
  vendor text,                       -- landlord / provider / issuing authority
  category text not null default 'other',  -- expense category used for its payments
  reference text,                    -- contract, licence, visa or account number
  frequency text check (frequency in ('monthly', 'quarterly', 'half_yearly', 'yearly', 'two_yearly', 'three_yearly')),
  amount numeric(12,2) check (amount is null or amount >= 0),  -- usual fee per renewal
  remind_days int[] not null default '{14,7,3,1,0}',
  status text not null default 'active' check (status in ('active', 'ended')),
  notes text,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.bills enable row level security;

create table if not exists public.bill_dues (
  id uuid primary key default gen_random_uuid(),
  bill_id uuid not null references public.bills(id) on delete cascade,
  due_date date not null,
  amount numeric(12,2) not null check (amount >= 0),
  label text,                        -- "Cheque 2 of 4", "2027 renewal"
  cheque_number text,
  cheque_date date,
  cheque_bank text,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.bill_dues enable row level security;
create index if not exists bill_dues_bill_date on public.bill_dues (bill_id, due_date);
create index if not exists bill_dues_due_date on public.bill_dues (due_date);

create table if not exists public.bill_payments (
  id uuid primary key default gen_random_uuid(),
  due_id uuid not null references public.bill_dues(id) on delete cascade,
  amount numeric(12,2) not null check (amount > 0),
  paid_on date not null default current_date,
  method text not null default 'cash' check (method in ('cash', 'cheque', 'bank_transfer', 'card', 'other')),
  reference text,
  -- The company expense for this payment (created with it, or an existing
  -- one linked to it). One expense can only ever pay one due.
  expense_id uuid unique references public.expenses(id) on delete set null,
  notes text,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
alter table public.bill_payments enable row level security;
create index if not exists bill_payments_due on public.bill_payments (due_id);

-- One reminder per due per step (14 / 7 / 3 / 1 / 0 days before, then
-- overdue steps as negative numbers), so the daily job never repeats itself.
create table if not exists public.bill_reminders_sent (
  due_id uuid not null references public.bill_dues(id) on delete cascade,
  step int not null,
  sent_at timestamptz not null default now(),
  primary key (due_id, step)
);
alter table public.bill_reminders_sent enable row level security;
