-- Content versions: when a post's media is replaced, the old media is kept as
-- a numbered version so the team and client can compare v1 / v2 side by side.
-- APPLIED in production 2026-12-30 (dashboard SQL editor); trigger verified with a rolled-back update.
-- Additive. Written only by the trigger (security definer); read by whoever
-- can see the post (staff via content_items RLS, clients via portal view).
create table if not exists public.content_item_versions (
  id uuid primary key default gen_random_uuid(),
  content_item_id uuid not null references public.content_items(id) on delete cascade,
  version int not null,
  file_url text,
  media_urls jsonb,
  media_type text,
  thumbnail_url text,
  replaced_at timestamptz not null default now(),
  replaced_by uuid references public.profiles(id) on delete set null,
  unique (content_item_id, version)
);
create index if not exists content_item_versions_item_idx on public.content_item_versions(content_item_id, version);

create or replace function public.keep_content_version() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.file_url is not null
     and (old.file_url is distinct from new.file_url or old.media_urls is distinct from new.media_urls) then
    insert into public.content_item_versions (content_item_id, version, file_url, media_urls, media_type, thumbnail_url, replaced_by)
    values (old.id,
            coalesce((select max(version) from public.content_item_versions where content_item_id = old.id), 0) + 1,
            old.file_url, old.media_urls, old.media_type, old.thumbnail_url, auth.uid());
  end if;
  return new;
end $$;

drop trigger if exists content_items_keep_version on public.content_items;
create trigger content_items_keep_version before update of file_url, media_urls on public.content_items
  for each row execute function public.keep_content_version();

alter table public.content_item_versions enable row level security;
drop policy if exists "versions read like the post" on public.content_item_versions;
create policy "versions read like the post" on public.content_item_versions for select to authenticated
  using (
    exists (select 1 from public.content_items ci where ci.id = content_item_id)
    or exists (select 1 from public.portal_content_items p where p.id = content_item_id)
  );
revoke all on public.content_item_versions from anon;
grant select on public.content_item_versions to authenticated;

notify pgrst, 'reload schema';
select 'content versions ready' as status;
