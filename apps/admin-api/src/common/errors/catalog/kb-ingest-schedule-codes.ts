import type { ErrorCodeDef } from "../error-code-def";

/**
 * Wave 7 分片：知识库采集定时同步（`knowledge-base/ingest/schedules`，W7-2）
 * 错误码。
 *
 * 归属：`modules/knowledge-base/ingest/schedules/`。
 * 新增码请改本分片，不要往合并点 `error-codes.ts` 塞条目。
 *
 * 文案口径：`zh` 是服务端兜底（裸 API / CLI / 日志要自足），`en` 只作前端
 * 英文词条源。占位符统一 `{{name}}`；不回显用户输入原值。
 */
export const KB_INGEST_SCHEDULE_CODES = {
  /** 定时计划不存在，或不属于当前用户（不可见与不存在同形，防枚举）。 */
  KB_INGEST_SCHEDULE_NOT_FOUND: {
    status: 404,
    zh: "采集定时计划 #{{id}} 不存在或无权访问",
    en: "Ingest schedule #{{id}} does not exist or is not accessible",
  },
  /** 要挂计划的网页来源不存在（`kb_sources.id` 未命中）。 */
  KB_INGEST_SCHEDULE_SOURCE_NOT_FOUND: {
    status: 404,
    zh: "网页来源 #{{id}} 不存在",
    en: "Web source #{{id}} does not exist",
  },
  /** 同一网页来源已有定时计划（唯一索引 `uq_kb_source_schedules_source`）。 */
  KB_INGEST_SCHEDULE_DUPLICATE: {
    status: 409,
    zh: "该网页来源已存在定时同步计划",
    en: "This web source already has an ingest schedule",
  },
  /** 同步间隔不是整数，或超出 5~10080 分钟合法区间。 */
  KB_INGEST_SCHEDULE_INVALID_INTERVAL: {
    status: 400,
    zh: "同步间隔必须是 {{min}}~{{max}} 分钟之间的整数",
    en: "The sync interval must be an integer between {{min}} and {{max}} minutes",
  },
  /** 来源或计划存在，但当前主体无权操作（非创建者且非 ADMIN）。 */
  KB_INGEST_SCHEDULE_FORBIDDEN: {
    status: 403,
    zh: "无权对该采集定时计划执行此操作",
    en: "Not allowed to perform this operation on this ingest schedule",
  },
} as const satisfies Record<string, ErrorCodeDef>;

/** 本分片的错误码联合类型（`KbIngestScheduleError` 的入参，拼错即编译期报错）。 */
export type KbIngestScheduleErrorCode = keyof typeof KB_INGEST_SCHEDULE_CODES;
