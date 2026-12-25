-- Uploads of files whose names contain spaces or non-ASCII characters failed.
--
-- The initial schema required storage_path = org/workspace/id/ || file_name. The
-- upload route keeps the original name in file_name but stores the object under an
-- ASCII key (storageKeyName), so the two differ for names such as
-- "Звіт за Q3 (final).pdf" and the insert was rejected with 23514.
--
-- documents_storage_path_scope (202611120001) still keeps every path under the
-- row's own organization, workspace and document id, and rejects "..". That is
-- the tenant boundary; matching the display name never was.

alter table public.documents drop constraint documents_check;
