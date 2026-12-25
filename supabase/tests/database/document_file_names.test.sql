begin;
select plan(17);

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at, is_sso_user, is_anonymous)
select id::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', email, '', now(), '{}', '{}', now(), now(), false, false
from (values
  ('f7100000-0000-0000-0000-000000000001', 'names-member@example.test'),
  ('f7100000-0000-0000-0000-000000000002', 'names-viewer@example.test'),
  ('f7100000-0000-0000-0000-000000000003', 'names-other-admin@example.test')
) as users(id, email);
insert into public.organizations (id, name, slug) values
  ('f7200000-0000-0000-0000-000000000001', 'Names Org', 'names-org'),
  ('f7200000-0000-0000-0000-000000000002', 'Other Names Org', 'other-names-org');
insert into public.organization_members (organization_id, user_id, role) values
  ('f7200000-0000-0000-0000-000000000001', 'f7100000-0000-0000-0000-000000000001', 'member'),
  ('f7200000-0000-0000-0000-000000000001', 'f7100000-0000-0000-0000-000000000002', 'viewer'),
  ('f7200000-0000-0000-0000-000000000002', 'f7100000-0000-0000-0000-000000000003', 'admin');
insert into public.workspaces (id, organization_id, name, created_by) values
  ('f7300000-0000-0000-0000-000000000001', 'f7200000-0000-0000-0000-000000000001', 'Names WS', 'f7100000-0000-0000-0000-000000000001'),
  ('f7300000-0000-0000-0000-000000000002', 'f7200000-0000-0000-0000-000000000002', 'Other Names WS', 'f7100000-0000-0000-0000-000000000003');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"f7100000-0000-0000-0000-000000000001","role":"authenticated"}', true);

-- The upload route keeps the original name and stores an ASCII object key.
select lives_ok($$
  insert into public.documents (id, organization_id, workspace_id, uploaded_by, file_name, mime_type, storage_path, size_bytes, checksum)
  values ('f7400000-0000-0000-0000-000000000001', 'f7200000-0000-0000-0000-000000000001', 'f7300000-0000-0000-0000-000000000001', auth.uid(),
    'Звіт за Q3 (final).pdf', 'application/pdf',
    'f7200000-0000-0000-0000-000000000001/f7300000-0000-0000-0000-000000000001/f7400000-0000-0000-0000-000000000001/_Q3_final_.pdf', 10, repeat('a', 64))
$$, 'a member can save a document whose name has spaces and Cyrillic letters');
select is((select file_name from public.documents where id = 'f7400000-0000-0000-0000-000000000001'), 'Звіт за Q3 (final).pdf',
  'the original file name is kept');

-- The tenant scope of storage_path still holds.
select throws_ok($$
  insert into public.documents (id, organization_id, workspace_id, uploaded_by, file_name, mime_type, storage_path, size_bytes, checksum)
  values ('f7400000-0000-0000-0000-000000000002', 'f7200000-0000-0000-0000-000000000001', 'f7300000-0000-0000-0000-000000000001', auth.uid(),
    'x y.pdf', 'application/pdf',
    'f7200000-0000-0000-0000-000000000002/f7300000-0000-0000-0000-000000000002/f7400000-0000-0000-0000-000000000002/x_y.pdf', 10, repeat('b', 64))
$$, '23514', null, 'a document still cannot point at another organization''s path');
select throws_ok($$
  insert into public.documents (id, organization_id, workspace_id, uploaded_by, file_name, mime_type, storage_path, size_bytes, checksum)
  values ('f7400000-0000-0000-0000-000000000003', 'f7200000-0000-0000-0000-000000000001', 'f7300000-0000-0000-0000-000000000001', auth.uid(),
    'x y.pdf', 'application/pdf',
    'f7200000-0000-0000-0000-000000000001/f7300000-0000-0000-0000-000000000001/f7400000-0000-0000-0000-000000000003/../x_y.pdf', 10, repeat('c', 64))
$$, '23514', null, 'a document path still cannot traverse');

-- The object key is one plain segment: storage clients put it into a URL unencoded,
-- where these forms climb out of the bucket or change the request.
create function pg_temp.save_with_key(p_key text) returns void language sql as $f$
  insert into public.documents (id, organization_id, workspace_id, uploaded_by, file_name, mime_type, storage_path, size_bytes, checksum)
  select d.id, 'f7200000-0000-0000-0000-000000000001', 'f7300000-0000-0000-0000-000000000001', auth.uid(), 'k.txt', 'text/plain',
    'f7200000-0000-0000-0000-000000000001/f7300000-0000-0000-0000-000000000001/' || d.id || '/' || p_key, 10, md5(p_key) || md5(p_key)
  from (select gen_random_uuid() as id) as d
$f$;
select throws_ok(format('select pg_temp.save_with_key(%L)', key), '23514', null, 'rejected object key: ' || label)
from (values
  ('%2e%2e/%2e%2e/rest/v1/documents', 'percent-encoded traversal'),
  ('.%2e/x.txt', 'half-encoded traversal'),
  (E'..\\x.txt', 'backslash'),
  ('x.txt?select=*', 'query string'),
  ('x.txt#y', 'fragment'),
  (E'.\t./x.txt', 'tab'),
  ('folder/x.txt', 'extra segment'),
  ('..', 'dot-dot'),
  ('.', 'dot')
) as keys(key, label);
select lives_ok($$ select pg_temp.save_with_key('Report_v1.2-final..csv') $$, 'dots, dashes and underscores are allowed');

select set_config('request.jwt.claims', '{"sub":"f7100000-0000-0000-0000-000000000002","role":"authenticated"}', true);
select throws_ok($$
  insert into public.documents (id, organization_id, workspace_id, uploaded_by, file_name, mime_type, storage_path, size_bytes, checksum)
  values ('f7400000-0000-0000-0000-000000000004', 'f7200000-0000-0000-0000-000000000001', 'f7300000-0000-0000-0000-000000000001', auth.uid(),
    'Нотатки 1.pdf', 'application/pdf',
    'f7200000-0000-0000-0000-000000000001/f7300000-0000-0000-0000-000000000001/f7400000-0000-0000-0000-000000000004/_1.pdf', 10, repeat('d', 64))
$$, '42501', null, 'a viewer cannot save a document');

select set_config('request.jwt.claims', '{"sub":"f7100000-0000-0000-0000-000000000003","role":"authenticated"}', true);
select throws_ok($$
  insert into public.documents (id, organization_id, workspace_id, uploaded_by, file_name, mime_type, storage_path, size_bytes, checksum)
  values ('f7400000-0000-0000-0000-000000000005', 'f7200000-0000-0000-0000-000000000001', 'f7300000-0000-0000-0000-000000000001', auth.uid(),
    'Нотатки 2.pdf', 'application/pdf',
    'f7200000-0000-0000-0000-000000000001/f7300000-0000-0000-0000-000000000001/f7400000-0000-0000-0000-000000000005/_2.pdf', 10, repeat('e', 64))
$$, '42501', null, 'an admin of another organization cannot save a document here');
select is((select count(*)::integer from public.documents where organization_id = 'f7200000-0000-0000-0000-000000000001'), 0,
  'an admin of another organization sees no documents of this one');

select * from finish();
rollback;
