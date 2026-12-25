begin;
select plan(23);

-- Setup runs without a JWT, like the worker and the service role.
insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at, is_sso_user, is_anonymous)
select id::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', email, '', now(), '{}', '{}', now(), now(), false, false
from (values
  ('a7100000-0000-0000-0000-000000000001', 'roles-admin@example.test'),
  ('a7100000-0000-0000-0000-000000000002', 'roles-member@example.test'),
  ('a7100000-0000-0000-0000-000000000003', 'roles-viewer@example.test'),
  ('a7100000-0000-0000-0000-000000000004', 'roles-other-admin@example.test'),
  ('a7100000-0000-0000-0000-000000000005', 'roles-second-admin@example.test')
) as users(id, email);
insert into public.organizations (id, name, slug) values
  ('a7200000-0000-0000-0000-000000000001', 'Roles Org', 'roles-org'),
  ('a7200000-0000-0000-0000-000000000002', 'Other Roles Org', 'other-roles-org');
insert into public.organization_members (id, organization_id, user_id, role) values
  ('a7600000-0000-0000-0000-000000000001', 'a7200000-0000-0000-0000-000000000001', 'a7100000-0000-0000-0000-000000000001', 'admin'),
  ('a7600000-0000-0000-0000-000000000002', 'a7200000-0000-0000-0000-000000000001', 'a7100000-0000-0000-0000-000000000002', 'member'),
  ('a7600000-0000-0000-0000-000000000003', 'a7200000-0000-0000-0000-000000000001', 'a7100000-0000-0000-0000-000000000003', 'viewer'),
  ('a7600000-0000-0000-0000-000000000004', 'a7200000-0000-0000-0000-000000000002', 'a7100000-0000-0000-0000-000000000004', 'admin'),
  ('a7600000-0000-0000-0000-000000000005', 'a7200000-0000-0000-0000-000000000001', 'a7100000-0000-0000-0000-000000000005', 'admin');

-- Privileges ---------------------------------------------------------------------------
select ok(has_column_privilege('authenticated', 'public.organization_members', 'role', 'UPDATE'),
  'authenticated may update the role column');
select ok(not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'organization_members' and column_name <> 'role'
      and has_column_privilege('authenticated', 'public.organization_members', column_name, 'UPDATE')),
  'authenticated may not update any other membership column');
select ok(not has_table_privilege('anon', 'public.organization_members', 'UPDATE'), 'anon has no update privilege on memberships');
select ok(not has_function_privilege('anon', 'public.list_organization_members(uuid)', 'EXECUTE'),
  'anon (and therefore public) cannot execute list_organization_members');

set local role authenticated;

-- A member cannot manage roles ---------------------------------------------------------
select set_config('request.jwt.claims', '{"sub":"a7100000-0000-0000-0000-000000000002","role":"authenticated"}', true);
update public.organization_members set role = 'admin' where id = 'a7600000-0000-0000-0000-000000000002';
update public.organization_members set role = 'admin' where id = 'a7600000-0000-0000-0000-000000000003';
select throws_ok(
  $$ select * from public.list_organization_members('a7200000-0000-0000-0000-000000000001') $$,
  '42501', null, 'a member cannot list members');

-- A viewer cannot manage roles ---------------------------------------------------------
select set_config('request.jwt.claims', '{"sub":"a7100000-0000-0000-0000-000000000003","role":"authenticated"}', true);
update public.organization_members set role = 'admin' where id = 'a7600000-0000-0000-0000-000000000003';
select throws_ok(
  $$ select * from public.list_organization_members('a7200000-0000-0000-0000-000000000001') $$,
  '42501', null, 'a viewer cannot list members');

-- An admin changes the roles of others -------------------------------------------------
select set_config('request.jwt.claims', '{"sub":"a7100000-0000-0000-0000-000000000001","role":"authenticated"}', true);

update public.organization_members set role = 'member' where id = 'a7600000-0000-0000-0000-000000000003';
select is((select role from public.organization_members where id = 'a7600000-0000-0000-0000-000000000003'), 'member',
  'an admin can change the role of another member');
select results_eq(
  $$ select email, role from public.list_organization_members('a7200000-0000-0000-0000-000000000001') $$,
  $$ values ('roles-admin@example.test'::text, 'admin'::text), ('roles-member@example.test', 'member'),
            ('roles-viewer@example.test', 'member'), ('roles-second-admin@example.test', 'admin') $$,
  'an admin lists the members of their organization with emails and roles');

update public.organization_members set role = 'member' where id = 'a7600000-0000-0000-0000-000000000001';
select is((select role from public.organization_members where id = 'a7600000-0000-0000-0000-000000000001'), 'admin',
  'an admin cannot change their own role');

select throws_ok(
  $$ update public.organization_members set user_id = 'a7100000-0000-0000-0000-000000000004' where id = 'a7600000-0000-0000-0000-000000000003' $$,
  '42501', null, 'an admin cannot move a membership to another user');
select throws_ok(
  $$ update public.organization_members set organization_id = 'a7200000-0000-0000-0000-000000000002' where id = 'a7600000-0000-0000-0000-000000000003' $$,
  '42501', null, 'an admin cannot move a membership to another organization');
select throws_ok(
  $$ update public.organization_members set role = 'owner' where id = 'a7600000-0000-0000-0000-000000000003' $$,
  '23514', null, 'only known roles can be assigned');

update public.organization_members set role = 'member' where id = 'a7600000-0000-0000-0000-000000000005';
select is((select role from public.organization_members where id = 'a7600000-0000-0000-0000-000000000005'), 'member',
  'an admin can demote another admin while an admin remains');

update public.organization_members set role = 'viewer' where id = 'a7600000-0000-0000-0000-000000000004';
select throws_ok(
  $$ select * from public.list_organization_members('a7200000-0000-0000-0000-000000000002') $$,
  '42501', null, 'an admin cannot list members of another organization');

-- The admin of the other organization cannot touch this one ----------------------------
select set_config('request.jwt.claims', '{"sub":"a7100000-0000-0000-0000-000000000004","role":"authenticated"}', true);
update public.organization_members set role = 'admin' where id = 'a7600000-0000-0000-0000-000000000003';
select is((select count(*)::integer from public.organization_members where organization_id = 'a7200000-0000-0000-0000-000000000001'), 0,
  'an admin of another organization sees no memberships of this one');

reset role;
select set_config('request.jwt.claims', '', true);

-- Effects, checked without RLS ---------------------------------------------------------
select is((select role from public.organization_members where id = 'a7600000-0000-0000-0000-000000000004'), 'admin',
  'the cross-organization role change by the first admin had no effect');
select is(
  (select string_agg(role, ',' order by id) from public.organization_members where organization_id = 'a7200000-0000-0000-0000-000000000001'),
  'admin,member,member,member', 'members, viewers and the other organization''s admin changed no role');

select is(
  (select count(*)::integer from public.audit_logs
   where organization_id = 'a7200000-0000-0000-0000-000000000001' and action = 'member.role_changed'),
  2, 'each role change was recorded in the audit log once');
select is(
  (select string_agg(user_id::text || ':' || (metadata ->> 'previous_role') || '->' || (metadata ->> 'role'), ',' order by metadata ->> 'previous_role')
   from public.audit_logs
   where organization_id = 'a7200000-0000-0000-0000-000000000001' and action = 'member.role_changed'),
  'a7100000-0000-0000-0000-000000000001:admin->member,a7100000-0000-0000-0000-000000000001:viewer->member',
  'the role changes are attributed to the admin who made them');

-- The last admin stays, for every role -------------------------------------------------
select throws_ok(
  $$ update public.organization_members set role = 'member' where id = 'a7600000-0000-0000-0000-000000000001' $$,
  '55000', null, 'the last admin cannot be demoted, even without RLS');
select throws_ok(
  $$ delete from public.organization_members where id = 'a7600000-0000-0000-0000-000000000001' $$,
  '55000', null, 'the last admin membership cannot be deleted, even without RLS');
select lives_ok(
  $$ delete from auth.users where id = 'a7100000-0000-0000-0000-000000000004' $$,
  'deleting the account of an organization''s last admin still removes the membership');
select lives_ok(
  $$ delete from public.organizations where id = 'a7200000-0000-0000-0000-000000000001' $$,
  'deleting an organization still removes its admin memberships');

select * from finish();
rollback;
