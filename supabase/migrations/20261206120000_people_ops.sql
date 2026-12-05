-- People ops (Dec 2026): leave & attendance, approve-from-notification,
-- per-record change history, and the new-starter onboarding checklist.
--
-- Additive and safe to re-run. Apply AFTER the 20261205*.sql migrations
-- (uses expenses.source from 20261205140000_ads_finance.sql when present).
-- Writes to every new table go through the website API (service role after a
-- role check); RLS below only opens reads.

-- ─── 1. Profiles: a phone number (onboarding asks for it) ─────────────
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS phone text;

-- ─── 2. Leave ─────────────────────────────────────────────────────────
-- Agency-wide defaults (one row). Weekend days: 0 = Sunday … 6 = Saturday.
CREATE TABLE IF NOT EXISTS public.leave_settings (
  id           smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  annual_days  numeric(5,1) NOT NULL DEFAULT 30 CHECK (annual_days BETWEEN 0 AND 365),
  sick_days    numeric(5,1) NOT NULL DEFAULT 15 CHECK (sick_days BETWEEN 0 AND 365),
  weekend_days smallint[] NOT NULL DEFAULT '{0,6}',
  updated_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid REFERENCES public.profiles ON DELETE SET NULL
);
INSERT INTO public.leave_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
ALTER TABLE public.leave_settings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "staff read leave settings" ON public.leave_settings;
CREATE POLICY "staff read leave settings" ON public.leave_settings FOR SELECT USING (public.is_staff());

-- Per person per year. NULL allowance = use the agency default.
CREATE TABLE IF NOT EXISTS public.leave_allowances (
  user_id      uuid NOT NULL REFERENCES public.profiles ON DELETE CASCADE,
  year         int NOT NULL CHECK (year BETWEEN 2020 AND 2100),
  annual_days  numeric(5,1) CHECK (annual_days BETWEEN 0 AND 365),
  sick_days    numeric(5,1) CHECK (sick_days BETWEEN 0 AND 365),
  carried_over numeric(5,1) NOT NULL DEFAULT 0 CHECK (carried_over BETWEEN 0 AND 365),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid REFERENCES public.profiles ON DELETE SET NULL,
  PRIMARY KEY (user_id, year)
);
ALTER TABLE public.leave_allowances ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "leave allowances read" ON public.leave_allowances;
CREATE POLICY "leave allowances read" ON public.leave_allowances FOR SELECT USING (
  user_id = auth.uid() OR public.my_role() IN ('owner','admin','manager')
);

CREATE TABLE IF NOT EXISTS public.leave_requests (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES public.profiles ON DELETE CASCADE,
  type            text NOT NULL CHECK (type IN ('annual','sick','unpaid','other')),
  start_date      date NOT NULL,
  end_date        date NOT NULL,
  start_half      boolean NOT NULL DEFAULT false,  -- first day is a half day
  end_half        boolean NOT NULL DEFAULT false,  -- last day is a half day (multi-day only)
  days            numeric(5,1) NOT NULL DEFAULT 0, -- working days, worked out by the server
  note            text CHECK (char_length(note) <= 2000),
  attachment_path text,                            -- private bucket leave-attachments
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','cancelled')),
  decided_by      uuid REFERENCES public.profiles ON DELETE SET NULL,
  decided_at      timestamptz,
  decision_note   text CHECK (char_length(decision_note) <= 1000),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT leave_requests_dates CHECK (end_date >= start_date AND end_date - start_date <= 366)
);
CREATE INDEX IF NOT EXISTS leave_requests_user_dates ON public.leave_requests (user_id, start_date DESC);
CREATE INDEX IF NOT EXISTS leave_requests_dates ON public.leave_requests (start_date, end_date) WHERE status IN ('pending','approved');
CREATE INDEX IF NOT EXISTS leave_requests_pending ON public.leave_requests (created_at DESC) WHERE status = 'pending';
ALTER TABLE public.leave_requests ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "leave requests read" ON public.leave_requests;
CREATE POLICY "leave requests read" ON public.leave_requests FOR SELECT USING (
  user_id = auth.uid() OR public.my_role() IN ('owner','admin','manager')
);
DROP TRIGGER IF EXISTS leave_requests_updated_at ON public.leave_requests;
CREATE TRIGGER leave_requests_updated_at BEFORE UPDATE ON public.leave_requests
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();

-- Public holidays (editable by admins on /leave). Islamic dates follow the
-- moon sighting — the 2027 ones below are estimates; adjust when announced.
CREATE TABLE IF NOT EXISTS public.public_holidays (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  day        date NOT NULL UNIQUE,
  name       text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.public_holidays ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "staff read public holidays" ON public.public_holidays;
CREATE POLICY "staff read public holidays" ON public.public_holidays FOR SELECT USING (public.is_staff());

INSERT INTO public.public_holidays (day, name) VALUES
  ('2027-01-01', 'New Year’s Day'),
  ('2027-03-09', 'Eid al-Fitr (estimated)'),
  ('2027-03-10', 'Eid al-Fitr holiday (estimated)'),
  ('2027-03-11', 'Eid al-Fitr holiday (estimated)'),
  ('2027-05-15', 'Arafat Day (estimated)'),
  ('2027-05-16', 'Eid al-Adha (estimated)'),
  ('2027-05-17', 'Eid al-Adha holiday (estimated)'),
  ('2027-05-18', 'Eid al-Adha holiday (estimated)'),
  ('2027-06-06', 'Islamic New Year (estimated)'),
  ('2027-08-15', 'Prophet Muhammad’s Birthday (estimated)'),
  ('2027-12-01', 'Commemoration Day'),
  ('2027-12-02', 'UAE National Day'),
  ('2027-12-03', 'UAE National Day holiday')
ON CONFLICT (day) DO NOTHING;

-- Sick notes and other leave attachments: private, served via signed links.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('leave-attachments', 'leave-attachments', false, 5242880,
        ARRAY['application/pdf','image/jpeg','image/png','image/webp','image/heic'])
ON CONFLICT (id) DO NOTHING;

-- ─── 3. Notifications: leave + content approvals carry buttons too ────
-- Rebuild the entity_type check as a superset of whatever is already stored,
-- so this can never fail on existing rows (other features may add types).
DO $$
DECLARE allowed text[];
BEGIN
  SELECT array_agg(DISTINCT t) INTO allowed FROM (
    SELECT unnest(ARRAY['approval','task','leave','content']) AS t
    UNION SELECT entity_type FROM public.notifications WHERE entity_type IS NOT NULL
  ) s;
  ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS notifications_entity_type_check;
  EXECUTE format(
    'ALTER TABLE public.notifications ADD CONSTRAINT notifications_entity_type_check CHECK (entity_type IS NULL OR entity_type = ANY (%L::text[]))',
    allowed
  );
END $$;

-- ─── 4. Record history (who changed which field, from what to what) ──
-- Builds on activity_log (which says "X updated invoice Y"): this adds the
-- field-level detail, written by triggers so every path is covered (API,
-- Aether, Celine, crons). Only changed columns are stored; secrets and big
-- blobs are skipped; long text is shortened.
CREATE TABLE IF NOT EXISTS public.record_changes (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  table_name text NOT NULL,
  record_id  uuid NOT NULL,
  action     text NOT NULL CHECK (action IN ('create','update','delete')),
  changes    jsonb NOT NULL DEFAULT '{}'::jsonb, -- { column: [from, to] }
  label      text,
  payroll    boolean NOT NULL DEFAULT false,     -- salary data → payroll people only
  actor_id   uuid REFERENCES public.profiles ON DELETE SET NULL,
  changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS record_changes_record ON public.record_changes (table_name, record_id, changed_at DESC);
CREATE INDEX IF NOT EXISTS record_changes_unattributed ON public.record_changes (record_id, changed_at) WHERE actor_id IS NULL;
ALTER TABLE public.record_changes ENABLE ROW LEVEL SECURITY;

-- History is visible to exactly the people who can see the record itself
-- (the EXISTS subqueries run under the caller's own RLS) — staff only, never
-- client-portal logins; salary history needs a payroll permission.
DROP POLICY IF EXISTS "record history read" ON public.record_changes;
CREATE POLICY "record history read" ON public.record_changes FOR SELECT USING (
  public.is_staff() AND (
    (table_name IN ('salaries','salary_payments') OR payroll)
      = false
    OR public.is_admin()
    OR public.has_permission((SELECT auth.uid()), 'payroll.read')
    OR public.has_permission((SELECT auth.uid()), 'payroll.write')
  ) AND (
    public.is_admin()
    OR (table_name = 'invoices' AND public.has_permission((SELECT auth.uid()), 'finance.read')
        AND EXISTS (SELECT 1 FROM public.invoices x WHERE x.id = record_changes.record_id))
    OR (table_name = 'quotations' AND public.has_permission((SELECT auth.uid()), 'finance.read')
        AND EXISTS (SELECT 1 FROM public.quotations x WHERE x.id = record_changes.record_id))
    OR (table_name = 'expenses' AND public.has_permission((SELECT auth.uid()), 'finance.read')
        AND EXISTS (SELECT 1 FROM public.expenses x WHERE x.id = record_changes.record_id))
    OR (table_name = 'clients'
        AND EXISTS (SELECT 1 FROM public.clients x WHERE x.id = record_changes.record_id))
    OR (table_name IN ('salaries','salary_payments')
        AND (public.has_permission((SELECT auth.uid()), 'payroll.read') OR public.has_permission((SELECT auth.uid()), 'payroll.write')))
  )
);

-- Long strings are cut; nested objects/arrays over 300 chars become a marker.
CREATE OR REPLACE FUNCTION public.record_change_value(v jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN v IS NULL THEN 'null'::jsonb
    WHEN jsonb_typeof(v) = 'string' AND char_length(v #>> '{}') > 300 THEN to_jsonb(left(v #>> '{}', 297) || '…')
    WHEN jsonb_typeof(v) IN ('object','array') AND char_length(v::text) > 300 THEN to_jsonb('(changed)'::text)
    ELSE v
  END
$$;

CREATE OR REPLACE FUNCTION public.log_record_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  old_row jsonb := CASE WHEN TG_OP IN ('UPDATE','DELETE') THEN to_jsonb(OLD) ELSE '{}'::jsonb END;
  new_row jsonb := CASE WHEN TG_OP IN ('INSERT','UPDATE') THEN to_jsonb(NEW) ELSE '{}'::jsonb END;
  row_data jsonb;
  diff jsonb := '{}'::jsonb;
  k text;
  actor uuid;
  hdr text;
  skip text[] := ARRAY['id','updated_at','created_at','signature_data','search_vector','embedding','fts','dunning_stage','last_reminder_sent_at'];
BEGIN
  row_data := CASE WHEN TG_OP = 'DELETE' THEN old_row ELSE new_row END;

  -- Who: the signed-in user; for the website's server-side writes (service
  -- role) the API may name the person in an `x-mesh-actor` header. A browser
  -- token can't use that header — it's only trusted for the service role.
  BEGIN
    actor := auth.uid();
    IF actor IS NULL AND coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') = 'service_role' THEN
      hdr := nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-mesh-actor';
      IF hdr ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN actor := hdr::uuid; END IF;
    END IF;
    IF actor IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = actor) THEN actor := NULL; END IF;
  EXCEPTION WHEN others THEN actor := NULL;
  END;

  IF TG_OP = 'UPDATE' THEN
    FOR k IN SELECT jsonb_object_keys(new_row) LOOP
      CONTINUE WHEN k = ANY (skip) OR k ~* '(token|secret|password|hash|_key$)';
      IF (old_row -> k) IS DISTINCT FROM (new_row -> k) THEN
        diff := diff || jsonb_build_object(k, jsonb_build_array(public.record_change_value(old_row -> k), public.record_change_value(new_row -> k)));
      END IF;
    END LOOP;
    IF diff = '{}'::jsonb THEN RETURN NULL; END IF;
  ELSIF TG_OP = 'INSERT' THEN
    -- A short snapshot of the headline fields.
    FOR k IN SELECT unnest(ARRAY['status','total','amount','currency','category','pay_period','payment_date','issue_date','due_date','date']) LOOP
      IF new_row ? k AND (new_row -> k) <> 'null'::jsonb THEN
        diff := diff || jsonb_build_object(k, jsonb_build_array(NULL, public.record_change_value(new_row -> k)));
      END IF;
    END LOOP;
  END IF;

  INSERT INTO public.record_changes (table_name, record_id, action, changes, label, payroll, actor_id)
  VALUES (
    TG_TABLE_NAME,
    (row_data ->> 'id')::uuid,
    CASE TG_OP WHEN 'INSERT' THEN 'create' WHEN 'UPDATE' THEN 'update' ELSE 'delete' END,
    diff,
    left(coalesce(row_data ->> 'invoice_number', row_data ->> 'quote_number', row_data ->> 'company_name',
                  row_data ->> 'description', row_data ->> 'period', row_data ->> 'payment_date', row_data ->> 'effective_from'), 200),
    TG_TABLE_NAME IN ('salaries','salary_payments')
      OR (TG_TABLE_NAME = 'expenses' AND ((old_row ->> 'source') = 'salary' OR (new_row ->> 'source') = 'salary')),
    actor
  );
  RETURN NULL;
EXCEPTION WHEN others THEN
  -- History must never block the real change.
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.log_record_change() FROM PUBLIC, anon, authenticated;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['invoices','quotations','expenses','clients','salaries','salary_payments'] LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('DROP TRIGGER IF EXISTS record_history ON public.%I', t);
      EXECUTE format('CREATE TRIGGER record_history AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.log_record_change()', t);
    END IF;
  END LOOP;
END $$;

-- Most API writes use the service role and then call logActivity(): when that
-- audit row lands, credit its author with the matching unattributed change(s)
-- made to the same record in the last two minutes.
CREATE OR REPLACE FUNCTION public.record_changes_claim_actor()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.actor_id IS NOT NULL
     AND NEW.entity_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     AND EXISTS (SELECT 1 FROM public.profiles WHERE id = NEW.actor_id) THEN
    UPDATE public.record_changes SET actor_id = NEW.actor_id
     WHERE record_id = NEW.entity_id::uuid AND actor_id IS NULL AND changed_at > now() - interval '2 minutes';
  END IF;
  RETURN NULL;
EXCEPTION WHEN others THEN
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.record_changes_claim_actor() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS claim_record_change_actor ON public.activity_log;
CREATE TRIGGER claim_record_change_actor AFTER INSERT ON public.activity_log
  FOR EACH ROW EXECUTE FUNCTION public.record_changes_claim_actor();

-- ─── 5. New-starter onboarding checklist ─────────────────────────────
CREATE TABLE IF NOT EXISTS public.team_onboarding (
  user_id      uuid PRIMARY KEY REFERENCES public.profiles ON DELETE CASCADE,
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active','done','skipped')),
  steps        jsonb NOT NULL DEFAULT '{}'::jsonb, -- step key → when it was ticked off
  started_at   timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  updated_at   timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.team_onboarding ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "team onboarding read" ON public.team_onboarding;
CREATE POLICY "team onboarding read" ON public.team_onboarding FOR SELECT USING (
  user_id = auth.uid() OR public.my_role() IN ('owner','admin','manager')
);
-- People already on the team are set up — only new sign-ins get the checklist.
INSERT INTO public.team_onboarding (user_id, status, completed_at)
SELECT id, 'skipped', now() FROM public.profiles
 WHERE role IN ('owner','admin','manager','member','viewer')
ON CONFLICT (user_id) DO NOTHING;

SELECT 'People ops migration complete' AS status;
