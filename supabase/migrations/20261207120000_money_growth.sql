-- ═══════════════════════════════════════════════════════════════════
-- Money & growth (2026-12-07)
--   1. growth_settings          one row: target margin, referral reward,
--                               health alert threshold, auto-onboarding
--   2. clients.account_manager_id  who looks after the account
--   3. quote_onboardings        automatic onboarding when a quote is
--                               accepted (one row per quotation = never twice)
--   4. referral_codes / referrals / referral_credit_applications
--                               client referral links + credits
--      leads.referred_by_client_id  which client referred a lead
--   5. cash_snapshots           "money in the bank today" for runway
--   6. hire_scenarios           saved "Can I afford a hire?" scenarios
--   7. client_health_scores     daily 0–100 health score per client
--
-- Safe on live data:
--   • Idempotent — create/add if not exists, drop-if-exists for policies.
--   • Additive — no existing column changes meaning, nothing is deleted,
--     no existing rows are rewritten.
--   • Every new table has RLS on. Clients can only ever read their OWN
--     referral code, referrals and credits (never another company's, and
--     never the referred person's contact details — those live on the lead,
--     which is staff-only). Everything else is staff-only, gated by the
--     same permissions as the matching screens. All writes go through the
--     website API (service role after a permission check).
--
-- Apply AFTER the 20261205* / 20261206* migrations and BEFORE deploying
-- the matching website/app code.
-- ═══════════════════════════════════════════════════════════════════

-- ─── 1. growth_settings ─────────────────────────────────────────────
create table if not exists public.growth_settings (
  id                      integer primary key default 1,
  target_margin           numeric(5,2) not null default 40,
  referral_reward_type    text not null default 'flat',
  referral_reward_value   numeric(12,2) not null default 500,
  referral_reward_cap     numeric(12,2),
  health_alert_threshold  integer not null default 50,
  onboarding_auto         boolean not null default true,
  -- Only quotes accepted after this moment are onboarded automatically by
  -- the daily safety net (so turning the feature on never onboards old quotes).
  onboarding_auto_since   timestamptz not null default now(),
  kickoff_minutes         integer not null default 45,
  updated_by              uuid references public.profiles(id) on delete set null,
  updated_at              timestamptz not null default now(),
  constraint growth_settings_singleton check (id = 1),
  constraint growth_settings_margin_check check (target_margin >= 0 and target_margin <= 90),
  constraint growth_settings_reward_type_check check (referral_reward_type in ('flat','percent')),
  constraint growth_settings_reward_value_check check (referral_reward_value >= 0 and referral_reward_value <= 1000000),
  constraint growth_settings_reward_cap_check check (referral_reward_cap is null or referral_reward_cap >= 0),
  constraint growth_settings_threshold_check check (health_alert_threshold between 0 and 100),
  constraint growth_settings_kickoff_check check (kickoff_minutes between 15 and 180)
);

insert into public.growth_settings (id) values (1) on conflict (id) do nothing;

alter table public.growth_settings enable row level security;
drop policy if exists "growth settings staff read" on public.growth_settings;
create policy "growth settings staff read" on public.growth_settings
  for select to authenticated using (coalesce(public.is_staff(), false));
revoke all on public.growth_settings from anon;
grant select on public.growth_settings to authenticated;

-- ─── 2. Account manager on a client ─────────────────────────────────
alter table public.clients
  add column if not exists account_manager_id uuid references public.profiles(id) on delete set null;

-- ─── 3. quote_onboardings ───────────────────────────────────────────
-- steps = { client|package|tasks|invite|kickoff|notify:
--           { status: pending|done|skipped|needs_review|failed, detail, at } }
create table if not exists public.quote_onboardings (
  id                  uuid primary key default gen_random_uuid(),
  quotation_id        uuid not null references public.quotations(id) on delete cascade,
  client_id           uuid not null references public.clients(id) on delete cascade,
  lead_id             uuid references public.leads(id) on delete set null,
  status              text not null default 'running',
  trigger             text not null default 'staff',
  steps               jsonb not null default '{}'::jsonb,
  package_plan        jsonb not null default '[]'::jsonb,
  package_id          uuid references public.client_packages(id) on delete set null,
  task_month          text,
  task_count          integer not null default 0,
  kickoff_slots       jsonb not null default '[]'::jsonb,
  kickoff_meeting_id  uuid references public.meetings(id) on delete set null,
  account_manager_id  uuid references public.profiles(id) on delete set null,
  last_error          text,
  started_by          uuid references public.profiles(id) on delete set null,
  locked_until        timestamptz,
  completed_at        timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  constraint quote_onboardings_status_check check (status in ('running','needs_review','done','failed')),
  constraint quote_onboardings_trigger_check check (trigger in ('staff','client','retry','cron')),
  constraint quote_onboardings_steps_object_check check (jsonb_typeof(steps) = 'object'),
  constraint quote_onboardings_plan_array_check check (jsonb_typeof(package_plan) = 'array'),
  constraint quote_onboardings_slots_array_check check (jsonb_typeof(kickoff_slots) = 'array')
);

-- One onboarding per quotation, ever — the idempotency guarantee.
create unique index if not exists quote_onboardings_quotation_uidx on public.quote_onboardings (quotation_id);
create index if not exists quote_onboardings_client_idx on public.quote_onboardings (client_id, created_at desc);

drop trigger if exists quote_onboardings_updated_at on public.quote_onboardings;
create trigger quote_onboardings_updated_at before update on public.quote_onboardings
  for each row execute procedure update_updated_at();

alter table public.quote_onboardings enable row level security;
drop policy if exists "quote onboardings managers read" on public.quote_onboardings;
create policy "quote onboardings managers read" on public.quote_onboardings
  for select to authenticated
  using (coalesce(public.my_role() in ('owner','admin','manager'), false));
revoke all on public.quote_onboardings from anon;
grant select on public.quote_onboardings to authenticated;

-- ─── 4. Referrals ───────────────────────────────────────────────────
alter table public.leads
  add column if not exists referred_by_client_id uuid references public.clients(id) on delete set null;
create index if not exists leads_referred_by_idx on public.leads (referred_by_client_id) where referred_by_client_id is not null;

create table if not exists public.referral_codes (
  client_id   uuid primary key references public.clients(id) on delete cascade,
  code        text not null,
  active      boolean not null default true,
  created_at  timestamptz not null default now(),
  constraint referral_codes_code_check check (code ~ '^[A-Z0-9]{6,12}$')
);
create unique index if not exists referral_codes_code_uidx on public.referral_codes (code);

alter table public.referral_codes enable row level security;
drop policy if exists "referral codes read" on public.referral_codes;
create policy "referral codes read" on public.referral_codes
  for select to authenticated
  using (
    coalesce(public.is_staff(), false)
    or client_id in (select public.my_client_ids())
  );
revoke all on public.referral_codes from anon;
grant select on public.referral_codes to authenticated;

-- referred_name / referred_company only — the referred person's email and
-- phone are stored on the CRM lead (staff-only), never here.
create table if not exists public.referrals (
  id                     uuid primary key default gen_random_uuid(),
  referrer_client_id     uuid not null references public.clients(id) on delete cascade,
  code                   text not null,
  lead_id                uuid references public.leads(id) on delete set null,
  referred_name          text not null,
  referred_company       text,
  status                 text not null default 'new',
  converted_client_id    uuid references public.clients(id) on delete set null,
  first_paid_invoice_id  uuid references public.invoices(id) on delete set null,
  credit_amount          numeric(12,2),
  credit_used            numeric(12,2) not null default 0,
  credit_status          text not null default 'pending',
  earned_at              timestamptz,
  settled_at             timestamptz,
  settled_note           text,
  ip_hash                text,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  constraint referrals_status_check check (status in ('new','won','lost','void')),
  constraint referrals_credit_status_check check (credit_status in ('pending','earned','applied','credit_note','void')),
  constraint referrals_credit_check check (credit_amount is null or credit_amount >= 0),
  constraint referrals_used_check check (credit_used >= 0 and (credit_amount is null or credit_used <= credit_amount + 0.01))
);
create unique index if not exists referrals_lead_uidx on public.referrals (lead_id) where lead_id is not null;
create index if not exists referrals_referrer_idx on public.referrals (referrer_client_id, created_at desc);
create index if not exists referrals_open_credit_idx on public.referrals (referrer_client_id) where credit_status = 'earned';
create index if not exists referrals_code_recent_idx on public.referrals (code, created_at desc);

drop trigger if exists referrals_updated_at on public.referrals;
create trigger referrals_updated_at before update on public.referrals
  for each row execute procedure update_updated_at();

alter table public.referrals enable row level security;
drop policy if exists "referrals read" on public.referrals;
create policy "referrals read" on public.referrals
  for select to authenticated
  using (
    coalesce(public.is_admin(), false)
    or public.has_permission(auth.uid(), 'leads.read')
    or public.has_permission(auth.uid(), 'finance.read')
    or referrer_client_id in (select public.my_client_ids())
  );
revoke all on public.referrals from anon;
grant select on public.referrals to authenticated;

-- One row per (referral, invoice) — a credit can never be applied twice to
-- the same invoice, even if two jobs race.
create table if not exists public.referral_credit_applications (
  id               uuid primary key default gen_random_uuid(),
  referral_id      uuid not null references public.referrals(id) on delete cascade,
  invoice_id       uuid not null references public.invoices(id) on delete cascade,
  invoice_item_id  uuid references public.invoice_items(id) on delete set null,
  amount           numeric(12,2) not null,
  created_at       timestamptz not null default now(),
  constraint referral_credit_applications_amount_check check (amount > 0)
);
create unique index if not exists referral_credit_applications_uidx
  on public.referral_credit_applications (referral_id, invoice_id);
create index if not exists referral_credit_applications_invoice_idx
  on public.referral_credit_applications (invoice_id);

alter table public.referral_credit_applications enable row level security;
drop policy if exists "referral credit applications read" on public.referral_credit_applications;
create policy "referral credit applications read" on public.referral_credit_applications
  for select to authenticated
  using (
    coalesce(public.is_admin(), false)
    or public.has_permission(auth.uid(), 'finance.read')
    or referral_id in (
      select r.id from public.referrals r
      where r.referrer_client_id in (select public.my_client_ids())
    )
  );
revoke all on public.referral_credit_applications from anon;
grant select on public.referral_credit_applications to authenticated;

-- ─── 5. cash_snapshots ──────────────────────────────────────────────
create table if not exists public.cash_snapshots (
  id          uuid primary key default gen_random_uuid(),
  as_of       date not null,
  amount      numeric(14,2) not null,
  currency    text not null default 'AED',
  note        text,
  created_by  uuid references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now()
);
create index if not exists cash_snapshots_as_of_idx on public.cash_snapshots (as_of desc, created_at desc);

alter table public.cash_snapshots enable row level security;
drop policy if exists "cash snapshots finance read" on public.cash_snapshots;
create policy "cash snapshots finance read" on public.cash_snapshots
  for select to authenticated
  using (
    coalesce(public.is_admin(), false)
    or public.has_permission(auth.uid(), 'finance.read')
    or public.has_permission(auth.uid(), 'payroll.read')
  );
revoke all on public.cash_snapshots from anon;
grant select on public.cash_snapshots to authenticated;

-- ─── 6. hire_scenarios ──────────────────────────────────────────────
create table if not exists public.hire_scenarios (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  inputs      jsonb not null default '{}'::jsonb,
  summary     jsonb not null default '{}'::jsonb,
  created_by  uuid references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint hire_scenarios_name_check check (char_length(btrim(name)) between 1 and 120),
  constraint hire_scenarios_inputs_object_check check (jsonb_typeof(inputs) = 'object')
);
create index if not exists hire_scenarios_created_idx on public.hire_scenarios (created_at desc);

drop trigger if exists hire_scenarios_updated_at on public.hire_scenarios;
create trigger hire_scenarios_updated_at before update on public.hire_scenarios
  for each row execute procedure update_updated_at();

alter table public.hire_scenarios enable row level security;
drop policy if exists "hire scenarios payroll read" on public.hire_scenarios;
create policy "hire scenarios payroll read" on public.hire_scenarios
  for select to authenticated
  using (coalesce(public.is_admin(), false) or public.has_permission(auth.uid(), 'payroll.read'));
revoke all on public.hire_scenarios from anon;
grant select on public.hire_scenarios to authenticated;

-- ─── 7. client_health_scores ────────────────────────────────────────
create table if not exists public.client_health_scores (
  id              uuid primary key default gen_random_uuid(),
  client_id       uuid not null references public.clients(id) on delete cascade,
  score_date      date not null,
  score           integer not null,
  level           text not null,
  reasons         jsonb not null default '[]'::jsonb,
  components      jsonb not null default '{}'::jsonb,
  sentiment       numeric(4,3),
  sentiment_note  text,
  sentiment_hash  text,
  alerted_at      timestamptz,
  created_at      timestamptz not null default now(),
  constraint client_health_scores_score_check check (score between 0 and 100),
  constraint client_health_scores_level_check check (level in ('healthy','watch','at_risk','critical')),
  constraint client_health_scores_sentiment_check check (sentiment is null or (sentiment >= -1 and sentiment <= 1))
);
create unique index if not exists client_health_scores_day_uidx on public.client_health_scores (client_id, score_date);
create index if not exists client_health_scores_date_idx on public.client_health_scores (score_date desc);

alter table public.client_health_scores enable row level security;
drop policy if exists "client health managers finance read" on public.client_health_scores;
create policy "client health managers finance read" on public.client_health_scores
  for select to authenticated
  using (
    coalesce(public.my_role() in ('owner','admin','manager'), false)
    or public.has_permission(auth.uid(), 'finance.read')
  );
revoke all on public.client_health_scores from anon;
grant select on public.client_health_scores to authenticated;

select 'Money & growth migration complete' as status;
