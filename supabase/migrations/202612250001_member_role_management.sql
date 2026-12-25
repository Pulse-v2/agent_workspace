-- Member role management for organization admins.
--
-- 1. Membership updates are limited to the role column.
--    The initial migration granted `update (role)`, but Supabase gives API roles
--    table-level privileges by default, so the column grant had no effect and an
--    admin could rewrite user_id or organization_id of a membership row. Those
--    changes bypassed the audit trigger, which fires on `update of role`.
--    The existing policy organization_members_update_admin still decides which rows
--    an admin may change: rows of their own organization, never their own row, so an
--    admin cannot demote or remove themselves.
-- 2. An organization keeps at least one admin. The policy alone does not guarantee
--    it: two admins who demote each other at the same time both pass the policy
--    check against their own snapshot. private.keep_one_admin() locks the
--    organization row, so such changes run one after another, and rejects the change
--    that would remove the last admin. Deleting the organization or the user account
--    still removes the membership.
-- 3. list_organization_members() lets admins see who their members are. auth.users
--    is not readable by API roles, so the function returns the email next to each
--    membership, for admins of that organization only.
--
-- Role changes are audited by organization_members_audit (202612080001); nothing
-- else needs to log them.

revoke update on public.organization_members from anon, authenticated;
grant update (role) on public.organization_members to authenticated;

create function public.list_organization_members(p_organization_id uuid)
returns table (member_id uuid, user_id uuid, email text, role text, created_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.has_org_role(p_organization_id, array['admin']) then
    raise exception 'Only organization admins can list members.' using errcode = '42501';
  end if;

  return query
    select m.id, m.user_id, u.email::text, m.role, m.created_at
    from public.organization_members as m
    join auth.users as u on u.id = m.user_id
    where m.organization_id = p_organization_id
    order by m.created_at, m.id;
end;
$$;

revoke all on function public.list_organization_members(uuid) from public, anon;
grant execute on function public.list_organization_members(uuid) to authenticated;

create function private.keep_one_admin()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.role <> 'admin' or (tg_op = 'UPDATE' and new.role = 'admin') then
    return coalesce(new, old);
  end if;

  -- Serialize admin removals per organization. A cascade from deleting the
  -- organization or the user finds no row here and is allowed.
  perform 1 from public.organizations where id = old.organization_id for update;
  if not found or not exists (select 1 from auth.users where id = old.user_id) then
    return coalesce(new, old);
  end if;

  if not exists (
    select 1 from public.organization_members
    where organization_id = old.organization_id and role = 'admin' and id <> old.id
  ) then
    raise exception 'An organization must keep at least one admin.' using errcode = '55000';
  end if;

  return coalesce(new, old);
end;
$$;

revoke all on function private.keep_one_admin() from public, anon, authenticated;

create trigger organization_members_keep_one_admin
before update of role or delete on public.organization_members
for each row execute function private.keep_one_admin();
