-- Lead capture: Facebook / Instagram Lead Ads (Meta) and Google Ads lead
-- forms flow straight into the CRM pipeline.
-- Safe to run more than once. Additive only.

-- 1. More lead sources (keeps every existing value).
DO $$
DECLARE c text;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.leads'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) ILIKE '%source%'
  LOOP
    EXECUTE format('ALTER TABLE public.leads DROP CONSTRAINT %I', c);
  END LOOP;
END $$;
ALTER TABLE public.leads ADD CONSTRAINT leads_source_check CHECK (source IN (
  'referral','instagram','website','cold_outreach','event','existing_network','other',
  'facebook','google_ads','tiktok','linkedin','whatsapp'));

-- 2. Where each connected lead comes from.
CREATE TABLE IF NOT EXISTS public.lead_sources (
  id                     uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  provider               text NOT NULL CHECK (provider IN ('meta','google')),
  name                   text NOT NULL,
  external_id            text,          -- Meta: Facebook page id
  access_token_encrypted text,          -- Meta: page token (AES-GCM via lib/crypto)
  webhook_key            text,          -- Google: the key pasted into the lead form
  assign_to              uuid REFERENCES public.profiles ON DELETE SET NULL,
  status                 text NOT NULL DEFAULT 'active' CHECK (status IN ('active','error','paused')),
  last_lead_at           timestamptz,
  last_synced_at         timestamptz,
  last_error             text,
  created_by             uuid REFERENCES public.profiles ON DELETE SET NULL,
  created_at             timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS lead_sources_provider_external ON public.lead_sources (provider, external_id) WHERE external_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS lead_sources_webhook_key ON public.lead_sources (webhook_key) WHERE webhook_key IS NOT NULL;
-- Server-only table (service role). RLS on with no policies = no browser access.
ALTER TABLE public.lead_sources ENABLE ROW LEVEL SECURITY;

-- 3. Each captured lead remembers its origin (and is never imported twice).
ALTER TABLE public.leads
  ADD COLUMN IF NOT EXISTS lead_source_id  uuid REFERENCES public.lead_sources ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS external_source text,   -- 'meta' | 'google'
  ADD COLUMN IF NOT EXISTS external_id     text,   -- Meta leadgen id / Google lead id
  ADD COLUMN IF NOT EXISTS ad_details      jsonb;  -- campaign, ad, form, platform, answers
CREATE UNIQUE INDEX IF NOT EXISTS leads_external_unique ON public.leads (external_source, external_id) WHERE external_id IS NOT NULL;
