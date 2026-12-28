import * as path from "node:path";
import { sessionWorktreeError } from "./session-worktree.errors";

/**
 * Wave 20（w20-session-worktree）：会话隔离工作树的纯函数（不碰 DB / 子进程）。
 *
 * - 路径固定为 `<repoPath>/.agents/worktrees/<session 前 8 位>`；
 * - 分支固定为 `agent-session/<session 前 8 位>`；
 * - 任何落盘前都必须过 assertInsideRepo，防 `..` / 绝对路径逃逸。
 */
export const SESSION_WORKTREE_DIR = ".agents";
export const SESSION_WORKTREE_SUBDIR = "worktrees";
export const SESSION_WORKTREE_BRANCH_PREFIX = "agent-session";

/**
 * sessionId 的路径 / 分支安全前缀：只保留字母、数字、下划线与连字符，
 * 固定取前 8 位（与分支名口径一致）。
 */
export function safeSessionPrefix(sessionId: string): string {
  const raw = typeof sessionId === "string" ? sessionId.trim() : "";
  const cleaned = raw.replace(/[^A-Za-z0-9_-]/g, "");
  if (!cleaned) {
    throw sessionWorktreeError("SESSION_WORKTREE_INVALID_ARGUMENT", {
      detail: "会话标识不能为空",
    });
  }
  return cleaned.slice(0, 8);
}

/** 生成该会话的工作树目录：`<repoPath>/.agents/worktrees/<safe session 前缀>`。 */
export function buildSessionWorktreePath(
  repoPath: string,
  sessionId: string,
): string {
  return path.join(
    repoPath,
    SESSION_WORKTREE_DIR,
    SESSION_WORKTREE_SUBDIR,
    safeSessionPrefix(sessionId),
  );
}

/** 生成该会话的独占分支：`agent-session/<sessionId 前8位>`。 */
export function buildSessionWorktreeBranch(sessionId: string): string {
  return `${SESSION_WORKTREE_BRANCH_PREFIX}/${safeSessionPrefix(sessionId)}`;
}

/**
 * 断言 worktreePath 严格位于 repoPath 之内（不接受 repoPath 自身）。
 * 用 path.relative 判归属，天然挡住 `/repo` 与 `/repo-other` 的前缀混淆。
 */
export function assertInsideRepo(repoPath: string, worktreePath: string): void {
  const repo = path.resolve(repoPath);
  const target = path.resolve(worktreePath);
  const rel = path.relative(repo, target);
  const escapes =
    rel === "" ||
    rel === ".." ||
    rel.startsWith(`..${path.sep}`) ||
    path.isAbsolute(rel);
  if (escapes) {
    throw sessionWorktreeError("SESSION_WORKTREE_PATH_ESCAPE", {
      worktreePath,
    });
  }
}

/**
 * `git worktree add` 的完整 argv：
 * ['-C', repoPath, 'worktree', 'add', '-b', branch, path, base || 'HEAD']
 */
export function buildWorktreeAddArgs(
  repoPath: string,
  worktreePath: string,
  branch: string,
  base?: string | null,
): string[] {
  const baseArg = (base ?? "").trim() || "HEAD";
  return [
    "-C",
    repoPath,
    "worktree",
    "add",
    "-b",
    branch,
    worktreePath,
    baseArg,
  ];
}

/** `git worktree remove` 的完整 argv：['-C', repoPath, 'worktree', 'remove', path] */
export function buildWorktreeRemoveArgs(
  repoPath: string,
  worktreePath: string,
): string[] {
  return ["-C", repoPath, "worktree", "remove", worktreePath];
}
