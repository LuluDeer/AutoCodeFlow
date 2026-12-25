import { AppError } from "../../common/errors/app-error";
import { ERROR_CATALOG, type ErrorCode } from "../../common/errors/error-codes";
import type { ErrorCodeDef } from "../../common/errors/error-code-def";
import { INCIDENT_POSTMORTEM_CODES } from "../../common/errors/catalog/incident-postmortem-codes";

/**
 * 运行时幂等自注册：lead 把 `INCIDENT_POSTMORTEM_CODES` 合并进 `ERROR_CATALOG`
 * 之前，本模块独立加载也能让 `AppError` 解析到本域的 status / zh / en；
 * 接线后本循环为 no-op，码表仍以 `error-codes.ts` 为唯一真值源。
 * 前端 `err.*` 与 OpenAPI 英文映射仍须由 lead 统一生成/接线。
 */
const catalog = ERROR_CATALOG as Record<string, ErrorCodeDef>;
for (const [code, def] of Object.entries(INCIDENT_POSTMORTEM_CODES)) {
  if (!catalog[code]) catalog[code] = def;
}

export type IncidentPostmortemErrorCode =
  keyof typeof INCIDENT_POSTMORTEM_CODES;

/** 本域业务异常的唯一构造出口；状态码、中文兜底与 instanceof 映射均由 AppError 负责。 */
function fail(
  code: IncidentPostmortemErrorCode,
  params?: Record<string, unknown>,
): AppError {
  // lead 接线 ERROR_CATALOG 后 keyof 即为 ErrorCode；此处断言只在独立编译期需要。
  return new AppError(code as ErrorCode, params);
}

export const IncidentPostmortemsErrors = {
  notFound: (): AppError => fail("INCIDENT_POSTMORTEM_NOT_FOUND"),

  forbidden: (): AppError => fail("INCIDENT_POSTMORTEM_FORBIDDEN"),

  invalidState: (status: string): AppError =>
    fail("INCIDENT_POSTMORTEM_INVALID_STATE", { status }),

  invalidActionItem: (reason: string): AppError =>
    fail("INCIDENT_POSTMORTEM_INVALID_ACTION_ITEM", { reason }),
};
