import type { ErrorCodeDef } from "../error-code-def";

/**
 * Wave 19（w19-llm-judge）分片：评测自动评分、定时调度与阈值告警
 * （`modules/agent-evals/eval-automation.*`）错误码。
 *
 * 归属：`modules/agent-evals/`。新增码只改本分片；合并点 `error-codes.ts`
 * 由 lead 统一接线。
 */
export const EVAL_AUTOMATION_CODES = {
  /** 评测调度计划不存在，或所属评测集对当前用户不可见。 */
  EVAL_AUTOMATION_SCHEDULE_NOT_FOUND: {
    status: 404,
    zh: "评测调度计划不存在或无权访问",
    en: "Evaluation schedule does not exist or is not accessible",
  },
  /** 评测告警规则不存在，或所属评测集对当前用户不可见。 */
  EVAL_AUTOMATION_ALERT_RULE_NOT_FOUND: {
    status: 404,
    zh: "评测告警规则不存在或无权访问",
    en: "Evaluation alert rule does not exist or is not accessible",
  },
  /** cron 不是合法的 5 字段表达式。 */
  EVAL_AUTOMATION_INVALID_CRON: {
    status: 400,
    zh: "评测调度 cron 表达式不合法，需为 5 字段标准 cron",
    en: "Invalid evaluation schedule cron expression; expected a 5-field cron",
  },
  /** 运行当前状态不允许自动评分（已取消的运行不可评分）。 */
  EVAL_AUTOMATION_RUN_NOT_JUDGEABLE: {
    status: 409,
    zh: "评测运行当前状态为 {{status}}，不支持自动评分",
    en: "Evaluation run in status {{status}} cannot be judged automatically",
  },
  /** 没有可用的评测模型调用器（未配置 eval judge caller）。 */
  EVAL_AUTOMATION_JUDGE_UNAVAILABLE: {
    status: 503,
    zh: "评测模型调用器未配置，无法执行自动评分",
    en: "No evaluation judge caller is configured; automatic judging is unavailable",
  },
} as const satisfies Record<string, ErrorCodeDef>;

/** 本分片的错误码联合类型（拼错即编译期报错）。 */
export type EvalAutomationErrorCode = keyof typeof EVAL_AUTOMATION_CODES;
