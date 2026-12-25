-- A document's storage_path is its own prefix plus one plain file name.
--
-- The previous rule (202611120001) only rejected a literal "..". Storage clients
-- put the path into a request URL unencoded, where "%2e%2e", "\" or "?" change
-- which URL is requested. The worker downloads with the service role key, so a
-- member could plant such a path through PostgREST and have the worker index data
-- of other tenants. The key the upload route builds (storageKeyName) only contains
-- the characters allowed here.
--
-- Existing rows are validated; a failure here means a row needs investigating.

alter table public.documents drop constraint documents_storage_path_scope;

alter table public.documents add constraint documents_storage_path_scope check (
  starts_with(storage_path, organization_id::text || '/' || workspace_id::text || '/' || id::text || '/')
  and substr(storage_path, length(organization_id::text || '/' || workspace_id::text || '/' || id::text || '/') + 1)
    ~ '^[A-Za-z0-9_.-]+$'
  and storage_path !~ '/\.\.?$'
);
