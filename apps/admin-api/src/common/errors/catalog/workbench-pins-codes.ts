import type { ErrorCodeDef } from "../error-code-def";

/** Wave 5 分片：个人工作台置顶快捷入口（`workbench-pins`）错误码。 */
export const WORKBENCH_PINS_CODES = {
  WORKBENCH_PIN_NOT_FOUND: {
    status: 404,
    zh: "置顶快捷入口不存在或无权操作",
    en: "Pinned shortcut not found or not accessible",
  },
  WORKBENCH_PIN_TARGET_INVALID: {
    status: 400,
    zh: "目标任务 / 模板不存在、不可见，或页面链接非法",
    en: "Target task or template does not exist, is not visible, or the page link is invalid",
  },
  WORKBENCH_PIN_LIMIT_EXCEEDED: {
    status: 409,
    zh: "置顶快捷入口数量已达上限（{{limit}} 条）",
    en: "Pinned shortcut limit reached ({{limit}} items)",
  },
  WORKBENCH_PIN_DUPLICATE: {
    status: 409,
    zh: "该目标已置顶，请勿重复添加",
    en: "This target is already pinned",
  },
  WORKBENCH_PIN_ORDER_INVALID: {
    status: 400,
    zh: "排序条目与当前置顶集合不一致，或存在重复条目",
    en: "Reordered items do not match the current pinned set, or contain duplicates",
  },
} as const satisfies Record<string, ErrorCodeDef>;
