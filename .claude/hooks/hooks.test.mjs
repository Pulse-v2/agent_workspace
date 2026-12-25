// Tests for the Claude Code hooks in this directory.
// Each hook gets its input JSON on stdin, like Claude Code sends it, and the test checks the
// exit code and the message. Dangerous commands are only passed as text; nothing runs them.
// Run: node --test .claude/hooks/hooks.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const HOOKS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HOOKS_DIR, "..", "..");
const tempDirs = [];

after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

/** Runs a hook script with `input` on stdin and CLAUDE_PROJECT_DIR set to `root`. */
function runHook(script, input, root) {
  const result = spawnSync(process.execPath, [path.join(HOOKS_DIR, script)], {
    input: JSON.stringify(input),
    encoding: "utf8",
    env: { ...process.env, CLAUDE_PROJECT_DIR: root },
    windowsHide: true,
    timeout: 300_000,
  });
  return { code: result.status, stderr: result.stderr ?? "", stdout: result.stdout ?? "" };
}

function gitIn(cwd, ...args) {
  const result = spawnSync("git", ["-c", "user.name=Hook Test", "-c", "user.email=hooks@example.test", ...args], {
    cwd,
    encoding: "utf8",
    windowsHide: true,
  });
  assert.equal(result.status, 0, `git ${args.join(" ")} failed: ${result.stderr}`);
}

function writeFile(root, relative, content) {
  const file = path.join(root, ...relative.split("/"));
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
  return file;
}

/** A throwaway git repo whose main branch holds one migration. Returns its path. */
function makeRepo({ branch, withMain = true, files = {} } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), "hook-test-"));
  tempDirs.push(root);
  gitIn(root, "init", "-q", "-b", withMain ? "main" : "trunk");
  writeFile(root, "supabase/migrations/202601010001_init.sql", "create table t (id int);\n");
  writeFile(root, "supabase/tests/database/init.test.sql", "begin; select plan(0); select * from finish(); rollback;\n");
  for (const [relative, content] of Object.entries(files)) writeFile(root, relative, content);
  gitIn(root, "add", "-A");
  gitIn(root, "commit", "-q", "-m", "init");
  if (branch && branch !== (withMain ? "main" : "trunk")) gitIn(root, "switch", "-q", "-c", branch);
  return root;
}

const editInput = (file) => ({ hook_event_name: "PreToolUse", tool_name: "Edit", tool_input: { file_path: file } });
const commandInput = (command, tool = "Bash") => ({ hook_event_name: "PreToolUse", tool_name: tool, tool_input: { command } });

// ---------------------------------------------------------------------------------------
describe("guard-files (PreToolUse: Edit/Write)", () => {
  const root = makeRepo({ branch: "feat/x" });

  test("blocks an edit of a migration that is already on main", () => {
    const { code, stderr } = runHook("guard-files.mjs", editInput(path.join(root, "supabase", "migrations", "202601010001_init.sql")), root);
    assert.equal(code, 2);
    assert.match(stderr, /already on main/);
    assert.match(stderr, /Instead: add a new migration/);
  });

  test("blocks a Write to the generated database types", () => {
    const file = path.join(root, "apps", "web", "src", "lib", "supabase", "database.types.ts");
    const { code, stderr } = runHook("guard-files.mjs", { tool_name: "Write", tool_input: { file_path: file, content: "x" } }, root);
    assert.equal(code, 2);
    assert.match(stderr, /generated/);
    assert.match(stderr, /pnpm db:types/);
  });

  test("blocks when main cannot be found, and says how to fix it", () => {
    const noMain = makeRepo({ withMain: false });
    const { code, stderr } = runHook("guard-files.mjs", editInput(path.join(noMain, "supabase", "migrations", "202601010001_init.sql")), noMain);
    assert.equal(code, 2);
    assert.match(stderr, /git fetch origin main/);
  });

  test("allows a new migration", () => {
    const { code, stderr } = runHook("guard-files.mjs", editInput(path.join(root, "supabase", "migrations", "202612250001_add_index.sql")), root);
    assert.equal(code, 0, stderr);
  });

  test("allows ordinary files and files outside the repo", () => {
    assert.equal(runHook("guard-files.mjs", editInput(path.join(root, "README.md")), root).code, 0);
    assert.equal(runHook("guard-files.mjs", editInput(path.join(os.tmpdir(), "elsewhere.sql")), root).code, 0);
  });
});

// ---------------------------------------------------------------------------------------
describe("guard-commands (PreToolUse: Bash/PowerShell)", () => {
  const featureRepo = makeRepo({ branch: "feat/x" });
  const mainRepo = makeRepo({ branch: "main" });

  const blocked = [
    ["supabase db push", /supabase db push.*cloud database/s, featureRepo],
    ["npx supabase --debug db push --linked", /supabase db push/, featureRepo],
    ["supabase link --project-ref abc", /supabase link/, featureRepo],
    ["fly deploy -a northstar-worker", /fly deploy.*production/s, featureRepo],
    ["flyctl.exe deploy", /fly deploy/, featureRepo],
    ["git push origin main", /pushing to main/, featureRepo],
    ["git push -u origin HEAD:main", /pushing to main/, featureRepo],
    ["git -C . push origin refs/heads/main", /pushing to main/, featureRepo],
    ["git push --all origin", /pushing to main/, featureRepo],
    ["git push", /pushing to main/, mainRepo],
    ["git push --force origin feat/x", /force push/, featureRepo],
    ["git push -f", /force push/, featureRepo],
    ["git push -uf origin feat/x", /force push/, featureRepo],
    ["git push --force-with-lease origin feat/x", /force push/, featureRepo],
    ["git push origin +feat/x", /force push/, featureRepo],
    ["git status && git push origin main", /pushing to main/, featureRepo],
  ];
  for (const [command, message, root] of blocked) {
    test(`blocks: ${command}`, () => {
      const { code, stderr } = runHook("guard-commands.mjs", commandInput(command), root);
      assert.equal(code, 2);
      assert.match(stderr, message);
      assert.match(stderr, /Instead:/);
    });
  }

  test("blocks the same commands from the PowerShell tool", () => {
    const { code, stderr } = runHook("guard-commands.mjs", commandInput("git status; git push origin main", "PowerShell"), featureRepo);
    assert.equal(code, 2);
    assert.match(stderr, /pushing to main/);
  });

  const allowed = [
    "git push -u origin feat/x",
    "git push",
    "git push --follow-tags origin feat/x",
    "supabase migration up --local",
    "supabase db reset",
    "fly machine start 1234567890abcd -a example-app",
    'git commit -m "push main later"',
    "pnpm typecheck",
  ];
  for (const command of allowed) {
    test(`allows: ${command}`, () => {
      const { code, stderr } = runHook("guard-commands.mjs", commandInput(command), featureRepo);
      assert.equal(code, 0, stderr);
    });
  }
});

// ---------------------------------------------------------------------------------------
// post-edit runs the real ESLint and vitest of apps/web and apps/worker, so it uses the repo
// itself with probe files that are removed afterwards.
describe("post-edit (PostToolUse: ESLint + vitest related)", () => {
  const probes = [];
  after(() => {
    for (const file of probes) rmSync(file, { force: true });
  });
  const probe = (relative, content) => {
    const file = writeFile(REPO_ROOT, relative, content);
    probes.push(file);
    return file;
  };
  const postInput = (file) => ({ hook_event_name: "PostToolUse", tool_name: "Edit", tool_input: { file_path: file } });

  test("reports ESLint errors in an edited apps/web file", () => {
    const file = probe(`apps/web/src/__hook_probe_${process.pid}.ts`, "var legacy = 1;\nexport const value = legacy;\n");
    const { code, stderr } = runHook("post-edit.mjs", postInput(file), REPO_ROOT);
    assert.equal(code, 2);
    assert.match(stderr, /ESLint failed/);
    assert.match(stderr, /no-var/);
  });

  test("reports a failing related test in apps/worker", () => {
    const file = probe(
      `apps/worker/src/__hook_probe_${process.pid}.test.ts`,
      'import { expect, test } from "vitest";\ntest("probe", () => { expect(1).toBe(2); });\n',
    );
    const { code, stderr } = runHook("post-edit.mjs", postInput(file), REPO_ROOT);
    assert.equal(code, 2);
    assert.match(stderr, /vitest related failed/);
    assert.match(stderr, /@ai-agent\/worker/);
  });

  test("passes for a clean apps/web file with passing related tests", () => {
    const file = path.join(REPO_ROOT, "apps", "web", "src", "features", "audit", "view-model.ts");
    const { code, stderr } = runHook("post-edit.mjs", postInput(file), REPO_ROOT);
    assert.equal(code, 0, stderr);
  });

  test("skips files that are not web or worker code", () => {
    assert.equal(runHook("post-edit.mjs", postInput(path.join(REPO_ROOT, "README.md")), REPO_ROOT).code, 0);
    assert.equal(runHook("post-edit.mjs", postInput(path.join(REPO_ROOT, "packages", "shared", "src", "index.ts")), REPO_ROOT).code, 0);
  });
});

// ---------------------------------------------------------------------------------------
// stop-checks runs in throwaway pnpm workspaces whose typecheck/test scripts are tiny Node
// one-liners, so the pass and fail paths are deterministic and fast.
describe("stop-checks (Stop)", () => {
  const workspace = (typecheckExit) =>
    makeRepo({
      branch: "feat/x",
      files: {
        "package.json": JSON.stringify({
          name: "fixture",
          private: true,
          scripts: {
            typecheck: `node -e "console.error('src/a.ts(1,1): error TS2322: fake type error'); process.exit(${typecheckExit})"`,
          },
        }),
        "pnpm-workspace.yaml": "packages:\n  - apps/*\n",
        "apps/web/package.json": JSON.stringify({ name: "@ai-agent/web", private: true, scripts: { test: 'node -e "0"' } }),
        "apps/worker/package.json": JSON.stringify({ name: "@ai-agent/worker", private: true, scripts: { test: 'node -e "0"' } }),
      },
    });
  const stopInput = (active = false) => ({ hook_event_name: "Stop", stop_hook_active: active });

  test("blocks a new migration without pgTAP changes", () => {
    const root = makeRepo({ branch: "feat/x" });
    writeFile(root, "supabase/migrations/202612250001_add_index.sql", "create index on t (id);\n");
    const { code, stderr } = runHook("stop-checks.mjs", stopInput(), root);
    assert.equal(code, 2);
    assert.match(stderr, /without pgTAP coverage/);
    assert.match(stderr, /202612250001_add_index\.sql/);
    assert.match(stderr, /pnpm db:test/);
  });

  test("blocks a migration committed on the branch without pgTAP changes", () => {
    const root = makeRepo({ branch: "feat/x" });
    writeFile(root, "supabase/migrations/202612250002_committed.sql", "select 1;\n");
    gitIn(root, "add", "-A");
    gitIn(root, "commit", "-q", "-m", "migration");
    const { code, stderr } = runHook("stop-checks.mjs", stopInput(), root);
    assert.equal(code, 2);
    assert.match(stderr, /202612250002_committed\.sql/);
  });

  test("allows a new migration that comes with a pgTAP change", () => {
    const root = makeRepo({ branch: "feat/x" });
    writeFile(root, "supabase/migrations/202612250001_add_index.sql", "create index on t (id);\n");
    writeFile(root, "supabase/tests/database/add_index.test.sql", "begin; select plan(0); select * from finish(); rollback;\n");
    const { code, stderr } = runHook("stop-checks.mjs", stopInput(), root);
    assert.equal(code, 0, stderr);
  });

  test("blocks when code changed and typecheck fails", () => {
    const root = workspace(1);
    writeFile(root, "apps/web/src/a.ts", "export const a = 1;\n");
    const { code, stderr } = runHook("stop-checks.mjs", stopInput(), root);
    assert.equal(code, 2);
    assert.match(stderr, /checks failed/);
    assert.match(stderr, /pnpm typecheck/);
    assert.match(stderr, /TS2322/);
  });

  test("passes when code changed and all checks pass", () => {
    const root = workspace(0);
    writeFile(root, "apps/web/src/a.ts", "export const a = 1;\n");
    const { code, stderr } = runHook("stop-checks.mjs", stopInput(), root);
    assert.equal(code, 0, stderr);
  });

  test("stop_hook_active: exits 0 at once even when it would block (no loop)", () => {
    const root = makeRepo({ branch: "feat/x" });
    writeFile(root, "supabase/migrations/202612250001_add_index.sql", "select 1;\n");
    const { code, stderr } = runHook("stop-checks.mjs", stopInput(true), root);
    assert.equal(code, 0);
    assert.equal(stderr, "");
  });

  test("passes on a clean tree without running anything", () => {
    const root = makeRepo({ branch: "feat/x" });
    const { code, stderr } = runHook("stop-checks.mjs", stopInput(), root);
    assert.equal(code, 0, stderr);
  });
});
