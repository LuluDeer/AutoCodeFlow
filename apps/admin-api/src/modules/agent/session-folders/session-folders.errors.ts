import { AppError } from "../../../common/errors/app-error";
import type { ErrorCodeDef } from "../../../common/errors/error-code-def";
import {
  ERROR_CATALOG,
  type ErrorCode,
} from "../../../common/errors/error-codes";

/**
 * W44-7（r78 G2）：会话文件夹域错误码定义。
 *
 * 与 `session-reference.errors.ts` 同口径：模块加载时幂等自注册进 `ERROR_CATALOG`，
 * 使 `AppError` 在主集成合入码表前即可完整输出 status / zh / en 与内置异常原型链；
 * 合并后本循环为 no-op。
 */
export const AGENT_SESSION_FOLDER_CODES = {
  /** 文件夹不存在、无权访问或他人私有文件夹（同形 404，不泄露存在性）。 */
  AGENT_SESSION_FOLDER_NOT_FOUND: {
    status: 404,
    zh: "会话文件夹不存在或无权访问",
    en: "Agent session folder not found or not accessible",
  },
  /** 单用户个人私有文件夹数量达到上限（50 个）。 */
  AGENT_SESSION_FOLDER_LIMIT_EXCEEDED: {
    status: 400,
    zh: "个人私有文件夹数量已达上限（最多 {{limit}} 个）",
    en: "Private session folder limit exceeded (maximum {{limit}})",
  },
  /** 请求参数不合法（名称为空、颜色或图标格式不合法等）。 */
  AGENT_SESSION_FOLDER_INVALID: {
    status: 400,
    zh: "会话文件夹请求不合法：{{reason}}",
    en: "Invalid agent session folder request: {{reason}}",
  },
  /** 指定项目不存在或当前用户无权访问（同形 404）。 */
  AGENT_SESSION_FOLDER_PROJECT_NOT_FOUND: {
    status: 404,
    zh: "指定项目不存在或无权访问",
    en: "Project not found or not accessible",
  },
  /** 指定会话不存在或当前用户无权访问（同形 404）。 */
  AGENT_SESSION_FOLDER_SESSION_NOT_FOUND: {
    status: 404,
    zh: "指定会话不存在或无权访问",
    en: "Agent session not found or not accessible",
  },
} as const satisfies Record<string, ErrorCodeDef>;

const catalog = ERROR_CATALOG as Record<string, ErrorCodeDef>;
for (const [code, def] of Object.entries(AGENT_SESSION_FOLDER_CODES)) {
  if (!catalog[code]) {
    catalog[code] = def;
  }
}

export type AgentSessionFolderErrorCode =
  keyof typeof AGENT_SESSION_FOLDER_CODES;

function fail(
  code: AgentSessionFolderErrorCode,
  params?: Record<string, unknown>,
): AppError {
  return new AppError(code as ErrorCode, params);
}

export const SessionFolderErrors = {
  notFound: (): AppError => fail("AGENT_SESSION_FOLDER_NOT_FOUND"),
  limitExceeded: (limit: number): AppError =>
    fail("AGENT_SESSION_FOLDER_LIMIT_EXCEEDED", { limit }),
  invalid: (reason: string): AppError =>
    fail("AGENT_SESSION_FOLDER_INVALID", { reason }),
  projectNotFound: (): AppError =>
    fail("AGENT_SESSION_FOLDER_PROJECT_NOT_FOUND"),
  sessionNotFound: (): AppError =>
    fail("AGENT_SESSION_FOLDER_SESSION_NOT_FOUND"),
};
