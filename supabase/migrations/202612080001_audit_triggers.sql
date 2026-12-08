-- Audit triggers for documents and organization membership --------------------------
-- Until now only explicit actions (organization creation, run cancellation, approval
-- decisions, saved reports) wrote audit entries. Documents and membership roles change
-- through PostgREST, the worker, and SQL functions, so a log written by application code
-- would miss some of those paths. AFTER ROW triggers record every change in the same
-- transaction: an entry exists exactly when the change was committed.
--
-- The actor is auth.uid() from the request JWT. Changes made by the worker or the
-- service role have no JWT, so user_id is null and metadata.source is 'system'.
-- Deletions caused by removing a workspace or a user carry metadata.via_cascade = true.
-- (pg_trigger_depth() cannot tell: AFTER triggers of cascaded deletes are queued and
-- fire at depth 1, so the trigger checks whether the parent row still exists.)
-- When the whole organization is deleted, its audit log is deleted with it, so no
-- entries are written for it.

create function private.audit_actor_metadata()
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object('source', case when (select auth.uid()) is null then 'system' else 'user' end);
$$;

create function private.audit_document_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_action text;
  v_row public.documents%rowtype;
  v_metadata jsonb;
begin
  if tg_op = 'DELETE' then
    v_row := old;
  else
    v_row := new;
  end if;

  if tg_op = 'INSERT' then
    v_action := 'document.uploaded';
    v_metadata := jsonb_build_object('mime_type', new.mime_type, 'size_bytes', new.size_bytes);
  elsif tg_op = 'DELETE' then
    if not exists (select 1 from public.organizations where id = old.organization_id) then
      return null;
    end if;
    v_action := 'document.deleted';
    v_metadata := jsonb_build_object(
      'processing_status', old.processing_status,
      'via_cascade', not exists (select 1 from public.workspaces where id = old.workspace_id)
    );
  else
    if new.processing_status is not distinct from old.processing_status then
      return null;
    end if;
    v_action := case
      when new.processing_status = 'indexed' then 'document.indexed'
      when new.processing_status = 'failed' then 'document.processing_failed'
      when old.processing_status = 'failed' and new.processing_status = 'queued' then 'document.retry_requested'
    end;
    if v_action is null then
      -- Intermediate pipeline states (uploading → queued → processing) are not audited.
      return null;
    end if;
    v_metadata := jsonb_build_object(
      'previous_status', old.processing_status,
      'status', new.processing_status,
      'error', new.processing_error
    );
  end if;

  insert into public.audit_logs (organization_id, user_id, action, entity_type, entity_id, metadata)
  values (
    v_row.organization_id,
    -- An upload without a JWT (seed script, service role) is still attributed to its uploader.
    case when tg_op = 'INSERT' then coalesce((select auth.uid()), new.uploaded_by) else (select auth.uid()) end,
    v_action,
    'document',
    v_row.id,
    jsonb_strip_nulls(
      jsonb_build_object('workspace_id', v_row.workspace_id, 'file_name', v_row.file_name)
      || v_metadata
      || private.audit_actor_metadata()
    )
  );
  return null;
end;
$$;

create function private.audit_membership_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    insert into public.audit_logs (organization_id, user_id, action, entity_type, entity_id, metadata)
    values (new.organization_id, (select auth.uid()), 'member.added', 'organization_member', new.id,
      jsonb_build_object('member_user_id', new.user_id, 'role', new.role) || private.audit_actor_metadata());
  elsif tg_op = 'UPDATE' then
    if new.role is not distinct from old.role then
      return null;
    end if;
    insert into public.audit_logs (organization_id, user_id, action, entity_type, entity_id, metadata)
    values (new.organization_id, (select auth.uid()), 'member.role_changed', 'organization_member', new.id,
      jsonb_build_object('member_user_id', new.user_id, 'previous_role', old.role, 'role', new.role)
      || private.audit_actor_metadata());
  else
    if not exists (select 1 from public.organizations where id = old.organization_id) then
      return null;
    end if;
    -- member_user_id lives in metadata, not in user_id: it must survive the user's deletion.
    insert into public.audit_logs (organization_id, user_id, action, entity_type, entity_id, metadata)
    values (old.organization_id, (select auth.uid()), 'member.removed', 'organization_member', old.id,
      jsonb_build_object(
        'member_user_id', old.user_id,
        'role', old.role,
        'via_cascade', not exists (select 1 from auth.users where id = old.user_id)
      ) || private.audit_actor_metadata());
  end if;
  return null;
end;
$$;

create trigger documents_audit
after insert or update of processing_status or delete on public.documents
for each row execute function private.audit_document_change();

create trigger organization_members_audit
after insert or update of role or delete on public.organization_members
for each row execute function private.audit_membership_change();

-- The audit log is append-only ---------------------------------------------------------
-- API roles could never write to it. Updates are now rejected for every role, and
-- deletes are allowed only as part of an organization cascade.
create function private.prevent_audit_log_mutation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' and pg_trigger_depth() > 1 then
    return old;
  end if;
  raise exception 'Audit log entries are append-only.' using errcode = '42501';
end;
$$;

create trigger audit_logs_append_only
before update or delete on public.audit_logs
for each row execute function private.prevent_audit_log_mutation();

-- TRUNCATE skips row triggers, so no API role may truncate the log.
revoke update, delete, truncate on public.audit_logs from anon, authenticated, service_role;

revoke all on function private.audit_actor_metadata() from public, anon, authenticated, service_role;
revoke all on function private.audit_document_change() from public, anon, authenticated, service_role;
revoke all on function private.audit_membership_change() from public, anon, authenticated, service_role;
revoke all on function private.prevent_audit_log_mutation() from public, anon, authenticated, service_role;
