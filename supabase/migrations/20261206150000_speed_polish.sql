-- ═══════════════════════════════════════════════════════════════════
-- Speed & polish (2026-12-06): one typo-tolerant search for the website
-- (⌘K) and the phone app, plus VAT / vendor on expenses (receipt scanner).
--
-- Safe on live data:
--   • Idempotent — create-if-not-exists / create-or-replace everywhere.
--   • Additive — new extension, new indexes, two nullable columns, two new
--     functions. Nothing is dropped or rewritten.
--   • The search function runs as the CALLER (security invoker): row-level
--     security decides what each person can see, exactly like the pages
--     they would open. On top of that it re-checks the sensitive rules
--     explicitly (private tasks, finance, leads, team, chat membership).
--
-- Apply AFTER the 20261205*.sql migrations (it uses tasks.visibility and
-- public.can_see_task_row from 20261205150000_task_privacy_security.sql).
-- The website and app keep working before this is applied (they fall back
-- to the old search and save expenses without the two new columns).
-- ═══════════════════════════════════════════════════════════════════

-- ─── 1. Trigram matching (typo-tolerant search) ─────────────────────
create schema if not exists extensions;
create extension if not exists pg_trgm with schema extensions;

-- pg_trgm may already live in `public` on older projects: find where it is
-- and build the operator-class reference from that. Skips any table/column
-- that doesn't exist on this database.
do $$
declare
  trgm_schema text;
  t record;
begin
  select n.nspname into trgm_schema
  from pg_extension e join pg_namespace n on n.oid = e.extnamespace
  where e.extname = 'pg_trgm';

  for t in
    select * from (values
      ('clients',            'company_name',   'clients_company_name_trgm_idx'),
      ('projects',           'name',           'projects_name_trgm_idx'),
      ('tasks',              'title',          'tasks_title_trgm_idx'),
      ('invoices',           'invoice_number', 'invoices_number_trgm_idx'),
      ('invoices',           'subject',        'invoices_subject_trgm_idx'),
      ('quotations',         'quote_number',   'quotations_number_trgm_idx'),
      ('quotations',         'subject',        'quotations_subject_trgm_idx'),
      ('leads',              'company_name',   'leads_company_name_trgm_idx'),
      ('leads',              'contact_name',   'leads_contact_name_trgm_idx'),
      ('profiles',           'full_name',      'profiles_full_name_trgm_idx'),
      ('files',              'name',           'files_name_trgm_idx'),
      ('chat_messages',      'body',           'chat_messages_body_trgm_idx'),
      ('kb_articles',        'title',          'kb_articles_title_trgm_idx'),
      ('meetings',           'title',          'meetings_title_trgm_idx'),
      ('signable_documents', 'title',          'signable_documents_title_trgm_idx'),
      ('contracts',          'title',          'contracts_title_trgm_idx')
    ) as v(tbl, col, idx)
  loop
    if exists (
      select 1 from information_schema.columns c
      where c.table_schema = 'public' and c.table_name = t.tbl and c.column_name = t.col
    ) then
      execute format(
        'create index if not exists %I on public.%I using gin (%I %I.gin_trgm_ops)',
        t.idx, t.tbl, t.col, trgm_schema
      );
    end if;
  end loop;
end $$;

-- ─── 2. Expenses: VAT + vendor (photo receipt → expense) ────────────
alter table public.expenses
  add column if not exists vendor text,
  add column if not exists vat_amount numeric(12,2);

-- ─── 3. Ranking helper ──────────────────────────────────────────────
-- 1 exact · 0.9 starts with · 0.8 contains · 0.7 every word appears ·
-- otherwise trigram word-similarity (typos, "invioce" → "invoice"), capped
-- below the literal matches. Short queries (< 3 chars) and non-fuzzy fields
-- (emails, numbers, message bodies) only match literally.
create or replace function public.search_rank(p_query text, p_value text, p_fuzzy boolean default true)
returns real
language sql immutable parallel safe
set search_path = public, extensions
as $$
  select case
    when p_value is null or coalesce(btrim(p_query), '') = '' then 0::real
    when lower(p_value) = lower(p_query) then 1::real
    when left(lower(p_value), length(p_query)) = lower(p_query) then 0.9::real
    when strpos(lower(p_value), lower(p_query)) > 0 then 0.8::real
    when not exists (
      select 1 from regexp_split_to_table(lower(p_query), '\s+') w
      where w <> '' and strpos(lower(p_value), w) = 0
    ) then 0.7::real
    when p_fuzzy and length(p_query) >= 3 then least(0.69, word_similarity(p_query, p_value))::real
    else 0::real
  end
$$;

revoke all on function public.search_rank(text, text, boolean) from public, anon;
grant execute on function public.search_rank(text, text, boolean) to authenticated, service_role;

-- ─── 4. search_everything ───────────────────────────────────────────
-- One call, every kind of record, at most p_limit (≤ 20) per kind, best
-- match first. Used by GET /api/search (website ⌘K) and the phone app's
-- search screen (supabase.rpc). Returns nothing for clients/contractors,
-- archived accounts and signed-out callers.
--   kind: client · project · task · invoice · quotation · lead · person ·
--         message · file · document · contract · article · meeting
--   parent_id: message → its conversation; file → the file's first version
--              (every version of a file is grouped under it).
create or replace function public.search_everything(p_query text, p_limit int default 6)
returns table (
  kind text, id uuid, title text, subtitle text, status text,
  amount numeric, owed numeric, at timestamptz, parent_id uuid, score real
)
language plpgsql stable security invoker
set search_path = public, extensions
as $$
#variable_conflict use_column
declare
  q        text := left(btrim(regexp_replace(coalesce(p_query, ''), '\s+', ' ', 'g')), 100);
  lim      int  := least(greatest(coalesce(p_limit, 6), 1), 20);
  me       uuid := auth.uid();
  admin    boolean;
  pats     text[];
  min_rank constant real := 0.4;
begin
  if me is null or length(q) < 2 then return; end if;
  if not coalesce(public.is_staff(), false) then return; end if;
  if exists (select 1 from public.profiles p where p.id = me and p.archived_at is not null) then return; end if;
  admin := coalesce(public.is_admin(), false);

  -- One ILIKE pattern per word (wildcards in the query are matched literally).
  select array_agg('%' || replace(replace(replace(w, '\', '\\'), '%', '\%'), '_', '\_') || '%')
    into pats
  from regexp_split_to_table(lower(q), ' ') as w
  where w <> '';

  -- Clients
  return query
    select 'client'::text, c.id, c.company_name::text,
           nullif(concat_ws(' · ', c.industry, c.email), '')::text, c.status::text,
           null::numeric, null::numeric, null::timestamptz, null::uuid, r.s
    from public.clients c
    cross join lateral (select greatest(
      public.search_rank(q, c.company_name),
      public.search_rank(q, c.email, false) * 0.9,
      public.search_rank(q, c.industry, false) * 0.8
    )::real as s) r
    where r.s >= min_rank
    order by r.s desc, c.company_name
    limit lim;

  -- Projects
  return query
    select 'project'::text, p.id, p.name::text, c.company_name::text, p.status::text,
           null::numeric, null::numeric, null::timestamptz, null::uuid, r.s
    from public.projects p
    left join public.clients c on c.id = p.client_id
    cross join lateral (select public.search_rank(q, p.name) as s) r
    where r.s >= min_rank
    order by r.s desc, p.name
    limit lim;

  -- Tasks — RLS plus an explicit privacy check: someone else's private
  -- ("Only me") or managers-only task never appears.
  return query
    select 'task'::text, t.id, t.title::text, c.company_name::text, t.status::text,
           null::numeric, null::numeric,
           case when t.due_date is null then null else ((t.due_date + time '12:00') at time zone 'Asia/Dubai') end,
           null::uuid, r.s
    from public.tasks t
    left join public.clients c on c.id = t.client_id
    cross join lateral (select public.search_rank(q, t.title) as s) r
    where r.s >= min_rank
      and public.can_see_task_row(t.visibility, t.created_by, t.assigned_to)
    order by r.s desc, t.due_date desc nulls last
    limit lim;

  -- Invoices & quotations — finance.read only (clients' own documents are
  -- never searched here: this search is staff-only).
  if admin or coalesce(public.has_permission(me, 'finance.read'), false) then
    return query
      select 'invoice'::text, i.id, i.invoice_number::text,
             nullif(concat_ws(' · ', c.company_name, i.subject), '')::text, i.status::text,
             i.total::numeric, greatest(coalesce(i.total, 0) - coalesce(i.amount_paid, 0), 0)::numeric,
             case when i.due_date is null then null else ((i.due_date + time '12:00') at time zone 'Asia/Dubai') end,
             null::uuid, r.s
      from public.invoices i
      left join public.clients c on c.id = i.client_id
      cross join lateral (select greatest(
        public.search_rank(q, i.invoice_number, false),
        public.search_rank(q, i.subject),
        public.search_rank(q, c.company_name) * 0.95
      )::real as s) r
      where r.s >= min_rank
      order by r.s desc, i.issue_date desc nulls last
      limit lim;

    return query
      select 'quotation'::text, x.id, x.quote_number::text,
             nullif(concat_ws(' · ', c.company_name, x.subject), '')::text, x.status::text,
             x.total::numeric, null::numeric,
             case when x.issue_date is null then null else ((x.issue_date + time '12:00') at time zone 'Asia/Dubai') end,
             null::uuid, r.s
      from public.quotations x
      left join public.clients c on c.id = x.client_id
      cross join lateral (select greatest(
        public.search_rank(q, x.quote_number, false),
        public.search_rank(q, x.subject),
        public.search_rank(q, c.company_name) * 0.95
      )::real as s) r
      where r.s >= min_rank
      order by r.s desc, x.issue_date desc nulls last
      limit lim;
  end if;

  -- Leads — CRM permission only.
  if admin or coalesce(public.has_permission(me, 'leads.read'), false) then
    return query
      select 'lead'::text, l.id, l.company_name::text, l.contact_name::text, l.status::text,
             l.estimated_value::numeric, null::numeric, null::timestamptz, null::uuid, r.s
      from public.leads l
      cross join lateral (select greatest(
        public.search_rank(q, l.company_name),
        public.search_rank(q, l.contact_name) * 0.95,
        public.search_rank(q, l.email, false) * 0.9
      )::real as s) r
      where r.s >= min_rank
      order by r.s desc, l.updated_at desc nulls last
      limit lim;
  end if;

  -- People (staff accounts) — team managers only.
  if admin or coalesce(public.has_permission(me, 'team.manage'), false) then
    return query
      select 'person'::text, pr.id, coalesce(nullif(btrim(pr.full_name), ''), pr.email, 'Someone')::text,
             nullif(concat_ws(' · ', pr.role, pr.email), '')::text,
             case when pr.archived_at is not null then 'archived' else null end::text,
             null::numeric, null::numeric, null::timestamptz, null::uuid, r.s
      from public.profiles pr
      cross join lateral (select greatest(
        public.search_rank(q, pr.full_name),
        public.search_rank(q, pr.email, false) * 0.9
      )::real as s) r
      where r.s >= min_rank
        and pr.role in ('owner', 'admin', 'manager', 'member', 'viewer')
      order by (pr.archived_at is not null), r.s desc, pr.full_name
      limit lim;
  end if;

  -- Chat messages — ONLY conversations the caller is a member of (public
  -- channels they never joined are left out), newest first.
  return query
    select 'message'::text, m.id,
           coalesce(
             nullif(btrim(ch.name), ''),
             (select string_agg(coalesce(nullif(btrim(op.full_name), ''), op.email), ', ' order by op.full_name)
                from public.chat_channel_members om
                join public.profiles op on op.id = om.user_id
               where om.channel_id = ch.id and om.user_id <> me),
             'Conversation'
           )::text,
           (case when m.sender_id = me then 'You' else coalesce(nullif(btrim(sp.full_name), ''), sp.email, 'Someone') end
             || ': ' ||
             case when sn.pos > 50 then '…' else '' end ||
             substr(m.body, greatest(sn.pos - 40, 1), 140) ||
             case when length(m.body) > greatest(sn.pos - 40, 1) + 139 then '…' else '' end)::text,
           null::text, null::numeric, null::numeric, m.created_at, m.channel_id,
           public.search_rank(q, m.body, false)
    from public.chat_messages m
    join public.chat_channel_members mm on mm.channel_id = m.channel_id and mm.user_id = me
    join public.chat_channels ch on ch.id = m.channel_id
    left join public.profiles sp on sp.id = m.sender_id
    cross join lateral (select greatest(strpos(lower(m.body), split_part(lower(q), ' ', 1)), 1) as pos) sn
    where m.deleted_at is null
      and m.body ilike pats[1]
      and m.body ilike all (pats)
      and public.chat_can_access_channel(m.channel_id)
    order by m.created_at desc
    limit lim;

  -- Files — one row per file (its latest version).
  return query
    select 'file'::text, f.id, f.name::text,
           nullif(concat_ws(' · ', f.category, c.company_name), '')::text, null::text,
           null::numeric, null::numeric, f.created_at, f.root, r.s
    from (
      select distinct on (coalesce(f0.root_file_id, f0.id))
             f0.id, f0.name, f0.category, f0.client_id, f0.created_at, coalesce(f0.root_file_id, f0.id) as root
      from public.files f0
      where public.search_rank(q, f0.name) >= min_rank
      order by coalesce(f0.root_file_id, f0.id), f0.version desc nulls last, f0.created_at desc
    ) f
    left join public.clients c on c.id = f.client_id
    cross join lateral (select public.search_rank(q, f.name) as s) r
    order by r.s desc, f.created_at desc
    limit lim;

  -- Documents (e-signature)
  return query
    select 'document'::text, d.id, d.title::text, c.company_name::text, d.status::text,
           null::numeric, null::numeric, d.created_at, null::uuid, r.s
    from public.signable_documents d
    left join public.clients c on c.id = d.client_id
    cross join lateral (select greatest(
      public.search_rank(q, d.title),
      public.search_rank(q, c.company_name) * 0.9
    )::real as s) r
    where r.s >= min_rank
    order by r.s desc, d.created_at desc
    limit lim;

  -- Contracts
  return query
    select 'contract'::text, k.id, k.title::text, c.company_name::text, k.status::text,
           k.value::numeric, null::numeric, k.created_at, null::uuid, r.s
    from public.contracts k
    left join public.clients c on c.id = k.client_id
    cross join lateral (select greatest(
      public.search_rank(q, k.title),
      public.search_rank(q, c.company_name) * 0.9
    )::real as s) r
    where r.s >= min_rank
    order by r.s desc, k.created_at desc
    limit lim;

  -- Knowledge base
  if admin
     or coalesce(public.has_permission(me, 'kb.read'), false)
     or coalesce(public.has_permission(me, 'kb.write'), false) then
    return query
      select 'article'::text, a.id, a.title::text, a.category::text, a.status::text,
             null::numeric, null::numeric, a.updated_at, null::uuid, r.s
      from public.kb_articles a
      cross join lateral (select greatest(
        public.search_rank(q, a.title),
        public.search_rank(q, a.category, false) * 0.8,
        case when a.content ilike all (pats) then 0.6 else 0 end
      )::real as s) r
      where r.s >= min_rank
      order by r.s desc, a.updated_at desc
      limit lim;
  end if;

  -- Meetings
  return query
    select 'meeting'::text, mt.id, mt.title::text, c.company_name::text, mt.status::text,
           null::numeric, null::numeric, mt.start_time, null::uuid, r.s
    from public.meetings mt
    left join public.clients c on c.id = mt.client_id
    cross join lateral (select public.search_rank(q, mt.title) as s) r
    where r.s >= min_rank
    order by r.s desc, mt.start_time desc
    limit lim;
end;
$$;

revoke all on function public.search_everything(text, int) from public, anon;
grant execute on function public.search_everything(text, int) to authenticated, service_role;

select 'Speed & polish migration complete' as status;
