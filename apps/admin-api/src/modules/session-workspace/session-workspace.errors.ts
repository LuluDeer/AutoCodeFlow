import { AppError } from "../../common/errors/app-error";
import type { ErrorCodeDef } from "../../common/errors/error-code-def";
import { ERROR_CATALOG, type ErrorCode } from "../../common/errors/error-codes";

/**
 * 会话工作画布域错误码定义。
 *
 * 独立模块按既定约定在加载期把本域错误码幂等登记进 `ERROR_CATALOG`，
 * 不触碰共享 `common/errors/error-codes.ts`，同时保证 `AppError` 响应信封与
 * HTTP 状态码原型完整一致。
 */
export const SESSION_WORKSPACE_ERROR_CODES = {
  SESSION_WORKSPACE_ITEM_NOT_FOUND: {
    status: 404,
    zh: "会话画布产物不存在或不属于当前会话",
    en: "Session workspace artifact not found or does not belong to this session",
  },
  SESSION_WORKSPACE_VERSION_NOT_FOUND: {
    status: 404,
    zh: "产物修订版本 v{{version}} 不存在或已被历史窗口裁剪",
    en: "Workspace artifact revision v{{version}} not found or pruned from history window",
  },
  SESSION_WORKSPACE_VERSION_CONFLICT: {
    status: 409,
    zh: "产物版本冲突：当前版本为 v{{currentVersion}}，期望版本为 v{{expectedVersion}}",
    en: "Workspace artifact version conflict: current is v{{currentVersion}}, expected v{{expectedVersion}}",
  },
  SESSION_WORKSPACE_LIMIT_EXCEEDED: {
    status: 409,
    zh: "单个会话画布产物数量已达上限（{{limit}} 条）",
    en: "Session workspace artifact limit reached ({{limit}} items)",
  },
  SESSION_WORKSPACE_INVALID_INPUT: {
    status: 400,
    zh: "会话画布产物参数非法：{{reason}}",
    en: "Invalid session workspace artifact parameter: {{reason}}",
  },
} as const satisfies Record<string, ErrorCodeDef>;

const errorCatalog = ERROR_CATALOG as Record<string, ErrorCodeDef>;
for (const [code, def] of Object.entries(SESSION_WORKSPACE_ERROR_CODES)) {
  if (!errorCatalog[code]) {
    errorCatalog[code] = def;
  }
}

export type SessionWorkspaceErrorCode =
  keyof typeof SESSION_WORKSPACE_ERROR_CODES;

export function workspaceError(
  code: SessionWorkspaceErrorCode,
  params?: Record<string, unknown>,
): AppError {
  return new AppError(code as ErrorCode, params);
}
