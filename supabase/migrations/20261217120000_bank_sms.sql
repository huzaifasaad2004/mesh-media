-- Bank texts → company expenses (lib/bankSms.ts).
-- Additive only. Both tables are server-only: RLS on with no policies, so
-- only the API (service role, always filtered to the signed-in person) reads
-- or writes them.

create table if not exists public.bank_sms_keys (
  user_id uuid primary key references auth.users(id) on delete cascade,
  key_hash text not null unique,
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);
alter table public.bank_sms_keys enable row level security;

create table if not exists public.bank_sms_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  raw_text text not null,
  text_hash text not null,
  amount numeric(12,2) not null check (amount > 0),
  currency text not null default 'AED',
  merchant text,
  card_last4 text,
  occurred_on date not null default current_date,
  description text,
  category text,
  status text not null default 'pending' check (status in ('pending', 'added', 'dismissed')),
  expense_id uuid references public.expenses(id) on delete set null,
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  unique (user_id, text_hash)
);
alter table public.bank_sms_items enable row level security;
create index if not exists bank_sms_items_user_status on public.bank_sms_items (user_id, status, created_at desc);
