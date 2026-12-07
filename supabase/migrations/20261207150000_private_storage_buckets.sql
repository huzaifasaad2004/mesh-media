-- Security audit (2026-12): make the file buckets that hold client / finance
-- documents PRIVATE. Files are now opened through the website's gatekeeper
-- (/api/storage/<bucket>/<path>), which checks the caller's session or a
-- signer/contractor link code, then hands out a 5-minute signed link.
-- Avatars stay public. Additive / idempotent: only link text is rewritten.

do $$
declare
  pat constant text := '^https?://[^/]+/storage/v1/object/public/(receipts|signable-documents|client-reports|project-files)/';
  rep constant text := 'https://www.m3m.ae/api/storage/\1/';
  t record;
begin
  for t in
    select * from (values
      ('client_reports', 'pdf_url'),
      ('signable_documents', 'file_url'),
      ('signable_documents', 'merged_file_url'),
      ('signable_documents', 'completion_certificate_url'),
      ('expenses', 'receipt_url'),
      ('files', 'drive_url'),
      ('content_items', 'file_url'),
      ('content_items', 'thumbnail_url'),
      ('media_tags', 'media_url'),
      ('media_tags', 'thumbnail_url')
    ) v(tbl, col)
  loop
    if exists (select 1 from information_schema.columns
               where table_schema = 'public' and table_name = t.tbl and column_name = t.col) then
      execute format('update public.%I set %I = regexp_replace(%I, %L, %L) where %I ~ %L',
                     t.tbl, t.col, t.col, pat, rep, t.col, pat);
    end if;
  end loop;
end $$;

update storage.buckets set public = false
 where id in ('receipts', 'signable-documents', 'client-reports', 'project-files');

select id, public from storage.buckets order by id;
