// Stop hook.
// 1. A new migration must come with changes in supabase/tests/database (pgTAP).
// 2. If code changed, run `pnpm typecheck` and the web and worker unit tests.
// Exit 2 sends the report back to Claude, which keeps working. When Claude is already
// continuing because of this hook (stop_hook_active), the hook exits at once, so it can
// never loop.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { IS_WINDOWS, block, git, projectRoot, readHookInput, tail } from "./lib.mjs";

const input = await readHookInput();
if (input.stop_hook_active === true) process.exit(0);

const root = projectRoot(input);
if (!git(root, ["rev-parse", "--is-inside-work-tree"]).ok) process.exit(0);

/** Files changed in the working tree (staged, unstaged, untracked), with their status. */
function workingTreeChanges() {
  const status = spawnSync("git", ["status", "--porcelain=v1", "-z", "-uall"], { cwd: root, encoding: "utf8", windowsHide: true });
  const entries = (status.stdout || "").split("\0").filter(Boolean);
  const changes = [];
  for (let i = 0; i < entries.length; i++) {
    const code = entries[i].slice(0, 2);
    changes.push({ code, file: entries[i].slice(3) });
    if (code.startsWith("R") || code.startsWith("C")) i++; // skip the rename source
  }
  return changes;
}

/** Files added or changed on this branch compared with main (committed work). */
function branchChanges(filter) {
  const base = ["main", "origin/main"].find((ref) => git(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).ok);
  if (!base) return [];
  const diff = git(root, ["diff", "--name-only", `--diff-filter=${filter}`, `${base}...HEAD`]);
  return diff.ok && diff.stdout ? diff.stdout.split(/\r?\n/) : [];
}

const changes = workingTreeChanges();
const isMigration = (file) => /^supabase\/migrations\/[^/]+\.sql$/.test(file);
const isDbTest = (file) => file.startsWith("supabase/tests/database/");

// --- 1. Migrations need pgTAP coverage -----------------------------------------------
const newMigrations = new Set([
  ...changes.filter((c) => (c.code === "??" || c.code.includes("A")) && isMigration(c.file)).map((c) => c.file),
  ...branchChanges("A").filter(isMigration),
]);
const dbTestsTouched =
  changes.some((c) => isDbTest(c.file)) || branchChanges("ACMR").some(isDbTest);

if (newMigrations.size > 0 && !dbTestsTouched) {
  block(
    `New migration(s) without pgTAP coverage: ${[...newMigrations].join(", ")}.\n` +
      "Every migration that changes schema, policies or privileges needs tests in " +
      "supabase/tests/database/*.test.sql (begin; select plan(n); ... select * from finish(); rollback;).\n" +
      "Add or extend a test file, run `pnpm db:test` against the local stack, then finish.",
  );
}

// --- 2. Typecheck and unit tests when code changed ------------------------------------
const CODE = /^(apps|packages)\/.+\.(ts|tsx|js|jsx|mjs|cjs)$|^(apps|packages)\/[^/]+\/(package\.json|tsconfig[^/]*\.json)$|^(package\.json|pnpm-lock\.yaml|tsconfig[^/]*\.json)$/;
const codeChanges = changes.filter((c) => CODE.test(c.file) && !c.file.includes("/node_modules/"));
if (codeChanges.length === 0) process.exit(0);

// Skip the run when the code is byte-for-byte what already passed (saves minutes per stop).
const hash = createHash("sha256");
hash.update(git(root, ["diff", "HEAD", "--", ...codeChanges.map((c) => c.file)]).stdout);
for (const change of codeChanges.filter((c) => c.code === "??")) {
  const file = path.join(root, change.file);
  if (existsSync(file)) hash.update(change.file).update(readFileSync(file));
}
const fingerprint = hash.digest("hex");
const cacheDir = path.join(os.tmpdir(), "claude-hooks");
const cacheFile = path.join(cacheDir, `stop-${createHash("sha256").update(root).digest("hex").slice(0, 16)}.txt`);
try {
  if (readFileSync(cacheFile, "utf8") === fingerprint) process.exit(0);
} catch {
  // no cache yet
}

const CHECKS = [
  ["pnpm typecheck", ["typecheck"]],
  ["pnpm --filter @ai-agent/web test", ["--filter", "@ai-agent/web", "test"]],
  ["pnpm --filter @ai-agent/worker test", ["--filter", "@ai-agent/worker", "test"]],
];

const failures = [];
for (const [label, args] of CHECKS) {
  // pnpm is a .cmd shim on Windows, which needs a shell; the arguments are fixed strings.
  const result = spawnSync(IS_WINDOWS ? "pnpm.cmd" : "pnpm", args, {
    cwd: root,
    encoding: "utf8",
    shell: IS_WINDOWS,
    windowsHide: true,
    env: { ...process.env, FORCE_COLOR: "0", NO_COLOR: "1", CI: "1" },
  });
  if (result.status !== 0) {
    failures.push(`$ ${label} (exit ${result.status ?? result.signal ?? "error"})\n${tail(`${result.stdout ?? ""}${result.stderr ?? ""}`, 50)}`);
  }
}

if (failures.length > 0) {
  block(
    `Code changed and the checks failed:\n\n${failures.join("\n\n")}\n\n` +
      "Fix the failures and rerun the failing command yourself before reporting the work as done.",
  );
}

try {
  mkdirSync(cacheDir, { recursive: true });
  writeFileSync(cacheFile, fingerprint);
} catch {
  // caching is best effort
}
process.exit(0);
