// Shared helpers for the Claude Code hooks in this directory.
// Plain Node (no dependencies) so the hooks run the same on Windows, macOS and Linux.
import { spawnSync } from "node:child_process";
import path from "node:path";

export const IS_WINDOWS = process.platform === "win32";

/** Reads the hook input JSON from stdin. Returns {} when stdin is empty or not JSON. */
export async function readHookInput() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

/** Repository root: the session's project dir, then the hook's cwd, then the process cwd. */
export function projectRoot(input = {}) {
  return path.resolve(process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd());
}

/**
 * Converts a file path from tool input to a repo-relative path with forward slashes.
 * Returns null when the file is outside the repository.
 */
export function toRepoPath(root, filePath) {
  if (!filePath || typeof filePath !== "string") return null;
  const absolute = path.resolve(root, filePath);
  const relative = path.relative(root, absolute);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return null;
  return relative.split(path.sep).join("/");
}

/** Path comparison that ignores case on Windows, where the filesystem does. */
export function samePath(a, b) {
  return IS_WINDOWS ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/** Runs git in the repository and returns { ok, stdout }. Never throws. */
export function git(root, args) {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8", windowsHide: true });
  return { ok: result.status === 0, stdout: (result.stdout || "").trim() };
}

/** Prints a message for Claude and exits with code 2 (blocking error per the hooks docs). */
export function block(message) {
  process.stderr.write(`${message.trim()}\n`);
  process.exit(2);
}

/** Keeps the last `lines` lines of command output so feedback stays short. */
export function tail(text, lines = 60) {
  const all = (text || "").trimEnd().split(/\r?\n/);
  return all.length <= lines ? all.join("\n") : ["…", ...all.slice(-lines)].join("\n");
}
