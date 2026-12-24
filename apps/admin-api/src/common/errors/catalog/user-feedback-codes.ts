import type { ErrorCodeDef } from "../error-code-def";

/**
 * Wave 7 分片：员工建议与问题反馈箱（`user-feedback`）错误码。
 *
 * 归属：`modules/user-feedback/`。新增码只改本分片；合并点 `error-codes.ts`
 * 由 lead 统一接线。
 *
 * 文案口径：`zh` 是服务端兜底（裸 API / CLI / 审计留痕要自足），`en` 只作
 * 前端英文词条源。占位符统一 `{{name}}`；不回显用户输入原值。
 */
export const USER_FEEDBACK_CODES = {
  /** 反馈不存在（团队反馈箱公开可见，仅按 id 寻址不到时返回）。 */
  USER_FEEDBACK_NOT_FOUND: {
    status: 404,
    zh: "反馈不存在",
    en: "Feedback does not exist",
  },
  /** 仅反馈创建者或管理员可编辑 / 删除；匿名条目同样按真实创建者判定。 */
  USER_FEEDBACK_FORBIDDEN: {
    status: 403,
    zh: "仅反馈创建者或管理员可执行该操作",
    en: "Only the feedback creator or an administrator can perform this action",
  },
  /** 当前状态不允许该操作（非 open 由创建者编辑 / 删除，或已关闭再分诊等）。 */
  USER_FEEDBACK_INVALID_STATE: {
    status: 409,
    zh: "当前反馈状态不允许该操作",
    en: "The current feedback state does not allow this action",
  },
  /** 类别不在白名单（bug / feature / improvement / question / other）。 */
  USER_FEEDBACK_INVALID_CATEGORY: {
    status: 400,
    zh: "不支持的反馈类别",
    en: "Unsupported feedback category",
  },
  /** 并发投票撞 (feedbackId, userId) 唯一约束（正常 toggle 路径不触发）。 */
  USER_FEEDBACK_VOTE_CONFLICT: {
    status: 409,
    zh: "投票状态冲突，请重试",
    en: "Vote state conflicted; please retry",
  },
} as const satisfies Record<string, ErrorCodeDef>;
