-- ═══════════════════════════════════════════════════════════════════
-- Task privacy ("Only me" / "Me + managers" / "Everyone on the team")
-- + privacy-audit hardening (2026-12-05).
--
-- Safe on live data:
--   • Idempotent — every object is dropped-if-exists / created-or-replaced.
--   • Additive — every existing task becomes visibility = 'team', which is
--     exactly today's behaviour. New rules are RESTRICTIVE policies (they
--     can only narrow access, AND-ed with the existing permissive ones) or
--     BEFORE-UPDATE guards that ignore server-side (service-role) writes.
--   • No data is deleted except stale AI-search rows for non-team tasks
--     (there are none yet, since every task starts as 'team').
--
-- Apply BEFORE deploying the matching website/app code (the code reads
-- and writes tasks.visibility).
-- ═══════════════════════════════════════════════════════════════════

-- ─── 1. tasks.visibility ────────────────────────────────────────────
alter table public.tasks
  add column if not exists visibility text not null default 'team';

alter table public.tasks drop constraint if exists tasks_visibility_check;
alter table public.tasks
  add constraint tasks_visibility_check check (visibility in ('private', 'managers', 'team'));

-- A private task is for yourself: it must have a creator, and can only be
-- assigned to that creator (or to nobody).
alter table public.tasks drop constraint if exists tasks_private_is_personal_check;
alter table public.tasks
  add constraint tasks_private_is_personal_check check (
    visibility <> 'private'
    or (created_by is not null and (assigned_to is null or assigned_to = created_by))
  );

create index if not exists tasks_visibility_idx on public.tasks (visibility) where visibility <> 'team';
create index if not exists tasks_created_by_idx on public.tasks (created_by);

-- ─── 2. Visibility helpers ──────────────────────────────────────────
-- Row-level rule, evaluated as the caller:
--   team     → whoever could see the task before (other policies decide)
--   managers → creator, assignee, owner/admin/manager
--   private  → creator (and the assignee, who by constraint IS the creator)
create or replace function public.can_see_task_row(p_visibility text, p_created_by uuid, p_assigned_to uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select
    coalesce(p_visibility, 'team') = 'team'
    or (auth.uid() is not null and (auth.uid() = p_created_by or auth.uid() = p_assigned_to))
    or (p_visibility = 'managers' and coalesce(public.my_role() in ('owner', 'admin', 'manager'), false))
$$;

-- By id, for child tables (comments, attachments, AI-search rows).
create or replace function public.can_see_task(p_task_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.tasks t
    where t.id = p_task_id
      and public.can_see_task_row(t.visibility, t.created_by, t.assigned_to)
  )
$$;

revoke all on function public.can_see_task_row(text, uuid, uuid) from public, anon;
revoke all on function public.can_see_task(uuid) from public, anon;
grant execute on function public.can_see_task_row(text, uuid, uuid) to authenticated;
grant execute on function public.can_see_task(uuid) to authenticated;

-- ─── 3. tasks RLS ───────────────────────────────────────────────────
-- RESTRICTIVE: no matter what any other (permissive) policy says, a
-- private/managers task is hidden from everyone outside its audience —
-- including the owner/admins for someone else's private task.
drop policy if exists "tasks visibility read" on public.tasks;
create policy "tasks visibility read" on public.tasks
  as restrictive for select to authenticated
  using (public.can_see_task_row(visibility, created_by, assigned_to));

drop policy if exists "tasks visibility update" on public.tasks;
create policy "tasks visibility update" on public.tasks
  as restrictive for update to authenticated
  using (public.can_see_task_row(visibility, created_by, assigned_to))
  with check (public.can_see_task_row(visibility, created_by, assigned_to));

drop policy if exists "tasks visibility delete" on public.tasks;
create policy "tasks visibility delete" on public.tasks
  as restrictive for delete to authenticated
  using (public.can_see_task_row(visibility, created_by, assigned_to));

-- Nobody may create a non-team task on someone else's behalf.
drop policy if exists "tasks visibility insert" on public.tasks;
create policy "tasks visibility insert" on public.tasks
  as restrictive for insert to authenticated
  with check (visibility = 'team' or created_by = auth.uid());

-- PERMISSIVE: any working team member (not viewers/clients/contractors)
-- may create and manage their OWN to-dos — assigned to themselves or to
-- nobody. Non-managers can't attach a client/project to them, so a
-- self-made task can never widen what client data they can see.
-- You can always see tasks you created (members previously only saw tasks
-- assigned to them).
drop policy if exists "tasks read own" on public.tasks;
create policy "tasks read own" on public.tasks
  for select to authenticated
  using (public.is_staff() and created_by = auth.uid());

drop policy if exists "tasks insert own" on public.tasks;
create policy "tasks insert own" on public.tasks
  for insert to authenticated
  with check (
    public.can_write_ops()
    and created_by = auth.uid()
    and (assigned_to is null or assigned_to = auth.uid())
    and (public.can_manage_tasks() or (client_id is null and project_id is null))
  );

drop policy if exists "tasks update own" on public.tasks;
create policy "tasks update own" on public.tasks
  for update to authenticated
  using (
    public.can_write_ops()
    and created_by = auth.uid()
    and (assigned_to is null or assigned_to = auth.uid())
  )
  with check (
    created_by = auth.uid()
    and (assigned_to is null or assigned_to = auth.uid())
    and (public.can_manage_tasks() or (client_id is null and project_id is null))
  );

drop policy if exists "tasks delete own" on public.tasks;
create policy "tasks delete own" on public.tasks
  for delete to authenticated
  using (
    public.can_write_ops()
    and created_by = auth.uid()
    and (assigned_to is null or assigned_to = auth.uid())
  );

-- Guard for direct (non-server) writes. auth.uid() is null for the
-- website's own service-role writes, which enforce these rules in code.
--  • Only a task's creator may change who can see it (admins may set it on
--    old tasks that have no recorded creator).
--  • A member updating a task someone else gave them may only change its
--    status — previously they could repoint client_id/project_id via the
--    API directly and so grant themselves access to another client.
create or replace function public.guard_task_direct_writes()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then
    return new;
  end if;

  if new.visibility is distinct from old.visibility
     and old.created_by is distinct from auth.uid()
     and not (old.created_by is null and public.is_admin()) then
    raise exception 'Only the person who created this task can change who can see it';
  end if;

  if public.can_manage_tasks() then
    return new;
  end if;

  if old.created_by = auth.uid() and (old.assigned_to is null or old.assigned_to = auth.uid()) then
    return new; -- their own to-do; RLS WITH CHECK keeps it personal
  end if;

  if (to_jsonb(new) - 'status' - 'updated_at') is distinct from (to_jsonb(old) - 'status' - 'updated_at') then
    raise exception 'You can only change the status of a task assigned to you';
  end if;
  return new;
end;
$$;

drop trigger if exists guard_task_direct_writes on public.tasks;
create trigger guard_task_direct_writes
  before update on public.tasks
  for each row execute function public.guard_task_direct_writes();

-- ─── 4. Task child tables follow the task's visibility ─────────────
drop policy if exists "task comments visibility" on public.task_comments;
create policy "task comments visibility" on public.task_comments
  as restrictive for all to authenticated
  using (public.can_see_task(task_id))
  with check (public.can_see_task(task_id));

drop policy if exists "task attachments visibility" on public.task_attachments;
create policy "task attachments visibility" on public.task_attachments
  as restrictive for all to authenticated
  using (public.can_see_task(task_id))
  with check (public.can_see_task(task_id));

-- Time entries stay readable (hours matter for payroll/workload) — the
-- linked task's title is hidden automatically because joins to tasks go
-- through the tasks policies above.

-- ─── 5. AI-search rows (embeddings) ─────────────────────────────────
-- Audit finding: client-portal users could read the full text of internal
-- client notes and tasks for their company straight from this table, and
-- members could read every KB article and every client-less task. Staff
-- only from now on; members only for their assigned clients; task rows
-- follow task visibility.
drop policy if exists "embeddings privacy" on public.embeddings;
create policy "embeddings privacy" on public.embeddings
  as restrictive for select to authenticated
  using (
    (
      public.my_role() in ('owner', 'admin', 'manager', 'viewer')
      or (
        public.my_role() = 'member'
        and (
          (entity_type in ('client', 'project', 'task', 'client_note')
            and client_id in (select public.my_assigned_client_ids()))
          or (entity_type = 'kb_article' and public.has_permission((select auth.uid()), 'kb.read'))
        )
      )
    )
    and (entity_type <> 'task' or public.can_see_task(entity_id))
  );

-- The nightly job only indexes team-visible tasks from now on; clear any
-- rows for tasks that are no longer team-visible.
delete from public.embeddings e
using public.tasks t
where e.entity_type = 'task' and e.entity_id = t.id and t.visibility <> 'team';

-- ─── 6. Profiles: block self-service changes to identity columns ────
-- Audit finding: a user could change their own profiles.email, which the
-- e-signature flow and member document scoping trusted → read other
-- people's documents / sign as someone else. archived_at could also be
-- cleared by the archived user. Server-side writes (auth.uid() null) and
-- admins are unaffected.
create or replace function public.guard_profile_privileged_cols()
returns trigger as $$
begin
  if auth.uid() is not null and not public.is_admin() then
    if new.role is distinct from old.role then
      raise exception 'Not allowed to change role';
    end if;
    if new.id is distinct from old.id
       or new.email is distinct from old.email
       or new.archived_at is distinct from old.archived_at then
      raise exception 'Not allowed to change these profile fields';
    end if;
  end if;
  return new;
end;
$$ language plpgsql security definer set search_path = public;

drop trigger if exists guard_profile_role on public.profiles;
create trigger guard_profile_role
  before update on public.profiles
  for each row execute function public.guard_profile_privileged_cols();

-- ─── 7. New accounts never pick their own role ──────────────────────
-- Audit finding: handle_new_user trusted raw_user_meta_data->>'role',
-- which whoever signs up controls (data: { role: 'owner' }). Every app
-- flow (team invite, client invite, contractor login) sets the role
-- afterwards with the server key, so new rows now start as the
-- least-privileged role. app_metadata can only be set server-side.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, email, full_name, role)
  values (
    new.id,
    new.email,
    coalesce(new.raw_user_meta_data->>'full_name', split_part(new.email, '@', 1)),
    coalesce(new.raw_app_meta_data->>'role', 'client')
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

-- ─── 8. Signing-link tokens are never readable with a user session ──
-- Audit finding: staff could read every recipient's sign_token (a no-login
-- signing link) and sign as the client. The app only reads it server-side.
revoke select on public.document_recipients from anon, authenticated;
grant select (id, document_id, name, email, role, ip_address, notified_at, signed_at, created_at)
  on public.document_recipients to authenticated;

-- ─── 9. Members can't grant themselves access to other clients ──────
-- Audit finding: project_members / projects / files had write policies of
-- can_write_ops() with no further check, so a member could add themselves
-- to any project (→ see that client's data), repoint a project's client,
-- or flip an internal file into a client's portal. Every app write to these
-- tables goes through server routes (service role), so these only stop
-- direct API abuse.
do $$
declare
  t text;
begin
  foreach t in array array['project_members', 'projects', 'files'] loop
    execute format('drop policy if exists "managers write (privacy)" on public.%I', t);
    execute format('drop policy if exists "managers insert (privacy)" on public.%I', t);
    execute format('drop policy if exists "managers update (privacy)" on public.%I', t);
    execute format('drop policy if exists "managers delete (privacy)" on public.%I', t);
    execute format($p$create policy "managers insert (privacy)" on public.%I as restrictive for insert to authenticated
      with check (coalesce(public.my_role() in ('owner','admin','manager'), false))$p$, t);
    execute format($p$create policy "managers update (privacy)" on public.%I as restrictive for update to authenticated
      using (coalesce(public.my_role() in ('owner','admin','manager'), false))
      with check (coalesce(public.my_role() in ('owner','admin','manager'), false))$p$, t);
    execute format($p$create policy "managers delete (privacy)" on public.%I as restrictive for delete to authenticated
      using (coalesce(public.my_role() in ('owner','admin','manager'), false))$p$, t);
  end loop;
end $$;

-- ─── 10. Contractor uploads are not visible to every staff member ───
-- Audit finding: contractor files have client_id null, and members can read
-- every client-less file. Now: admins and holders of contractors.read (the
-- contractor portal reads its own files server-side).
drop policy if exists "contractor files privacy" on public.files;
create policy "contractor files privacy" on public.files
  as restrictive for select to authenticated
  using (
    contractor_id is null
    or public.is_admin()
    or public.has_permission((select auth.uid()), 'contractors.read')
  );

-- ─── 11. Finance reads follow the real finance.read permission ──────
-- Audit finding: phase20 took finance.read away from managers, but the
-- "finance write" FOR ALL policies still let managers read every invoice,
-- quotation, payment and expense directly (e.g. the phone app reads
-- invoices straight from the database). Client-portal users keep seeing
-- their own company's documents.
do $$
begin
  drop policy if exists "finance read gate (privacy)" on public.invoices;
  create policy "finance read gate (privacy)" on public.invoices
    as restrictive for select to authenticated
    using (
      public.is_admin()
      or public.has_permission((select auth.uid()), 'finance.read')
      or client_id in (select public.my_client_ids())
    );

  drop policy if exists "finance read gate (privacy)" on public.invoice_items;
  create policy "finance read gate (privacy)" on public.invoice_items
    as restrictive for select to authenticated
    using (
      public.is_admin()
      or public.has_permission((select auth.uid()), 'finance.read')
      or invoice_id in (select i.id from public.invoices i where i.client_id in (select public.my_client_ids()))
    );

  drop policy if exists "finance read gate (privacy)" on public.invoice_payments;
  create policy "finance read gate (privacy)" on public.invoice_payments
    as restrictive for select to authenticated
    using (
      public.is_admin()
      or public.has_permission((select auth.uid()), 'finance.read')
      or invoice_id in (select i.id from public.invoices i where i.client_id in (select public.my_client_ids()))
    );

  drop policy if exists "finance read gate (privacy)" on public.quotations;
  create policy "finance read gate (privacy)" on public.quotations
    as restrictive for select to authenticated
    using (
      public.is_admin()
      or public.has_permission((select auth.uid()), 'finance.read')
      or client_id in (select public.my_client_ids())
    );

  drop policy if exists "finance read gate (privacy)" on public.quotation_items;
  create policy "finance read gate (privacy)" on public.quotation_items
    as restrictive for select to authenticated
    using (
      public.is_admin()
      or public.has_permission((select auth.uid()), 'finance.read')
      or quotation_id in (select q.id from public.quotations q where q.client_id in (select public.my_client_ids()))
    );

  drop policy if exists "finance read gate (privacy)" on public.expenses;
  create policy "finance read gate (privacy)" on public.expenses
    as restrictive for select to authenticated
    using (
      public.is_admin()
      or public.has_permission((select auth.uid()), 'finance.read')
    );
end $$;

-- ─── 12. has_permission() can't be used to probe other people ───────
-- It was callable by anyone (even signed-out) for any user id. RLS always
-- calls it with the caller's own id; the server (service role / SQL
-- editor) has no auth.uid() and keeps full answers; admins too.
create or replace function public.has_permission(uid uuid, perm text)
returns boolean language sql stable security definer set search_path = public as $$
  select case
    when (auth.uid() is null and coalesce(auth.role(), '') <> 'anon')
         or uid = auth.uid()
         or public.is_admin()
      then coalesce(
        (select granted from public.user_permissions where user_id = uid and permission = perm),
        exists (
          select 1 from public.role_permissions rp
          join public.profiles p on p.role = rp.role
          where p.id = uid and rp.permission = perm
        ),
        false
      )
    else false
  end
$$;

select 'Task privacy + security hardening migration complete' as status;
