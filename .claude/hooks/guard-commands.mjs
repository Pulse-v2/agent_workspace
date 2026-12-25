// PreToolUse hook for terminal commands (Bash and PowerShell).
// Blocks commands that touch the cloud database or production, pushes to main, and force pushes.
import { block, git, projectRoot, readHookInput } from "./lib.mjs";

const input = await readHookInput();
const command = String(input.tool_input?.command ?? "");
if (!command.trim()) process.exit(0);

/** Splits a command line into simple commands on ;, &&, ||, |, & and newlines. */
function segments(text) {
  return text
    .split(/&&|\|\||[;|&\n\r]/)
    .map((part) => part.trim())
    .filter(Boolean);
}

/** Splits a simple command into words, dropping surrounding quotes. */
function words(segment) {
  return (segment.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((word) => word.replace(/^(["'])(.*)\1$/, "$2"));
}

/** Program name without directory or .exe/.cmd suffix, lowercased. */
function programName(word) {
  return word.split(/[\\/]/).pop().toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, "");
}

/** Index of the first word after `program` (allowing wrappers like npx, pnpm exec, & in PowerShell). */
function findProgram(list, names) {
  return list.findIndex((word) => names.includes(programName(word)));
}

/** Non-option words after the program, e.g. ["db", "push"] for `supabase --debug db push`. */
function subcommands(list, start) {
  return list.slice(start + 1).filter((word) => !word.startsWith("-"));
}

const root = projectRoot(input);

for (const segment of segments(command)) {
  const list = words(segment);

  const supabase = findProgram(list, ["supabase"]);
  if (supabase !== -1) {
    const [first, second] = subcommands(list, supabase);
    if (first === "db" && second === "push") {
      block(
        "Blocked: `supabase db push` would migrate the cloud database. The cloud database is migrated " +
          "manually, only after the user confirms.\n" +
          "Instead: apply migrations locally with `supabase migration up --local` (or `pnpm db:reset`), " +
          "run `pnpm db:test`, and ask the user to apply the migration to the cloud.",
      );
    }
    if (first === "link") {
      block(
        "Blocked: `supabase link` would connect the CLI to a cloud project with the default CLI login, " +
          "which belongs to a different account.\n" +
          "Instead: work against the local stack (`pnpm db:start`, `supabase status`) and leave cloud " +
          "changes to the user.",
      );
    }
  }

  const fly = findProgram(list, ["fly", "flyctl"]);
  if (fly !== -1 && subcommands(list, fly)[0] === "deploy") {
    block(
      "Blocked: `fly deploy` ships the worker to production. Deploys happen only on the user's explicit request.\n" +
        "Instead: verify locally (`pnpm --filter @ai-agent/worker test`, `pnpm test:integration`) and ask " +
        "the user to deploy.",
    );
  }

  const gitIndex = findProgram(list, ["git"]);
  if (gitIndex === -1) continue;

  // Skip git's global options (-C <dir>, -c <key=value>, --no-pager, ...) to find the subcommand.
  let i = gitIndex + 1;
  while (i < list.length && list[i].startsWith("-")) {
    i += list[i] === "-C" || list[i] === "-c" ? 2 : 1;
  }
  if (list[i] !== "push") continue;

  const args = list.slice(i + 1);
  const options = args.filter((word) => word.startsWith("-"));
  const positionals = args.filter((word) => !word.startsWith("-"));
  const refspecs = positionals.slice(1); // first positional is the remote

  const isForce =
    options.some((opt) => opt === "--force" || opt.startsWith("--force-with-lease") || opt === "--force-if-includes") ||
    options.some((opt) => /^-[a-zA-Z]+$/.test(opt) && opt.includes("f")) ||
    refspecs.some((spec) => spec.startsWith("+"));
  if (isForce) {
    block(
      "Blocked: force pushes rewrite published history and are never allowed here.\n" +
        "Instead: add a new commit on top (or `git revert`), then push normally. If history really must " +
        "be rewritten, ask the user to do it.",
    );
  }

  const targetsMain = refspecs.some((spec) => {
    const destination = spec.includes(":") ? spec.split(":").pop() : spec;
    return destination === "main" || destination === "refs/heads/main";
  });
  const pushesEverything = options.some((opt) => opt === "--all" || opt === "--mirror" || opt === "--branches");
  const currentBranch = git(root, ["branch", "--show-current"]).stdout;
  const pushesCurrentMain = refspecs.length === 0 && !pushesEverything && currentBranch === "main";

  if (targetsMain || pushesEverything || pushesCurrentMain) {
    block(
      "Blocked: pushing to main is not allowed. Changes reach main only through a reviewed pull request " +
        "that the user merges.\n" +
        "Instead: create a feature branch (`git switch -c feat/<name>`), push that branch after the user " +
        "approves, and open a pull request.",
    );
  }
}

process.exit(0);
