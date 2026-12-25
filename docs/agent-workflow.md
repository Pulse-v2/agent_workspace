# Agent workflow log

## Summary

Claude Code was set up with project rules, four hooks, three subagents and two skills, then used on two tasks: admin role management and uploads of file names with spaces or Cyrillic letters.

- **Hooks:** all four fire. Probes showed three blocking; the transcript shows the Stop hook running. The only unplanned block was a false positive on documentation text. Shell edits bypass two of them.
- **Reviewers:** found real bugs the first tests passed over, including an organization losing its last admin and a path traversal that exposed other tenants' data.
- **Misses:** an audit trigger bug shipped despite tests and CI; an earlier entry wrongly said hooks were inactive.

How Claude Code is set up for this repository and what happened when it was used. Facts only: each entry says what was delegated, what the guardrails caught, what they missed, and what a human had to fix. Entries are added as work happens.

## Setup (branch `chore/claude-code-setup`)

| Piece | Files | Purpose |
| --- | --- | --- |
| Project rules | `CLAUDE.md` | Monorepo layout, verification commands, security, engine, migration and test rules. |
| Hooks | `.claude/settings.json`, `.claude/hooks/*.mjs` | Block edits of migrations already on `main` and of generated DB types; block `supabase db push`, `supabase link`, `fly deploy`, pushes to `main` and force pushes; lint and run related tests after edits; typecheck and unit tests on stop; refuse to stop when a migration has no pgTAP change. |
| Hook tests | `.claude/hooks/hooks.test.mjs` | 41 `node:test` cases that feed JSON on stdin and check exit code and message. Run with `node --test .claude/hooks/hooks.test.mjs`. |
| Subagents | `.claude/agents/rls-reviewer.md`, `engine-reviewer.md`, `test-writer.md` | Two read-only reviewers (database/API security, worker engine) and a test writer that works in its own worktree and may only touch test files. |
| Skills | `.claude/skills/new-migration`, `.claude/skills/add-agent-tool` | Step-by-step procedures that end with a reviewer pass. |
| Permissions | `.claude/settings.json` | Reading `.env`, `.env.local` and `apps/web/.env.local` is denied. |

## Log

### 2026-12-25: CLAUDE.md

- **Delegated:** writing `CLAUDE.md` from the code, under 150 lines.
- **How it was checked:** every rule was traced to code before it went in (for example `withAuth` and the same-origin check in `apps/web/src/lib/api/http.ts`, `EXECUTING_ROLES` in `execute-run.ts`, the SIGTERM release path, `can_approve_agent_run`). Result: 120 lines.

### 2026-12-25: Hooks

- **Delegated:** hook design and code, after reading the current Claude Code hooks documentation.
- **Documentation check:** the docs showed that blocking is exit code 2 with the reason on stderr, that `timeout` is in seconds, that exec form (`command` + `args` with `${CLAUDE_PROJECT_DIR}`) avoids shell differences on Windows, and that `MultiEdit` is not a documented tool name. The matchers still include it, since it does no harm.
- **Problems found while testing, all in test code:**
  - The first manual check of the file guard returned exit 0 for every path. The cause was the test, not the hook: Git Bash passed `/c/...` paths that Node on Windows reads as `C:\c\...`. Rerunning with real Windows paths gave the expected blocks.
  - The first run of the hook test suite was 40/41. The failure was a bug in the test helper, which created a `main` branch in the repository that was meant to have none. After the fix: 41/41.
- **Not covered:** the file guard only sees file-edit tools. A migration changed through `sed` in a shell command is not blocked.
- **Status:** the hooks had not yet been active in a live session when this entry was written; they load after a restart and review in `/hooks`. Correction: this turned out to be wrong for at least the Stop hook, see "Which hooks actually fired" below.

### 2026-12-25: Subagents, first review of `main`

- **Delegated:** both reviewers ran in parallel over the current `main` code.
- **How they ran:** custom subagent types only load after a restart, so in this session each reviewer ran as a general-purpose agent told to follow its `.claude/agents/*.md` file and to use read-only tools.
- **Verification:** every finding was checked against the code by the main agent before being reported. The local Supabase stack was not running, so database findings were confirmed by reading the migrations, not by running SQL.

**engine-reviewer:** 8 findings and 3 unconfirmed items.

| # | Severity | Finding | Verified |
| --- | --- | --- | --- |
| 1 | high | A failed heartbeat is only logged; `checkpoint()` checks cancellation, not the lease; `finishAgentRun` updates the run without checking `locked_by`. If a worker loses its database connection for longer than the lease, a second worker can run the same run concurrently. | Confirmed in code (needs a long DB outage to trigger). |
| 2 | medium | `cancel_agent_run` does not cancel `approved` steps; `startApprovedStep` does not check the run status; no checkpoint runs before an approved tool executes. A cancel right after resume can still save the report. | Confirmed in code. |
| 3 | medium | The query embedding in `search_documents` is not counted in run cost and runs without the limit check. | Confirmed in code. |
| 4 | medium | `runContextSchema` uses `.catch({})`, so a malformed `context.document_ids` (inserted directly through PostgREST) widens the document scope to the whole workspace. Tenant isolation still holds. | Confirmed in code. |
| 5 | low | On a final, non-retried failure, `failInterruptedSteps` resets a running approved step to `approved` on a failed run. | Confirmed in code. |
| 6 | low | `MAX_AGENT_DURATION_MS` applies per attempt. | Confirmed, but already listed in README "Known limitations". |
| 7 | low | No engine tests for lease loss or heartbeat errors (the fake always returns `true`). | Confirmed. |
| 8 | low | A citation quote can be one character long and still pass the verbatim check. | Confirmed. |

**rls-reviewer:** 6 findings and 3 unconfirmed items, no critical ones.

| # | Severity | Finding | Verified |
| --- | --- | --- | --- |
| 1 | medium | `grant update (role) on organization_members` has no effect, because API roles keep Supabase's default table-level privileges (the repo's own comments in later migrations say so). An admin can change `user_id` or `organization_id` of a membership row, and the audit trigger (`update of role`) records nothing. | Confirmed in code. |
| 2 | medium | Default table-level privileges stay on every public table; only RLS stands between API roles and writes to worker-owned tables. Defence in depth gap. | Confirmed in code. |
| 3 | low | The artifact UPDATE policy does not re-check `run_id` (the INSERT policy does), so an owner can attach an artifact to a run they cannot read. | Confirmed in code. |
| 4 | low | `artifacts.source_step_id` references steps by `id` only, not by a composite tenant key. | Confirmed in code. |
| 5 | low (functional) | Deleting a user who authored audit entries fails: the `on delete set null` foreign key updates `audit_logs`, and the append-only trigger rejects every update. | Confirmed in code, not reproduced. **This bug came from the audit-trigger work done by the agent in PR #8; its pgTAP tests only deleted a user without authored entries.** |
| 6 | low | Three handlers map database errors inline instead of through `fromPostgrestError`. | Confirmed. |

Of the rls-reviewer's unconfirmed items, one was confirmed by the main agent. The original `documents` check `storage_path = org/ws/id/ || file_name` was never dropped, while the upload route stores `storageKeyName(fileName)`, which replaces spaces and non-ASCII characters with `_`. So uploading a file with a space or Cyrillic letters in its name should fail with a constraint error. Confirmed in code, not reproduced.

The other two unconfirmed items are product questions, not code defects: viewers can see artifacts of runs hidden from them, and admins can add any existing user to their organization without consent.

- **Missed by the guardrails:** the audit-trigger bug (rls #5) shipped in PR #8 despite pgTAP tests and CI. The tests covered the cascade paths that were thought of, not user deletion with authored entries.
- **Fixed by a human:** nothing yet. No findings have been fixed; they are listed for triage.

### 2026-12-25: Skills

- **Delegated:** writing `new-migration` and `add-agent-tool`.
- **Caught by self-check:** the first draft of `new-migration` gave `has_org_role` a `public.organization_role[]` argument. Checking against the migrations showed it takes `text[]`, and that `has_workspace_role` also takes `organization_id`. Both were fixed before review.

### 2026-12-25: Pre-commit scan

- **Caught:** a scan of the new files for keys, tokens and personal paths found the real Fly machine id in a hook test fixture. It was replaced with a made-up id; the tests still pass 41/41.

### 2026-12-25: Task A, admin role management (branch `feat/admin-role-management`)

- **Chosen from:** the README "Known limitations" entry on organization management, plus rls #1 from the review above.
- **Delegated:** the whole task to the main agent, following the `new-migration` skill:
  - migration `202612250001_member_role_management.sql`;
  - pgTAP test `member_roles.test.sql`;
  - `PATCH /api/organization-members/[id]` with Zod validation;
  - a members card with a role select on the settings page;
  - README updates.
- **What the migration does:**
  - revokes the table-level `UPDATE` so that only `update (role)` remains, which fixes rls #1;
  - adds `list_organization_members()`, an admin-only `SECURITY DEFINER` function that returns members with their emails.
- **Hooks:** this entry first said they were not active. That was not checked and is wrong for the Stop hook, which did run during this task. No block was recorded. The other three leave no record when they pass, so it is unknown whether they ran. Parts of this task were edited through shell scripts, which the file guard and post-edit check do not see.
- **Checked by running:**
  - `pnpm db:test` on the local stack, `pnpm db:types`, typecheck, lint, and unit tests;
  - a browser pass on `next dev` as the demo admin. Changing a viewer to member and back wrote the database and two `member.role_changed` audit entries;
  - direct API calls: own role 403, a member of another organization 404, unknown role 400, malformed id 400, an extra `user_id` field ignored.
- **rls-reviewer** (run as a general-purpose agent following `.claude/agents/rls-reviewer.md`, read-only) found no critical or high issues. It reported four findings; all were checked against the code and confirmed:

| # | Severity | Finding | Outcome |
| --- | --- | --- | --- |
| 1 | medium | The migration comment claimed an organization always keeps an admin. Two admins demoting each other at the same moment both pass the RLS check against their own snapshot, which leaves zero admins. | Fixed. A `BEFORE UPDATE OF role OR DELETE` trigger, `private.keep_one_admin()`, locks the organization row and rejects removing the last admin (55000, mapped to 409 in the route). Organization and user-account deletions still cascade. Reproduced the race with two concurrent `psql` sessions: the second session waited for the lock, then failed. |
| 2 | low | The pgTAP section "a member cannot manage roles" actually ran as a viewer, because the member had been demoted earlier in the same test. | Fixed. The test keeps one real member and checks self-promotion, peer promotion and listing for that member. |
| 3 | low | Missing tests: the execute privilege on the function, one admin demoting another, and update privileges on columns other than `user_id`/`organization_id`. | Fixed. Assertions were added, including one over every column in `information_schema.columns`. |
| 4 | low | `auth.users.email` is nullable, but the generated type says `string`. | Fixed. The UI shows `User <id prefix>` when there is no email; unit test added. |

- **Red check:** with the new trigger disabled, the role test fails exactly its two last-admin assertions (21 of 23 pass). With it enabled, the full pgTAP suite passes: 155 assertions in 8 files.
- **Missed by the main agent, caught by the reviewer:** the concurrent-demotion hole (#1) and the mislabeled test section (#2). The first version of the test passed 16/16 with both problems in place.
- **Unconfirmed reviewer item, left out of this task:** if default table grants make column grants ineffective, the column-limited `INSERT` grants on `documents` and `agent_runs` may be ineffective too. Worker-owned columns are still reset by `private.enforce_client_insert_defaults()`. This needs a `has_column_privilege` check and its own task.
- **Not done:** no Playwright e2e test for role changes. The cloud database has not been migrated; that waits for the user's confirmation.
- **Fixed by a human:** nothing.

### 2026-12-25: Upload of file names with spaces or Cyrillic (branch `fix/upload-file-names`)

- **Chosen from:** the unconfirmed rls-reviewer item in the first review of `main`.
- **Branch base:** `origin/chore/claude-code-setup` after PR #11 was merged into it. PR #11 did not reach `main`: it was merged into its base branch after that branch had already been merged.
- **Delegated:** reproduction, migration, tests and review, following the `new-migration` skill.
- **Reproduced first** on the local stack: uploading `Звіт за Q3 (final).pdf` through `POST /api/documents/upload` returned 400 "The document could not be saved.", while `repro-control.pdf` returned 201. A direct insert named the constraint: `documents_check`.
- **Cause:** `documents_check` required `storage_path` to end in the exact `file_name`; the route stores the object under an ASCII key.
- **Fix:** migration `202612250002` drops `documents_check`. `documents_storage_path_scope` stays.
- **Tests:** `document_file_names.test.sql` (7 assertions) failed 2 of 7 before the migration and passes after it. `upload/route.test.ts` passed before the fix too: the route was already right, so it guards the route and cannot detect the database bug.
- **Checked by running:** pgTAP 162 assertions (172 after the review fix), typecheck, lint, web tests 33, worker tests 125, integration tests 10, hook tests 41. The same upload then returned 201, and download and delete returned 200.
- **rls-reviewer** (now running as its own agent type) found that dropping `documents_check` opens nothing new, but that the rule it left in place could be bypassed:

| # | Severity | Finding | Outcome |
| --- | --- | --- | --- |
| 1 | critical | `documents_storage_path_scope` rejected only a literal `..`. Storage clients put the path into a URL unencoded, so a member could plant `%2e%2e/` segments and the worker would fetch another URL with the service role key and index the answer into the member's workspace. Present on `main` since the security hardening work. | Confirmed by the main agent on the local stack: a service-role download with such a path returned 17 rows of `organizations`, and the database accepted the row. The full path through the worker was not run. Fixed by migration `202612250003`: the prefix plus one plain segment. 8 of the new pgTAP cases failed before it. |
| 2 | low | The tests covered only a literal `..`. | Fixed with the cases above. |

- **Missed by the guardrails:** finding 1 passed the earlier security review, the earlier rls-reviewer run, pgTAP and CI.
- **Cloud, after the user's go-ahead:** the project was paused and was restored. A read-only check of its 3 documents found none breaking the new rule, no pending document jobs and no logged deletions. Deletions before 2026-12-08 were not audited, so this does not rule out earlier use. Migrations `202612250002` and `202612250003` were then applied and their recorded versions matched to the file names.
- Migration `202612250001` (member roles) was applied to the cloud afterwards, with the user's confirmation; its recorded version matches the file name.
- **Not done:** the worker does not validate the path itself.

#### Which hooks actually fired

| Hook | Fired | Evidence |
| --- | --- | --- |
| `guard-commands.mjs` | Yes | Blocked a deliberate probe (the Supabase push command with `--help`). Later blocked a shell command that only wrote this entry, because a line of the text contained that command: a false positive. |
| `guard-files.mjs` | Yes | Blocked a deliberate probe edit of `database.types.ts`. The rule for migrations on `main` was not probed live; the hook tests cover it. |
| `post-edit.mjs` | Yes | A deliberately failing test file was reported. |
| `stop-checks.mjs` | Yes | 7 runs in the session transcript, none blocking, counted before this entry was written. |

Not fired on real violations: none of the blocks above stopped a real mistake. The file guard and post-edit check do not see shell-based edits.

## Human review

I picked both tasks: admin role management, then uploads of names with spaces and Cyrillic. I approved the commits, the push and the two pull requests, and merged #10 and #11. #11 went into `chore/claude-code-setup` after that branch was already in `main`, so role management still has to reach `main`. I put the eval harness off. I then approved checking the cloud database and applying the two upload migrations to it, and later the roles migration.
