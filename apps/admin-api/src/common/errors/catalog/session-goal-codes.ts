import type { ErrorCodeDef } from "../error-code-def";

/**
 * Wave 21（w21-session-goal）：会话级目标错误码分片。
 *
 * 归属：`modules/agent/session-goal/`。新增码只改本分片；
 * 合并点 `error-codes.ts` 由 lead 统一接线。
 */
export const SESSION_GOAL_CODES = {
  /** 会话目标不存在（或该会话无权访问，同形不泄露存在性）。 */
  SESSION_GOAL_NOT_FOUND: {
    status: 404,
    zh: "会话目标不存在或无权访问：{{sessionId}}",
    en: "Session goal not found or not accessible: {{sessionId}}",
  },
  /** 该会话已有会话目标：同一会话只能有一条 goal 行（sessionId 唯一）。 */
  SESSION_GOAL_ALREADY_EXISTS: {
    status: 409,
    zh: "该会话已存在会话目标，请先清除或更新现有目标",
    en: "A session goal already exists for this session; clear or update it instead",
  },
  /** 期望 revision 与当前不匹配：CAS 条件写 0 行。 */
  SESSION_GOAL_REVISION_CONFLICT: {
    status: 409,
    zh: "会话目标版本已变化：期望 {{expectedRevision}}，当前 {{currentRevision}}，请刷新后重试",
    en: "Session goal revision conflict: expected {{expectedRevision}}, current {{currentRevision}}; refresh and retry",
  },
  /** 当前阶段不允许该状态转移。 */
  SESSION_GOAL_INVALID_TRANSITION: {
    status: 409,
    zh: "会话目标当前阶段 {{phase}} 不允许此操作：{{action}}",
    en: "Session goal phase {{phase}} does not allow this action: {{action}}",
  },
  /** 轮次已达 maxGoalRounds 上限。 */
  SESSION_GOAL_LIMIT_REACHED: {
    status: 409,
    zh: "会话目标轮次已达上限：{{roundsStarted}}/{{maxGoalRounds}}",
    en: "Session goal round limit reached: {{roundsStarted}}/{{maxGoalRounds}}",
  },
  /** 参数校验失败（service 层兜底，HTTP 面由 class-validator 先挡）。 */
  SESSION_GOAL_INVALID_ARGUMENT: {
    status: 400,
    zh: "会话目标请求参数无效：{{detail}}",
    en: "Invalid session goal request: {{detail}}",
  },
} as const satisfies Record<string, ErrorCodeDef>;
