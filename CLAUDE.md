# CLAUDE.md

Northstar is a multi-tenant AI agent workspace. README.md covers features, architecture, and setup. This file lists the rules for changing the code.

## Monorepo

- pnpm workspace with three packages:
  - `apps/web` (`@ai-agent/web`): Next.js 16 with `cacheComponents`, deployed to Vercel.
  - `apps/worker` (`@ai-agent/worker`): Node worker run with `tsx`, deployed to Fly.io (`fly.toml`, `apps/worker/Dockerfile`).
  - `packages/shared` (`@ai-agent/shared`): roles, run statuses, and other shared types.
- `supabase/`: migrations, pgTAP tests (`supabase/tests/database`), and local config. The local ports are 554xx, not the Supabase defaults.
- `tests/e2e`: Playwright tests. `tests/fixtures`: sample documents.
- Before touching Next.js APIs or conventions, read `apps/web/AGENTS.md` and the guide in `apps/web/node_modules/next/dist/docs/`. This Next.js version differs from older ones.

## Verification commands

Run these before calling a change done. CI (`.github/workflows/ci.yml`) runs the same commands.

| Command | What it checks |
| --- | --- |
| `pnpm typecheck` | web, worker, and shared |
| `pnpm lint` | ESLint (web) |
| `pnpm --filter @ai-agent/worker test` | worker unit tests (`src/**/*.test.ts`) |
| `pnpm --filter @ai-agent/web test` | web unit tests (`src/**/*.test.ts`) |
| `pnpm build` | Next.js production build |
| `pnpm db:test` (`supabase test db`) | pgTAP; needs `pnpm db:start` (Docker) |
| `pnpm test:integration` | worker against local Supabase (`src/**/*.integration.test.ts`) |
| `pnpm test:e2e` | Playwright on port 3200; build first, no other `next start` on that port |

Integration and e2e tests read `.env` and `apps/web/.env.local` pointed at the local stack. CI writes these files from `supabase status -o env`.

## Security rules

- **RLS is the final boundary.**
  - Every tenant table has RLS enabled.
  - Tenant rows carry `organization_id` and `workspace_id`. Composite foreign keys `(id, organization_id, workspace_id)` prevent cross-tenant references; keep them on new tables.
  - Role checks go through `public.has_org_role(org, roles)` and `public.has_workspace_role(...)`.
- **Roles.**
  - `admin`, `member`, `viewer` (from `@ai-agent/shared`).
  - Viewers never mutate.
  - Approval decisions belong to admins or the member who created the run (`can_approve_agent_run`, mirrored by `canApproveRun` in `apps/web/src/features/app/context.ts`).
  - Audit logs are readable by admins only.
- **Privileged SQL.**
  - State changes that bypass RLS (cancel, decide approval, retry, triggers) are `SECURITY DEFINER` functions with `set search_path = ''`, fully qualified names, and explicit role checks.
  - `revoke all ... from public, anon` on each function, then `grant execute` only to the roles that need it.
  - Direct updates of runs and steps are revoked for API roles.
- **Worker-owned columns.** Client inserts cannot set status, usage, cost, model, errors, or document processing state. `private.enforce_client_insert_defaults()` resets them, so do not trust or expose those columns as client input.
- **Web API.**
  - Handlers use `withAuth` from `apps/web/src/lib/api/http.ts`, which checks the session and rejects cross-origin mutations.
  - Validate every input with Zod (`apps/web/src/lib/validations`).
  - Derive the organization from the workspace, never from the client.
  - Map errors with `fromPostgrestError`.
  - The web app never uses the service role key.
- **Audit log.**
  - Document and membership changes are recorded by triggers (`202612080001_audit_triggers.sql`). Do not also log them from application code.
  - `audit_logs` is append-only: a trigger rejects updates and direct deletes.
- **Secrets.**
  - Never read or print `.env`, `.env.local`, or `apps/web/.env.local`.
  - The service role key, DB URL, and LLM keys exist only in the worker and server environments.

## Worker and agent engine rules (`apps/worker/src`)

- **Scope comes from the run record, never from model output.**
  - Tools receive `ToolContext.run` (organization, workspace, creator) and `documentScope` from `documentScopeOf(run)` (`run.context.document_ids`).
  - Every data query in `queue/tool-data.ts` filters by `run.organization_id` and `run.workspace_id`.
  - Tools that read documents must respect `documentScope`.
- **Roles are re-read.** `getMemberRole` runs before each execution. Only `admin` and `member` creators can execute (`EXECUTING_ROLES`), and each tool also checks its own `allowedRoles`.
- **Tools.**
  - Defined with `defineTool()` (`tools/types.ts`) and registered in `tools/registry.ts`. The model can select only registry names.
  - Inputs and outputs are Zod-validated. Stored inputs are re-parsed before execution.
  - Throw `ToolInputError` for mistakes the model can fix. Any other error fails the step.
  - `summarize()` returns a short summary, never raw document dumps.
- **Approvals.**
  - Whether a tool needs approval comes from the registry (`requiresApproval`), never from the model.
  - An approval-required tool must define `describeApproval`.
  - An approved step moves to `running` once (`startApprovedStep`), and its input and role are revalidated.
- **Limits are enforced before each provider call.** They come from env (`apps/worker/src/env.ts`):
  - `MAX_AGENT_STEPS` (step limit → `step_limit_exceeded`);
  - `MAX_AGENT_DURATION_MS`;
  - `MAX_AGENT_COST_USD` (worst-case request reserve, `agent/limits.ts`);
  - `MAX_INPUT_TOKENS` and `MAX_OUTPUT_TOKENS`;
  - `MAX_AGENT_RETRIES`.
- **Repeats are rejected.** A call identical to an earlier one (`callKey`) is rejected without running.
- **Idempotency and recovery.**
  - A completed step is persisted before the next cancellation checkpoint.
  - Side effects must be idempotent; for example, `artifacts.source_step_id` is unique, so a report is saved at most once.
  - Resumed runs rebuild state from stored steps (`agent/state.ts`) after `failInterruptedSteps`.
- **Cancellation and leases.**
  - Call `checkpoint()` between steps.
  - Heartbeats extend the job lease; a lost lease or cancellation aborts in-flight provider calls.
  - On SIGTERM the job is released without consuming an attempt.
- **Citations.** A citation is kept only if it points at a chunk retrieved in the same run and quotes it verbatim. Do not weaken this.
- **Logging.** Logs carry correlation IDs and usage, never prompt or document content.

## Migrations

- **Never edit a migration that is already on `main`.** Add a new file `supabase/migrations/YYYYMMDDNNNN_snake_case.sql` (12-digit version, like the existing files).
- **Each migration that changes schema, policies, or privileges needs pgTAP coverage** in `supabase/tests/database/*.test.sql`. Follow the existing style:
  - `begin; select plan(n); ... select * from finish(); rollback;`;
  - users inserted into `auth.users`;
  - role switches with `set local role authenticated` plus `request.jwt.claims`.
- **New tables** need RLS policies, minimal grants, and indexes for their query patterns. API roles do not get `TRUNCATE`, `TRIGGER`, or `REFERENCES`.
- **Database types.** After a schema change, regenerate `apps/web/src/lib/supabase/database.types.ts` with `pnpm db:types`. Never edit it by hand.
- **Applying migrations.**
  - Apply locally with `supabase migration up --local`, or `pnpm db:reset`, which wipes local data.
  - The cloud database is migrated manually and only after the user confirms. Never run `supabase db push` or `supabase link`.
  - The recorded migration version must match the file name.

## Tests

- Unit tests sit next to the code (`*.test.ts`). Worker integration tests use `src/integration/helpers.ts` and clean up their tenants.
- Pure logic (view models, parsers, engine helpers) is tested directly. The engine is tested in `agent/execute-run.test.ts` with fakes, not real providers.
- Tools get a case in `tools/registry.test.ts`.
- Playwright tests check real flows and tenant isolation. Keep them deterministic with the demo provider (`LLM_PROVIDER=demo`).

## Workflow

- Branch from `main`; one change per PR.
- Never push to `main`, force push, or deploy (`fly deploy`, Vercel production) without the user's explicit request.
- Commit messages and PR bodies are plain English and carry no AI attribution.
