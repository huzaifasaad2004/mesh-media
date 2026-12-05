-- Sales speed: answer ad leads in minutes, not hours.
--
--  1. leads                 Speed-to-lead clock (first contact, pings, snooze,
--                           escalation) + lead quality (good / bad / spam).
--  2. lead_activities       A call / WhatsApp / email / meeting / stage or
--                           status move by a person = "contacted" (trigger).
--  3. whatsapp_templates    Ready-made WhatsApp greetings (English + Arabic).
--  4. service_presets       Simple editable price list for one-tap proposals.
--  5. quotations.lead_id    Which lead a proposal came from.
--  6. ad_fatigue_alerts     "Refresh the creative" warnings after the daily ads
--                           sync (Aether reads these too).
--  7. Ads read access       Managers / finance.read can read the cached ad
--                           numbers through RLS (same people as /api/ads) so
--                           Aether's read tool works with the user's own client.
--  8. pg_cron + pg_net      Every minute: if a new ad lead is still waiting,
--                           call /api/cron/lead-alerts (re-ping / escalate).
--
-- Safe to run more than once. Additive only (new columns default to empty).

-- 1. Leads: speed clock + quality ---------------------------------------------
ALTER TABLE public.leads
  ADD COLUMN IF NOT EXISTS ring_started_at    timestamptz,   -- set when an ad lead starts "ringing" its owner
  ADD COLUMN IF NOT EXISTS ring_count         integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_ring_at       timestamptz,
  ADD COLUMN IF NOT EXISTS snoozed_until      timestamptz,
  ADD COLUMN IF NOT EXISTS escalated_at       timestamptz,   -- owner/admins/managers told "uncontacted 15 min"
  ADD COLUMN IF NOT EXISTS first_contacted_at timestamptz,
  ADD COLUMN IF NOT EXISTS first_contacted_by uuid REFERENCES public.profiles ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS quality            text,
  ADD COLUMN IF NOT EXISTS quality_reason     text,
  ADD COLUMN IF NOT EXISTS quality_set_at     timestamptz,
  ADD COLUMN IF NOT EXISTS quality_set_by     uuid REFERENCES public.profiles ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS prospect_client_id uuid REFERENCES public.clients ON DELETE SET NULL; -- client row made for a proposal (before winning)

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'leads_quality_check' AND conrelid = 'public.leads'::regclass) THEN
    ALTER TABLE public.leads ADD CONSTRAINT leads_quality_check CHECK (quality IS NULL OR quality IN ('good','bad','spam'));
  END IF;
END $$;

-- The every-minute check only ever looks at leads still waiting.
CREATE INDEX IF NOT EXISTS leads_waiting_idx ON public.leads (ring_started_at)
  WHERE ring_started_at IS NOT NULL AND first_contacted_at IS NULL AND escalated_at IS NULL;
CREATE INDEX IF NOT EXISTS leads_quality_idx ON public.leads (quality) WHERE quality IS NOT NULL;

-- 2. "Contacted" = a person logged a call / WhatsApp / email / meeting, or moved
--    the stage or status. (System notes have no author and don't count.)
CREATE OR REPLACE FUNCTION public.lead_mark_contacted()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.created_by IS NOT NULL AND NEW.type IN ('call','whatsapp','email','meeting','stage_change','status_change') THEN
    UPDATE public.leads
       SET first_contacted_at = NEW.created_at, first_contacted_by = NEW.created_by
     WHERE id = NEW.lead_id AND first_contacted_at IS NULL;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.lead_mark_contacted() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS lead_activities_mark_contacted ON public.lead_activities;
CREATE TRIGGER lead_activities_mark_contacted AFTER INSERT ON public.lead_activities
  FOR EACH ROW EXECUTE FUNCTION public.lead_mark_contacted();

-- Back-fill: leads already worked get their first-contact time from history
-- (so response-time stats aren't empty on day one). Only fills blanks.
UPDATE public.leads l
   SET first_contacted_at = a.created_at, first_contacted_by = a.created_by
  FROM (
    SELECT DISTINCT ON (lead_id) lead_id, created_at, created_by
      FROM public.lead_activities
     WHERE created_by IS NOT NULL AND type IN ('call','whatsapp','email','meeting','stage_change','status_change')
     ORDER BY lead_id, created_at
  ) a
 WHERE a.lead_id = l.id AND l.first_contacted_at IS NULL;

-- 3. WhatsApp templates --------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.whatsapp_templates (
  id          uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  slug        text UNIQUE,                         -- seeded defaults only
  name        text NOT NULL,
  language    text NOT NULL DEFAULT 'en' CHECK (language IN ('en','ar')),
  body        text NOT NULL,                       -- {first_name} {company} {campaign} {ad} {my_name} {agency}
  is_default  boolean NOT NULL DEFAULT false,      -- the one used by notification "WhatsApp" buttons
  position    integer NOT NULL DEFAULT 0,
  created_by  uuid REFERENCES public.profiles ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.whatsapp_templates ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "whatsapp templates read" ON public.whatsapp_templates;
CREATE POLICY "whatsapp templates read" ON public.whatsapp_templates FOR SELECT
  USING (is_admin() OR has_permission(auth.uid(), 'leads.read') OR has_permission(auth.uid(), 'leads.write'));
DROP POLICY IF EXISTS "whatsapp templates write" ON public.whatsapp_templates;
CREATE POLICY "whatsapp templates write" ON public.whatsapp_templates FOR ALL
  USING (is_admin() OR my_role() = 'manager') WITH CHECK (is_admin() OR my_role() = 'manager');

INSERT INTO public.whatsapp_templates (slug, name, language, body, is_default, position) VALUES
  ('intro_en', 'First reply', 'en',
   E'Hi {first_name}, this is {my_name} from {agency} 👋\nThanks for your enquiry. When is a good time for a quick call to understand what you need?',
   true, 0),
  ('intro_ar', 'الرد الأول', 'ar',
   E'مرحباً {first_name}، معك {my_name} من {agency} 👋\nشكراً لتواصلك معنا. متى يناسبك اتصال سريع لنفهم احتياجاتك؟',
   true, 1),
  ('followup_en', 'Follow-up', 'en',
   E'Hi {first_name}, just following up on your enquiry with {agency}. Would you like me to send over a proposal for {company}?',
   false, 2),
  ('followup_ar', 'متابعة', 'ar',
   E'مرحباً {first_name}، نتابع معك بخصوص استفسارك لدى {agency}. هل ترغب أن نرسل لك عرض سعر؟',
   false, 3)
ON CONFLICT (slug) DO NOTHING;

-- 4. Price list / package presets ---------------------------------------------
CREATE TABLE IF NOT EXISTS public.service_presets (
  id          uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  slug        text UNIQUE,                         -- seeded examples only
  name        text NOT NULL,                       -- "Social media package"
  description text,                                -- the quotation line ("40 short + 2 long videos")
  unit_price  numeric(12,2) NOT NULL DEFAULT 0,
  quantity    numeric(10,2) NOT NULL DEFAULT 1,
  unit        text NOT NULL DEFAULT 'month' CHECK (unit IN ('month','project','one-off','hour','day','item')),
  active      boolean NOT NULL DEFAULT true,
  position    integer NOT NULL DEFAULT 0,
  created_by  uuid REFERENCES public.profiles ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.service_presets ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "service presets read" ON public.service_presets;
CREATE POLICY "service presets read" ON public.service_presets FOR SELECT
  USING (is_admin() OR has_permission(auth.uid(), 'finance.read') OR has_permission(auth.uid(), 'leads.read') OR has_permission(auth.uid(), 'leads.write'));
DROP POLICY IF EXISTS "service presets write" ON public.service_presets;
CREATE POLICY "service presets write" ON public.service_presets FOR ALL
  USING (is_admin() OR my_role() = 'manager' OR has_permission(auth.uid(), 'finance.write'))
  WITH CHECK (is_admin() OR my_role() = 'manager' OR has_permission(auth.uid(), 'finance.write'));

INSERT INTO public.service_presets (slug, name, description, unit_price, quantity, unit, position) VALUES
  ('social_media_package', 'Social media package', 'Social media package — 40 short + 2 long videos per month', 2000, 1, 'month', 0)
ON CONFLICT (slug) DO NOTHING;

-- 5. Proposals remember their lead ---------------------------------------------
ALTER TABLE public.quotations ADD COLUMN IF NOT EXISTS lead_id uuid REFERENCES public.leads ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS quotations_lead_idx ON public.quotations (lead_id) WHERE lead_id IS NOT NULL;

-- 6. Ad fatigue warnings -------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.ad_fatigue_alerts (
  id             uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  ad_account_id  uuid NOT NULL REFERENCES public.ad_accounts ON DELETE CASCADE,
  level          text NOT NULL CHECK (level IN ('ad','adset')),
  object_id      text NOT NULL,                    -- Meta ad id / ad set id
  object_name    text,
  campaign_name  text,
  adset_name     text,
  detected_on    date NOT NULL,                    -- Dubai day of the check
  reasons        text[] NOT NULL DEFAULT '{}',     -- cpl_rising | frequency_high | ctr_falling
  metrics        jsonb NOT NULL DEFAULT '{}'::jsonb,
  summary        text,                             -- one plain sentence with the numbers
  status         text NOT NULL DEFAULT 'open' CHECK (status IN ('open','dismissed')),
  notified_at    timestamptz,
  dismissed_by   uuid REFERENCES public.profiles ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS ad_fatigue_alerts_unique ON public.ad_fatigue_alerts (ad_account_id, level, object_id, detected_on);
CREATE INDEX IF NOT EXISTS ad_fatigue_alerts_recent ON public.ad_fatigue_alerts (detected_on DESC);
ALTER TABLE public.ad_fatigue_alerts ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "ad fatigue read" ON public.ad_fatigue_alerts;
CREATE POLICY "ad fatigue read" ON public.ad_fatigue_alerts FOR SELECT
  USING (is_admin() OR my_role() = 'manager' OR has_permission(auth.uid(), 'finance.read'));
-- Writes: server only (service role after a role check).

-- 7. Read-only RLS on the cached ad numbers (same audience as /api/ads) --------
DROP POLICY IF EXISTS "sales speed: ads insights read" ON public.ad_insights_daily;
CREATE POLICY "sales speed: ads insights read" ON public.ad_insights_daily FOR SELECT
  USING (is_admin() OR my_role() = 'manager' OR has_permission(auth.uid(), 'finance.read'));
DROP POLICY IF EXISTS "sales speed: ad creatives read" ON public.ad_creatives;
CREATE POLICY "sales speed: ad creatives read" ON public.ad_creatives FOR SELECT
  USING (is_admin() OR my_role() = 'manager' OR has_permission(auth.uid(), 'finance.read'));

-- 8. Every minute: re-ping / escalate waiting ad leads --------------------------
-- Only calls the website when a lead is actually waiting (no traffic otherwise).
-- Needs a Vault secret named 'cron_secret' holding the same value as DB_CRON_SECRET
-- in Vercel (Supabase → Project Settings → Vault). No secret is stored here.
DO $outer$
BEGIN
  BEGIN
    CREATE EXTENSION IF NOT EXISTS pg_cron;
    CREATE EXTENSION IF NOT EXISTS pg_net;
  EXCEPTION WHEN others THEN
    RAISE NOTICE 'Could not enable pg_cron / pg_net (%). Enable both under Database → Extensions, then run this file again.', SQLERRM;
  END;

  IF to_regclass('cron.job') IS NULL THEN
    RAISE NOTICE 'pg_cron is not available — lead re-pings / escalation are NOT scheduled.';
    RETURN;
  END IF;

  PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'mesh-lead-speed-alerts';
  PERFORM cron.schedule(
    'mesh-lead-speed-alerts',
    '* * * * *',
    $cmd$
      SELECT net.http_post(
        url := 'https://www.m3m.ae/api/cron/lead-alerts',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_secret')
        ),
        body := '{}'::jsonb,
        timeout_milliseconds := 20000
      )
      WHERE EXISTS (
        SELECT 1 FROM public.leads
         WHERE ring_started_at IS NOT NULL AND first_contacted_at IS NULL AND escalated_at IS NULL
           AND status = 'open' AND ring_started_at > now() - interval '1 day'
           AND coalesce(quality, '') NOT IN ('bad', 'spam')
      );
    $cmd$
  );
END
$outer$;

SELECT 'Sales speed migration complete' AS status,
  CASE WHEN to_regclass('cron.job') IS NULL THEN 'pg_cron missing: escalation not scheduled'
       ELSE 'lead alerts scheduled every minute (job mesh-lead-speed-alerts)' END AS lead_alerts;
