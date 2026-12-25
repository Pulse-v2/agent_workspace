// PostToolUse hook for file edits.
// Lints the edited file when it belongs to apps/web, and runs `vitest related` for edited
// files in apps/web or apps/worker. Failures go back to Claude (exit 2); the edit itself stays.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { block, projectRoot, readHookInput, tail, toRepoPath } from "./lib.mjs";

const CODE_FILE = /\.(ts|tsx|js|jsx|mjs|cjs)$/;
const PACKAGES = { "apps/web/": "@ai-agent/web", "apps/worker/": "@ai-agent/worker" };

const input = await readHookInput();
const root = projectRoot(input);
const toolInput = input.tool_input ?? {};
const repoPath = toRepoPath(root, toolInput.file_path);

if (!repoPath || !CODE_FILE.test(repoPath) || /(^|\/)(node_modules|\.next|dist)\//.test(repoPath)) process.exit(0);

const packageDir = Object.keys(PACKAGES).find((dir) => repoPath.startsWith(dir));
if (!packageDir) process.exit(0);

const cwd = path.join(root, packageDir);
const fileInPackage = repoPath.slice(packageDir.length);
if (!existsSync(path.join(cwd, fileInPackage))) process.exit(0);

/** Runs a package-local Node CLI without a shell, so paths are never re-parsed. */
function runNodeCli(entry, args) {
  const script = path.join(cwd, "node_modules", ...entry.split("/"));
  if (!existsSync(script)) return { skipped: `${entry} is not installed; run pnpm install` };
  const result = spawnSync(process.execPath, [script, ...args], {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    env: { ...process.env, FORCE_COLOR: "0", NO_COLOR: "1", CI: "1" },
  });
  return { ok: result.status === 0, output: `${result.stdout ?? ""}${result.stderr ?? ""}` };
}

const problems = [];

if (packageDir === "apps/web/") {
  const lint = runNodeCli("eslint/bin/eslint.js", ["--no-warn-ignored", fileInPackage]);
  if (lint.skipped) problems.push(`ESLint skipped: ${lint.skipped}.`);
  else if (!lint.ok) problems.push(`ESLint failed for ${repoPath}:\n${tail(lint.output, 40)}`);
}

const related = runNodeCli("vitest/vitest.mjs", ["related", fileInPackage, "--run", "--passWithNoTests", "--reporter=dot"]);
if (related.skipped) problems.push(`vitest skipped: ${related.skipped}.`);
else if (!related.ok) problems.push(`vitest related failed for ${repoPath} (${PACKAGES[packageDir]}):\n${tail(related.output, 60)}`);

if (problems.length > 0) {
  block(`${problems.join("\n\n")}\n\nFix the problems above in the edited code before moving on. The edit was saved.`);
}

process.exit(0);
