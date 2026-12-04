-- Ads hub + automatic expenses (ad spend, salaries).
--
--  1. ad_accounts           Mesh Media's OWN Meta ad accounts (not client accounts —
--                           those live in campaign_connections). Encrypted token.
--  2. ad_insights_daily     Cached daily ad-level numbers so /ads loads instantly.
--  3. ad_creatives          The ads themselves: image / video / headline / text.
--  4. fx_rates              Daily exchange rates (free open.er-api.com), cached.
--  5. expenses              New columns so ad spend and salaries are recorded as
--                           expenses automatically, once each (source_key), with
--                           the original currency, amount and rate kept.
--  6. RLS                   Salary expenses are visible only to owner/admin and
--                           people with payroll access.
--
-- Safe to run more than once. Additive only: no existing rows are changed.

-- 1. Mesh's own ad accounts ---------------------------------------------------
CREATE TABLE IF NOT EXISTS public.ad_accounts (
  id                     uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  provider               text NOT NULL DEFAULT 'meta' CHECK (provider IN ('meta')),
  external_id            text NOT NULL,           -- 'act_123…'
  name                   text NOT NULL,
  currency               text NOT NULL DEFAULT 'AED',
  timezone_name          text,
  business_name          text,
  access_token_encrypted text,                    -- long-lived user token (AES-GCM via lib/crypto)
  token_expires_at       timestamptz,             -- null = no expiry reported
  status                 text NOT NULL DEFAULT 'active' CHECK (status IN ('active','error','paused')),
  auto_expense           boolean NOT NULL DEFAULT true,
  expense_from           date NOT NULL DEFAULT date_trunc('month', now())::date, -- months before this are never auto-recorded
  last_synced_at         timestamptz,
  last_error             text,
  created_by             uuid REFERENCES public.profiles ON DELETE SET NULL,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS ad_accounts_provider_external ON public.ad_accounts (provider, external_id);
-- Server-only (service role behind a role check). RLS on, no policies = no browser access.
ALTER TABLE public.ad_accounts ENABLE ROW LEVEL SECURITY;

-- 2. Daily numbers per ad (account / campaign totals are sums of these) ---------
CREATE TABLE IF NOT EXISTS public.ad_insights_daily (
  id             uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  ad_account_id  uuid NOT NULL REFERENCES public.ad_accounts ON DELETE CASCADE,
  date           date NOT NULL,
  campaign_id    text,
  campaign_name  text,
  adset_id       text,
  adset_name     text,
  ad_id          text NOT NULL,
  ad_name        text,
  currency       text NOT NULL DEFAULT 'AED',     -- the ad account's currency
  spend          numeric(14,2) NOT NULL DEFAULT 0,
  impressions    bigint NOT NULL DEFAULT 0,
  reach          bigint NOT NULL DEFAULT 0,
  clicks         bigint NOT NULL DEFAULT 0,
  link_clicks    bigint NOT NULL DEFAULT 0,
  leads          integer NOT NULL DEFAULT 0,
  synced_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS ad_insights_daily_unique ON public.ad_insights_daily (ad_account_id, ad_id, date);
CREATE INDEX IF NOT EXISTS ad_insights_daily_date ON public.ad_insights_daily (ad_account_id, date);
ALTER TABLE public.ad_insights_daily ENABLE ROW LEVEL SECURITY;

-- 3. The ads themselves --------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.ad_creatives (
  id             uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  ad_account_id  uuid NOT NULL REFERENCES public.ad_accounts ON DELETE CASCADE,
  ad_id          text NOT NULL,
  ad_name        text,
  status         text,                 -- Meta effective_status (ACTIVE, PAUSED, …)
  campaign_id    text,
  campaign_name  text,
  adset_id       text,
  adset_name     text,
  creative_id    text,
  title          text,
  body           text,
  call_to_action text,
  image_url      text,
  thumbnail_url  text,
  video_id       text,
  video_url      text,
  link_url       text,
  permalink_url  text,                 -- the post on Facebook / Instagram
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS ad_creatives_unique ON public.ad_creatives (ad_account_id, ad_id);
ALTER TABLE public.ad_creatives ENABLE ROW LEVEL SECURITY;

-- 4. Exchange rates ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.fx_rates (
  id          uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  base        text NOT NULL,           -- e.g. 'PKR'
  quote       text NOT NULL,           -- 'AED'
  rate        numeric(20,10) NOT NULL, -- 1 base = rate quote
  rate_date   date NOT NULL,
  source      text NOT NULL,
  fetched_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS fx_rates_unique ON public.fx_rates (base, quote, rate_date);
ALTER TABLE public.fx_rates ENABLE ROW LEVEL SECURITY;

-- 5. Automatic expenses --------------------------------------------------------
ALTER TABLE public.expenses
  ADD COLUMN IF NOT EXISTS source            text,          -- null = typed in by a person; 'meta_ads' | 'salary' = automatic
  ADD COLUMN IF NOT EXISTS source_key        text,          -- 'meta_ads:act_1:2027-01' / 'salary:<salary id>:2027-01'
  ADD COLUMN IF NOT EXISTS original_amount   numeric(14,2), -- before conversion
  ADD COLUMN IF NOT EXISTS original_currency text,
  ADD COLUMN IF NOT EXISTS fx_rate           numeric(20,10),-- 1 original_currency = fx_rate AED
  ADD COLUMN IF NOT EXISTS fx_source         text,
  ADD COLUMN IF NOT EXISTS fx_date           date,
  ADD COLUMN IF NOT EXISTS ad_account_id     uuid REFERENCES public.ad_accounts ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS salary_id         uuid REFERENCES public.salaries ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS salary_payment_id uuid REFERENCES public.salary_payments ON DELETE SET NULL;
-- One automatic expense per key (plain unique index: many NULLs allowed, and
-- PostgREST upserts can target it).
CREATE UNIQUE INDEX IF NOT EXISTS expenses_source_key_unique ON public.expenses (source_key);
CREATE INDEX IF NOT EXISTS expenses_source_idx ON public.expenses (source) WHERE source IS NOT NULL;

-- 6. Salary expenses: payroll people only --------------------------------------
-- A RESTRICTIVE policy is AND-ed with the existing "finance read/write
-- expenses" policies, so everything else about expenses is unchanged.
DROP POLICY IF EXISTS "salary expenses payroll only" ON public.expenses;
CREATE POLICY "salary expenses payroll only" ON public.expenses AS RESTRICTIVE FOR ALL
  USING (
    source IS DISTINCT FROM 'salary'
    OR is_admin()
    OR has_permission(auth.uid(), 'payroll.read')
    OR has_permission(auth.uid(), 'payroll.write')
  );

SELECT 'Ads hub + automatic expenses migration complete' AS status;
