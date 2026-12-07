-- Close the remaining 2026-07 security-audit gaps (additive, idempotent).
--  1. Invoices / quotations get a secret link code (public_token). The public
--     print pages and API now need it (or a signed-in user who can see the row).
--  2. Clients never see DRAFT invoices / quotations (or their line items).
--  3. Clients read their company + content posts through safe portal views that
--     leave out internal fields (clients.notes, drive folder, auto-invoice flag;
--     content_items.manager_comment / manager ids). Direct reads of the base
--     tables are blocked for the client role; staff are unaffected.
--  4. Clients lose direct read of campaign_reports (they use the public report
--     link, which is served by the server) — hides internal_notes.

-- 1. Secret link codes ------------------------------------------------------
alter table public.invoices   add column if not exists public_token text;
alter table public.quotations add column if not exists public_token text;
update public.invoices   set public_token = encode(extensions.gen_random_bytes(18), 'hex') where public_token is null;
update public.quotations set public_token = encode(extensions.gen_random_bytes(18), 'hex') where public_token is null;
alter table public.invoices   alter column public_token set default encode(extensions.gen_random_bytes(18), 'hex');
alter table public.quotations alter column public_token set default encode(extensions.gen_random_bytes(18), 'hex');
alter table public.invoices   alter column public_token set not null;
alter table public.quotations alter column public_token set not null;
create unique index if not exists invoices_public_token_key   on public.invoices (public_token);
create unique index if not exists quotations_public_token_key on public.quotations (public_token);

-- 2. No drafts for clients --------------------------------------------------
drop policy if exists "client portal: no draft invoices" on public.invoices;
create policy "client portal: no draft invoices" on public.invoices as restrictive for select to authenticated
  using (coalesce(public.my_role(), '') <> 'client' or status <> 'draft');
drop policy if exists "client portal: no draft quotations" on public.quotations;
create policy "client portal: no draft quotations" on public.quotations as restrictive for select to authenticated
  using (coalesce(public.my_role(), '') <> 'client' or status <> 'draft');
drop policy if exists "client portal: no draft invoice items" on public.invoice_items;
create policy "client portal: no draft invoice items" on public.invoice_items as restrictive for select to authenticated
  using (coalesce(public.my_role(), '') <> 'client'
         or exists (select 1 from public.invoices i where i.id = invoice_id and i.status <> 'draft'));
drop policy if exists "client portal: no draft quotation items" on public.quotation_items;
create policy "client portal: no draft quotation items" on public.quotation_items as restrictive for select to authenticated
  using (coalesce(public.my_role(), '') <> 'client'
         or exists (select 1 from public.quotations q where q.id = quotation_id and q.status <> 'draft'));

-- 3. Safe portal views ------------------------------------------------------
create or replace view public.portal_clients with (security_barrier = true) as
  select c.id, c.company_name, c.industry, c.status, c.website, c.email, c.phone, c.address,
         c.contact_person, c.monthly_retainer, c.portal_enabled, c.portal_show_ad_results,
         c.account_manager_id, c.created_at, c.updated_at
    from public.clients c
   where c.id in (select public.my_client_ids());

create or replace view public.portal_content_items with (security_barrier = true) as
  select ci.id, ci.client_id, ci.project_id, ci.title, ci.description, ci.file_url, ci.status,
         ci.client_comment, ci.client_decided_at, ci.created_at, ci.updated_at, ci.deliverable_type,
         ci.scheduled_for, ci.platform, ci.media_type, ci.media_urls, ci.thumbnail_url
    from public.content_items ci
    join public.clients c on c.id = ci.client_id
   where ci.status in ('pending_client', 'client_approved', 'client_declined')
     and ci.client_id in (select public.my_client_ids())
     and coalesce(c.portal_enabled, true);

revoke all on public.portal_clients, public.portal_content_items from public, anon;
grant select on public.portal_clients, public.portal_content_items to authenticated;

drop policy if exists "client portal: use portal_clients" on public.clients;
create policy "client portal: use portal_clients" on public.clients as restrictive for select to authenticated
  using (coalesce(public.my_role(), '') <> 'client');
drop policy if exists "client portal: use portal_content_items" on public.content_items;
create policy "client portal: use portal_content_items" on public.content_items as restrictive for select to authenticated
  using (coalesce(public.my_role(), '') <> 'client');

-- 4. Campaign reports: clients use the public report link only ---------------
drop policy if exists "campaign reports client read" on public.campaign_reports;

notify pgrst, 'reload schema';
select 'audit gaps closed' as status;
