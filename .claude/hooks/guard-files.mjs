// PreToolUse hook for file edits (Edit, Write, MultiEdit, NotebookEdit).
// Blocks edits to migrations that already exist on main and manual edits to the
// generated Supabase types. New migration files are allowed.
import { block, git, projectRoot, readHookInput, samePath, toRepoPath } from "./lib.mjs";

const GENERATED_TYPES = "apps/web/src/lib/supabase/database.types.ts";
const MIGRATIONS_DIR = "supabase/migrations/";

const input = await readHookInput();
const root = projectRoot(input);
const toolInput = input.tool_input ?? {};
const repoPath = toRepoPath(root, toolInput.file_path ?? toolInput.notebook_path);

if (!repoPath) process.exit(0);

if (samePath(repoPath, GENERATED_TYPES)) {
  block(
    `Blocked: ${GENERATED_TYPES} is generated and must not be edited by hand.\n` +
      "Instead: change the schema in a new migration under supabase/migrations/, apply it locally " +
      "(supabase migration up --local), then regenerate the file with `pnpm db:types`.",
  );
}

const isMigration = repoPath.toLowerCase().startsWith(MIGRATIONS_DIR) && !repoPath.slice(MIGRATIONS_DIR.length).includes("/");
if (!isMigration) process.exit(0);

// Collect migration files from main (local branch, then the remote-tracking branch).
const refs = ["main", "origin/main"].filter((ref) => git(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).ok);
if (refs.length === 0) {
  block(
    `Blocked: cannot tell whether ${repoPath} is already on main, because no main branch was found.\n` +
      "Instead: run `git fetch origin main` and try again.",
  );
}

const onMain = refs.some((ref) => {
  const listing = git(root, ["ls-tree", "--name-only", ref, "--", MIGRATIONS_DIR]);
  return listing.ok && listing.stdout.split(/\r?\n/).some((file) => samePath(file, repoPath));
});

if (onMain) {
  block(
    `Blocked: ${repoPath} is already on main. Migrations that reached main are never edited, ` +
      "because databases that applied them would drift from the file.\n" +
      "Instead: add a new migration supabase/migrations/YYYYMMDDNNNN_snake_case.sql (12-digit version, " +
      "later than the newest one) with the change, and cover it in supabase/tests/database/*.test.sql.",
  );
}

process.exit(0);
