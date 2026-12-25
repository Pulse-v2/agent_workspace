---
name: new-migration
description: Add a Supabase migration to Northstar the safe way - new 12-digit migration file, RLS policies and grants, pgTAP coverage, regenerated database types, local verification, and a rls-reviewer pass. Use whenever a change needs a schema, policy, privilege, trigger or SQL function change.
---

# New migration

Follow these steps in order. Do not skip the verification steps; the Stop hook will also refuse to finish while a new migration has no pgTAP change.

## 1. Plan the change

- Read the latest migrations in `supabase/migrations/` and the relevant pgTAP tests in `supabase/tests/database/` so you know the current final state of the objects you touch (later migrations override earlier ones).
- Never edit a migration that is already on `main`; the PreToolUse hook blocks it. Fixes to existing objects go into a new migration with `create or replace`, `alter`, `drop policy` / `create policy`, `revoke` / `grant`.

## 2. Create the file

- Name: `supabase/migrations/YYYYMMDDNNNN_snake_case.sql`, a 12-digit version greater than the newest existing one (today's date plus a two-digit sequence, e.g. `202612250001_add_report_tags.sql`).
- The version recorded in `supabase_migrations.schema_migrations` must match the file name, so do not apply it to any database with tools that invent their own version.

## 3. Write the SQL to the project rules

For a **new tenant table**:

- Columns `organization_id` and `workspace_id`, plus `foreign key (workspace_id, organization_id) references public.workspaces(id, organization_id) on delete cascade` and composite keys `(id, organization_id, workspace_id)` for references to other tenant rows, so cross-tenant references are impossible.
- `alter table ... enable row level security;` and policies for every command the API roles may use, built on `public.has_org_role(organization_id, array['admin', 'member'])` / `public.has_workspace_role(workspace_id, organization_id, array[...])` (both take `text[]`). Viewers never mutate. Audit data is admin-only.
- Minimal grants: `revoke all on table ... from anon, authenticated;` then grant only the needed commands to `authenticated`. Never grant `truncate`, `trigger` or `references` to API roles.
- Indexes for the query patterns (usually `(organization_id, workspace_id, created_at desc)` or the foreign keys).
- Worker-owned columns (status, usage, cost, model, errors, processing state) must not be client-settable: extend `private.enforce_client_insert_defaults()` (`202611120001_security_hardening.sql`) and attach its trigger to the new table, or keep them out of the insert/update grants.

For a **privileged function** (anything that bypasses RLS):

- `security definer`, `set search_path = ''`, fully qualified names, explicit role and tenant checks on every argument.
- `revoke all on function ... from public, anon;` then `grant execute` only to the roles that need it (`authenticated`, `service_role`).

Document and membership changes are already audited by triggers (`202612080001_audit_triggers.sql`); do not add app-side audit logging for them.

## 4. Add pgTAP coverage

Create or extend `supabase/tests/database/<area>.test.sql` in the existing style (see `tenant_isolation.test.sql`, `audit_triggers.test.sql`):

```sql
begin;
select plan(3);
-- users go into auth.users; switch identity with:
set local role authenticated;
set local request.jwt.claims = '{"sub": "<user-uuid>", "role": "authenticated"}';
select throws_ok($$ ... $$, '42501', null, 'viewer cannot insert');
reset role;
select * from finish();
rollback;
```

Cover at least: the allowed role succeeds, a disallowed role in the same tenant fails, and a user from another organization sees nothing and cannot write. Keep `plan(n)` equal to the number of assertions. You can delegate this step to the `test-writer` subagent.

## 5. Apply and verify locally

Needs Docker and the local stack (`pnpm db:start`; local ports are 554xx).

```bash
supabase migration up --local      # or: pnpm db:reset  (wipes local data)
pnpm db:test                        # all pgTAP tests must pass
pnpm db:types                       # regenerates apps/web/src/lib/supabase/database.types.ts
pnpm typecheck
pnpm test:integration               # when the worker reads or writes the changed objects
```

Never edit `database.types.ts` by hand (the hook blocks it); always regenerate it.

## 6. Review

Run the `rls-reviewer` subagent on the new migration, the new test and any API code that uses the changed objects. Confirm each finding in the code yourself, fix the real ones, and rerun step 5.

## 7. Hand-off

- Update README if the security model or table list changed.
- Never run `supabase db push` or `supabase link` (the hook blocks both). The cloud database is migrated manually and only after the user confirms; tell the user the migration is ready and which version it is.
