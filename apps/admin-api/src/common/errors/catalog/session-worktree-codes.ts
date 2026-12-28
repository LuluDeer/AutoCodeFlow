import type { ErrorCodeDef } from "../error-code-def";

/**
 * Wave 20（w20-session-worktree）：会话隔离工作树错误码分片。
 *
 * 归属：`modules/agent/session-worktree/`。新增码只改本分片；
 * 合并点 `error-codes.ts` 由 lead 统一接线。
 */
export const SESSION_WORKTREE_CODES = {
  /** 工作树记录不存在（含无权访问：不泄露存在性）。 */
  SESSION_WORKTREE_NOT_FOUND: {
    status: 404,
    zh: "会话工作树不存在或无权访问：{{worktreeId}}",
    en: "Session worktree not found or not accessible: {{worktreeId}}",
  },
  /** 仓库路径不是可用的目录，或缺少 .git 标记。 */
  SESSION_WORKTREE_INVALID_REPO: {
    status: 400,
    zh: "仓库路径无效：{{reason}}",
    en: "Invalid repository path: {{reason}}",
  },
  /** 派生的工作树路径越出仓库目录（路径逃逸）。 */
  SESSION_WORKTREE_PATH_ESCAPE: {
    status: 400,
    zh: "工作树路径越出仓库目录，已拒绝",
    en: "Worktree path escapes the repository directory and was rejected",
  },
  /** git worktree 子命令执行失败。 */
  SESSION_WORKTREE_GIT_FAILED: {
    status: 500,
    zh: "工作树命令执行失败：{{detail}}",
    en: "Worktree command failed: {{detail}}",
  },
  /** 条件写的命中数不足：状态已被并发修改。 */
  SESSION_WORKTREE_STATE_CONFLICT: {
    status: 409,
    zh: "工作树状态已变化，请刷新后重试",
    en: "Worktree state has changed; refresh and retry",
  },
  /** 参数校验失败（service 层兜底，HTTP 面由 class-validator 先挡）。 */
  SESSION_WORKTREE_INVALID_ARGUMENT: {
    status: 400,
    zh: "会话工作树请求参数无效：{{detail}}",
    en: "Invalid session worktree request: {{detail}}",
  },
} as const satisfies Record<string, ErrorCodeDef>;
