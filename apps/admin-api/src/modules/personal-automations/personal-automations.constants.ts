/**
 * 个人自动化事件分发的规则级冷却口径（W9-3，参照 R11 的按事件类型去抖思路）。
 *
 * 冷却是「首次立即执行 + 窗口内合并同 key 重复触发」的前置节流，不是延迟执行；
 * key 为 `(ownerUserId, rule.id)`，只影响 `dispatchEvent` / `triggerWebhook`，
 * 手动 `run()` 不受影响。
 */

/** 按 triggerType 的默认冷却窗（毫秒）；失败 / 审批 / Webhook 立即响应，mention 合并 1 秒突发。 */
export const PERSONAL_AUTOMATION_DEFAULT_COOLDOWN_MS: Record<string, number> = {
  task_failed: 0,
  approval_pending: 0,
  mention: 1000,
  webhook: 0,
};

/** `triggerConfig.cooldownMs` 允许上限（毫秒，5 分钟）。 */
export const PERSONAL_AUTOMATION_COOLDOWN_MAX_MS = 300_000;

/** 进程内冷却 Map 键数上限，超限淘汰最旧（最近最少触发）键。 */
export const PERSONAL_AUTOMATION_COOLDOWN_MAP_MAX = 10_000;

/** 入站 Webhook 载荷字节上限（64KB，与任务 webhook params 同口径）。 */
export const PERSONAL_AUTOMATION_WEBHOOK_MAX_PAYLOAD_BYTES = 64 * 1024;

/** `run_employee` 动作 promptTemplate 长度上限（与员工工位首轮提问同口径）。 */
export const PERSONAL_AUTOMATION_PROMPT_TEMPLATE_MAX = 4000;
