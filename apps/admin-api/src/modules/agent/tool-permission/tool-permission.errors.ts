import { AppError } from "../../../common/errors/app-error";
import { TOOL_PERMISSION_CODES } from "../../../common/errors/catalog/tool-permission-codes";
import {
  ERROR_CATALOG,
  type ErrorCode,
} from "../../../common/errors/error-codes";

export type ToolPermissionErrorCode = keyof typeof TOOL_PERMISSION_CODES;

/**
 * lead 把 TOOL_PERMISSION_CODES 合并进 ERROR_CATALOG 之前，本模块独立加载
 * 也能让 AppError 解析到本域的 status / zh / en；接线后本循环为 no-op。
 */
function ensureToolPermissionCodesRegistered(): void {
  const catalog = ERROR_CATALOG as Record<string, unknown>;
  for (const [code, def] of Object.entries(TOOL_PERMISSION_CODES)) {
    if (!catalog[code]) catalog[code] = def;
  }
}

export function toolPermissionError(
  code: ToolPermissionErrorCode,
  params?: Record<string, unknown>,
): AppError {
  ensureToolPermissionCodesRegistered();
  return new AppError(code as ErrorCode, params);
}

export const ToolPermissionErrors = {
  ruleNotFound: (id: string): AppError =>
    toolPermissionError("TOOL_PERMISSION_RULE_NOT_FOUND", { id }),
  invalidInput: (reason: string): AppError =>
    toolPermissionError("TOOL_PERMISSION_INVALID_INPUT", { reason }),
  conflict: (): AppError => toolPermissionError("TOOL_PERMISSION_CONFLICT"),
  forbidden: (): AppError => toolPermissionError("TOOL_PERMISSION_FORBIDDEN"),
};
