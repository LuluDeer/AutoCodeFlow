import type { ErrorCodeDef } from "../error-code-def";

/**
 * Wave 6 分片：会议纪要与行动项（`meeting-notes`）错误码。
 *
 * 归属：`modules/meeting-notes/`。新增码只改本分片；合并点 `error-codes.ts`
 * 由 lead 统一接线。
 *
 * 文案口径：`zh` 是服务端兜底（裸 API / CLI / 审计留痕要自足），`en` 只作
 * 前端英文词条源。占位符统一 `{{name}}`；不回显用户输入原值。
 */
export const MEETING_NOTES_CODES = {
  /** 纪要不存在，或当前用户既非组织者也非参与人（与不存在同形，不泄露存在性）。 */
  MEETING_NOTES_NOT_FOUND: {
    status: 404,
    zh: "会议纪要不存在或无权访问",
    en: "Meeting note does not exist or is not accessible",
  },
  /** 可见但无权管理：仅组织者 / 创建者 / 管理员可改、删、完成。 */
  MEETING_NOTES_FORBIDDEN: {
    status: 403,
    zh: "仅会议组织者、创建者或管理员可执行该操作",
    en: "Only the meeting organizer, creator or an administrator can perform this action",
  },
  /** 纪要已完成，内容不可再修改（行动项任务链接除外）。 */
  MEETING_NOTES_INVALID_STATE: {
    status: 409,
    zh: "会议纪要已完成，内容不可再修改",
    en: "The meeting note is finalized and its content can no longer be changed",
  },
  /** 行动项下标越界或不是合法整数。 */
  MEETING_NOTES_INDEX_OUT_OF_RANGE: {
    status: 400,
    zh: "行动项下标越界（共 {{count}} 项）",
    en: "Action item index is out of range ({{count}} items)",
  },
  /** 行动项生成任务失败；纪要与其行动项原样保留。 */
  MEETING_NOTES_TASK_CREATE_FAILED: {
    status: 500,
    zh: "行动项生成任务失败：{{reason}}",
    en: "Failed to create a task from the action item: {{reason}}",
  },
} as const satisfies Record<string, ErrorCodeDef>;

/**
 * Wave 11 (R48) 分片：会议结构化结论（`meeting-conclusions`）错误码。
 *
 * 归属：`modules/meeting-notes/`。与 `MEETING_NOTES_CODES` 同点由 lead
 * 合并进 `error-codes.ts`；服务端异常由 `MeetingConclusionsService` 经由
 * `MeetingNotesError` 抛出（共用响应体形态）。
 */
export const MEETING_CONCLUSION_CODES = {
  /** 结论不存在，或纪要不可见（与不存在同形，不泄露存在性）。 */
  MEETING_CONCLUSION_NOT_FOUND: {
    status: 404,
    zh: "会议结论不存在或无权访问",
    en: "Meeting conclusion does not exist or is not accessible",
  },
  /** 可见但无权写：仅纪要实现者（组织者 / 创建者）/ ADMIN 可操作。 */
  MEETING_CONCLUSION_FORBIDDEN: {
    status: 403,
    zh: "仅会议组织者、创建者或管理员可执行该操作",
    en: "Only the meeting organizer, creator or an administrator can perform this action",
  },
  /** 结论已定稿不可修改，或重复定稿。 */
  MEETING_CONCLUSION_INVALID_STATE: {
    status: 409,
    zh: "会议结论已定稿，不可再修改或重复定稿",
    en: "The meeting conclusion is finalized and cannot be changed or finalized again",
  },
  /** summary 为空或条目形状非法（text 空、超长、级别非法等）。 */
  MEETING_CONCLUSION_INVALID_CONTENT: {
    status: 400,
    zh: "会议结论内容不合法：{{reason}}",
    en: "Invalid meeting conclusion content: {{reason}}",
  },
  /** 同一纪要已存在结论；生成接口不覆盖既有结论。 */
  MEETING_CONCLUSION_DUPLICATE: {
    status: 409,
    zh: "该会议纪要已存在结构化结论",
    en: "A structured conclusion already exists for this meeting note",
  },
} as const satisfies Record<string, ErrorCodeDef>;
