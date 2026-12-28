import { AppError } from "../../common/errors/app-error";
import { ERROR_CATALOG, type ErrorCode } from "../../common/errors/error-codes";
import type { ErrorCodeDef } from "../../common/errors/error-code-def";

export type BriefingScheduleErrorCode =
  | "BRIEFING_SCHEDULE_NOT_FOUND"
  | "BRIEFING_SCHEDULE_INVALID_CRON"
  | "BRIEFING_SCHEDULE_INVALID_TIMEZONE"
  | "BRIEFING_SCHEDULE_INVALID_TARGET"
  | "BRIEFING_SCHEDULE_SSRF_BLOCKED"
  | "BRIEFING_SCHEDULE_INVALID_INPUT";

/**
 * 定时主动简报订阅域错误码分片。
 *
 * 运行时幂等自注册进 `ERROR_CATALOG`，使本模块独立编译/加载时即可经 `AppError`
 * 输出稳定错误码、HTTP 状态码与中英文回退文案；主控如同步至 `error-codes.ts`
 * 后自动成为 no-op。
 */
export const BRIEFING_SCHEDULE_ERROR_CODES: Readonly<
  Record<BriefingScheduleErrorCode, ErrorCodeDef>
> = {
  BRIEFING_SCHEDULE_NOT_FOUND: {
    status: 404,
    zh: "简报订阅计划不存在",
    en: "Briefing schedule not found",
  },
  BRIEFING_SCHEDULE_INVALID_CRON: {
    status: 400,
    zh: "Cron 排程表达式无效：{{detail}}",
    en: "Invalid cron schedule expression: {{detail}}",
  },
  BRIEFING_SCHEDULE_INVALID_TIMEZONE: {
    status: 400,
    zh: "时区配置无效：{{detail}}",
    en: "Invalid IANA timezone: {{detail}}",
  },
  BRIEFING_SCHEDULE_INVALID_TARGET: {
    status: 400,
    zh: "投递目标配置无效：{{detail}}",
    en: "Invalid delivery target: {{detail}}",
  },
  BRIEFING_SCHEDULE_SSRF_BLOCKED: {
    status: 400,
    zh: "Webhook 投递地址被安全策略阻断：{{detail}}",
    en: "Webhook delivery target blocked by SSRF policy: {{detail}}",
  },
  BRIEFING_SCHEDULE_INVALID_INPUT: {
    status: 400,
    zh: "简报订阅参数无效：{{detail}}",
    en: "Invalid briefing schedule input: {{detail}}",
  },
};

const catalog = ERROR_CATALOG as Record<string, ErrorCodeDef>;
for (const [code, def] of Object.entries(BRIEFING_SCHEDULE_ERROR_CODES)) {
  if (!catalog[code]) {
    catalog[code] = def;
  }
}

function fail(
  code: BriefingScheduleErrorCode,
  params?: Record<string, unknown>,
): AppError {
  return new AppError(code as ErrorCode, params);
}

export const BriefingScheduleErrors = {
  notFound: (): AppError => fail("BRIEFING_SCHEDULE_NOT_FOUND"),
  invalidCron: (detail: string): AppError =>
    fail("BRIEFING_SCHEDULE_INVALID_CRON", { detail }),
  invalidTimezone: (detail: string): AppError =>
    fail("BRIEFING_SCHEDULE_INVALID_TIMEZONE", { detail }),
  invalidTarget: (detail: string): AppError =>
    fail("BRIEFING_SCHEDULE_INVALID_TARGET", { detail }),
  ssrfBlocked: (detail: string): AppError =>
    fail("BRIEFING_SCHEDULE_SSRF_BLOCKED", { detail }),
  invalidInput: (detail: string): AppError =>
    fail("BRIEFING_SCHEDULE_INVALID_INPUT", { detail }),
};
