-- Brand library: files can be tagged 'brand' (logos, fonts, guidelines).
-- Additive: widens the allowed categories; existing rows are unaffected.
-- APPLIED in production 2026-12-30 via the dashboard SQL editor.
do $$ declare c text; begin
  for c in select conname from pg_constraint where conrelid='public.files'::regclass and contype='c' and pg_get_constraintdef(oid) ilike '%category%' loop
    execute format('alter table public.files drop constraint %I', c);
  end loop;
end $$;
alter table public.files add constraint files_category_check
  check (category in ('brand','contract','creative','report','invoice','other'));
