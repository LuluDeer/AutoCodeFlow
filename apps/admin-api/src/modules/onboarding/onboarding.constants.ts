/**
 * W6-3 入职清单（onboarding）域常量。
 *
 * 值域与迁移 1790000000297 的 CHECK 约束、DTO 白名单、前端下拉选项同口径。
 */

/** 实例状态值域（与 `chk_onboarding_runs_status` 逐字一致）。 */
export const ONBOARDING_RUN_STATUSES = [
  "active",
  "completed",
  "cancelled",
] as const;

export type OnboardingRunStatus = (typeof ONBOARDING_RUN_STATUSES)[number];

/** 列表过滤口径：按员工本人 / 按主管身份。 */
export const ONBOARDING_RUN_SCOPES = ["employee", "manager"] as const;

export type OnboardingRunScope = (typeof ONBOARDING_RUN_SCOPES)[number];

/** 单个模板 / 实例的清单项上限。 */
export const ONBOARDING_ITEMS_MAX = 50;

/** 清单项 key 上限与形态（DTO 校验同口径：字母数字开头，允许 - 与 _）。 */
export const ONBOARDING_ITEM_KEY_MAX = 64;
export const ONBOARDING_ITEM_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

/** 清单项标题上限。 */
export const ONBOARDING_ITEM_TITLE_MAX = 120;

/** 清单项说明上限。 */
export const ONBOARDING_ITEM_DESCRIPTION_MAX = 500;

/** 责任角色标识上限（HR / manager / buddy / employee / it ...）。 */
export const ONBOARDING_OWNER_ROLE_MAX = 32;

/** dueOffsetDays 合法区间（自 startedAt 起算的自然日偏移）。 */
export const ONBOARDING_DUE_OFFSET_MIN = 0;
export const ONBOARDING_DUE_OFFSET_MAX = 365;

/** 模板名称 / 部门 / 岗位键上限。 */
export const ONBOARDING_NAME_MAX = 100;
export const ONBOARDING_DEPARTMENT_MAX = 64;
export const ONBOARDING_ROLE_KEY_MAX = 64;

/** 模板说明上限（text 列，服务层收口防滥用）。 */
export const ONBOARDING_DESCRIPTION_MAX = 2000;

/** 清单项备注上限。 */
export const ONBOARDING_NOTE_MAX = 500;

/** 用户 id 入参形态：users.id 是 integer，这里只接受十进制数字串。 */
export const ONBOARDING_USER_ID_PATTERN = /^[0-9]{1,19}$/;

/** 毫秒/天（dueOffsetDays 换算，避免散落魔法数）。 */
export const MS_PER_DAY = 86_400_000;
