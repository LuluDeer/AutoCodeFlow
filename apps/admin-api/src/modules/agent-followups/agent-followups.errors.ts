import { AppError } from "../../common/errors/app-error";
import type { ErrorCodeDef } from "../../common/errors/error-code-def";
import { ERROR_CATALOG, type ErrorCode } from "../../common/errors/error-codes";

/**
 * 跨会话跟进待办与有界自唤醒调度域错误码定义。
 *
 * 独立模块在加载期将本域错误码幂等登记进 `ERROR_CATALOG`，不触碰共享
 * `common/errors/error-codes.ts`，同时复用 `AppError` 的 HTTP 状态原型与统一响应信封。
 */
export const AGENT_FOLLOWUPS_ERROR_CODES = {
  AGENT_FOLLOWUP_TODO_NOT_FOUND: {
    status: 404,
    zh: "跟进待办不存在或当前用户无权访问",
    en: "Follow-up todo not found or access denied",
  },
  AGENT_FOLLOWUP_FORBIDDEN: {
    status: 403,
    zh: "无权代其他用户操作跟进待办或唤醒计划",
    en: "Forbidden to manage follow-up todos or wakes for another user",
  },
  AGENT_FOLLOWUP_INVALID_INPUT: {
    status: 400,
    zh: "跟进待办参数非法：{{reason}}",
    en: "Invalid follow-up todo parameter: {{reason}}",
  },
  AGENT_FOLLOWUP_INVALID_LINK_URL: {
    status: 400,
    zh: "参考链接仅允许合法的 https:// URL，且不得包含内嵌凭据或超过 512 字符",
    en: "Reference link must be a valid https:// URL without embedded credentials (max 512 chars)",
  },
  AGENT_WAKE_NOT_FOUND: {
    status: 404,
    zh: "自唤醒计划不存在或当前用户无权访问",
    en: "Scheduled self-wake not found or access denied",
  },
  AGENT_WAKE_SESSION_NOT_FOUND: {
    status: 404,
    zh: "目标会话不存在或当前用户无权操作该会话",
    en: "Target session not found or access denied",
  },
  AGENT_WAKE_INVALID_INPUT: {
    status: 400,
    zh: "自唤醒参数非法：{{reason}}",
    en: "Invalid self-wake parameter: {{reason}}",
  },
  AGENT_WAKE_DELAY_OUT_OF_RANGE: {
    status: 400,
    zh: "自唤醒延迟必须在 1 分钟至 30 天之间（含边界）",
    en: "Self-wake delay must be between 1 minute and 30 days inclusive",
  },
  AGENT_WAKE_OPEN_LIMIT_EXCEEDED: {
    status: 409,
    zh: "单会话打开态自唤醒计划数量已达上限（最多 {{limit}} 条）",
    en: "Open self-wake limit reached for this session (max {{limit}})",
  },
  AGENT_WAKE_RELAY_CAP_EXCEEDED: {
    status: 409,
    zh: "已达到连续自唤醒接力硬上限（{{limit}} 次），需人工发送消息复位后才可继续调度",
    en: "Consecutive self-wake relay cap reached ({{limit}}); a human message is required to reset the streak",
  },
  AGENT_WAKE_NOT_CANCELLABLE: {
    status: 409,
    zh: "当前自唤醒计划状态为 {{status}}，无法取消",
    en: "Self-wake in status {{status}} cannot be cancelled",
  },
} as const satisfies Record<string, ErrorCodeDef>;

const errorCatalog = ERROR_CATALOG as Record<string, ErrorCodeDef>;
for (const [code, def] of Object.entries(AGENT_FOLLOWUPS_ERROR_CODES)) {
  if (!errorCatalog[code]) {
    errorCatalog[code] = def;
  }
}

export type AgentFollowupsErrorCode = keyof typeof AGENT_FOLLOWUPS_ERROR_CODES;

export function followupError(
  code: AgentFollowupsErrorCode,
  params?: Record<string, unknown>,
): AppError {
  return new AppError(code as ErrorCode, params);
}
