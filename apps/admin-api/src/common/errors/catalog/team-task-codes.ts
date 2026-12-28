import type { ErrorCodeDef } from "../error-code-def";

/**
 * Wave 19（w19-team-task）：Agent Team 共享任务板错误码分片。
 *
 * 归属：`modules/agent/team-task/`。新增码只改本分片；合并点 `error-codes.ts`
 * 由 lead 统一接线。
 */
export const TEAM_TASK_CODES = {
  /** 团队任务不存在（含无权访问：不泄露存在性）。 */
  TEAM_TASK_NOT_FOUND: {
    status: 404,
    zh: "团队任务不存在或无权访问：{{taskId}}",
    en: "Team task does not exist or is not accessible: {{taskId}}",
  },
  /** expectedRevision 与当前 revision 不一致（CAS 竞争失败或传了过期值）。 */
  TEAM_TASK_REVISION_CONFLICT: {
    status: 409,
    zh: "团队任务版本冲突（期望 {{expectedRevision}}，当前 {{currentRevision}}），请刷新后重试",
    en: "Team task revision conflict (expected {{expectedRevision}}, current {{currentRevision}}); refresh and retry",
  },
  /** 认领被阻塞：任务不是 pending，或 blockedBy 仍有未 completed 的依赖。 */
  TEAM_TASK_BLOCKED: {
    status: 409,
    zh: "团队任务当前不可认领：{{reason}}",
    en: "Team task cannot be claimed: {{reason}}",
  },
  /** 每个 rootSession 的非 deleted 任务数达到 256 上限。 */
  TEAM_TASK_LIMIT: {
    status: 409,
    zh: "每个 rootSession 的 团队任务数已达 {{limit}} 条上限",
    en: "Team task limit of {{limit}} per root session has been reached",
  },
  /** 当前任务状态不支持该转换（如 pending 直接 complete）。 */
  TEAM_TASK_INVALID_TRANSITION: {
    status: 409,
    zh: "团队任务状态 {{status}} 不支持该操作",
    en: "Team task in status {{status}} does not support this operation",
  },
  /** 只有任务 owner session 能执行该变更。 */
  TEAM_TASK_NOT_OWNER: {
    status: 403,
    zh: "只有任务所属 session 才能执行该操作",
    en: "Only the task owner session can perform this operation",
  },
  /** 参数校验失败（service 层兜底，HTTP 面由 class-validator 先挡）。 */
  TEAM_TASK_INVALID_ARGUMENT: {
    status: 400,
    zh: "团队任务参数无效：{{detail}}",
    en: "Invalid team task argument: {{detail}}",
  },
  /** blockedBy 形成依赖环。 */
  TEAM_TASK_DEPENDENCY_CYCLE: {
    status: 409,
    zh: "团队任务依赖成环：{{taskId}}",
    en: "Team task dependency cycle: {{taskId}}",
  },
} as const satisfies Record<string, ErrorCodeDef>;
