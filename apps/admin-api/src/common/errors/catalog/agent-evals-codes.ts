import type { ErrorCodeDef } from "../error-code-def";

/**
 * Wave 7 分片：数字员工评测集与回归运行（`agent-evals`）错误码。
 *
 * 归属：`modules/agent-evals/`。新增码只改本分片；合并点 `error-codes.ts`
 * 由 lead 统一接线。
 *
 * 文案口径：`zh` 是服务端兜底（裸 API / CLI / 审计留痕要自足），`en` 只作
 * 前端英文词条源。占位符统一 `{{name}}`；不回显用户输入原值。
 */
export const AGENT_EVAL_CODES = {
  /** 评测集不存在，或当前用户无权访问（private 且非创建者/管理员）。 */
  AGENT_EVAL_DATASET_NOT_FOUND: {
    status: 404,
    zh: "评测集不存在或无权访问",
    en: "Evaluation dataset does not exist or is not accessible",
  },
  /** 评测用例不存在，或所属评测集对当前用户不可见。 */
  AGENT_EVAL_CASE_NOT_FOUND: {
    status: 404,
    zh: "评测用例不存在或无权访问",
    en: "Evaluation case does not exist or is not accessible",
  },
  /** 评测运行不存在，或所属评测集对当前用户不可见。 */
  AGENT_EVAL_RUN_NOT_FOUND: {
    status: 404,
    zh: "评测运行不存在或无权访问",
    en: "Evaluation run does not exist or is not accessible",
  },
  /** 评测结果不存在，或不属于该次运行。 */
  AGENT_EVAL_RESULT_NOT_FOUND: {
    status: 404,
    zh: "评测结果不存在或无权访问",
    en: "Evaluation result does not exist or is not accessible",
  },
  /** 可见但无权管理：仅评测集创建者或管理员可写。 */
  AGENT_EVAL_FORBIDDEN: {
    status: 403,
    zh: "仅评测集创建者或管理员可执行该操作",
    en: "Only the evaluation dataset creator or an administrator can perform this action",
  },
  /** 评测集名称唯一约束冲突。 */
  AGENT_EVAL_DUPLICATE_NAME: {
    status: 409,
    zh: "评测集名称已存在",
    en: "An evaluation dataset with this name already exists",
  },
  /** 空评测集（无用例）不可发起运行。 */
  AGENT_EVAL_EMPTY_DATASET: {
    status: 400,
    zh: "评测集尚未配置用例，无法发起运行",
    en: "The evaluation dataset has no cases and cannot start a run",
  },
  /** 运行状态不支持该操作（已完成 / 已取消运行不可提交结果、不可重复完成或取消）。 */
  AGENT_EVAL_INVALID_STATE: {
    status: 409,
    zh: "评测运行当前状态为 {{status}}，不支持该操作",
    en: "Evaluation run in status {{status}} does not support this operation",
  },
  /**
   * 评测结果已结算且运行不再允许修改。
   *
   * 当前策略：同一结果在运行仍为 running 时允许覆盖提交（便于纠正误判）；
   * 运行完成后统一由 AGENT_EVAL_INVALID_STATE 拦截。本码保留给后续若收紧
   * 为「同一结果只允许提交一次」时的稳定错误面。
   */
  AGENT_EVAL_RESULT_SETTLED: {
    status: 409,
    zh: "该评测结果已提交，当前运行状态不允许修改",
    en: "This evaluation result has already been settled and cannot be modified in the current run state",
  },
} as const satisfies Record<string, ErrorCodeDef>;
