import type { ErrorCodeDef } from "../error-code-def";

/**
 * W4-5：Plan 模式会话内切换 + 计划卡审批授权范围绑定域错误码分片（agent-plan）。
 *
 * 归属：`modules/agent-plan/`（计划卡生命周期、会话 Plan 模式切换、执行前授权范围守卫）。
 * 新增码只改本分片；合并点 `error-codes.ts` 由 lead 统一接线。
 *
 * 文案口径：`zh` 是服务端兜底（裸 API / CLI / 审计留痕要自足），`en` 只作前端
 * 英文词条源。占位符统一 `{{name}}`。不含任何密钥 / 请求正文片段。
 */
export const AGENT_PLAN_CODES = {
  /** 目标会话不存在或不属于当前主体（同形 404，不泄露存在性）。 */
  AGENT_PLAN_SESSION_NOT_FOUND: {
    status: 404,
    zh: "会话 {{sessionId}} 不存在或无权访问",
    en: "Session {{sessionId}} not found or inaccessible",
  },
  /** 计划卡不存在或不属于当前会话主体。 */
  AGENT_PLAN_CARD_NOT_FOUND: {
    status: 404,
    zh: "计划卡 {{cardId}} 不存在",
    en: "Plan card {{cardId}} not found",
  },
  /** 非会话主体（且非管理员）尝试操作。 */
  AGENT_PLAN_FORBIDDEN: {
    status: 403,
    zh: "无权操作该会话的计划卡",
    en: "Not allowed to operate this session's plan card",
  },
  /** 卡片状态不支持本次迁移（如已批准 / 已退出后再次批准）。 */
  AGENT_PLAN_INVALID_STATE: {
    status: 409,
    zh: "计划卡当前状态 {{status}} 不支持该操作",
    en: "Plan card in status {{status}} does not support this operation",
  },
  /** 提交的摘要指纹与服务端卡片内容不符（防批准旧草稿）。 */
  AGENT_PLAN_DIGEST_MISMATCH: {
    status: 409,
    zh: "计划内容已变更，请刷新后再批准",
    en: "Plan content changed; refresh before approving",
  },
  /** 提交的授权范围超出提案范围（只能收紧不能放宽）。 */
  AGENT_PLAN_SCOPE_WIDENED: {
    status: 400,
    zh: "批准授权范围不能超出提案范围：{{detail}}",
    en: "Approved scope cannot widen the proposed scope: {{detail}}",
  },
  /** 计划模式下未持批准授权，写 / 有副作用工具被拒绝。 */
  AGENT_PLAN_GRANT_REQUIRED: {
    status: 403,
    zh: "计划模式下该写操作尚未获得计划批准",
    en: "Write operation not approved by the active plan",
  },
  /** 会话授权快照被篡改（授权指纹校验不符）。 */
  AGENT_PLAN_GRANT_TAMPERED: {
    status: 403,
    zh: "计划授权快照校验失败，已按篡改拒绝",
    en: "Plan grant snapshot failed verification and was rejected as tampered",
  },
  /** 工具或参数路径不在已批准授权范围内。 */
  AGENT_PLAN_SCOPE_DENIED: {
    status: 403,
    zh: "操作不在已批准的计划授权范围内：{{detail}}",
    en: "Operation is outside the approved plan scope: {{detail}}",
  },
  /** 计划卡载荷校验失败（步骤 / 授权范围结构非法）。 */
  AGENT_PLAN_PAYLOAD_INVALID: {
    status: 400,
    zh: "计划卡载荷不合法：{{detail}}",
    en: "Invalid plan card payload: {{detail}}",
  },
  /** 并发步骤写作用域冲突（409，携带 collisions / waves 供前端渲染冲突图）。 */
  CREW_WRITE_SCOPE_COLLISION: {
    status: 409,
    zh: "{{message}}",
    en: "{{message}}",
  },
  /** 写作用域路径含上级目录跳转（..）。 */
  CREW_INVALID_WRITE_SCOPE: {
    status: 400,
    zh: "{{message}}",
    en: "{{message}}",
  },
  /** 计划步骤依赖成环。 */
  CREW_DEPENDENCY_CYCLE: {
    status: 400,
    zh: "{{message}}",
    en: "{{message}}",
  },
} as const satisfies Record<string, ErrorCodeDef>;
