import { AppError } from "../../common/errors/app-error";
import { ERROR_CATALOG, type ErrorCode } from "../../common/errors/error-codes";
import type { ErrorCodeDef } from "../../common/errors/error-code-def";

/**
 * 维护窗口域错误码分片。
 *
 * 运行时幂等自注册进 `ERROR_CATALOG`，使本模块独立编译/加载时即可通过 `AppError`
 * 输出稳定错误码、HTTP 状态码与中英文回退文案；主控接线 `error-codes.ts` 后该注册自动成为 no-op。
 */
export const MAINTENANCE_WINDOW_CODES = {
  MAINTENANCE_WINDOW_NOT_FOUND: {
    status: 404,
    zh: "维护窗口不存在",
    en: "Maintenance window not found",
  },
  MAINTENANCE_WINDOW_INVALID_SCHEDULE: {
    status: 400,
    zh: "维护窗口排程配置无效：{{detail}}",
    en: "Invalid maintenance window schedule: {{detail}}",
  },
  MAINTENANCE_WINDOW_INVALID_RANGE: {
    status: 400,
    zh: "查询时间范围无效：{{detail}}",
    en: "Invalid time range: {{detail}}",
  },
  MAINTENANCE_WINDOW_ADMIN_ONLY: {
    status: 403,
    zh: "仅管理员可管理维护窗口",
    en: "Only administrators can manage maintenance windows",
  },
  MAINTENANCE_WINDOW_CONFLICT_UPDATE: {
    status: 409,
    zh: "维护窗口已被其他操作并发修改，请刷新后重试",
    en: "Maintenance window was modified concurrently; please refresh and retry",
  },
  MAINTENANCE_WINDOW_PROJECT_NOT_FOUND: {
    status: 404,
    zh: "指定的项目不存在",
    en: "Specified project not found",
  },
} as const satisfies Record<string, ErrorCodeDef>;

const catalog = ERROR_CATALOG as Record<string, ErrorCodeDef>;
for (const [code, def] of Object.entries(MAINTENANCE_WINDOW_CODES)) {
  if (!catalog[code]) {
    catalog[code] = def;
  }
}

export type MaintenanceWindowErrorCode = keyof typeof MAINTENANCE_WINDOW_CODES;

function fail(
  code: MaintenanceWindowErrorCode,
  params?: Record<string, unknown>,
): AppError {
  return new AppError(code as ErrorCode, params);
}

export const MaintenanceWindowErrors = {
  notFound: (): AppError => fail("MAINTENANCE_WINDOW_NOT_FOUND"),
  invalidSchedule: (detail: string): AppError =>
    fail("MAINTENANCE_WINDOW_INVALID_SCHEDULE", { detail }),
  invalidRange: (detail: string): AppError =>
    fail("MAINTENANCE_WINDOW_INVALID_RANGE", { detail }),
  adminOnly: (): AppError => fail("MAINTENANCE_WINDOW_ADMIN_ONLY"),
  conflictUpdate: (): AppError => fail("MAINTENANCE_WINDOW_CONFLICT_UPDATE"),
  projectNotFound: (): AppError => fail("MAINTENANCE_WINDOW_PROJECT_NOT_FOUND"),
};
