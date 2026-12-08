begin;
select plan(24);

-- Setup runs without a JWT, like the worker and the service role.
insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at, is_sso_user, is_anonymous)
select id::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', email, '', now(), '{}', '{}', now(), now(), false, false
from (values
  ('ad100000-0000-0000-0000-000000000001', 'audit-admin@example.test'),
  ('ad100000-0000-0000-0000-000000000002', 'audit-member@example.test'),
  ('ad100000-0000-0000-0000-000000000003', 'audit-new@example.test'),
  ('ad100000-0000-0000-0000-000000000004', 'audit-viewer@example.test')
) as users(id, email);
insert into public.organizations (id, name, slug) values ('ad200000-0000-0000-0000-000000000001', 'Audit Org', 'audit-org');
insert into public.organization_members (id, organization_id, user_id, role) values
  ('ad600000-0000-0000-0000-000000000001', 'ad200000-0000-0000-0000-000000000001', 'ad100000-0000-0000-0000-000000000001', 'admin'),
  ('ad600000-0000-0000-0000-000000000002', 'ad200000-0000-0000-0000-000000000001', 'ad100000-0000-0000-0000-000000000002', 'member'),
  ('ad600000-0000-0000-0000-000000000004', 'ad200000-0000-0000-0000-000000000001', 'ad100000-0000-0000-0000-000000000004', 'viewer');
insert into public.workspaces (id, organization_id, name, created_by) values
  ('ad300000-0000-0000-0000-000000000001', 'ad200000-0000-0000-0000-000000000001', 'Audit WS 1', 'ad100000-0000-0000-0000-000000000001'),
  ('ad300000-0000-0000-0000-000000000002', 'ad200000-0000-0000-0000-000000000001', 'Audit WS 2', 'ad100000-0000-0000-0000-000000000001');

create temporary view audit as
  select action, entity_id, user_id, metadata from public.audit_logs
  where organization_id = 'ad200000-0000-0000-0000-000000000001';

select is(
  (select count(*)::integer from audit where action = 'member.added' and user_id is null and metadata ->> 'source' = 'system'),
  3, 'memberships added without a JWT are logged as system changes');

-- Uploads ------------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"ad100000-0000-0000-0000-000000000002","role":"authenticated"}', true);
insert into public.documents (id, organization_id, workspace_id, uploaded_by, file_name, mime_type, storage_path, size_bytes, checksum)
values ('ad400000-0000-0000-0000-000000000001', 'ad200000-0000-0000-0000-000000000001', 'ad300000-0000-0000-0000-000000000001', auth.uid(), 'q3.csv', 'text/csv',
  'ad200000-0000-0000-0000-000000000001/ad300000-0000-0000-0000-000000000001/ad400000-0000-0000-0000-000000000001/q3.csv', 120, repeat('a', 64));
select is((select count(*)::integer from public.audit_logs), 0, 'members cannot read the audit log');
reset role;
select set_config('request.jwt.claims', '', true);

select is(
  (select user_id::text || ':' || (metadata ->> 'file_name') || ':' || (metadata ->> 'source') from audit
   where action = 'document.uploaded' and entity_id = 'ad400000-0000-0000-0000-000000000001'),
  'ad100000-0000-0000-0000-000000000002:q3.csv:user', 'an upload is logged with its uploader and file name');
select is(
  (select count(*)::integer from audit where entity_id = 'ad400000-0000-0000-0000-000000000001'),
  1, 'queueing a new upload adds no entry of its own');

-- Processing by the worker -------------------------------------------------------------
update public.documents set processing_status = 'processing' where id = 'ad400000-0000-0000-0000-000000000001';
update public.documents set processing_status = 'indexed' where id = 'ad400000-0000-0000-0000-000000000001';
select is(
  (select count(*)::integer from audit where entity_id = 'ad400000-0000-0000-0000-000000000001' and action = 'document.indexed'
     and user_id is null and metadata ->> 'source' = 'system' and metadata ->> 'previous_status' = 'processing'),
  1, 'indexing by the worker is logged as a system change');
select is(
  (select count(*)::integer from audit where entity_id = 'ad400000-0000-0000-0000-000000000001'),
  2, 'intermediate processing states are not logged');
update public.documents set processing_status = 'indexed' where id = 'ad400000-0000-0000-0000-000000000001';
select is(
  (select count(*)::integer from audit where entity_id = 'ad400000-0000-0000-0000-000000000001'),
  2, 'rewriting the same status is not logged');

insert into public.documents (id, organization_id, workspace_id, uploaded_by, file_name, mime_type, storage_path, size_bytes, checksum)
values ('ad400000-0000-0000-0000-000000000002', 'ad200000-0000-0000-0000-000000000001', 'ad300000-0000-0000-0000-000000000001',
  'ad100000-0000-0000-0000-000000000002', 'broken.pdf', 'application/pdf',
  'ad200000-0000-0000-0000-000000000001/ad300000-0000-0000-0000-000000000001/ad400000-0000-0000-0000-000000000002/broken.pdf', 50, repeat('b', 64));
select is(
  (select user_id::text from audit where action = 'document.uploaded' and entity_id = 'ad400000-0000-0000-0000-000000000002'),
  'ad100000-0000-0000-0000-000000000002', 'an upload without a JWT is attributed to its uploader');
update public.documents set processing_status = 'failed', processing_error = 'The PDF has no text layer.'
where id = 'ad400000-0000-0000-0000-000000000002';
select is(
  (select metadata ->> 'error' from audit where action = 'document.processing_failed' and entity_id = 'ad400000-0000-0000-0000-000000000002'),
  'The PDF has no text layer.', 'a processing failure is logged with its error');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"ad100000-0000-0000-0000-000000000002","role":"authenticated"}', true);
select public.retry_document_processing('ad400000-0000-0000-0000-000000000002');
reset role;
select set_config('request.jwt.claims', '', true);
select is(
  (select user_id::text from audit where action = 'document.retry_requested' and entity_id = 'ad400000-0000-0000-0000-000000000002'),
  'ad100000-0000-0000-0000-000000000002', 'a retry is logged with the member who requested it');

insert into public.documents (id, organization_id, workspace_id, uploaded_by, file_name, mime_type, storage_path, size_bytes, checksum)
values ('ad400000-0000-0000-0000-000000000003', 'ad200000-0000-0000-0000-000000000001', 'ad300000-0000-0000-0000-000000000002',
  'ad100000-0000-0000-0000-000000000001', 'notes.md', 'text/markdown',
  'ad200000-0000-0000-0000-000000000001/ad300000-0000-0000-0000-000000000002/ad400000-0000-0000-0000-000000000003/notes.md', 30, repeat('c', 64));

-- Role and membership changes by an admin ----------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"ad100000-0000-0000-0000-000000000001","role":"authenticated"}', true);
update public.organization_members set role = 'viewer' where id = 'ad600000-0000-0000-0000-000000000002';
update public.organization_members set role = 'viewer' where id = 'ad600000-0000-0000-0000-000000000002';
insert into public.organization_members (id, organization_id, user_id, role)
values ('ad600000-0000-0000-0000-000000000003', 'ad200000-0000-0000-0000-000000000001', 'ad100000-0000-0000-0000-000000000003', 'member');
delete from public.organization_members where id = 'ad600000-0000-0000-0000-000000000003';
delete from public.documents where id = 'ad400000-0000-0000-0000-000000000001';
delete from public.workspaces where id = 'ad300000-0000-0000-0000-000000000002';
select ok((select count(*) from public.audit_logs) > 0, 'admins can read the audit log');

-- The log is append-only ---------------------------------------------------------------
select throws_ok($$ update public.audit_logs set action = 'x' where organization_id = 'ad200000-0000-0000-0000-000000000001' $$,
  '42501', null, 'admins cannot edit audit entries');
select throws_ok($$ delete from public.audit_logs where organization_id = 'ad200000-0000-0000-0000-000000000001' $$,
  '42501', null, 'admins cannot delete audit entries');
reset role;
select set_config('request.jwt.claims', '', true);


select is(
  (select user_id::text || ':' || (metadata ->> 'member_user_id') || ':' || (metadata ->> 'previous_role') || '→' || (metadata ->> 'role')
   from audit where action = 'member.role_changed'),
  'ad100000-0000-0000-0000-000000000001:ad100000-0000-0000-0000-000000000002:member→viewer',
  'a role change is logged once, with the admin, the member, and both roles');
select is(
  (select count(*)::integer from audit where entity_id = 'ad600000-0000-0000-0000-000000000003'
     and action in ('member.added', 'member.removed') and user_id = 'ad100000-0000-0000-0000-000000000001'),
  2, 'adding and removing a member are logged with the admin');
select is(
  (select (metadata ->> 'via_cascade') || ':' || (metadata ->> 'file_name') from audit
   where action = 'document.deleted' and entity_id = 'ad400000-0000-0000-0000-000000000001'),
  'false:q3.csv', 'a document deletion is logged with its file name');
select is(
  (select user_id::text || ':' || (metadata ->> 'via_cascade') from audit
   where action = 'document.deleted' and entity_id = 'ad400000-0000-0000-0000-000000000003'),
  'ad100000-0000-0000-0000-000000000001:true', 'documents removed with their workspace are logged as a cascade');
select throws_ok($$ update public.audit_logs set action = 'x' where organization_id = 'ad200000-0000-0000-0000-000000000001' $$,
  '42501', 'Audit log entries are append-only.', 'even the table owner cannot edit audit entries');
select throws_ok($$ delete from public.audit_logs where organization_id = 'ad200000-0000-0000-0000-000000000001' $$,
  '42501', 'Audit log entries are append-only.', 'even the table owner cannot delete audit entries directly');
select ok(not has_table_privilege('service_role', 'public.audit_logs', 'TRUNCATE'), 'the service role cannot truncate the log');
select ok(not has_table_privilege('service_role', 'public.audit_logs', 'UPDATE'), 'the service role cannot update the log');

-- Deleting a user keeps their removal on record ----------------------------------------
delete from auth.users where id = 'ad100000-0000-0000-0000-000000000004';
select is(
  (select coalesce(user_id::text, 'system') || ':' || (metadata ->> 'member_user_id') || ':' || (metadata ->> 'via_cascade')
   from audit where action = 'member.removed' and entity_id = 'ad600000-0000-0000-0000-000000000004'),
  'system:ad100000-0000-0000-0000-000000000004:true', 'a deleted user''s membership removal is logged');

-- Deleting the organization removes its log with it ------------------------------------
select lives_ok($$ delete from public.organizations where id = 'ad200000-0000-0000-0000-000000000001' $$,
  'an organization with documents, members, and audit entries can be deleted');
select is((select count(*)::integer from public.audit_logs where organization_id = 'ad200000-0000-0000-0000-000000000001'), 0,
  'the organization''s audit log is deleted with it');

select * from finish();
rollback;
